// Central de Envios: acompanha, ao vivo, cada trabalho de envio e cada arquivo (foto/vídeo):
// processamento, envio, blocos, tentativas, tempos, estado e motivo de falha.
const lista = document.querySelector('#central-lista');
const listaRecebimentos = document.querySelector('#recebimentos-lista');
const totalRecebimentos = document.querySelector('#recebimentos-total');
const toggleRecebimentos = document.querySelector('#recebimentos-toggle');
const mensagem = document.querySelector('#mensagem');
const indicadorAoVivo = document.querySelector('#queue-live');
const botoesFiltro = document.querySelectorAll('.queue-filter');
const ABERTOS = ['fila', 'processando', 'enviando', 'pausado'];
const ANDAMENTO = ['fila', 'processando', 'enviando'];
const abertos = new Set(); // <details> do log/tentativas que o usuário abriu (sobrevivem às atualizações)
const preferencias = new Map(); // cada envio: aberto/fechado como o usuário deixou
const tentativasAbertas = new Map(); // arquivo -> lista de tentativas (carregada sob demanda)
let filtro = 'todos';
let ultimoHtml = '';
let ultimoHtmlRecebimentos = '';
let mostrarTodosRecebimentos = false;
let dados = null;
let temporizador = null;

const esc = (valor) => String(valor ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function mostrarMensagem(texto, tipo = 'success') {
  mensagem.textContent = texto;
  mensagem.className = `message ${tipo}`;
}

const requisicao = (url, opcoes) => window.Rede.requisicao(url, opcoes);

// ───────────── Formatação ─────────────
function duracao(ms) {
  const total = Math.max(0, Math.round((ms || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const dois = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${dois(m)}:${dois(s)}` : `${dois(m)}:${dois(s)}`;
}

function tamanho(bytes) {
  if (bytes == null) return '—';
  const mb = bytes / 1024 / 1024;
  if (mb >= 1024) return `${(mb / 1024).toFixed(2).replace('.', ',')} GB`;
  return mb >= 1 ? `${mb.toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');
const horaLog = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour12: false });

const STATUS_TRABALHO = {
  fila: '⏳ Na fila', processando: '⚙️ Processando', enviando: '📤 Enviando', pausado: '⏸ Pausado',
  concluido: '✅ Concluído', falhou: '❌ Falhou', cancelado: '🚫 Cancelado'
};
const STATUS_ARQUIVO = {
  aguardando_processamento: 'Aguardando processamento', em_processamento: 'Em processamento', processado: 'Processado',
  aguardando_envio: 'Aguardando envio', enviando: 'Enviando', pausado: 'Pausado', reconstruindo: 'Reconstruindo arquivo',
  verificando: 'Verificando integridade', concluido: 'Concluído', falhou: 'Falhou', cancelado: 'Cancelado', recebendo: 'Recebendo blocos'
};
const ETAPAS = {
  processamento_foto: 'processamento da foto', compressao_video: 'compressão do vídeo', envio_telegram: 'envio ao Telegram',
  equipamento: 'leitura do equipamento', recuperacao: 'recuperação após reinício'
};
const ICONE = { foto: '🖼️', video: '🎬', texto: '💬' };

// ───────────── Desenho ─────────────
function barra(pct, classe = '') {
  return `<div class="mini-bar ${classe}"><div class="mini-bar-fill" style="width:${Math.max(0, Math.min(100, pct || 0))}%"></div></div>`;
}

function linhaProcessamento(item) {
  if (item.tipo === 'texto') return '';
  const ativo = item.status === 'em_processamento';
  let info = ativo ? `${item.progressoProcessamento}%` : (item.progressoProcessamento >= 100 ? `✓ ${duracao(item.processamentoMs)}` : 'aguardando');
  if (ativo && item.tentativaCompressao) info += ` · tentativa ${item.tentativaCompressao}/${item.totalCompressao}`;
  if (ativo && item.restanteProcessamentoS != null) info += ` · restam ~${duracao(item.restanteProcessamentoS * 1000)}`;
  return `<div class="file-line"><span>Processamento</span>${barra(item.progressoProcessamento)}<small>${esc(info)}</small></div>`;
}

function linhaEnvio(item) {
  const ativo = item.status === 'enviando';
  let info = item.status === 'concluido' ? `✓ ${duracao(item.envioMs)}` : (ativo ? `${item.progressoEnvio}%` : 'aguardando');
  if (ativo && item.totalBytes) info += ` · ${tamanho(item.enviadoBytes)} de ${tamanho(item.totalBytes)}`;
  if (ativo && item.velocidadeBps) info += ` · ${tamanho(item.velocidadeBps)}/s`;
  if (ativo && item.restanteEnvioS != null) info += ` · restam ~${duracao(item.restanteEnvioS * 1000)}`;
  return `<div class="file-line"><span>Envio</span>${barra(item.progressoEnvio, item.status === 'concluido' ? 'ok' : '')}<small>${esc(info)}</small></div>`;
}

function linhaBlocos(item) {
  if (!item.blocosTotal) return '';
  return `<div class="file-line"><span>Blocos</span>${barra((item.blocosConcluidos / item.blocosTotal) * 100, item.blocosPendentes ? '' : 'ok')}<small>${item.blocosConcluidos} concluídos · ${item.blocosPendentes} pendentes</small></div>`;
}

function acoesDoArquivo(item, trabalho) {
  if (ANDAMENTO.includes(trabalho.status) && trabalho.status !== 'fila') return '';
  const botoes = [];
  if (item.tipo !== 'texto') botoes.push(`<button type="button" class="secondary" data-acao="reprocessar" data-item="${item.id}">Reprocessar</button>`);
  botoes.push(`<button type="button" class="secondary" data-acao="reenviar" data-item="${item.id}">Reenviar</button>`);
  botoes.push(`<button type="button" class="secondary" data-acao="tentativas" data-item="${item.id}">Tentativas</button>`);
  return botoes.join('');
}

function htmlTentativas(itemId) {
  if (!tentativasAbertas.has(itemId)) return '';
  const linhas = tentativasAbertas.get(itemId);
  if (!linhas.length) return '<div class="file-tentativas">Nenhuma tentativa registrada ainda.</div>';
  return `<div class="file-tentativas">${linhas.map((t) => `<div class="tentativa ${t.resultado}"><time>${esc(horaLog(t.iniciado_em))}</time><span>${esc(ETAPAS[t.etapa] || t.etapa)}</span><b>${t.resultado === 'ok' ? 'ok' : 'erro'}</b><small>${esc(duracao(t.duracao_ms))}${t.erro ? ` · ${esc(t.erro)}` : ''}</small></div>`).join('')}</div>`;
}

function htmlArquivo(item, trabalho) {
  const detalhes = [item.formato && item.formato.toUpperCase(), item.largura && item.altura ? `${item.largura}×${item.altura}` : null, item.duracaoS ? `${Math.round(item.duracaoS)} s` : null].filter(Boolean).join(' · ');
  return `
    <div class="file-row st-${item.status}">
      <div class="file-main">
        <strong>${ICONE[item.tipo] || '📄'} ${esc(item.rotulo)}</strong>
        <small>${esc(item.nome || '')}</small>${detalhes ? `<small>${esc(detalhes)}</small>` : ''}
      </div>
      <div class="file-sizes"><small>Original</small><b>${tamanho(item.tamanhoOriginal)}</b><small>Processado</small><b>${tamanho(item.tamanhoProcessado)}</b></div>
      <div class="file-prog">${linhaProcessamento(item)}${item.tipo === 'texto' ? '' : linhaEnvio(item)}${linhaBlocos(item)}</div>
      <div class="file-meta"><small>Tentativas</small><b>${item.tentativas}</b><small>Proc./Envio</small><b>${duracao(item.processamentoMs)} / ${duracao(item.envioMs)}</b></div>
      <div class="file-status"><span class="chip-st st-${item.status}">${esc(STATUS_ARQUIVO[item.status] || item.status)}</span>
        ${item.erro ? `<small class="file-erro">${item.etapaFalha ? `Etapa: ${esc(ETAPAS[item.etapaFalha] || item.etapaFalha)}. ` : ''}${esc(item.erro)}</small>` : ''}</div>
      <div class="file-actions">${acoesDoArquivo(item, trabalho)}</div>
      ${htmlTentativas(item.id)}
    </div>`;
}

function acoesDoTrabalho(trabalho) {
  const b = (acao, texto, classe = 'secondary') => `<button type="button" class="${classe}" data-acao="${acao}" data-job="${trabalho.id}">${texto}</button>`;
  if (['processando', 'enviando'].includes(trabalho.status)) return b('pausar', '⏸ Pausar') + b('cancelar', 'Cancelar', 'danger');
  if (trabalho.status === 'fila') return b('pausar', '⏸ Pausar') + b('cancelar', 'Cancelar', 'danger');
  if (trabalho.status === 'pausado') return b('retomar', '▶ Retomar') + b('cancelar', 'Cancelar', 'danger');
  if (trabalho.status === 'falhou') return b('retomar', '▶ Retomar de onde parou') + b('reiniciar', 'Reiniciar do zero');
  return b('reiniciar', 'Reiniciar envio');
}

// Envios em andamento, pausados ou com falha abrem sozinhos; na fila ou concluídos ficam fechados.
const abertoPorPadrao = (trabalho) => ['processando', 'enviando', 'pausado', 'falhou'].includes(trabalho.status);

function progressoGeral(trabalho) {
  if (trabalho.status === 'concluido') return 100;
  const itens = trabalho.itens.filter((item) => item.status !== 'cancelado');
  if (!itens.length) return 0;
  const soma = itens.reduce((total, item) => {
    if (item.status === 'concluido') return total + 100;
    return total + (item.tipo === 'texto' ? item.progressoEnvio : (item.progressoProcessamento + item.progressoEnvio) / 2);
  }, 0);
  return Math.floor(soma / itens.length);
}

function htmlTrabalho(trabalho) {
  const ativo = ANDAMENTO.includes(trabalho.status);
  const log = trabalho.log || [];
  const chaveLog = `log-${trabalho.id}`;
  const chave = `job-${trabalho.id}`;
  const aberto = preferencias.has(chave) ? preferencias.get(chave) : abertoPorPadrao(trabalho);
  const erro = trabalho.status === 'falhou'
    ? `<div class="erro-box"><b>Falhou na etapa: ${esc(ETAPAS[trabalho.etapaFalha] || trabalho.etapaFalha || 'envio')}.</b> ${esc(trabalho.erro || '')}<br><small>Nada ficou publicado pela metade no Telegram: ao retomar, fotos e vídeo vão juntos. Use "Retomar de onde parou".</small></div>`
    : '';
  const concluidos = trabalho.itens.filter((item) => item.status === 'concluido').length;
  const pct = progressoGeral(trabalho);
  const posicao = trabalho.status === 'fila' && trabalho.posicao ? ` (${trabalho.posicao}º)` : '';
  const pontos = trabalho.itens.map((item) => `<span class="dot st-${esc(item.status)}" title="${esc(item.rotulo)}: ${esc(STATUS_ARQUIVO[item.status] || item.status)}">${ICONE[item.tipo] || '📄'}</span>`).join('');
  return `
    <details class="queue-job status-${trabalho.status}" data-chave="${chave}" ${aberto ? 'open' : ''}>
      <summary class="queue-job-summary">
        <div class="queue-job-head">
          <div class="queue-job-title"><strong>${esc(trabalho.titulo)}</strong><small>${esc(trabalho.detalhe || '')}</small></div>
          <div class="queue-job-resumo">
            <span class="dots">${pontos}</span>
            <span class="queue-chip">${esc(STATUS_TRABALHO[trabalho.status] || trabalho.status)}${posicao}</span>
          </div>
        </div>
        <div class="summary-progress"><div class="mini-bar ${trabalho.status === 'concluido' ? 'ok' : ''}"><div class="mini-bar-fill" style="width:${pct}%"></div></div><small>${pct}% · ${concluidos}/${trabalho.itens.length} arquivo(s)${ativo && trabalho.status !== 'fila' ? ` · ${duracao(trabalho.totalMs)}` : ''}</small></div>
      </summary>
      <div class="queue-job-body">
        <small class="job-meta">${esc(trabalho.codigo)} · tentativa ${trabalho.tentativas || 0} · início ${esc(dataHora(trabalho.iniciadoEm || trabalho.criadoEm))}${trabalho.concluidoEm ? ` · fim ${esc(dataHora(trabalho.concluidoEm))}` : ''} · tempo ${duracao(trabalho.totalMs)}</small>
        ${erro}
        <div class="file-list">${trabalho.itens.map((item) => htmlArquivo(item, trabalho)).join('')}</div>
        <div class="queue-actions">${acoesDoTrabalho(trabalho)}</div>
        <details class="queue-log-box" data-chave="${chaveLog}" ${abertos.has(chaveLog) ? 'open' : ''}>
          <summary>Log do envio (${log.length})</summary>
          <div class="queue-log">${log.map((l) => `<div class="queue-log-line nivel-${esc(l.nivel)}"><time>${esc(horaLog(l.t))}</time><span>${esc(l.msg)}</span></div>`).join('')}</div>
        </details>
      </div>
    </details>`;
}

function htmlRecebimento(recebimento) {
  const pct = recebimento.blocosTotal ? Math.round((recebimento.concluidos / recebimento.blocosTotal) * 100) : 0;
  return `
    <article class="queue-job recebimento-card status-${recebimento.status === 'concluido' ? 'concluido' : (recebimento.status === 'falhou' ? 'erro' : 'enviando')}">
      <div class="queue-job-head">
        <div class="queue-job-title"><strong>🎬 ${esc(recebimento.nome)}</strong>
          <small class="job-meta">${esc(recebimento.id)} · ${tamanho(recebimento.tamanho)} · ${esc(dataHora(recebimento.criadoEm))}</small></div>
        <span class="chip-st st-${esc(recebimento.status)}">${esc(STATUS_ARQUIVO[recebimento.status] || recebimento.status)}</span>
      </div>
      <div class="file-line"><span>Blocos</span>${barra(pct, recebimento.status === 'concluido' ? 'ok' : '')}<small>${recebimento.concluidos} de ${recebimento.blocosTotal} concluídos · ${recebimento.pendentes} pendentes${recebimento.comErro ? ` · ${recebimento.comErro} com erro` : ''}</small></div>
      ${recebimento.erro ? `<small class="file-erro">${esc(recebimento.erro)}</small>` : ''}
    </article>`;
}

function passaNoFiltro(trabalho) {
  if (filtro === 'andamento') return ANDAMENTO.includes(trabalho.status);
  if (filtro === 'pausado') return trabalho.status === 'pausado';
  if (filtro === 'concluido') return trabalho.status === 'concluido';
  if (filtro === 'falhou') return trabalho.status === 'falhou';
  return true;
}

function desenharRecebimentos() {
  if (!dados) return;
  const recebimentos = dados.recebimentos || [];
  const visiveis = mostrarTodosRecebimentos ? recebimentos : recebimentos.slice(0, 5);
  const html = visiveis.length ? visiveis.map(htmlRecebimento).join('') : '<div class="empty-state">Nenhum vídeo foi recebido em blocos ainda.</div>';
  totalRecebimentos.textContent = recebimentos.length
    ? `${mostrarTodosRecebimentos ? 'Mostrando todos' : `Mostrando ${visiveis.length} dos ${recebimentos.length}`} recebimentos`
    : 'Nenhum recebimento';
  toggleRecebimentos.hidden = recebimentos.length <= 5;
  toggleRecebimentos.textContent = mostrarTodosRecebimentos ? 'Mostrar menos' : `Ver todos (${recebimentos.length})`;
  if (html !== ultimoHtmlRecebimentos) {
    ultimoHtmlRecebimentos = html;
    listaRecebimentos.innerHTML = html;
  }
}

function desenhar() {
  if (!dados) return;
  const por = dados.resumo.trabalhos;
  document.querySelector('#resumo-fila').textContent = por.fila || 0;
  document.querySelector('#resumo-andamento').textContent = (por.processando || 0) + (por.enviando || 0);
  document.querySelector('#resumo-pausados').textContent = por.pausado || 0;
  document.querySelector('#resumo-concluidos').textContent = por.concluido || 0;
  document.querySelector('#resumo-falhas').textContent = por.falhou || 0;
  const visiveis = dados.trabalhos.filter(passaNoFiltro);
  const html = visiveis.length
    ? visiveis.map(htmlTrabalho).join('')
    : `<div class="empty-state">${filtro === 'todos' ? 'Nenhum envio ainda. Use o botão Telegram em Gerenciar equipamentos e o envio aparece aqui.' : 'Nenhum envio neste filtro.'}</div>`;
  if (html !== ultimoHtml) {
    ultimoHtml = html;
    lista.innerHTML = html;
  }
  desenharRecebimentos();
}

toggleRecebimentos.onclick = () => {
  mostrarTodosRecebimentos = !mostrarTodosRecebimentos;
  ultimoHtmlRecebimentos = '';
  desenharRecebimentos();
};

// ───────────── Ações (delegação de eventos: sobrevive às atualizações da tela) ─────────────
document.addEventListener('toggle', (evento) => {
  const chave = evento.target?.dataset?.chave;
  if (!chave) return;
  if (chave.startsWith('job-')) {
    preferencias.set(chave, evento.target.open);
    return;
  }
  if (evento.target.open) abertos.add(chave);
  else abertos.delete(chave);
}, true);

const CONFIRMACOES = {
  cancelar: 'Cancelar este envio? O que já chegou ao Telegram continua lá.',
  reiniciar: 'Reiniciar do zero? A versão anterior será apagada do Telegram e tudo será enviado de novo.',
  reprocessar: 'Reprocessar este arquivo (apaga a cópia leve e a mensagem dele no Telegram, e refaz)?'
};

document.addEventListener('click', async (evento) => {
  const botao = evento.target.closest('[data-acao]');
  if (!botao) return;
  const { acao, job, item } = botao.dataset;
  if (CONFIRMACOES[acao] && !window.confirm(CONFIRMACOES[acao])) return;
  try {
    if (acao === 'tentativas') {
      if (tentativasAbertas.has(Number(item))) tentativasAbertas.delete(Number(item));
      else tentativasAbertas.set(Number(item), await requisicao(`/api/envios/arquivos/${item}/tentativas`));
    } else if (job) {
      mostrarMensagem((await requisicao(`/api/envios/trabalhos/${job}/${acao}`, { method: 'POST' })).mensagem);
    } else {
      mostrarMensagem((await requisicao(`/api/envios/arquivos/${item}/${acao}`, { method: 'POST' })).mensagem);
    }
    await atualizar();
  } catch (erro) {
    mostrarMensagem(erro.message, 'error');
  }
});

document.querySelector('#limpar-historico').onclick = async () => {
  if (!window.confirm('Limpar o histórico (concluídos, com falha e cancelados)? O que está na fila ou em andamento fica.')) return;
  try {
    mostrarMensagem((await requisicao('/api/envios/historico', { method: 'DELETE' })).mensagem);
    await atualizar();
  } catch (erro) {
    mostrarMensagem(erro.message, 'error');
  }
};

botoesFiltro.forEach((botao) => {
  botao.onclick = () => {
    filtro = botao.dataset.filtro;
    botoesFiltro.forEach((outro) => outro.classList.toggle('is-active', outro === botao));
    ultimoHtml = '';
    desenhar();
  };
});

async function atualizar() {
  clearTimeout(temporizador);
  let ativo = false;
  try {
    dados = await requisicao('/api/envios/central');
    for (const id of [...tentativasAbertas.keys()]) tentativasAbertas.set(id, await requisicao(`/api/envios/arquivos/${id}/tentativas`).catch(() => tentativasAbertas.get(id)));
    desenhar();
    ativo = dados.trabalhos.some((trabalho) => ANDAMENTO.includes(trabalho.status));
    indicadorAoVivo.textContent = '● ao vivo';
    indicadorAoVivo.classList.remove('offline');
  } catch {
    indicadorAoVivo.textContent = '● sem conexão';
    indicadorAoVivo.classList.add('offline');
  }
  temporizador = setTimeout(atualizar, document.hidden ? 5000 : (ativo ? 1000 : 3000));
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) atualizar(); });
atualizar();
