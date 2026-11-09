const express = require('express');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const { spawn } = require('node:child_process');
const multer = require('multer');
const db = require('../database/db');

// Este módulo concentra cadastros, uploads, sincronização e envio ao Telegram.
const router = express.Router();
const uploadDirectory = path.join(__dirname, '..', 'data', 'uploads');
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

const CAMPOS_ARQUIVO_FIXOS = new Set(['fotoCaixa', 'fotoMecanica', 'fotoPainel', 'fotoCaixaSensor', 'fotoSensor', 'video']);

function campoArquivoValido(nome) {
  return CAMPOS_ARQUIVO_FIXOS.has(nome) || /^fotoParte_\d+$/.test(nome);
}

// Como as partes personalizadas geram campos de foto dinâmicos, o multer recebe
// qualquer campo válido (upload.any()). Aqui os arquivos voltam ao formato
// { campo: [arquivo] } usado pelo restante do código; só o primeiro de cada campo vale.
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

function obterDuracaoFfmpeg(saida) {
  const correspondencia = saida.match(/Duration:\s*(\d{2}):(\d{2}):([\d.]+)/);
  if (!correspondencia) return 0;
  return Number(correspondencia[1]) * 3600
    + Number(correspondencia[2]) * 60
    + Number(correspondencia[3]);
}

function formatarTempo(segundos) {
  const total = Math.max(0, Math.round(segundos));
  const minutos = Math.floor(total / 60);
  const restante = total % 60;
  return `${String(minutos).padStart(2, '0')}:${String(restante).padStart(2, '0')}`;
}

function executarFfmpegComProgresso(ffmpegPath, argumentos, duracaoSegundos, inicio) {
  return new Promise((resolve, reject) => {
    const processo = spawn(ffmpegPath, argumentos, { windowsHide: true });
    let saida = '';
    let ultimoPercentual = -1;
    processo.stdout.on('data', (dados) => {
      saida += dados.toString();
      const tempo = Number(saida.match(/out_time_ms=(\d+)/)?.[1] || 0) / 1000000;
      if (!duracaoSegundos || tempo <= 0) return;
      const percentual = Math.min(100, Math.floor((tempo / duracaoSegundos) * 100));
      if (percentual === ultimoPercentual) return;
      ultimoPercentual = percentual;
      const decorrido = (Date.now() - inicio) / 1000;
      const estimado = percentual ? (decorrido * (100 - percentual)) / percentual : 0;
      process.stdout.write(`\r[Telegram] Progresso: ${percentual}% | restante estimado: ${formatarTempo(estimado)}   `);
    });
    processo.stderr.on('data', (dados) => { saida += dados.toString(); });
    processo.on('error', reject);
    processo.on('close', (codigo) => {
      process.stdout.write('\n');
      if (codigo) return reject(new Error(`FFmpeg encerrou com código ${codigo}: ${saida.slice(-1000)}`));
      return resolve();
    });
  });
}

function arquivoDoEquipamento(url) {
  if (!url || !url.startsWith('/uploads/')) return null;
  const nome = path.basename(url);
  const arquivo = path.join(uploadDirectory, nome);
  return fs.existsSync(arquivo) ? arquivo : null;
}

async function telegramRequest(method, body) {
  // Centraliza chamadas à Bot API e transforma respostas de erro em mensagens úteis.
  const resposta = await fetch(
    `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`,
    { method: 'POST', body }
  );
  const dados = await resposta.json();
  if (!resposta.ok || !dados.ok) {
    if (dados.description === 'Bad Request: chat not found') {
      throw new Error('Chat do Telegram não encontrado. Envie uma mensagem para o bot e confirme o TELEGRAM_CHAT_ID.');
    }
    if (dados.description === 'Forbidden: bot was blocked by the user') {
      throw new Error('O bot foi bloqueado no Telegram. Desbloqueie o bot e envie uma mensagem para ele.');
    }
    throw new Error(dados.description || 'O Telegram recusou o envio.');
  }
  return dados.result;
}

async function comprimirVideoParaTelegram(arquivo) {
  // Gera uma cópia temporária menor; o vídeo original nunca é sobrescrito.
  if (!compressVideosForTelegram || !arquivo || fs.statSync(arquivo).size <= telegramMaxFileBytes) {
    return null;
  }

  const ffmpegPath = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const temporario = path.join(os.tmpdir(), `lacretrack-telegram-${crypto.randomUUID()}.mp4`);
  try {
    let duracaoSegundos = 0;
    try {
      const { stdout } = await execFileAsync(ffmpegPath, ['-i', arquivo], {
        windowsHide: true,
        maxBuffer: 1024 * 1024 * 4
      });
      duracaoSegundos = obterDuracaoFfmpeg(stdout);
    } catch (error) {
      duracaoSegundos = obterDuracaoFfmpeg(`${error.stdout || ''}\n${error.stderr || ''}`);
    }

    for (const crf of ['28', '32', '36']) {
      const inicio = Date.now();
      console.log(`[Telegram] Comprimindo vídeo (qualidade ${crf})...`);
      await executarFfmpegComProgresso(ffmpegPath, [
        '-y', '-i', arquivo,
        '-vf', 'scale=1280:-2:force_original_aspect_ratio=decrease',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', crf,
        '-c:a', 'aac', '-b:a', '96k',
        '-movflags', '+faststart',
        '-progress', 'pipe:1',
        '-nostats',
        temporario
      ], duracaoSegundos, inicio);
      const tamanhoMb = fs.statSync(temporario).size / 1024 / 1024;
      console.log(`[Telegram] Compressão concluída: ${tamanhoMb.toFixed(2)} MB.`);
      if (tamanhoMb <= telegramMaxFileBytes / 1024 / 1024) return temporario;
    }
    throw new Error(`Não foi possível comprimir o vídeo para menos de ${telegramMaxFileMegabytes} MB.`);
  } catch (error) {
    fs.rmSync(temporario, { force: true });
    if (error.code === 'ENOENT') {
      throw new Error('FFmpeg não está instalado. Instale o FFmpeg para enviar vídeos grandes automaticamente.');
    }
    throw error;
  }
}

function destinosTelegram() {
  // O primeiro destino é o chat principal; o segundo é opcional e representa o grupo.
  const destinos = [process.env.TELEGRAM_CHAT_ID, process.env.TELEGRAM_GROUP_CHAT_ID]
    .map((chatId) => String(chatId || '').trim())
    .filter(Boolean);
  return [...new Set(destinos)];
}

// Divide em grupos de até `tamanho` itens, sem deixar um grupo com apenas 1 (o álbum exige 2 ou mais).
function dividirEmGrupos(itens, tamanho) {
  const grupos = [];
  for (let i = 0; i < itens.length; i += tamanho) grupos.push(itens.slice(i, i + tamanho));
  const ultimo = grupos[grupos.length - 1];
  if (grupos.length > 1 && ultimo.length === 1) ultimo.unshift(grupos[grupos.length - 2].pop());
  return grupos;
}

async function enviarParaChatTelegram(equipamento, chatId, videoTelegram) {
  // Monta legenda e mídias de um equipamento para um destino específico.
  const linhas = [
    equipamento.clienteCodigo ? `Cliente: ${equipamento.clienteNome} (${equipamento.clienteCodigo})` : null,
    equipamento.clienteLocal ? `Local: ${equipamento.clienteLocal}` : null,
    equipamento.conjuntoCodigo ? `ETEN: ${equipamento.conjuntoCodigo}${equipamento.conjuntoNome ? ` (${equipamento.conjuntoNome})` : ''}` : null,
    `Equipamento: ${equipamento.modelo}`,
    equipamento.caixaComando ? `Caixa de comando: ${equipamento.caixaComando}` : null,
    equipamento.parteMecanica ? `Parte mecânica: ${equipamento.parteMecanica}` : null
    ,equipamento.painelEletrico ? `Painel elétrico: ${equipamento.painelEletrico}` : null
    ,equipamento.caixaSensor ? `Caixa do MCC: ${equipamento.caixaSensor}` : null
    ,equipamento.sensor ? `Sensor: ${equipamento.sensor}` : null
    ,...(equipamento.partes || []).map((parte) => `${parte.nome}: ${parte.codigo}`)
  ].filter(Boolean);
  const legenda = linhas.join('\n');
  const fotoCaixa = arquivoDoEquipamento(equipamento.fotoCaixaUrl);
  const fotoMecanica = arquivoDoEquipamento(equipamento.fotoMecanicaUrl);
  const video = videoTelegram || arquivoDoEquipamento(equipamento.videoUrl);
  const arquivos = [
    fotoCaixa ? { arquivo: fotoCaixa, tipo: 'photo', legenda: 'Foto: caixa de comando' } : null,
    fotoMecanica ? { arquivo: fotoMecanica, tipo: 'photo', legenda: 'Foto: parte mecânica' } : null,
    arquivoDoEquipamento(equipamento.fotoPainelUrl) ? { arquivo: arquivoDoEquipamento(equipamento.fotoPainelUrl), tipo: 'photo', legenda: 'Foto: painel elétrico' } : null,
    arquivoDoEquipamento(equipamento.fotoCaixaSensorUrl) ? { arquivo: arquivoDoEquipamento(equipamento.fotoCaixaSensorUrl), tipo: 'photo', legenda: 'Foto: caixa do MCC' } : null,
    arquivoDoEquipamento(equipamento.fotoSensorUrl) ? { arquivo: arquivoDoEquipamento(equipamento.fotoSensorUrl), tipo: 'photo', legenda: 'Foto: sensor' } : null,
    ...(equipamento.partes || []).map((parte) => {
      const arquivoParte = arquivoDoEquipamento(parte.fotoUrl);
      return arquivoParte ? { arquivo: arquivoParte, tipo: 'photo', legenda: `Foto: ${parte.nome.toLowerCase()}` } : null;
    }),
    video ? { arquivo: video, tipo: 'video', legenda: 'Vídeo do teste do equipamento' } : null
  ].filter(Boolean);
  const arquivosEnviaveis = arquivos.filter((item) => fs.statSync(item.arquivo).size <= telegramMaxFileBytes);
  const arquivosExcedentes = arquivos.filter((item) => !arquivosEnviaveis.includes(item));
  const legendaFinal = arquivosExcedentes.length
    ? `${legenda}\n\nMídia não enviada ao Telegram por exceder ${telegramMaxFileMegabytes} MB: ${arquivosExcedentes.map((item) => item.legenda.toLowerCase()).join(', ')}.`
    : legenda;

  if (arquivosEnviaveis.length > 1) {
    console.log(`[Telegram] Enviando mídias para ${chatId}. O Telegram não fornece ETA do upload.`);
    // O Telegram aceita no máximo 10 mídias por álbum; acima disso o envio é dividido em grupos.
    const idsEnviados = [];
    for (const [indiceGrupo, grupo] of dividirEmGrupos(arquivosEnviaveis, 10).entries()) {
      const form = new FormData();
      form.append('chat_id', chatId);
      const media = grupo.map((item, index) => {
        const anexo = `arquivo${index}`;
        const entrada = {
          type: item.tipo,
          media: `attach://${anexo}`
        };
        if (indiceGrupo === 0 && index === 0) entrada.caption = legendaFinal;
        return entrada;
      });
      form.append('media', JSON.stringify(media));
      grupo.forEach((item, index) => {
        const mime = item.tipo === 'photo' ? 'image/*' : 'video/*';
        form.append(`arquivo${index}`, new Blob([fs.readFileSync(item.arquivo)], { type: mime }), path.basename(item.arquivo));
      });
      const mensagens = await telegramRequest('sendMediaGroup', form);
      idsEnviados.push(...mensagens.map((mensagem) => mensagem.message_id));
    }
    return idsEnviados;
  } else if (arquivosEnviaveis.length === 1) {
    console.log(`[Telegram] Enviando mídia para ${chatId}. O Telegram não fornece ETA do upload.`);
    const item = arquivosEnviaveis[0];
    const form = new FormData();
    const anexo = item.tipo === 'photo' ? 'photo' : 'video';
    form.append('chat_id', chatId);
    form.append('caption', `${legendaFinal}\n${item.legenda}`);
    form.append(anexo, new Blob([fs.readFileSync(item.arquivo)], {
      type: item.tipo === 'photo' ? 'image/*' : 'video/*'
    }), path.basename(item.arquivo));
    const mensagem = await telegramRequest(item.tipo === 'photo' ? 'sendPhoto' : 'sendVideo', form);
    return [mensagem.message_id];
  }
  const form = new URLSearchParams({ chat_id: chatId, text: legendaFinal });
  console.log(`[Telegram] Enviando informações para ${chatId}.`);
  const mensagem = await telegramRequest('sendMessage', form);
  return [mensagem.message_id];
}

async function enviarParaTelegram(equipamento) {
  // Repete o mesmo envio para cada chat configurado e guarda os IDs por destino.
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatIds = destinosTelegram();
  if (!token || !process.env.TELEGRAM_CHAT_ID) {
    throw new Error('Configure TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID no arquivo .env.');
  }
  // Partes personalizadas: usa as já carregadas ou busca no banco.
  equipamento = { ...equipamento, partes: equipamento.partes || await carregarPartesDoEquipamento(equipamento.id) };
  const videoOriginal = arquivoDoEquipamento(equipamento.videoUrl);
  const videoTelegram = await comprimirVideoParaTelegram(videoOriginal);
  const mensagens = [];
  try {
    for (const chatId of chatIds) {
      const ids = await enviarParaChatTelegram(equipamento, chatId, videoTelegram);
      mensagens.push(...ids.map((messageId) => ({ chatId, messageId })));
    }
    return mensagens;
  } finally {
    if (videoTelegram) fs.rmSync(videoTelegram, { force: true });
  }
}

async function apagarMensagensTelegram(ids) {
  // Remove mensagens antigas antes de sincronizar uma edição ou excluir equipamento.
  if (!ids?.length || !process.env.TELEGRAM_BOT_TOKEN) return;
  for (const item of ids) {
    const chatId = typeof item === 'object' ? item.chatId : process.env.TELEGRAM_CHAT_ID;
    const messageId = typeof item === 'object' ? item.messageId : item;
    if (!chatId || !messageId) continue;
    const body = new URLSearchParams({
      chat_id: String(chatId),
      message_id: String(messageId)
    });
    try {
      await telegramRequest('deleteMessage', body);
    } catch (error) {
      if (!error.message.includes('message to delete not found')) throw error;
    }
  }
}

function idsTelegram(equipamento) {
  try {
    const ids = equipamento.telegramMessageIds ? JSON.parse(equipamento.telegramMessageIds) : [];
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

function verificarCodigosDisponiveis(codigos, equipamentoId, callback) {
  // Impede códigos repetidos dentro do equipamento e em outros equipamentos.
  const valores = Object.entries(codigos)
    .map(([tipo, valor]) => ({ tipo, valor: String(valor || '').trim() }))
    .filter((item) => item.valor);
  const repetidos = valores.filter((item, index) =>
    valores.some((outro, outroIndex) => outroIndex < index && outro.valor === item.valor)
  );
  if (repetidos.length) {
    return callback(null, `Código duplicado: ${repetidos[0].valor}. Cada parte precisa ter um código diferente.`);
  }

  const colunas = ['caixa_comando', 'parte_mecanica', 'painel_eletrico', 'caixa_sensor', 'sensor'];
  const condicoes = valores.map(() => `(${colunas.map((coluna) => `${coluna} = ?`).join(' OR ')})`);
  const parametros = valores.flatMap((item) => colunas.map(() => item.valor));
  const filtroId = equipamentoId ? 'AND id != ?' : '';
  if (equipamentoId) parametros.push(equipamentoId);
  if (!condicoes.length) return callback(null, null);

  db.get(
    `SELECT id FROM equipamentos_cadastrados
     WHERE (${condicoes.join(' OR ')}) ${filtroId}
     LIMIT 1`,
    parametros,
    (error, equipamento) => {
      if (error) return callback(error);
      const mensagemDuplicado = 'Código já cadastrado: use um código diferente do registrado em outro equipamento.';
      if (equipamento) return callback(null, mensagemDuplicado);

      const parametrosPartes = valores.map((item) => item.valor);
      if (equipamentoId) parametrosPartes.push(equipamentoId);
      return db.get(
        `SELECT equipamento_id FROM equipamento_partes
         WHERE codigo IN (${valores.map(() => '?').join(',')}) ${equipamentoId ? 'AND equipamento_id != ?' : ''}
         LIMIT 1`,
        parametrosPartes,
        (partesError, parte) => {
          if (partesError) return callback(partesError);
          return callback(null, parte ? mensagemDuplicado : null);
        }
      );
    }
  );
}

function buscarEquipamento(id, callback) {
  db.get(
    `SELECT e.id, e.modelo_id AS modeloId, e.cliente_id AS clienteId,
            e.conjunto_id AS conjuntoId, e.caixa_comando AS caixaComando,
            e.parte_mecanica AS parteMecanica, e.observacoes,
            e.painel_eletrico AS painelEletrico, e.caixa_sensor AS caixaSensor,
            e.sensor, e.foto_painel_url AS fotoPainelUrl,
            e.foto_caixa_sensor_url AS fotoCaixaSensorUrl,
            e.foto_sensor_url AS fotoSensorUrl,
            e.foto_caixa_url AS fotoCaixaUrl, e.foto_mecanica_url AS fotoMecanicaUrl,
            e.foto_url AS fotoUrl, e.video_url AS videoUrl,
            e.telegram_message_ids AS telegramMessageIds, m.nome AS modelo,
            c.nome AS clienteNome, c.codigo AS clienteCodigo, c.local AS clienteLocal,
            g.nome AS conjuntoNome, g.codigo AS conjuntoCodigo,
            m.tem_caixa_comando AS temCaixaComando,
            m.tem_parte_mecanica AS temParteMecanica
     FROM equipamentos_cadastrados e
     JOIN modelos_equipamentos m ON m.id = e.modelo_id
     LEFT JOIN clientes c ON c.id = e.cliente_id
     LEFT JOIN conjuntos_equipamentos g ON g.id = e.conjunto_id
     WHERE e.id = ?`,
    [id],
    (error, equipamento) => {
      if (error || !equipamento) return callback(error, equipamento);
      return carregarPartesDoEquipamento(equipamento.id)
        .then((partes) => callback(null, { ...equipamento, partes }))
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
            return enviarErro(res, 409, 'Já existe um conjunto com esse código.');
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
      if (error && error.code === 'SQLITE_CONSTRAINT') return enviarErro(res, 409, 'Já existe um conjunto com esse código.');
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
  const equipamento = await buscarEquipamentoComPromessa(id);
  if (!equipamento) return;
  await apagarMensagensTelegram(idsTelegram(equipamento));
  await executar('DELETE FROM equipamentos_cadastrados WHERE id = ?', [id]);
  await executar('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [id]);
  for (const url of [
    equipamento.fotoCaixaUrl, equipamento.fotoMecanicaUrl,
    equipamento.fotoPainelUrl, equipamento.fotoCaixaSensorUrl,
    equipamento.fotoSensorUrl, equipamento.videoUrl,
    ...(equipamento.partes || []).map((parte) => parte.fotoUrl)
  ]) {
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

router.delete('/clientes/:id', (req, res) => {
  db.get('SELECT COUNT(*) AS quantidade FROM equipamentos_cadastrados WHERE cliente_id = ?', [req.params.id], (error, row) => {
    if (error) return enviarErro(res, 500, 'Não foi possível verificar o cliente.');
    if (row.quantidade) return enviarErro(res, 409, 'Não é possível excluir um cliente com equipamentos cadastrados.');
    db.run('DELETE FROM clientes WHERE id = ?', [req.params.id], function (deleteError) {
      if (deleteError) return enviarErro(res, 500, 'Não foi possível excluir o cliente.');
      if (!this.changes) return enviarErro(res, 404, 'Cliente não encontrado.');
      registrarMovimentacao('🗑️', 'CLIENTE EXCLUÍDO', `id ${req.params.id}`);
      return res.status(204).send();
    });
  });
});

function enviarErro(res, status, mensagem) {
  return res.status(status).json({ erro: mensagem });
}

// O modelo define as partes possíveis; cada equipamento pode incluir só algumas
// (por exemplo, vender apenas o sensor ou apenas a caixa). O formulário envia
// `partesIncluidas` (lista JSON). As partes do modelo que ficarem fora da lista
// são desligadas para este equipamento: o código fica vazio e a foto é descartada.
// Sem o campo, todas as partes do modelo valem (comportamento anterior).
const PARTES_EQUIPAMENTO = [
  { chave: 'caixaComando', coluna: 'tem_caixa_comando', foto: 'fotoCaixa' },
  { chave: 'parteMecanica', coluna: 'tem_parte_mecanica', foto: 'fotoMecanica' },
  { chave: 'painelEletrico', coluna: 'tem_painel_eletrico', foto: 'fotoPainel' },
  { chave: 'caixaSensor', coluna: 'tem_caixa_sensor', foto: 'fotoCaixaSensor' },
  { chave: 'sensor', coluna: 'tem_sensor', foto: 'fotoSensor' }
];

function aplicarPartesIncluidas(modelo, body, files, personalizadas = []) {
  const fotosExcluidas = new Set();
  if (body.partesIncluidas === undefined) return { fotosExcluidas, ativas: personalizadas };

  let lista;
  try {
    lista = JSON.parse(body.partesIncluidas);
  } catch {
    lista = null;
  }
  if (!Array.isArray(lista)) return { erro: 'Não foi possível ler as partes selecionadas.' };

  const modeloTinhaPartes = personalizadas.length > 0 || PARTES_EQUIPAMENTO.some((parte) => modelo[parte.coluna]);
  for (const parte of PARTES_EQUIPAMENTO) {
    if (modelo[parte.coluna] && !lista.includes(parte.chave)) {
      modelo[parte.coluna] = 0;
      fotosExcluidas.add(parte.foto);
    }
  }
  const ativas = personalizadas.filter((parte) => lista.includes(`parte_${parte.id}`));
  for (const parte of personalizadas) {
    if (!ativas.includes(parte)) fotosExcluidas.add(`fotoParte_${parte.id}`);
  }
  if (modeloTinhaPartes && !ativas.length && !PARTES_EQUIPAMENTO.some((parte) => modelo[parte.coluna])) {
    return { erro: 'Selecione ao menos uma parte do equipamento.' };
  }

  for (const foto of fotosExcluidas) {
    if (files?.[foto]) {
      removerUploads({ [foto]: files[foto] });
      delete files[foto];
    }
  }
  return { fotosExcluidas, ativas };
}

function removerUploads(files) {
  for (const arquivo of Object.values(files || {}).flat()) {
    fs.rmSync(path.join(uploadDirectory, arquivo.filename), { force: true });
  }
}

// ───────────── Partes personalizadas ─────────────
// Além das partes padrão, o usuário cria partes próprias (ex.: "Sensor de umidade
// e temperatura"), liga cada uma aos modelos que a possuem e, em cada equipamento,
// informa código (6 dígitos) e foto.
const NOMES_DAS_PARTES_PADRAO = ['caixa de comando', 'parte mecanica', 'painel eletrico', 'caixa do mcc', 'caixa do sensor', 'sensor'];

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
     WHERE mp.modelo_id = ? ORDER BY p.nome COLLATE NOCASE`,
    [modeloId]
  );
}

function carregarPartesDoEquipamento(equipamentoId) {
  return consultar(
    `SELECT ep.parte_id AS parteId, p.nome, ep.codigo, ep.foto_url AS fotoUrl
     FROM equipamento_partes ep
     JOIN partes_personalizadas p ON p.id = ep.parte_id
     WHERE ep.equipamento_id = ? ORDER BY p.nome COLLATE NOCASE`,
    [equipamentoId]
  );
}

async function anexarPartes(equipamentos) {
  const linhas = await consultar(
    `SELECT ep.equipamento_id AS equipamentoId, ep.parte_id AS parteId, p.nome, ep.codigo, ep.foto_url AS fotoUrl
     FROM equipamento_partes ep
     JOIN partes_personalizadas p ON p.id = ep.parte_id
     ORDER BY p.nome COLLATE NOCASE`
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

function codigosDasPartes(ativas, body) {
  return Object.fromEntries(ativas.map((parte) => [`parte_${parte.id}`, body[`parteCodigo_${parte.id}`]]));
}

// Grava as partes personalizadas do equipamento (substitui as anteriores) e devolve a lista salva.
async function salvarPartesDoEquipamento(equipamentoId, ativas, body, files, fotosExistentes = new Map()) {
  await executar('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [equipamentoId]);
  const salvas = [];
  for (const parte of ativas) {
    const arquivo = files?.[`fotoParte_${parte.id}`]?.[0];
    const remover = body[`removerFotoParte_${parte.id}`] === '1';
    const fotoUrl = arquivo ? `/uploads/${arquivo.filename}` : (remover ? null : (fotosExistentes.get(parte.id) || null));
    const codigo = String(body[`parteCodigo_${parte.id}`] || '').trim();
    await executar(
      'INSERT INTO equipamento_partes (equipamento_id, parte_id, codigo, foto_url) VALUES (?, ?, ?, ?)',
      [equipamentoId, parte.id, codigo, fotoUrl]
    );
    salvas.push({ parteId: parte.id, nome: parte.nome, codigo, fotoUrl });
  }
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
  if (NOMES_DAS_PARTES_PADRAO.includes(semAcento(nome))) {
    return { erro: [409, 'Esse nome já é de uma parte padrão. Escolha outro nome.'] };
  }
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
       FROM partes_personalizadas p ORDER BY p.nome COLLATE NOCASE`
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

router.get('/modelos', (_req, res) => {
  db.all(
    `SELECT id, nome, tem_caixa_comando AS temCaixaComando,
            tem_parte_mecanica AS temParteMecanica,
            tem_painel_eletrico AS temPainelEletrico,
            tem_caixa_sensor AS temCaixaSensor,
            tem_sensor AS temSensor
     FROM modelos_equipamentos
     ORDER BY nome`,
    async (error, modelos) => {
      if (error) {
        return enviarErro(res, 500, 'Não foi possível carregar os modelos.');
      }

      try {
        const vinculos = await consultar(
          `SELECT mp.modelo_id AS modeloId, p.id, p.nome FROM modelo_partes mp
           JOIN partes_personalizadas p ON p.id = mp.parte_id ORDER BY p.nome COLLATE NOCASE`
        );
        for (const modelo of modelos) {
          modelo.partesPersonalizadas = vinculos
            .filter((vinculo) => vinculo.modeloId === modelo.id)
            .map(({ id, nome }) => ({ id, nome }));
        }
        return res.json(modelos);
      } catch {
        return enviarErro(res, 500, 'Não foi possível carregar as partes dos modelos.');
      }
    }
  );
});

router.post('/modelos', (req, res) => {
  const { nome, temCaixaComando, temParteMecanica, temPainelEletrico, temCaixaSensor, temSensor } = req.body;
  const temPainel = Boolean(temPainelEletrico);
  const temCaixaMcc = Boolean(temCaixaSensor);
  const temSensorParte = Boolean(temSensor);

  if (!nome || !nome.trim()) {
    return enviarErro(res, 400, 'Informe o nome do equipamento.');
  }

  db.run(
    `INSERT INTO modelos_equipamentos
      (nome, tem_caixa_comando, tem_parte_mecanica, tem_painel_eletrico, tem_caixa_sensor, tem_sensor)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      nome.trim(),
      temCaixaComando ? 1 : 0,
      temParteMecanica ? 1 : 0,
      temPainel ? 1 : 0,
      temCaixaMcc ? 1 : 0,
      temSensorParte ? 1 : 0
    ],
    function (error) {
      if (error && error.code === 'SQLITE_CONSTRAINT') {
        return enviarErro(res, 409, 'Já existe um modelo com esse nome.');
      }
      if (error) {
        return enviarErro(res, 500, 'Não foi possível cadastrar o modelo.');
      }

      registrarMovimentacao('🧩', 'MODELO CADASTRADO', `${nome} | id ${this.lastID}`);
      const novoId = this.lastID;
      return definirPartesDoModelo(novoId, req.body.partesPersonalizadas)
        .then(() => res.status(201).json({
          id: novoId,
          nome: nome.trim(),
          temCaixaComando: Boolean(temCaixaComando),
          temParteMecanica: Boolean(temParteMecanica)
          ,temPainelEletrico: temPainel
          ,temCaixaSensor: temCaixaMcc
          ,temSensor: temSensorParte
        }))
        .catch(() => enviarErro(res, 500, 'O modelo foi criado, mas não foi possível salvar as partes personalizadas.'));
    }
  );
});

router.put('/modelos/:id', (req, res) => {
  const { nome, temCaixaComando, temParteMecanica, temPainelEletrico, temCaixaSensor, temSensor } = req.body;
  const temPainel = Boolean(temPainelEletrico);
  const temCaixaMcc = Boolean(temCaixaSensor);
  const temSensorParte = Boolean(temSensor);

  if (!nome || !nome.trim()) {
    return enviarErro(res, 400, 'Informe o nome do equipamento.');
  }

  db.run(
    `UPDATE modelos_equipamentos
     SET nome = ?, tem_caixa_comando = ?, tem_parte_mecanica = ?,
         tem_painel_eletrico = ?, tem_caixa_sensor = ?, tem_sensor = ?
     WHERE id = ?`,
    [nome.trim(), temCaixaComando ? 1 : 0, temParteMecanica ? 1 : 0,
      temPainel ? 1 : 0, temCaixaMcc ? 1 : 0, temSensorParte ? 1 : 0, req.params.id],
    function (error) {
      if (error && error.code === 'SQLITE_CONSTRAINT') {
        return enviarErro(res, 409, 'Já existe um modelo com esse nome.');
      }
      if (error) {
        return enviarErro(res, 500, 'Não foi possível atualizar o modelo.');
      }
      if (!this.changes) {
        return enviarErro(res, 404, 'Modelo não encontrado.');
      }

      registrarMovimentacao('✏️', 'MODELO ATUALIZADO', `${nome} | id ${req.params.id}`);
      return definirPartesDoModelo(req.params.id, req.body.partesPersonalizadas)
        .then(() => res.json({ mensagem: 'Modelo atualizado com sucesso.' }))
        .catch(() => enviarErro(res, 500, 'O modelo foi atualizado, mas não foi possível salvar as partes personalizadas.'));
    }
  );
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

router.post('/', upload.any(), agruparArquivos, carregarPartesDoModelo, (req, res) => {
  const { modeloId, clienteId, conjuntoId, caixaComando, parteMecanica, painelEletrico, caixaSensor, sensor, observacoes } = req.body;

  if (!modeloId || !clienteId || !conjuntoId) {
    removerUploads(req.files);
    return enviarErro(res, 400, 'Selecione o cliente, o conjunto e o modelo do equipamento.');
  }

  db.get(
    `SELECT tem_caixa_comando, tem_parte_mecanica, tem_painel_eletrico, tem_caixa_sensor, tem_sensor
     FROM modelos_equipamentos WHERE id = ?`,
    [modeloId],
    (modeloError, modelo) => {
      if (modeloError) {
        removerUploads(req.files);
        return enviarErro(res, 500, 'Não foi possível validar o modelo.');
      }
      if (!modelo) {
        removerUploads(req.files);
        return enviarErro(res, 404, 'Modelo de equipamento não encontrado.');
      }
      const partes = aplicarPartesIncluidas(modelo, req.body, req.files, req.partesModelo);
      if (partes.erro) {
        removerUploads(req.files);
        return enviarErro(res, 400, partes.erro);
      }
      db.get('SELECT id FROM conjuntos_equipamentos WHERE id = ? AND cliente_id = ?', [conjuntoId, clienteId], (conjuntoError, conjunto) => {
          if (conjuntoError || !conjunto) {
            removerUploads(req.files);
            return enviarErro(res, 400, 'Conjunto não encontrado para o cliente selecionado.');
          }
          return inserirEquipamento();
        });

      async function inserirEquipamento() {
      if (modelo.tem_caixa_comando && !/^\d{6}$/.test(String(caixaComando || '').trim())) {
        removerUploads(req.files);
        return enviarErro(res, 400, 'Informe o código da caixa de comando com exatamente 6 dígitos.');
      }
      if (modelo.tem_parte_mecanica && !/^\d{6}$/.test(String(parteMecanica || '').trim())) {
        removerUploads(req.files);
        return enviarErro(res, 400, 'Informe o código da parte mecânica com exatamente 6 dígitos.');
      }
      for (const [valor, ativo, nome] of [
        [painelEletrico, modelo.tem_painel_eletrico, 'painel elétrico'],
        [caixaSensor, modelo.tem_caixa_sensor, 'caixa do MCC'],
        [sensor, modelo.tem_sensor, 'sensor']
      ]) {
        if (ativo && !/^\d{6}$/.test(String(valor || '').trim())) {
          removerUploads(req.files);
          return enviarErro(res, 400, `Informe o código do ${nome} com exatamente 6 dígitos.`);
        }
      }
      for (const parte of partes.ativas) {
        if (!/^\d{6}$/.test(String(req.body[`parteCodigo_${parte.id}`] || '').trim())) {
          removerUploads(req.files);
          return enviarErro(res, 400, `Informe o código de ${parte.nome} com exatamente 6 dígitos.`);
        }
      }
      let codigoErro;
      try {
        codigoErro = await new Promise((resolve, reject) => {
          verificarCodigosDisponiveis({
            caixaComando: modelo.tem_caixa_comando ? caixaComando : null,
            parteMecanica: modelo.tem_parte_mecanica ? parteMecanica : null,
            painelEletrico: modelo.tem_painel_eletrico ? painelEletrico : null,
            caixaSensor: modelo.tem_caixa_sensor ? caixaSensor : null,
            sensor: modelo.tem_sensor ? sensor : null,
            ...codigosDasPartes(partes.ativas, req.body)
          }, null, (error, mensagem) => error ? reject(error) : resolve(mensagem));
        });
      } catch {
        removerUploads(req.files);
        return enviarErro(res, 500, 'Não foi possível verificar os códigos do equipamento.');
      }
      if (codigoErro) {
        removerUploads(req.files);
        return enviarErro(res, 409, codigoErro);
      }

      const fotoCaixa = req.files?.fotoCaixa?.[0];
      const fotoMecanica = req.files?.fotoMecanica?.[0];
      const fotoPainel = req.files?.fotoPainel?.[0];
      const fotoCaixaSensor = req.files?.fotoCaixaSensor?.[0];
      const fotoSensor = req.files?.fotoSensor?.[0];
      const video = req.files?.video?.[0];
      db.run(
        `INSERT INTO equipamentos_cadastrados
          (modelo_id, cliente_id, conjunto_id, caixa_comando, parte_mecanica, painel_eletrico, caixa_sensor, sensor, observacoes, foto_caixa_url, foto_mecanica_url, foto_painel_url, foto_caixa_sensor_url, foto_sensor_url, video_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          modeloId,
          clienteId || null,
          conjuntoId,
          modelo.tem_caixa_comando ? (caixaComando || null) : null,
          modelo.tem_parte_mecanica ? (parteMecanica || null) : null,
          modelo.tem_painel_eletrico ? (painelEletrico || null) : null,
          modelo.tem_caixa_sensor ? (caixaSensor || null) : null,
          modelo.tem_sensor ? (sensor || null) : null,
          observacoes || null,
          fotoCaixa ? `/uploads/${fotoCaixa.filename}` : null,
          fotoMecanica ? `/uploads/${fotoMecanica.filename}` : null,
          fotoPainel ? `/uploads/${fotoPainel.filename}` : null,
          fotoCaixaSensor ? `/uploads/${fotoCaixaSensor.filename}` : null,
          fotoSensor ? `/uploads/${fotoSensor.filename}` : null,
          video ? `/uploads/${video.filename}` : null
        ],
        function (error) {
          if (error) removerUploads(req.files);
          if (error) {
            return enviarErro(res, 500, 'Não foi possível cadastrar o equipamento.');
          }

          registrarMovimentacao('🛠️', 'EQUIPAMENTO CADASTRADO', `id ${this.lastID}`);
          const novoId = this.lastID;
          return salvarPartesDoEquipamento(novoId, partes.ativas, req.body, req.files)
            .then(() => res.status(201).json({ id: novoId }))
            .catch(() => {
              db.run('DELETE FROM equipamentos_cadastrados WHERE id = ?', [novoId]);
              db.run('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [novoId]);
              removerUploads(req.files);
              return enviarErro(res, 500, 'Não foi possível cadastrar as partes do equipamento.');
            });
        }
      );
      }
    }
  );
});

router.get('/', (_req, res) => {
  db.all(
    `SELECT e.id, e.modelo_id AS modeloId, e.cliente_id AS clienteId,
            e.conjunto_id AS conjuntoId,
            c.nome AS clienteNome, c.codigo AS clienteCodigo, c.local AS clienteLocal,
            g.nome AS conjuntoNome, g.codigo AS conjuntoCodigo,
            e.caixa_comando AS caixaComando,
            e.parte_mecanica AS parteMecanica, e.observacoes,
            e.painel_eletrico AS painelEletrico, e.caixa_sensor AS caixaSensor,
            e.sensor, e.foto_painel_url AS fotoPainelUrl,
            e.foto_caixa_sensor_url AS fotoCaixaSensorUrl,
            e.foto_sensor_url AS fotoSensorUrl,
            e.foto_caixa_url AS fotoCaixaUrl, e.foto_mecanica_url AS fotoMecanicaUrl,
            e.foto_url AS fotoUrl, e.video_url AS videoUrl,
            m.nome AS modelo
     FROM equipamentos_cadastrados e
     JOIN modelos_equipamentos m ON m.id = e.modelo_id
     LEFT JOIN clientes c ON c.id = e.cliente_id
     LEFT JOIN conjuntos_equipamentos g ON g.id = e.conjunto_id
     ORDER BY e.id DESC`,
    (error, equipamentos) => {
      if (error) {
        return enviarErro(res, 500, 'Não foi possível carregar os equipamentos.');
      }

      return anexarPartes(equipamentos)
        .then(() => res.json(equipamentos))
        .catch(() => enviarErro(res, 500, 'Não foi possível carregar as partes dos equipamentos.'));
    }
  );
});

router.get('/:id', (req, res) => {
  buscarEquipamento(req.params.id, (error, equipamento) => {
    if (error) return enviarErro(res, 500, 'Não foi possível carregar o equipamento.');
    if (!equipamento) return enviarErro(res, 404, 'Equipamento não encontrado.');
    return res.json(equipamento);
  });
});

router.put('/:id', upload.any(), agruparArquivos, carregarPartesDoModelo, (req, res) => {
  const { modeloId, clienteId, conjuntoId, caixaComando, parteMecanica, painelEletrico, caixaSensor, sensor, observacoes } = req.body;
  const removendo = (nome) => req.body[nome] === '1';
  if (!modeloId || !clienteId || !conjuntoId) {
    removerUploads(req.files);
    return enviarErro(res, 400, 'Selecione o cliente, o conjunto e o modelo do equipamento.');
  }

  buscarEquipamento(req.params.id, (equipamentoError, equipamento) => {
    if (equipamentoError) {
      removerUploads(req.files);
      return enviarErro(res, 500, 'Não foi possível carregar o equipamento.');
    }
    if (!equipamento) {
      removerUploads(req.files);
      return enviarErro(res, 404, 'Equipamento não encontrado.');
    }

    db.get(
      'SELECT nome, tem_caixa_comando, tem_parte_mecanica, tem_painel_eletrico, tem_caixa_sensor, tem_sensor FROM modelos_equipamentos WHERE id = ?',
      [modeloId],
      (modeloError, modelo) => {
        if (modeloError) {
          removerUploads(req.files);
          return enviarErro(res, 500, 'Não foi possível validar o modelo.');
        }
        if (!modelo) {
          removerUploads(req.files);
          return enviarErro(res, 404, 'Modelo de equipamento não encontrado.');
        }
        const partes = aplicarPartesIncluidas(modelo, req.body, req.files, req.partesModelo);
        if (partes.erro) {
          removerUploads(req.files);
          return enviarErro(res, 400, partes.erro);
        }
        db.get(`SELECT g.id, g.nome AS conjuntoNome, g.codigo AS conjuntoCodigo,
                       c.nome AS clienteNome, c.codigo AS clienteCodigo, c.local AS clienteLocal
                FROM conjuntos_equipamentos g
                JOIN clientes c ON c.id = g.cliente_id
                WHERE g.id = ? AND g.cliente_id = ?`, [conjuntoId, clienteId], (clienteError, cliente) => {
            if (clienteError || !cliente) {
              removerUploads(req.files);
              return enviarErro(res, 400, 'Conjunto não encontrado para o cliente selecionado.');
            }
            return atualizarEquipamento(cliente);
          });

        async function atualizarEquipamento(cliente) {
        if (modelo.tem_caixa_comando && !/^\d{6}$/.test(String(caixaComando || '').trim())) {
          removerUploads(req.files);
          return enviarErro(res, 400, 'Informe o código da caixa de comando com exatamente 6 dígitos.');
        }
        if (modelo.tem_parte_mecanica && !/^\d{6}$/.test(String(parteMecanica || '').trim())) {
          removerUploads(req.files);
          return enviarErro(res, 400, 'Informe o código da parte mecânica com exatamente 6 dígitos.');
        }
        for (const [valor, ativo, nome] of [
          [painelEletrico, modelo.tem_painel_eletrico, 'painel elétrico'],
          [caixaSensor, modelo.tem_caixa_sensor, 'caixa do MCC'],
          [sensor, modelo.tem_sensor, 'sensor']
        ]) {
          if (ativo && !/^\d{6}$/.test(String(valor || '').trim())) {
            removerUploads(req.files);
            return enviarErro(res, 400, `Informe o código do ${nome} com exatamente 6 dígitos.`);
          }
        }
        for (const parte of partes.ativas) {
          if (!/^\d{6}$/.test(String(req.body[`parteCodigo_${parte.id}`] || '').trim())) {
            removerUploads(req.files);
            return enviarErro(res, 400, `Informe o código de ${parte.nome} com exatamente 6 dígitos.`);
          }
        }
        let codigoErro;
        try {
          codigoErro = await new Promise((resolve, reject) => {
            verificarCodigosDisponiveis({
              caixaComando: modelo.tem_caixa_comando ? caixaComando : null,
              parteMecanica: modelo.tem_parte_mecanica ? parteMecanica : null,
              painelEletrico: modelo.tem_painel_eletrico ? painelEletrico : null,
              caixaSensor: modelo.tem_caixa_sensor ? caixaSensor : null,
              sensor: modelo.tem_sensor ? sensor : null,
              ...codigosDasPartes(partes.ativas, req.body)
            }, req.params.id, (error, mensagem) => error ? reject(error) : resolve(mensagem));
          });
        } catch {
          removerUploads(req.files);
          return enviarErro(res, 500, 'Não foi possível verificar os códigos do equipamento.');
        }
        if (codigoErro) {
          removerUploads(req.files);
          return enviarErro(res, 409, codigoErro);
        }

        const fotoCaixa = req.files?.fotoCaixa?.[0];
        const fotoMecanica = req.files?.fotoMecanica?.[0];
        const fotoPainel = req.files?.fotoPainel?.[0];
        const fotoCaixaSensor = req.files?.fotoCaixaSensor?.[0];
        const fotoSensor = req.files?.fotoSensor?.[0];
        const video = req.files?.video?.[0];
        const fotoCaixaUrl = fotoCaixa ? `/uploads/${fotoCaixa.filename}` : (removendo('removerFotoCaixa') || partes.fotosExcluidas.has('fotoCaixa') ? null : equipamento.fotoCaixaUrl);
        const fotoMecanicaUrl = fotoMecanica ? `/uploads/${fotoMecanica.filename}` : (removendo('removerFotoMecanica') || partes.fotosExcluidas.has('fotoMecanica') ? null : equipamento.fotoMecanicaUrl);
        const fotoPainelUrl = fotoPainel ? `/uploads/${fotoPainel.filename}` : (removendo('removerFotoPainel') || partes.fotosExcluidas.has('fotoPainel') ? null : equipamento.fotoPainelUrl);
        const fotoCaixaSensorUrl = fotoCaixaSensor ? `/uploads/${fotoCaixaSensor.filename}` : (removendo('removerFotoCaixaSensor') || partes.fotosExcluidas.has('fotoCaixaSensor') ? null : equipamento.fotoCaixaSensorUrl);
        const fotoSensorUrl = fotoSensor ? `/uploads/${fotoSensor.filename}` : (removendo('removerFotoSensor') || partes.fotosExcluidas.has('fotoSensor') ? null : equipamento.fotoSensorUrl);
        const videoUrl = video ? `/uploads/${video.filename}` : (removendo('removerVideo') ? null : equipamento.videoUrl);

        db.run(
          `UPDATE equipamentos_cadastrados
           SET modelo_id = ?, cliente_id = ?, conjunto_id = ?, caixa_comando = ?, parte_mecanica = ?,
               painel_eletrico = ?, caixa_sensor = ?, sensor = ?, observacoes = ?,
               foto_caixa_url = ?, foto_mecanica_url = ?, foto_painel_url = ?,
               foto_caixa_sensor_url = ?, foto_sensor_url = ?, video_url = ?, telegram_message_ids = NULL
           WHERE id = ?`,
          [
            modeloId,
            clienteId || null,
            conjuntoId,
            modelo.tem_caixa_comando ? caixaComando.trim() : null,
            modelo.tem_parte_mecanica ? parteMecanica.trim() : null,
            modelo.tem_painel_eletrico ? painelEletrico.trim() : null,
            modelo.tem_caixa_sensor ? caixaSensor.trim() : null,
            modelo.tem_sensor ? sensor.trim() : null,
            observacoes || null,
            fotoCaixaUrl || null,
            fotoMecanicaUrl || null,
            fotoPainelUrl || null,
            fotoCaixaSensorUrl || null,
            fotoSensorUrl || null,
            videoUrl || null,
            req.params.id
          ],
          async function (updateError) {
            if (updateError) {
              removerUploads(req.files);
              return enviarErro(res, 500, 'Não foi possível atualizar o equipamento.');
            }
            let partesNovas;
            try {
              partesNovas = await salvarPartesDoEquipamento(
                req.params.id, partes.ativas, req.body, req.files,
                new Map((equipamento.partes || []).map((parte) => [parte.parteId, parte.fotoUrl]))
              );
            } catch {
              removerUploads(req.files);
              return enviarErro(res, 500, 'Não foi possível atualizar as partes do equipamento.');
            }
            try {
              await apagarMensagensTelegram(idsTelegram(equipamento));
              const atualizado = {
                ...equipamento,
                modelo: modelo.nome,
                clienteNome: cliente.clienteNome,
                clienteCodigo: cliente.clienteCodigo,
                clienteLocal: cliente.clienteLocal,
                conjuntoNome: cliente.conjuntoNome,
                conjuntoCodigo: cliente.conjuntoCodigo,
                caixaComando: modelo.tem_caixa_comando ? caixaComando.trim() : null,
                parteMecanica: modelo.tem_parte_mecanica ? parteMecanica.trim() : null,
                painelEletrico: modelo.tem_painel_eletrico ? painelEletrico.trim() : null,
                caixaSensor: modelo.tem_caixa_sensor ? caixaSensor.trim() : null,
                sensor: modelo.tem_sensor ? sensor.trim() : null,
                observacoes,
                fotoCaixaUrl,
                fotoMecanicaUrl,
                fotoPainelUrl,
                fotoCaixaSensorUrl,
                fotoSensorUrl,
                videoUrl,
                partes: partesNovas
              };
              const ids = await enviarParaTelegram(atualizado);
              db.run(
                'UPDATE equipamentos_cadastrados SET telegram_message_ids = ? WHERE id = ?',
                [JSON.stringify(ids), req.params.id]
              );
              for (const url of [
                equipamento.fotoCaixaUrl, equipamento.fotoMecanicaUrl,
                equipamento.fotoPainelUrl, equipamento.fotoCaixaSensorUrl,
                equipamento.fotoSensorUrl, equipamento.videoUrl,
                ...(equipamento.partes || []).map((parte) => parte.fotoUrl)
              ]) {
                if (url && ![fotoCaixaUrl, fotoMecanicaUrl, fotoPainelUrl, fotoCaixaSensorUrl, fotoSensorUrl, videoUrl, ...partesNovas.map((parte) => parte.fotoUrl)].includes(url)) {
                  const antigo = arquivoDoEquipamento(url);
                  if (antigo) fs.rmSync(antigo, { force: true });
                }
              }
              registrarMovimentacao('✏️', 'EQUIPAMENTO ATUALIZADO', `id ${req.params.id} | Telegram sincronizado`);
              return res.json({ mensagem: 'Equipamento atualizado e Telegram sincronizado.' });
            } catch (syncError) {
              console.error(`[Telegram] Falha ao sincronizar equipamento ${req.params.id}: ${syncError.message}`);
              return enviarErro(res, 502, `Equipamento atualizado, mas o Telegram não foi sincronizado: ${syncError.message}`);
            }
          }
        );
        }
      }
    );
  });
});

router.delete('/:id', (req, res) => {
  buscarEquipamento(req.params.id, async (error, equipamento) => {
    if (error) return enviarErro(res, 500, 'Não foi possível carregar o equipamento.');
    if (!equipamento) return enviarErro(res, 404, 'Equipamento não encontrado.');
    try {
      await apagarMensagensTelegram(idsTelegram(equipamento));
      db.run('DELETE FROM equipamentos_cadastrados WHERE id = ?', [req.params.id], function (deleteError) {
        if (deleteError) return enviarErro(res, 500, 'Não foi possível excluir o equipamento.');
        db.run('DELETE FROM equipamento_partes WHERE equipamento_id = ?', [req.params.id]);
        for (const url of [
          equipamento.fotoCaixaUrl, equipamento.fotoMecanicaUrl,
          equipamento.fotoPainelUrl, equipamento.fotoCaixaSensorUrl,
          equipamento.fotoSensorUrl, equipamento.videoUrl,
          ...(equipamento.partes || []).map((parte) => parte.fotoUrl)
        ]) {
          const arquivo = arquivoDoEquipamento(url);
          if (arquivo) fs.rmSync(arquivo, { force: true });
        }
        registrarMovimentacao('🗑️', 'EQUIPAMENTO EXCLUÍDO', `id ${req.params.id}`);
        return res.status(204).send();
      });
    } catch (syncError) {
      return enviarErro(res, 502, `Não foi possível remover o equipamento do Telegram: ${syncError.message}`);
    }
  });
});

router.post('/acoes/telegram', async (req, res) => {
  const ids = Array.isArray(req.body.ids)
    ? [...new Set(req.body.ids.map((id) => Number(id)).filter(Number.isInteger))]
    : [];
  if (!ids.length) return enviarErro(res, 400, 'Selecione pelo menos um equipamento.');

  db.all(
    `SELECT e.id, e.caixa_comando AS caixaComando, e.parte_mecanica AS parteMecanica,
            e.painel_eletrico AS painelEletrico, e.caixa_sensor AS caixaSensor, e.sensor,
            e.foto_caixa_url AS fotoCaixaUrl, e.foto_mecanica_url AS fotoMecanicaUrl,
            e.foto_painel_url AS fotoPainelUrl, e.foto_caixa_sensor_url AS fotoCaixaSensorUrl,
            e.foto_sensor_url AS fotoSensorUrl,
            e.foto_url AS fotoUrl, e.video_url AS videoUrl, m.nome AS modelo,
            c.nome AS clienteNome, c.codigo AS clienteCodigo, c.local AS clienteLocal,
            g.nome AS conjuntoNome, g.codigo AS conjuntoCodigo
     FROM equipamentos_cadastrados e
     JOIN modelos_equipamentos m ON m.id = e.modelo_id
     LEFT JOIN clientes c ON c.id = e.cliente_id
     LEFT JOIN conjuntos_equipamentos g ON g.id = e.conjunto_id
     WHERE e.id IN (${ids.map(() => '?').join(',')})`,
    ids,
    async (error, equipamentos) => {
      if (error) return enviarErro(res, 500, 'Não foi possível carregar os equipamentos selecionados.');
      const resultados = [];
      for (const equipamento of equipamentos) {
        try {
          const messageIds = await enviarParaTelegram(equipamento);
          await new Promise((resolve, reject) => {
            db.run(
              'UPDATE equipamentos_cadastrados SET telegram_message_ids = ? WHERE id = ?',
              [JSON.stringify(messageIds), equipamento.id],
              (updateError) => updateError ? reject(updateError) : resolve()
            );
          });
          registrarMovimentacao('📨', 'EQUIPAMENTO ENVIADO AO TELEGRAM', `id ${equipamento.id} | lote`);
          resultados.push({ id: equipamento.id, sucesso: true });
        } catch (envioError) {
          resultados.push({ id: equipamento.id, sucesso: false, erro: envioError.message });
        }
      }
      const falhas = resultados.filter((resultado) => !resultado.sucesso);
      if (falhas.length) {
        return res.status(207).json({
          mensagem: `${resultados.length - falhas.length} enviado(s), ${falhas.length} com erro.`,
          resultados
        });
      }
      return res.json({ mensagem: `${resultados.length} equipamento(s) enviado(s) para o Telegram.`, resultados });
    }
  );
});

router.post('/:id/telegram', (req, res) => {
  db.get(
    `SELECT e.id, e.caixa_comando AS caixaComando, e.parte_mecanica AS parteMecanica,
            e.painel_eletrico AS painelEletrico, e.caixa_sensor AS caixaSensor, e.sensor,
            e.foto_caixa_url AS fotoCaixaUrl, e.foto_mecanica_url AS fotoMecanicaUrl,
            e.foto_painel_url AS fotoPainelUrl, e.foto_caixa_sensor_url AS fotoCaixaSensorUrl,
            e.foto_sensor_url AS fotoSensorUrl,
            e.foto_url AS fotoUrl, e.video_url AS videoUrl, m.nome AS modelo,
            c.nome AS clienteNome, c.codigo AS clienteCodigo, c.local AS clienteLocal,
            g.nome AS conjuntoNome, g.codigo AS conjuntoCodigo
     FROM equipamentos_cadastrados e
     JOIN modelos_equipamentos m ON m.id = e.modelo_id
     LEFT JOIN clientes c ON c.id = e.cliente_id
     LEFT JOIN conjuntos_equipamentos g ON g.id = e.conjunto_id
     WHERE e.id = ?`,
    [req.params.id],
    async (error, equipamento) => {
      if (error) return enviarErro(res, 500, 'Não foi possível carregar o equipamento.');
      if (!equipamento) return enviarErro(res, 404, 'Equipamento não encontrado.');
      try {
        const ids = await enviarParaTelegram(equipamento);
        db.run(
          'UPDATE equipamentos_cadastrados SET telegram_message_ids = ? WHERE id = ?',
          [JSON.stringify(ids), req.params.id]
        );
        registrarMovimentacao('📨', 'EQUIPAMENTO ENVIADO AO TELEGRAM', `id ${req.params.id}`);
        return res.json({ mensagem: 'Informações enviadas para o Telegram.' });
      } catch (envioError) {
        console.error(`[Telegram] Falha ao enviar equipamento ${req.params.id}: ${envioError.message}`);
        return enviarErro(res, 502, envioError.message);
      }
    }
  );
});

module.exports = router;
