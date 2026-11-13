// Página "Fila de envio": acompanha, ao vivo, cada envio ao Telegram (fila, compressão do
// vídeo, upload, porcentagem, tempo e resultado), como um gerenciador de downloads.
const lista = document.querySelector('#queue-list');
const mensagem = document.querySelector('#mensagem');
const indicadorAoVivo = document.querySelector('#queue-live');
const botoesFiltro = document.querySelectorAll('.queue-filter');
const botaoLimpar = document.querySelector('#limpar-historico');
const ATIVOS = ['fila', 'apagando', 'comprimindo', 'enviando'];
const EM_EXECUCAO = ['apagando', 'comprimindo', 'enviando'];
const cartoes = new Map(); // id do envio -> { elemento, refs, job, recebidoEm }
const statusAnterior = new Map();
let filtro = 'todos';
let ultimosEnvios = [];
let temporizador = null;

function mostrarMensagem(texto, tipo = 'success') {
  mensagem.textContent = texto;
  mensagem.className = `message ${tipo}`;
}

async function requisicao(url, opcoes) {
  const resposta = await fetch(url, opcoes);
  const dados = await resposta.json();
  if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível concluir a operação.');
  return dados;
}

// ───────────── Formatação ─────────────
function duracao(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const horas = Math.floor(total / 3600);
  const minutos = Math.floor((total % 3600) / 60);
  const segundos = total % 60;
  const dois = (n) => String(n).padStart(2, '0');
  return horas ? `${horas}:${dois(minutos)}:${dois(segundos)}` : `${dois(minutos)}:${dois(segundos)}`;
}

function tamanho(bytes) {
  if (!bytes) return '0 MB';
  const mb = bytes / 1024 / 1024;
  return mb >= 1024 ? `${(mb / 1024).toFixed(2).replace('.', ',')} GB` : `${mb.toFixed(1).replace('.', ',')} MB`;
}

function dataHora(iso) {
  return iso
    ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '';
}

function horaLog(iso) {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour12: false });
}

const ROTULO_STATUS = {
  fila: '⏳ Na fila',
  apagando: '🧹 Removendo mensagens antigas',
  comprimindo: '🎞️ Comprimindo vídeo',
  enviando: '📤 Enviando ao Telegram',
  concluido: '✅ Enviado',
  erro: '❌ Falhou',
  cancelado: '🚫 Cancelado'
};

// ───────────── Cartão de um envio ─────────────
function criarCartao(job) {
  const elemento = document.createElement('article');
  elemento.className = 'queue-job';
  elemento.innerHTML = `
    <div class="queue-job-head">
      <div class="queue-job-title"><strong></strong><small></small></div>
      <span class="queue-chip"></span>
    </div>
    <div class="queue-progress">
      <div class="queue-bar big"><div class="queue-bar-fill"></div><span class="queue-bar-label"></span></div>
      <div class="queue-timer">⏱ <b class="queue-timer-valor">00:00</b> <span class="queue-timer-texto">decorridos</span></div>
      <div class="queue-steps">
        <div class="queue-step queue-step-comp">
          <div class="queue-step-head"><span>🎞️ Compressão do vídeo</span><span class="queue-step-info"></span></div>
          <div class="queue-bar"><div class="queue-bar-fill"></div></div>
        </div>
        <div class="queue-step queue-step-up">
          <div class="queue-step-head"><span>📤 Upload para o Telegram</span><span class="queue-step-info"></span></div>
          <div class="queue-bar"><div class="queue-bar-fill"></div></div>
        </div>
      </div>
    </div>
    <p class="queue-result"></p>
    <div class="queue-actions"></div>
    <details class="queue-log-box"><summary>Log do envio</summary><div class="queue-log"></div></details>`;
  const refs = {
    titulo: elemento.querySelector('.queue-job-title strong'),
    detalhe: elemento.querySelector('.queue-job-title small'),
    chip: elemento.querySelector('.queue-chip'),
    progresso: elemento.querySelector('.queue-progress'),
    barraGeral: elemento.querySelector('.queue-bar.big .queue-bar-fill'),
    rotuloGeral: elemento.querySelector('.queue-bar-label'),
    timerValor: elemento.querySelector('.queue-timer-valor'),
    timerTexto: elemento.querySelector('.queue-timer-texto'),
    passoComp: elemento.querySelector('.queue-step-comp'),
    infoComp: elemento.querySelector('.queue-step-comp .queue-step-info'),
    barraComp: elemento.querySelector('.queue-step-comp .queue-bar-fill'),
    passoUp: elemento.querySelector('.queue-step-up'),
    infoUp: elemento.querySelector('.queue-step-up .queue-step-info'),
    barraUp: elemento.querySelector('.queue-step-up .queue-bar-fill'),
    resultado: elemento.querySelector('.queue-result'),
    acoes: elemento.querySelector('.queue-actions'),
    caixaLog: elemento.querySelector('.queue-log-box'),
    resumoLog: elemento.querySelector('.queue-log-box summary'),
    log: elemento.querySelector('.queue-log')
  };
  return { elemento, refs };
}

function infoCompressao(job) {
  const c = job.compressao;
  if (job.status === 'comprimindo') {
    const tentativa = c.tentativa > 1 ? ` · tentativa ${c.tentativa}/${c.totalTentativas}` : '';
    const restante = c.restanteS != null ? ` · restam ~${duracao(c.restanteS * 1000)}` : '';
    return `${c.pct}% · ${duracao(c.ms)} decorridos${restante}${tentativa}`;
  }
  if (c.usada && (c.pct >= 100 || !ATIVOS.includes(job.status))) return `✓ concluída em ${duracao(c.ms)}`;
  return 'aguardando';
}

function infoUpload(job) {
  const u = job.upload;
  if (job.status === 'enviando') {
    const volume = u.totalBytes ? `${tamanho(u.enviadoBytes)} de ${tamanho(u.totalBytes)}` : `${u.destinosFeitos}/${u.destinosTotal} destino(s)`;
    const velocidade = u.velocidadeBps ? ` · ${tamanho(u.velocidadeBps)}/s` : '';
    const restante = u.restanteS != null ? ` · restam ~${duracao(u.restanteS * 1000)}` : '';
    return `${u.pct}% · ${volume}${velocidade}${restante}`;
  }
  if (job.status === 'concluido') return `✓ ${tamanho(u.totalBytes)} em ${duracao(u.ms)}`;
  return 'aguardando';
}

function atualizarCartao(cartao, job) {
  const { elemento, refs } = cartao;
  cartao.job = job;
  cartao.recebidoEm = performance.now();
  const ativo = ATIVOS.includes(job.status);
  elemento.className = `queue-job status-${job.status}`;
  elemento.dataset.id = job.id;
  refs.titulo.textContent = job.titulo;
  refs.detalhe.textContent = job.detalhe || '';
  refs.chip.textContent = ROTULO_STATUS[job.status] || job.status;

  refs.progresso.classList.toggle('hidden', !ativo);
  if (ativo) {
    refs.barraGeral.style.width = `${job.progresso}%`;
    refs.rotuloGeral.textContent = job.status === 'fila' ? 'Aguardando a vez' : `${job.progresso}%`;
    refs.timerTexto.textContent = job.status === 'fila' ? 'na fila' : 'decorridos';
    const usaCompressao = job.compressao.usada || job.status === 'comprimindo';
    refs.passoComp.classList.toggle('hidden', !usaCompressao);
    refs.passoUp.classList.toggle('hidden', job.status === 'fila');
    refs.barraComp.style.width = `${job.compressao.pct}%`;
    refs.infoComp.textContent = infoCompressao(job);
    refs.barraUp.style.width = `${job.upload.pct}%`;
    refs.infoUp.textContent = infoUpload(job);
    refs.passoComp.classList.toggle('is-current', job.status === 'comprimindo');
    refs.passoUp.classList.toggle('is-current', job.status === 'enviando');
  }

  // Resultado e tempos de quem já terminou.
  refs.resultado.classList.toggle('hidden', ativo);
  if (!ativo) {
    if (job.status === 'concluido') {
      const partes = [`Enviado em ${dataHora(job.concluidoEm)}`, `tempo total ${duracao(job.decorridoMs)}`];
      if (job.compressao.usada) partes.push(`compressão ${duracao(job.compressao.ms)}`);
      partes.push(`upload ${duracao(job.upload.ms)}`);
      if (job.upload.totalBytes) partes.push(tamanho(job.upload.totalBytes));
      refs.resultado.textContent = partes.join(' · ');
    } else if (job.status === 'erro') {
      refs.resultado.textContent = `Não foi enviado: ${job.erro || 'motivo não informado'}${job.decorridoMs ? ` (após ${duracao(job.decorridoMs)})` : ''}`;
    } else {
      refs.resultado.textContent = job.erro || 'Envio cancelado antes de começar.';
    }
  }

  // Botões.
  refs.acoes.replaceChildren();
  if (job.status === 'fila') {
    refs.acoes.append(criarBotao('Cancelar', 'secondary', () => cancelar(job)));
  } else if (!ativo) {
    refs.acoes.append(criarBotao('Reenviar', 'secondary', () => reenviar(job)));
  }

  // Log (mantém aberto/fechado como o usuário deixou).
  refs.resumoLog.textContent = `Log do envio (${job.log.length})`;
  const noFim = refs.log.scrollTop + refs.log.clientHeight >= refs.log.scrollHeight - 8;
  refs.log.replaceChildren(...job.log.map((linha) => {
    const item = document.createElement('div');
    item.className = `queue-log-line nivel-${linha.nivel}`;
    const hora = document.createElement('time');
    hora.textContent = horaLog(linha.t);
    const texto = document.createElement('span');
    texto.textContent = linha.msg;
    item.append(hora, texto);
    return item;
  }));
  if (noFim) refs.log.scrollTop = refs.log.scrollHeight;
  atualizarRelogio(cartao);
}

function criarBotao(texto, classe, acao) {
  const botao = document.createElement('button');
  botao.type = 'button';
  botao.className = classe;
  botao.textContent = texto;
  botao.onclick = acao;
  return botao;
}

// Cronômetro que anda entre uma atualização e outra (o servidor manda o tempo na consulta).
function atualizarRelogio(cartao) {
  const { job, refs, recebidoEm } = cartao;
  if (!job || !ATIVOS.includes(job.status)) return;
  const passou = performance.now() - recebidoEm;
  refs.timerValor.textContent = duracao((job.status === 'fila' ? job.esperaMs : job.decorridoMs) + passou);
}

setInterval(() => cartoes.forEach(atualizarRelogio), 250);

// ───────────── Ações ─────────────
async function cancelar(job) {
  try {
    const dados = await requisicao(`/api/equipamentos/telegram/fila/${job.id}`, { method: 'DELETE' });
    mostrarMensagem(dados.mensagem);
    atualizar();
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
}

async function reenviar(job) {
  try {
    const dados = await requisicao(`/api/equipamentos/${job.equipamentoId}/telegram`, { method: 'POST' });
    mostrarMensagem(dados.mensagem);
    atualizar();
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
}

botaoLimpar.onclick = async () => {
  if (!window.confirm('Limpar o histórico de envios? (O que está na fila ou enviando não é afetado.)')) return;
  try {
    const dados = await requisicao('/api/equipamentos/telegram/fila', { method: 'DELETE' });
    mostrarMensagem(dados.mensagem);
    atualizar();
  } catch (error) {
    mostrarMensagem(error.message, 'error');
  }
};

botoesFiltro.forEach((botao) => {
  botao.onclick = () => {
    filtro = botao.dataset.filtro;
    botoesFiltro.forEach((outro) => outro.classList.toggle('is-active', outro === botao));
    desenhar();
  };
});

// ───────────── Desenho e atualização ─────────────
function passaNoFiltro(job) {
  if (filtro === 'andamento') return ATIVOS.includes(job.status);
  if (filtro === 'concluido') return job.status === 'concluido';
  if (filtro === 'erro') return job.status === 'erro';
  return true;
}

function desenhar() {
  const visiveis = ultimosEnvios.filter(passaNoFiltro);
  const ids = new Set(visiveis.map((job) => job.id));
  cartoes.forEach((cartao, id) => {
    if (!ids.has(id)) {
      cartao.elemento.remove();
      cartoes.delete(id);
    }
  });
  lista.querySelector('.empty-state')?.remove();
  if (!visiveis.length) {
    const vazio = document.createElement('div');
    vazio.className = 'empty-state';
    vazio.textContent = filtro === 'todos'
      ? 'Nenhum envio ainda. Use o botão Telegram em Gerenciar equipamentos e o envio aparece aqui.'
      : 'Nenhum envio neste filtro.';
    lista.appendChild(vazio);
    return;
  }
  visiveis.forEach((job, posicao) => {
    let cartao = cartoes.get(job.id);
    if (!cartao) {
      cartao = criarCartao(job);
      cartoes.set(job.id, cartao);
    }
    atualizarCartao(cartao, job);
    if (lista.children[posicao] !== cartao.elemento) lista.insertBefore(cartao.elemento, lista.children[posicao] || null);
  });
}

function avisarTransicoes(envios) {
  envios.forEach((job) => {
    const antes = statusAnterior.get(job.id);
    if (antes && ATIVOS.includes(antes) && !ATIVOS.includes(job.status)) {
      if (job.status === 'concluido') mostrarMensagem(`Envio de ${job.titulo} concluído em ${duracao(job.decorridoMs)}.`);
      if (job.status === 'erro') mostrarMensagem(`Falha no envio de ${job.titulo}: ${job.erro}`, 'error');
    }
    statusAnterior.set(job.id, job.status);
  });
}

function definirAoVivo(conectado) {
  indicadorAoVivo.textContent = conectado ? '● ao vivo' : '● sem conexão';
  indicadorAoVivo.classList.toggle('offline', !conectado);
}

async function atualizar() {
  clearTimeout(temporizador);
  let haAtivos = false;
  try {
    const dados = await requisicao('/api/equipamentos/telegram/fila');
    ultimosEnvios = dados.envios;
    document.querySelector('#resumo-fila').textContent = dados.resumo.naFila;
    document.querySelector('#resumo-enviando').textContent = dados.resumo.enviando;
    document.querySelector('#resumo-concluidos').textContent = dados.resumo.concluidos;
    document.querySelector('#resumo-erros').textContent = dados.resumo.erros;
    avisarTransicoes(dados.envios);
    desenhar();
    haAtivos = dados.envios.some((job) => ATIVOS.includes(job.status));
    definirAoVivo(true);
  } catch {
    definirAoVivo(false);
  }
  // Rápido enquanto há envio em andamento; mais calmo quando está tudo parado.
  temporizador = setTimeout(atualizar, document.hidden ? 5000 : (haAtivos ? 1000 : 3000));
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) atualizar();
});
atualizar();
