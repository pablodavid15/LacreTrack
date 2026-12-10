const express = require('express');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { promisify } = require('node:util');
const { spawn } = require('node:child_process');
const multer = require('multer');
const db = require('../database/db');
const telegram = require('../services/envios/telegram');
const orquestrador = require('../services/envios/orquestrador');
const recebimentos = require('../services/envios/recebimentos');
const midia = require('../services/envios/midia');
const { uploadsDirectory: uploadDirectory, telegramCacheDirectory: cacheTelegramDirectory } = require('../config/paths');

// Este módulo concentra cadastros, uploads, sincronização e envio ao Telegram.
const router = express.Router();
const maxUploadMegabytes = Math.max(1, Number.parseInt(process.env.MAX_UPLOAD_MB || '200', 10) || 200);
const maxUploadBytes = maxUploadMegabytes * 1024 * 1024;
const telegramMaxFileMegabytes = Math.max(1, Number.parseInt(process.env.TELEGRAM_MAX_FILE_MB || '50', 10) || 50);
const telegramMaxFileBytes = telegramMaxFileMegabytes * 1024 * 1024;
const compressVideosForTelegram = process.env.TELEGRAM_COMPRESS_VIDEO !== 'false';
const execFileAsync = promisify(execFile);
fs.mkdirSync(uploadDirectory, { recursive: true });

function registrarMovimentacao(emoji, acao, detalhes) {
  const hora = new Date().toLocaleTimeString('pt-BR', { hour12: false });
  console.log(`[${hora}] ${emoji} ${acao}${detalhes ? ` — ${detalhes}` : ''}`);
}

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, uploadDirectory),
  filename: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    callback(null, `${crypto.randomUUID()}${extension}`);
  }
});

const upload = multer({
  // Os arquivos são guardados no Raspberry/PC; o banco armazena somente as URLs.
  storage,
  limits: { fileSize: maxUploadBytes },
  fileFilter: (_req, file, callback) => {
    // Só entram os campos conhecidos: fotos fixas, vídeo e fotos das partes personalizadas.
    if (!campoArquivoValido(file.fieldname)) return callback(null, false);
    const permitido = file.fieldname === 'video'
      ? file.mimetype.startsWith('video/')
      : file.mimetype.startsWith('image/');
    callback(permitido ? null : new Error('Envie imagens nos campos de foto e um vídeo no campo de vídeo.'), permitido);
  }
});

function campoArquivoValido(nome) {
  // Só entram o vídeo e as fotos das partes (fotoParte_<id>).
  return nome === 'video' || /^fotoParte_\d+$/.test(nome);
}

// Como cada parte gera um campo de foto dinâmico, o multer recebe qualquer campo
// válido (upload.any()). Aqui os arquivos voltam ao formato { campo: [arquivo] }
// usado pelo restante do código; só o primeiro de cada campo vale.
function agruparArquivos(req, _res, next) {
  const agrupados = {};
  for (const arquivo of Array.isArray(req.files) ? req.files : []) {
    if (agrupados[arquivo.fieldname]) {
      fs.rmSync(path.join(uploadDirectory, arquivo.filename), { force: true });
    } else {
      agrupados[arquivo.fieldname] = [arquivo];
    }
  }
  req.files = agrupados;
  next();
}

// O envio ao Telegram (fila persistente, processamento de mídia, blocos) vive em services/envios.
function arquivoDoEquipamento(url) {
  if (!url || !url.startsWith('/uploads/')) return null;
  const arquivo = path.join(uploadDirectory, path.basename(url));
  return fs.existsSync(arquivo) ? arquivo : null;
}

function idsTelegram(equipamento) {
  try {
    const ids = equipamento.telegramMessageIds ? JSON.parse(equipamento.telegramMessageIds) : [];
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

// Impede códigos repetidos dentro do equipamento e em outros equipamentos.
// Devolve a mensagem de erro ou null quando todos estão livres.
async function verificarCodigosDisponiveis(codigos, equipamentoId) {
  const valores = codigos.map((valor) => String(valor || '').trim()).filter(Boolean);
  const repetido = valores.find((valor, indice) => valores.indexOf(valor) !== indice);
  if (repetido) return `Código duplicado: ${repetido}. Cada parte precisa ter um código diferente.`;
  if (!valores.length) return null;

  const parametros = [...valores];
  if (equipamentoId) parametros.push(equipamentoId);
  const existente = await consultarUm(
    `SELECT equipamento_id FROM equipamento_partes
     WHERE codigo IN (${valores.map(() => '?').join(',')}) ${equipamentoId ? 'AND equipamento_id != ?' : ''}
     LIMIT 1`,
    parametros
  );
  return existente ? 'Código já cadastrado: use um código diferente do registrado em outro equipamento.' : null;
}

// Campos e junções usados para listar e enviar equipamentos (as partes vêm de equipamento_partes).
const CAMPOS_EQUIPAMENTO = `e.id, e.modelo_id AS modeloId, e.cliente_id AS clienteId,
            e.conjunto_id AS conjuntoId, e.nome, e.versao, e.criado_em AS criadoEm, e.observacoes, e.video_url AS videoUrl,
            e.telegram_message_ids AS telegramMessageIds, e.telegram_status AS telegramStatus,
            e.telegram_erro AS telegramErro, e.telegram_enviado_em AS telegramEnviadoEm, m.nome AS modelo,
            c.nome AS clienteNome, c.codigo AS clienteCodigo, c.local AS clienteLocal,
            g.nome AS conjuntoNome, g.codigo AS conjuntoCodigo`;
const JUNCOES_EQUIPAMENTO = `FROM equipamentos_cadastrados e
     JOIN modelos_equipamentos m ON m.id = e.modelo_id
     LEFT JOIN clientes c ON c.id = e.cliente_id
     LEFT JOIN conjuntos_equipamentos g ON g.id = e.conjunto_id`;

function buscarEquipamento(id, callback) {
  db.get(
    `SELECT ${CAMPOS_EQUIPAMENTO} ${JUNCOES_EQUIPAMENTO} WHERE e.id = ?`,
    [id],
    (error, equipamento) => {
      if (error || !equipamento) return callback(error, equipamento);
      return carregarPartesDoEquipamento(equipamento.id)
        .then(async (partes) => callback(null, {
          ...equipamento, partes, ausentes: listarAusentes({ ...equipamento, partes }),
          videoPendente: (await recebimentos.pendentesDoEquipamento(equipamento.id))[0] || null
        }))
        .catch((partesError) => callback(partesError));
    }
  );
}

router.get('/clientes', (_req, res) => {
  db.all('SELECT id, nome, codigo, local FROM clientes ORDER BY nome, local', (error, clientes) => {
    if (error) return enviarErro(res, 500, 'Não foi possível carregar os clientes.');
    return res.json(clientes);
  });
});

router.get('/clientes/:id/conjuntos', (req, res) => {
    db.all(
      `SELECT g.id, g.cliente_id AS clienteId, g.nome, g.codigo,
              (SELECT COUNT(*) FROM equipamentos_cadastrados e WHERE e.conjunto_id = g.id) AS equipamentos,
              (SELECT GROUP_CONCAT(m.nome, ', ') FROM equipamentos_cadastrados e
                 JOIN modelos_equipamentos m ON m.id = e.modelo_id WHERE e.conjunto_id = g.id) AS modelos
       FROM conjuntos_equipamentos g WHERE g.cliente_id = ? ORDER BY g.codigo`,
      [req.params.id],
      (error, conjuntos) => {
      if (error) return enviarErro(res, 500, 'Não foi possível carregar os conjuntos.');
      return res.json(conjuntos);
    });
  });

router.post('/clientes/:id/conjuntos', (req, res) => {
    const codigo = String(req.body.codigo || '').trim();
    const nome = String(req.body.nome || '').trim() || null;
    if (!codigo) return enviarErro(res, 400, 'Informe o código do conjunto.');
    db.get('SELECT id FROM clientes WHERE id = ?', [req.params.id], (clienteError, cliente) => {
      if (clienteError || !cliente) return enviarErro(res, 404, 'Cliente não encontrado.');
      db.run('INSERT INTO conjuntos_equipamentos (cliente_id, nome, codigo) VALUES (?, ?, ?)', [req.params.id, nome, codigo], function (insertError) {
          if (insertError && insertError.code === 'SQLITE_CONSTRAINT') {
            return enviarErro(res, 409, 'Este cliente já tem um conjunto com esse código.');
          }
          if (insertError) return enviarErro(res, 500, 'Não foi possível cadastrar o conjunto.');
          registrarMovimentacao('📦', 'CONJUNTO CADASTRADO', `${codigo} | cliente ${req.params.id}`);
          return res.status(201).json({ id: this.lastID, clienteId: Number(req.params.id), nome, codigo });
      });
    });
  });

router.put('/conjuntos/:id', (req, res) => {
    const codigo = String(req.body.codigo || '').trim();
    const nome = String(req.body.nome || '').trim() || null;
    if (!codigo) return enviarErro(res, 400, 'Informe o código do conjunto.');
    db.run('UPDATE conjuntos_equipamentos SET nome = ?, codigo = ? WHERE id = ?', [nome, codigo, req.params.id], function (error) {
      if (error && error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Este cliente já tem um conjunto com esse código.');
      if (error) return enviarErro(res, 500, 'Não foi possível atualizar o conjunto.');
      if (!this.changes) return enviarErro(res, 404, 'Conjunto não encontrado.');
      registrarMovimentacao('✏️', 'CONJUNTO ATUALIZADO', `${codigo} | id ${req.params.id}`);
      return res.json({ mensagem: 'Conjunto atualizado com sucesso.' });
    });
  });

// Remove o equipamento por completo: mensagens do Telegram, registro, partes personalizadas e arquivos.
function buscarEquipamentoComPromessa(id) {
  return new Promise((resolve, reject) => buscarEquipamento(id, (error, equipamento) => (error ? reject(error) : resolve(equipamento))));
}

async function excluirEquipamentoCompleto(id) {
  await orquestrador.removerEquipamento(id);
  const equipamento = await buscarEquipamentoComPromessa(id);
  if (!equipamento) return;
  await telegram.apagarMensagens(idsTelegram(equipamento));
  await executar('DELETE FROM equipamentos_cadastrados WHERE id = ?', [id]);
  await executar('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [id]);
  for (const url of [equipamento.videoUrl, ...(equipamento.partes || []).map((parte) => parte.fotoUrl)]) {
    const arquivo = arquivoDoEquipamento(url);
    if (arquivo) fs.rmSync(arquivo, { force: true });
  }
}

// Um conjunto (ETEN) reúne os equipamentos de um cliente. Excluir um conjunto que já
// tem equipamentos apaga também esses equipamentos, por isso exige confirmação (?forcar=1).
router.delete('/conjuntos/:id', async (req, res) => {
  try {
    const conjunto = await consultarUm('SELECT id, codigo FROM conjuntos_equipamentos WHERE id = ?', [req.params.id]);
    if (!conjunto) return enviarErro(res, 404, 'Conjunto não encontrado.');
    const equipamentos = await consultar('SELECT id FROM equipamentos_cadastrados WHERE conjunto_id = ?', [conjunto.id]);
    if (equipamentos.length && req.query.forcar !== '1') {
      return enviarErro(res, 409, `O conjunto ${conjunto.codigo} tem ${equipamentos.length} equipamento(s) cadastrado(s). Confirme a exclusão para apagar o conjunto e todos os equipamentos dele.`);
    }
    let removidos = 0;
    for (const { id } of equipamentos) {
      try {
        await excluirEquipamentoCompleto(id);
        removidos += 1;
      } catch (error) {
        return enviarErro(res, 502, `Não foi possível remover o equipamento ${id} do Telegram (${error.message}). ${removidos} equipamento(s) já foram excluídos e o conjunto foi mantido.`);
      }
    }
    await executar('DELETE FROM conjuntos_equipamentos WHERE id = ?', [conjunto.id]);
    registrarMovimentacao('🗑️', 'CONJUNTO EXCLUÍDO', `${conjunto.codigo} | id ${conjunto.id} | ${removidos} equipamento(s) removido(s)`);
    return res.status(204).send();
  } catch {
    return enviarErro(res, 500, 'Não foi possível excluir o conjunto.');
  }
});

function mensagemClienteDuplicado(local) {
  return local
    ? 'Já existe um cliente com esse código nesse local.'
    : 'Já existe um cliente com esse código sem local. Informe um local para repetir o código.';
}

router.post('/clientes', (req, res) => {
  const codigo = String(req.body.codigo || '').trim();
  const nome = String(req.body.nome || '').trim();
  const local = String(req.body.local || '').trim();
  if (!nome) return enviarErro(res, 400, 'Informe o nome do cliente.');
  if (!codigo) return enviarErro(res, 400, 'Informe o código do cliente.');
  db.run('INSERT INTO clientes (nome, codigo, local) VALUES (?, ?, ?)', [nome, codigo, local], function (insertError) {
    if (insertError && insertError.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, mensagemClienteDuplicado(local));
    if (insertError) return enviarErro(res, 500, 'Não foi possível cadastrar o cliente.');
    registrarMovimentacao('👤', 'CLIENTE CADASTRADO', `${nome} (${codigo})${local ? ` | local ${local}` : ''}`);
    return res.status(201).json({ id: this.lastID, nome, codigo, local });
  });
});

router.put('/clientes/:id', (req, res) => {
  const codigo = String(req.body.codigo || '').trim();
  const nome = String(req.body.nome || '').trim();
  const local = String(req.body.local || '').trim();
  if (!nome) return enviarErro(res, 400, 'Informe o nome do cliente.');
  if (!codigo) return enviarErro(res, 400, 'Informe o código do cliente.');
  db.run('UPDATE clientes SET nome = ?, codigo = ?, local = ? WHERE id = ?', [nome, codigo, local, req.params.id], function (error) {
    if (error && error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, mensagemClienteDuplicado(local));
    if (error) return enviarErro(res, 500, 'Não foi possível atualizar o cliente.');
    if (!this.changes) return enviarErro(res, 404, 'Cliente não encontrado.');
    registrarMovimentacao('✏️', 'CLIENTE ATUALIZADO', `${nome} (${codigo})${local ? ` | local ${local}` : ''} | id ${req.params.id}`);
    return res.json({ mensagem: 'Cliente atualizado com sucesso.' });
  });
});

router.delete('/clientes/:id', async (req, res) => {
  try {
    const { quantidade } = await consultarUm('SELECT COUNT(*) AS quantidade FROM equipamentos_cadastrados WHERE cliente_id = ?', [req.params.id]);
    if (quantidade) return enviarErro(res, 409, 'Não é possível excluir um cliente com equipamentos cadastrados.');
    const cliente = await consultarUm('SELECT id FROM clientes WHERE id = ?', [req.params.id]);
    if (!cliente) return enviarErro(res, 404, 'Cliente não encontrado.');
    // Os conjuntos pertencem ao cliente (que não tem equipamentos, conferido acima): saem junto.
    await executar('DELETE FROM conjuntos_equipamentos WHERE cliente_id = ?', [req.params.id]);
    await executar('DELETE FROM clientes WHERE id = ?', [req.params.id]);
    registrarMovimentacao('🗑️', 'CLIENTE EXCLUÍDO', `id ${req.params.id}`);
    return res.status(204).send();
  } catch {
    return enviarErro(res, 500, 'Não foi possível excluir o cliente.');
  }
});

function enviarErro(res, status, mensagem) {
  return res.status(status).json({ erro: mensagem });
}

// O modelo define as partes possíveis; cada equipamento pode incluir só algumas
// (por exemplo, vender apenas o sensor ou apenas a caixa). O formulário envia
// `partesIncluidas` (lista JSON de "parte_<id>"). As partes do modelo que ficarem
// fora da lista são desligadas para este equipamento: sem código e sem foto.
// Sem o campo, todas as partes do modelo valem.
function aplicarPartesIncluidas(body, files, partesModelo = []) {
  const fotosExcluidas = new Set();
  if (body.partesIncluidas === undefined) return { fotosExcluidas, ativas: partesModelo };

  let lista;
  try {
    lista = JSON.parse(body.partesIncluidas);
  } catch {
    lista = null;
  }
  if (!Array.isArray(lista)) return { erro: 'Não foi possível ler as partes selecionadas.' };

  const ativas = partesModelo.filter((parte) => lista.includes(`parte_${parte.id}`));
  for (const parte of partesModelo) {
    if (!ativas.includes(parte)) fotosExcluidas.add(`fotoParte_${parte.id}`);
  }
  if (partesModelo.length && !ativas.length) return { erro: 'Selecione ao menos uma parte do equipamento.' };

  for (const foto of fotosExcluidas) {
    if (files?.[foto]) {
      removerUploads({ [foto]: files[foto] });
      delete files[foto];
    }
  }
  return { fotosExcluidas, ativas };
}

// Valida o código (6 dígitos) de cada parte ativa e a unicidade. Devolve [status, mensagem] ou null.
async function validarCodigosDasPartes(body, ativas, equipamentoId) {
  for (const parte of ativas) {
    if (!/^\d{6}$/.test(String(body[`parteCodigo_${parte.id}`] || '').trim())) {
      return [400, `Informe o código de ${parte.nome} com exatamente 6 dígitos.`];
    }
  }
  const erro = await verificarCodigosDisponiveis(ativas.map((parte) => body[`parteCodigo_${parte.id}`]), equipamentoId);
  return erro ? [409, erro] : null;
}

function removerUploads(files) {
  for (const arquivo of Object.values(files || {}).flat()) {
    fs.rmSync(path.join(uploadDirectory, arquivo.filename), { force: true });
  }
}

// ───────────── Partes personalizadas ─────────────
// Todas as partes (caixa de comando, sensor etc.) são cadastros do usuário: podem
// ser criadas, renomeadas e excluídas. Cada uma é ligada aos modelos que a possuem
// e, em cada equipamento, tem código (6 dígitos) e foto.

function semAcento(texto) {
  return String(texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function normalizarNomeParte(valor) {
  return String(valor || '').replace(/\s+/g, ' ').trim();
}

function consultar(sql, params = []) {
  return new Promise((resolve, reject) => db.all(sql, params, (error, linhas) => (error ? reject(error) : resolve(linhas))));
}

function consultarUm(sql, params = []) {
  return new Promise((resolve, reject) => db.get(sql, params, (error, linha) => (error ? reject(error) : resolve(linha))));
}

function executar(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (error) {
      if (error) return reject(error);
      return resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function listarPartesDoModelo(modeloId) {
  return consultar(
    `SELECT p.id, p.nome FROM modelo_partes mp
     JOIN partes_personalizadas p ON p.id = mp.parte_id
     WHERE mp.modelo_id = ? ORDER BY p.ordem, p.id`,
    [modeloId]
  );
}

function carregarPartesDoEquipamento(equipamentoId) {
  return consultar(
    `SELECT ep.parte_id AS parteId, p.nome, ep.codigo, ep.foto_url AS fotoUrl
     FROM equipamento_partes ep
     JOIN partes_personalizadas p ON p.id = ep.parte_id
     WHERE ep.equipamento_id = ? ORDER BY p.ordem, p.id`,
    [equipamentoId]
  );
}

async function anexarPartes(equipamentos) {
  const linhas = await consultar(
    `SELECT ep.equipamento_id AS equipamentoId, ep.parte_id AS parteId, p.nome, ep.codigo, ep.foto_url AS fotoUrl
     FROM equipamento_partes ep
     JOIN partes_personalizadas p ON p.id = ep.parte_id
     ORDER BY p.ordem, p.id`
  );
  for (const equipamento of equipamentos) {
    equipamento.partes = linhas
      .filter((linha) => linha.equipamentoId === equipamento.id)
      .map(({ parteId, nome, codigo, fotoUrl }) => ({ parteId, nome, codigo, fotoUrl }));
  }
}

// Middleware: carrega as partes personalizadas do modelo escolhido em req.partesModelo.
async function carregarPartesDoModelo(req, res, next) {
  try {
    req.partesModelo = req.body?.modeloId ? await listarPartesDoModelo(req.body.modeloId) : [];
    return next();
  } catch {
    removerUploads(req.files);
    return enviarErro(res, 500, 'Não foi possível carregar as partes do modelo.');
  }
}

// Confere o conteúdo dos arquivos recebidos. O arquivo que não presta é descartado e entra nos
// "avisos" (dizendo QUAL foi e por quê); o cadastro segue com o resto. Uma foto ruim não faz
// perder o cadastro inteiro.
function validarArquivosRecebidos(req, _res, next) {
  req.avisosArquivos = [];
  for (const [campo, lista] of Object.entries(req.files || {})) {
    const arquivo = lista[0];
    if (!arquivo) continue;
    const eVideo = campo === 'video';
    const caminho = path.join(uploadDirectory, arquivo.filename);
    const motivo = midia.motivoDeArquivoInvalido(caminho, eVideo ? 'video' : 'foto');
    if (!motivo) continue;
    fs.rmSync(caminho, { force: true });
    delete req.files[campo];
    const parte = !eVideo && (req.partesModelo || []).find((item) => `fotoParte_${item.id}` === campo);
    req.avisosArquivos.push({ campo, rotulo: eVideo ? 'Vídeo do teste' : `Foto de ${parte?.nome || 'parte'}`, nome: arquivo.originalname, motivo });
  }
  return next();
}

// Arquivos cadastrados que não existem mais no disco (apagados ou movidos).
function listarAusentes(equipamento) {
  const ausentes = [];
  for (const parte of equipamento.partes || []) {
    if (parte.fotoUrl && !arquivoDoEquipamento(parte.fotoUrl)) ausentes.push({ campo: `fotoParte_${parte.parteId}`, rotulo: `Foto de ${parte.nome}` });
  }
  if (equipamento.videoUrl && !arquivoDoEquipamento(equipamento.videoUrl)) ausentes.push({ campo: 'video', rotulo: 'Vídeo do teste' });
  return ausentes;
}

// Evita cadastrar duas vezes quando a resposta se perde e o navegador tenta de novo (token do formulário).
const cadastrosRecentes = new Map();
function cadastroRepetido(token) {
  const agora = Date.now();
  for (const [chave, valor] of cadastrosRecentes) if (agora - valor.em > 3600000) cadastrosRecentes.delete(chave);
  return token ? cadastrosRecentes.get(token) : null;
}

function codigosDasPartes(ativas, body) {
  return Object.fromEntries(ativas.map((parte) => [`parte_${parte.id}`, body[`parteCodigo_${parte.id}`]]));
}

// Grava as partes personalizadas do equipamento (substitui as anteriores) e devolve a lista salva.
const sqlTexto = (valor) => (valor == null ? 'NULL' : `'${String(valor).replace(/'/g, "''")}'`);
const executarEmBloco = (sql) => new Promise((resolve, reject) => db.exec(sql, (erro) => (erro ? reject(erro) : resolve())));

// As gravações em bloco passam uma de cada vez: assim uma transação nunca começa dentro de outra,
// e uma que falha termina de desfazer tudo antes da próxima pessoa gravar.
let travaDeGravacao = Promise.resolve();
function emSequencia(tarefa) {
  const execucao = travaDeGravacao.then(tarefa, tarefa);
  travaDeGravacao = execucao.catch(() => {});
  return execucao;
}

// Apaga e regrava as partes de uma vez só (tudo ou nada). Assim, duas pessoas cadastrando ao mesmo
// tempo nunca deixam um equipamento sem partes, mesmo se um código repetido barrar a gravação.
async function salvarPartesDoEquipamento(equipamentoId, ativas, body, files, fotosExistentes = new Map()) {
  const salvas = [];
  const comandos = [`DELETE FROM equipamento_partes WHERE equipamento_id = ${Number(equipamentoId)};`];
  for (const parte of ativas) {
    const arquivo = files?.[`fotoParte_${parte.id}`]?.[0];
    const remover = body[`removerFotoParte_${parte.id}`] === '1';
    const fotoUrl = arquivo ? `/uploads/${arquivo.filename}` : (remover ? null : (fotosExistentes.get(parte.id) || null));
    const codigo = String(body[`parteCodigo_${parte.id}`] || '').trim();
    comandos.push(`INSERT OR ROLLBACK INTO equipamento_partes (equipamento_id, parte_id, codigo, foto_url) VALUES (${Number(equipamentoId)}, ${Number(parte.id)}, ${sqlTexto(codigo)}, ${sqlTexto(fotoUrl)});`);
    salvas.push({ parteId: parte.id, nome: parte.nome, codigo, fotoUrl });
  }
  // INSERT OR ROLLBACK: se um código repetido barrar a gravação, o SQLite já desfaz tudo sozinho.
  await emSequencia(async () => {
    try {
      await executarEmBloco(`BEGIN IMMEDIATE;\n${comandos.join('\n')}\nCOMMIT;`);
    } catch (erro) {
      await executarEmBloco('ROLLBACK;').catch(() => {}); // só para o caso de outro tipo de falha
      throw erro;
    }
  });
  return salvas;
}

// Substitui as partes personalizadas de um modelo. Sem a lista (undefined), não altera nada.
async function definirPartesDoModelo(modeloId, ids) {
  if (ids === undefined) return;
  const pedidos = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger))];
  const existentes = pedidos.length
    ? await consultar(`SELECT id FROM partes_personalizadas WHERE id IN (${pedidos.map(() => '?').join(',')})`, pedidos)
    : [];
  await executar('DELETE FROM modelo_partes WHERE modelo_id = ?', [modeloId]);
  for (const { id } of existentes) {
    await executar('INSERT INTO modelo_partes (modelo_id, parte_id) VALUES (?, ?)', [modeloId, id]);
  }
}

async function validarNomeDaParte(valor, idAtual) {
  const nome = normalizarNomeParte(valor);
  if (!nome) return { erro: [400, 'Informe o nome da parte.'] };
  if (nome.length > 60) return { erro: [400, 'O nome da parte pode ter no máximo 60 caracteres.'] };
  const existentes = await consultar('SELECT id, nome FROM partes_personalizadas');
  if (existentes.some((parte) => String(parte.id) !== String(idAtual) && semAcento(parte.nome) === semAcento(nome))) {
    return { erro: [409, 'Já existe uma parte com esse nome.'] };
  }
  return { nome };
}

router.get('/partes', async (_req, res) => {
  try {
    return res.json(await consultar(
      `SELECT p.id, p.nome,
              (SELECT COUNT(*) FROM modelo_partes mp WHERE mp.parte_id = p.id) AS modelos,
              (SELECT COUNT(*) FROM equipamento_partes ep WHERE ep.parte_id = p.id) AS equipamentos
       FROM partes_personalizadas p ORDER BY p.ordem, p.id`
    ));
  } catch {
    return enviarErro(res, 500, 'Não foi possível carregar as partes.');
  }
});

router.post('/partes', async (req, res) => {
  try {
    const validacao = await validarNomeDaParte(req.body.nome, null);
    if (validacao.erro) return enviarErro(res, ...validacao.erro);
    const resultado = await executar('INSERT INTO partes_personalizadas (nome) VALUES (?)', [validacao.nome]);
    registrarMovimentacao('🧩', 'PARTE CADASTRADA', `${validacao.nome} | id ${resultado.lastID}`);
    return res.status(201).json({ id: resultado.lastID, nome: validacao.nome });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Já existe uma parte com esse nome.');
    return enviarErro(res, 500, 'Não foi possível cadastrar a parte.');
  }
});

router.put('/partes/:id', async (req, res) => {
  try {
    const validacao = await validarNomeDaParte(req.body.nome, req.params.id);
    if (validacao.erro) return enviarErro(res, ...validacao.erro);
    const resultado = await executar('UPDATE partes_personalizadas SET nome = ? WHERE id = ?', [validacao.nome, req.params.id]);
    if (!resultado.changes) return enviarErro(res, 404, 'Parte não encontrada.');
    registrarMovimentacao('✏️', 'PARTE ATUALIZADA', `${validacao.nome} | id ${req.params.id}`);
    return res.json({ mensagem: 'Parte atualizada com sucesso.' });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Já existe uma parte com esse nome.');
    return enviarErro(res, 500, 'Não foi possível atualizar a parte.');
  }
});

// Excluir a parte a retira dos modelos e apaga código e foto dela nos equipamentos.
// Se houver equipamentos usando, só exclui com confirmação (?forcar=1).
router.delete('/partes/:id', async (req, res) => {
  try {
    const parte = await consultarUm('SELECT id, nome FROM partes_personalizadas WHERE id = ?', [req.params.id]);
    if (!parte) return enviarErro(res, 404, 'Parte não encontrada.');
    const usos = await consultar('SELECT foto_url AS fotoUrl FROM equipamento_partes WHERE parte_id = ?', [parte.id]);
    if (usos.length && req.query.forcar !== '1') {
      return enviarErro(res, 409, `A parte "${parte.nome}" está cadastrada em ${usos.length} equipamento(s). Confirme a exclusão para remover o código e a foto dela desses equipamentos.`);
    }
    await executar('DELETE FROM equipamento_partes WHERE parte_id = ?', [parte.id]);
    await executar('DELETE FROM modelo_partes WHERE parte_id = ?', [parte.id]);
    await executar('DELETE FROM partes_personalizadas WHERE id = ?', [parte.id]);
    for (const { fotoUrl } of usos) {
      const arquivo = arquivoDoEquipamento(fotoUrl);
      if (arquivo) fs.rmSync(arquivo, { force: true });
    }
    registrarMovimentacao('🗑️', 'PARTE EXCLUÍDA', `${parte.nome} | id ${parte.id}`);
    return res.status(204).send();
  } catch {
    return enviarErro(res, 500, 'Não foi possível excluir a parte.');
  }
});

router.get('/modelos', async (_req, res) => {
  try {
    const modelos = await consultar('SELECT id, nome FROM modelos_equipamentos ORDER BY nome');
    const vinculos = await consultar(
      `SELECT mp.modelo_id AS modeloId, p.id, p.nome FROM modelo_partes mp
       JOIN partes_personalizadas p ON p.id = mp.parte_id ORDER BY p.ordem, p.id`
    );
    for (const modelo of modelos) {
      modelo.partes = vinculos
        .filter((vinculo) => vinculo.modeloId === modelo.id)
        .map(({ id, nome }) => ({ id, nome }));
    }
    return res.json(modelos);
  } catch {
    return enviarErro(res, 500, 'Não foi possível carregar os modelos.');
  }
});

router.post('/modelos', async (req, res) => {
  const nome = String(req.body.nome || '').trim();
  if (!nome) return enviarErro(res, 400, 'Informe o nome do equipamento.');
  try {
    const resultado = await executar('INSERT INTO modelos_equipamentos (nome) VALUES (?)', [nome]);
    registrarMovimentacao('🧩', 'MODELO CADASTRADO', `${nome} | id ${resultado.lastID}`);
    try {
      await definirPartesDoModelo(resultado.lastID, req.body.partes);
    } catch {
      return enviarErro(res, 500, 'O modelo foi criado, mas não foi possível salvar as partes.');
    }
    return res.status(201).json({ id: resultado.lastID, nome });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Já existe um modelo com esse nome.');
    return enviarErro(res, 500, 'Não foi possível cadastrar o modelo.');
  }
});

router.put('/modelos/:id', async (req, res) => {
  const nome = String(req.body.nome || '').trim();
  if (!nome) return enviarErro(res, 400, 'Informe o nome do equipamento.');
  try {
    const resultado = await executar('UPDATE modelos_equipamentos SET nome = ? WHERE id = ?', [nome, req.params.id]);
    if (!resultado.changes) return enviarErro(res, 404, 'Modelo não encontrado.');
    registrarMovimentacao('✏️', 'MODELO ATUALIZADO', `${nome} | id ${req.params.id}`);
    try {
      await definirPartesDoModelo(req.params.id, req.body.partes);
    } catch {
      return enviarErro(res, 500, 'O modelo foi atualizado, mas não foi possível salvar as partes.');
    }
    return res.json({ mensagem: 'Modelo atualizado com sucesso.' });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Já existe um modelo com esse nome.');
    return enviarErro(res, 500, 'Não foi possível atualizar o modelo.');
  }
});

router.delete('/modelos/:id', (req, res) => {
  db.get(
    'SELECT COUNT(*) AS quantidade FROM equipamentos_cadastrados WHERE modelo_id = ?',
    [req.params.id],
    (countError, resultado) => {
      if (countError) {
        return enviarErro(res, 500, 'Não foi possível verificar o modelo.');
      }
      if (resultado.quantidade > 0) {
        return enviarErro(
          res,
          409,
          'Não é possível excluir um modelo que possui equipamentos cadastrados.'
        );
      }

      db.run(
        'DELETE FROM modelos_equipamentos WHERE id = ?',
        [req.params.id],
        function (error) {
          if (error) {
            return enviarErro(res, 500, 'Não foi possível excluir o modelo.');
          }
          if (!this.changes) {
            return enviarErro(res, 404, 'Modelo não encontrado.');
          }
          db.run('DELETE FROM modelo_partes WHERE modelo_id = ?', [req.params.id]);

          registrarMovimentacao('🗑️', 'MODELO EXCLUÍDO', `id ${req.params.id}`);
          return res.status(204).send();
        }
      );
    }
  );
});

router.post('/', upload.any(), agruparArquivos, carregarPartesDoModelo, validarArquivosRecebidos, async (req, res) => {
  const { modeloId, clienteId, conjuntoId, observacoes } = req.body;
  const token = String(req.body.tokenCadastro || '').slice(0, 80);
  const repetido = cadastroRepetido(token);
  if (repetido) {
    removerUploads(req.files);
    return res.status(200).json({ id: repetido.id, repetido: true, avisos: repetido.avisos });
  }
  const nome = String(req.body.nome || '').trim().slice(0, 80);
  const falhar = (status, mensagemErro) => {
    removerUploads(req.files);
    return enviarErro(res, status, mensagemErro);
  };
  if (!modeloId || !clienteId || !conjuntoId) return falhar(400, 'Selecione o cliente, o conjunto e o modelo do equipamento.');

  try {
    const modelo = await consultarUm('SELECT id FROM modelos_equipamentos WHERE id = ?', [modeloId]);
    if (!modelo) return falhar(404, 'Modelo de equipamento não encontrado.');
    const partes = aplicarPartesIncluidas(req.body, req.files, req.partesModelo);
    if (partes.erro) return falhar(400, partes.erro);
    const conjunto = await consultarUm('SELECT id FROM conjuntos_equipamentos WHERE id = ? AND cliente_id = ?', [conjuntoId, clienteId]);
    if (!conjunto) return falhar(400, 'Conjunto não encontrado para o cliente selecionado.');
    const erroCodigo = await validarCodigosDasPartes(req.body, partes.ativas, null);
    if (erroCodigo) return falhar(...erroCodigo);

    const video = req.files?.video?.[0];
    let videoUrl = video ? `/uploads/${video.filename}` : null;
    // Vídeo grande recebido em blocos: usado uma única vez. Se ainda está subindo, o cadastro é
    // salvo na hora e o vídeo se anexa sozinho quando terminar.
    const uploadId = !video && req.body.videoUploadId ? String(req.body.videoUploadId) : null;
    let videoPendente = false;
    if (uploadId) {
      try {
        const reserva = await recebimentos.reservar(uploadId);
        videoUrl = reserva.pronto ? reserva.url : null;
        videoPendente = !reserva.pronto;
      } catch (erroVideo) {
        return falhar(erroVideo.status || 400, erroVideo.message);
      }
    }
    let resultado;
    try {
      resultado = await executar(
        `INSERT INTO equipamentos_cadastrados (modelo_id, cliente_id, conjunto_id, nome, observacoes, video_url)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [modeloId, clienteId, conjuntoId, nome || null, observacoes || null, videoUrl]
      );
    } catch (erroInsert) {
      if (uploadId) await recebimentos.desfazerConsumo(uploadId); // o vídeo continua disponível para tentar de novo
      throw erroInsert;
    }
    try {
      await salvarPartesDoEquipamento(resultado.lastID, partes.ativas, req.body, req.files);
    } catch (erroPartes) {
      if (uploadId) await recebimentos.desfazerConsumo(uploadId);
      await executar('DELETE FROM equipamentos_cadastrados WHERE id = ?', [resultado.lastID]).catch(() => {});
      await executar('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [resultado.lastID]).catch(() => {});
      if (erroPartes?.code === 'SQLITE_CONSTRAINT') return falhar(409, 'Um dos códigos acabou de ser cadastrado por outra pessoa. Troque o código e salve de novo.');
      return falhar(500, 'Não foi possível cadastrar as partes do equipamento.');
    }
    if (uploadId && videoPendente) await recebimentos.vincular(uploadId, resultado.lastID);
    registrarMovimentacao('🛠️', 'EQUIPAMENTO CADASTRADO', `id ${resultado.lastID}`);
    if (token) cadastrosRecentes.set(token, { id: resultado.lastID, avisos: req.avisosArquivos, em: Date.now() });
    return res.status(201).json({ id: resultado.lastID, avisos: req.avisosArquivos, videoPendente });
  } catch {
    return falhar(500, 'Não foi possível cadastrar o equipamento.');
  }
});

router.get('/', async (_req, res) => {
  try {
    const equipamentos = await consultar(`SELECT ${CAMPOS_EQUIPAMENTO} ${JUNCOES_EQUIPAMENTO} ORDER BY e.id DESC`);
    await anexarPartes(equipamentos);
    const pendentes = await consultar("SELECT equipamento_id AS id FROM envio_recebimentos WHERE equipamento_id IS NOT NULL AND status IN ('recebendo', 'reconstruindo', 'verificando')");
    const comVideoSubindo = new Set(pendentes.map((linha) => linha.id));
    equipamentos.forEach((equipamento) => {
      equipamento.ausentes = listarAusentes(equipamento);
      equipamento.videoSubindo = comVideoSubindo.has(equipamento.id);
    });
    return res.json(equipamentos);
  } catch {
    return enviarErro(res, 500, 'Não foi possível carregar os equipamentos.');
  }
});

router.get('/:id', (req, res) => {
  buscarEquipamento(req.params.id, (error, equipamento) => {
    if (error) return enviarErro(res, 500, 'Não foi possível carregar o equipamento.');
    if (!equipamento) return enviarErro(res, 404, 'Equipamento não encontrado.');
    return res.json(equipamento);
  });
});

router.put('/:id', upload.any(), agruparArquivos, carregarPartesDoModelo, validarArquivosRecebidos, async (req, res) => {
  const { modeloId, clienteId, conjuntoId, observacoes } = req.body;
  const nome = String(req.body.nome || '').trim().slice(0, 80);
  const falhar = (status, mensagemErro) => {
    removerUploads(req.files);
    return enviarErro(res, status, mensagemErro);
  };
  if (!modeloId || !clienteId || !conjuntoId) return falhar(400, 'Selecione o cliente, o conjunto e o modelo do equipamento.');

  let equipamento;
  let modelo;
  let cliente;
  let partes;
  let partesNovas;
  let videoUrl;
  let uploadId = null;
  let videoPendente = false;
  try {
    equipamento = await buscarEquipamentoComPromessa(req.params.id);
    if (!equipamento) return falhar(404, 'Equipamento não encontrado.');
    modelo = await consultarUm('SELECT id, nome FROM modelos_equipamentos WHERE id = ?', [modeloId]);
    if (!modelo) return falhar(404, 'Modelo de equipamento não encontrado.');
    partes = aplicarPartesIncluidas(req.body, req.files, req.partesModelo);
    if (partes.erro) return falhar(400, partes.erro);
    cliente = await consultarUm(
      `SELECT g.id, g.nome AS conjuntoNome, g.codigo AS conjuntoCodigo,
              c.nome AS clienteNome, c.codigo AS clienteCodigo, c.local AS clienteLocal
       FROM conjuntos_equipamentos g JOIN clientes c ON c.id = g.cliente_id
       WHERE g.id = ? AND g.cliente_id = ?`,
      [conjuntoId, clienteId]
    );
    if (!cliente) return falhar(400, 'Conjunto não encontrado para o cliente selecionado.');
    const erroCodigo = await validarCodigosDasPartes(req.body, partes.ativas, req.params.id);
    if (erroCodigo) return falhar(...erroCodigo);

    const video = req.files?.video?.[0];
    videoUrl = video ? `/uploads/${video.filename}` : (req.body.removerVideo === '1' ? null : equipamento.videoUrl);
    if (!video && req.body.videoUploadId) {
      uploadId = String(req.body.videoUploadId);
      try {
        const reserva = await recebimentos.reservar(uploadId);
        if (reserva.pronto) videoUrl = reserva.url;
        else videoPendente = true; // mantém o vídeo atual até o novo terminar de subir
      } catch (erroVideo) {
        uploadId = null;
        return falhar(erroVideo.status || 400, erroVideo.message);
      }
    }
    // Duas pessoas editando o mesmo equipamento: quem salvar depois é avisado (nada se perde em silêncio).
    const versaoInformada = Number.parseInt(req.body.versao, 10);
    if (Number.isInteger(versaoInformada)) {
      const porta = await executar('UPDATE equipamentos_cadastrados SET versao = versao + 1 WHERE id = ? AND versao = ?', [req.params.id, versaoInformada]);
      if (!porta.changes) {
        if (uploadId) await recebimentos.desfazerConsumo(uploadId);
        uploadId = null;
        return falhar(409, 'Este equipamento foi alterado por outra pessoa enquanto você editava. Atualize a página para ver a versão mais recente e refaça a alteração.');
      }
    } else {
      await executar('UPDATE equipamentos_cadastrados SET versao = versao + 1 WHERE id = ?', [req.params.id]);
    }
    await executar(
      `UPDATE equipamentos_cadastrados
       SET modelo_id = ?, cliente_id = ?, conjunto_id = ?, nome = ?, observacoes = ?, video_url = ?,
           telegram_status = CASE WHEN telegram_status = 'enviado' THEN 'alterado' ELSE telegram_status END
       WHERE id = ?`,
      [modeloId, clienteId, conjuntoId, nome || null, observacoes || null, videoUrl || null, req.params.id]
    );
    partesNovas = await salvarPartesDoEquipamento(
      req.params.id, partes.ativas, req.body, req.files,
      new Map((equipamento.partes || []).map((parte) => [parte.parteId, parte.fotoUrl]))
    );
  } catch (erroAtualizar) {
    if (uploadId) await recebimentos.desfazerConsumo(uploadId).catch(() => {});
    if (erroAtualizar?.code === 'SQLITE_CONSTRAINT') return falhar(409, 'Um dos códigos acabou de ser cadastrado por outra pessoa. Troque o código e salve de novo.');
    return falhar(500, 'Não foi possível atualizar o equipamento.');
  }
  if (uploadId && videoPendente) await recebimentos.vincular(uploadId, Number(req.params.id));

  // Remove do disco as mídias que deixaram de ser usadas.
  const urlsAtuais = new Set([videoUrl, ...partesNovas.map((parte) => parte.fotoUrl)].filter(Boolean));
  for (const url of [equipamento.videoUrl, ...(equipamento.partes || []).map((parte) => parte.fotoUrl)]) {
    if (url && !urlsAtuais.has(url)) {
      const antigo = arquivoDoEquipamento(url);
      if (antigo) fs.rmSync(antigo, { force: true });
    }
  }

  // O Telegram só é atualizado quando o botão "Telegram" é apertado.
  registrarMovimentacao('✏️', 'EQUIPAMENTO ATUALIZADO', `id ${req.params.id}`);
  return res.json({ mensagem: 'Equipamento atualizado. Use o botão Telegram para enviar as alterações.', avisos: req.avisosArquivos, videoPendente });
});

router.delete('/:id', (req, res) => {
  orquestrador.removerEquipamento(req.params.id).catch(() => {});
  buscarEquipamento(req.params.id, async (error, equipamento) => {
    if (error) return enviarErro(res, 500, 'Não foi possível carregar o equipamento.');
    if (!equipamento) return enviarErro(res, 404, 'Equipamento não encontrado.');
    try {
      // O Telegram bloqueia a exclusão de mensagens antigas em alguns casos. Isso não deve
      // impedir a remoção do registro e dos arquivos locais.
      const telegramResultado = await telegram.apagarMensagens(idsTelegram(equipamento), { ignorarErros: true });
      db.run('DELETE FROM equipamentos_cadastrados WHERE id = ?', [req.params.id], function (deleteError) {
        if (deleteError) return enviarErro(res, 500, 'Não foi possível excluir o equipamento.');
        db.run('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [req.params.id]);
        for (const url of [equipamento.videoUrl, ...(equipamento.partes || []).map((parte) => parte.fotoUrl)]) {
          const arquivo = arquivoDoEquipamento(url);
          if (arquivo) fs.rmSync(arquivo, { force: true });
        }
        registrarMovimentacao('🗑️', 'EQUIPAMENTO EXCLUÍDO', `id ${req.params.id}`);
        const telegramAviso = telegramResultado.falhas > 0;
        return res.json({
          telegramAviso,
          mensagem: telegramAviso
            ? 'Registro excluído do LacreTrack. Uma ou mais mensagens não puderam ser apagadas no Telegram e podem continuar visíveis lá.'
            : 'Registro excluído com sucesso.'
        });
      });
    } catch (syncError) {
      return enviarErro(res, 502, `Não foi possível remover o equipamento do Telegram: ${syncError.message}`);
    }
  });
});

// Estado do envio de cada equipamento (selos da tela de gerenciamento e contador do menu).
router.get('/telegram/status', async (_req, res) => {
  try {
    const envios = await consultar(
      `SELECT id, telegram_status AS status, telegram_erro AS erro, telegram_enviado_em AS enviadoEm
       FROM equipamentos_cadastrados WHERE telegram_status IS NOT NULL`
    );
    return res.json({ pendentes: await orquestrador.pendentes(), envios });
  } catch {
    return enviarErro(res, 500, 'Não foi possível consultar a fila do Telegram.');
  }
});

// "Telegram" (um ou vários equipamentos): só coloca na fila persistente e libera a tela. O
// acompanhamento, as pausas e as retomadas ficam na Central de Envios.
// Texto claro para quem apertou "Telegram": o que entrou na fila e o que ficou de fora (e por quê).
function resumoDoEnfileiramento(resultado) {
  const partes = [];
  if (resultado.enfileirados.length) partes.push(`${resultado.enfileirados.length} equipamento(s) na fila de envio. Pode continuar usando o sistema.`);
  if (resultado.jaNaFila.length) partes.push(`${resultado.jaNaFila.length} já estava(m) na fila ou sendo enviado(s).`);
  if (resultado.ausentes.length) partes.push(`Não entrou na fila por falta de arquivo: ${resultado.ausentes.map((item) => `${item.titulo} (${item.arquivos.join(', ')})`).join('; ')}. Abra Editar e envie o arquivo de novo.`);
  if (resultado.subindo.length) partes.push(`O vídeo ainda está subindo, aguarde terminar: ${resultado.subindo.map((item) => `${item.titulo} (${item.progresso}%)`).join('; ')}.`);
  return partes.join(' ') || 'Nada novo para enviar.';
}

// "Telegram" (um ou vários equipamentos): só coloca na fila persistente e libera a tela. O
// acompanhamento, as pausas e as retomadas ficam na Central de Envios.
router.post('/acoes/telegram', async (req, res) => {
  const ids = Array.isArray(req.body.ids)
    ? [...new Set(req.body.ids.map((id) => Number(id)).filter(Number.isInteger))]
    : [];
  if (!ids.length) return enviarErro(res, 400, 'Selecione pelo menos um equipamento.');
  if (!telegram.configurado()) return enviarErro(res, 502, 'Configure TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID no arquivo .env.');
  try {
    const resultado = await orquestrador.enfileirar(ids);
    const mensagem = resumoDoEnfileiramento(resultado);
    if (!resultado.enfileirados.length && (resultado.ausentes.length || resultado.subindo.length)) return enviarErro(res, 409, mensagem);
    return res.status(202).json({ mensagem, ...resultado });
  } catch {
    return enviarErro(res, 500, 'Não foi possível colocar os equipamentos na fila do Telegram.');
  }
});

router.post('/:id/telegram', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return enviarErro(res, 400, 'Equipamento inválido.');
  if (!telegram.configurado()) return enviarErro(res, 502, 'Configure TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID no arquivo .env.');
  try {
    const existe = await consultarUm('SELECT id FROM equipamentos_cadastrados WHERE id = ?', [id]);
    if (!existe) return enviarErro(res, 404, 'Equipamento não encontrado.');
    const resultado = await orquestrador.enfileirar([id]);
    const mensagem = resumoDoEnfileiramento(resultado);
    if (!resultado.enfileirados.length && (resultado.ausentes.length || resultado.subindo.length)) return enviarErro(res, 409, mensagem);
    return res.status(202).json({ mensagem, ...resultado });
  } catch {
    return enviarErro(res, 500, 'Não foi possível colocar o equipamento na fila do Telegram.');
  }
});

module.exports = router;
