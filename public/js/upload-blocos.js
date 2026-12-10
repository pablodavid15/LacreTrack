// Envio de vídeos grandes em blocos independentes e retomáveis (cadastro de equipamento).
// O servidor confere o tamanho exato de cada bloco, junta na ordem e só então libera o vídeo.
// Se a internet cair, só os blocos que faltam são enviados (inclusive depois de fechar e reabrir
// a página, escolhendo o mesmo arquivo).
(function () {
  const TAMANHO_BLOCO = 4 * 1024 * 1024;
  const MINIMO_PARA_BLOCOS = 8 * 1024 * 1024;

  const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function esperarConexao() {
    if (navigator.onLine !== false) return;
    await new Promise((resolve) => {
      window.addEventListener('online', resolve, { once: true });
      setTimeout(resolve, 10 * 60 * 1000);
    });
  }

  const interromper = (sinal) => {
    if (sinal?.aborted) throw Object.assign(new Error('Envio cancelado.'), { name: 'AbortError', definitivo: true });
  };

  // Falha de conexão (fetch sem resposta) vira mensagem clara.
  const traduzir = (erro, nome) => (erro instanceof TypeError
    ? Object.assign(new Error(`A conexão caiu durante o envio do vídeo "${nome}". O que já subiu não se perde: escolha o mesmo arquivo para continuar de onde parou.`), { rede: true })
    : erro);

  // Repete o pedido quando a conexão cai (com espera crescente); erro 4xx de verdade não se repete.
  async function comRetentativas(tarefa, aoEspera, tentativas = 8) {
    for (let tentativa = 1; ; tentativa += 1) {
      try {
        return await tarefa();
      } catch (erro) {
        if (erro.definitivo || tentativa >= tentativas) throw erro;
        const espera = Math.min(15000, 1000 * 2 ** (tentativa - 1));
        aoEspera?.({ tentativa, espera, erro });
        await esperarConexao();
        await esperar(espera);
      }
    }
  }

  // Envia o vídeo e devolve { id, url, tamanho } (id = código do recebimento).
  async function enviarVideoEmBlocos(arquivo, { aoProgresso, aoEspera, aoIniciar, sinal, identificador = '' } = {}) {
    // O identificador do navegador evita que duas pessoas enviando o mesmo arquivo se misturem.
    const fingerprint = `${identificador}|${arquivo.name}|${arquivo.size}|${arquivo.lastModified}`;
    const inicio = await comRetentativas(async () => {
      interromper(sinal);
      const resposta = await fetch('/api/envios/recebimentos', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: sinal,
        body: JSON.stringify({ nome: arquivo.name, tamanho: arquivo.size, mime: arquivo.type, fingerprint, tamanhoBloco: TAMANHO_BLOCO })
      });
      const corpo = await window.Rede.lerResposta(resposta);
      if (!corpo.ok) throw Object.assign(new Error(corpo.mensagem), { definitivo: corpo.status < 500 });
      return corpo.dados;
    }, aoEspera).catch((erro) => { throw traduzir(erro, arquivo.name); });
    aoIniciar?.(inicio.id);

    const feitos = new Set(inicio.concluidos);
    const comeco = Date.now();
    let bytesNestaSessao = 0;
    const relatar = () => {
      const bytesFeitos = Math.min(arquivo.size, feitos.size * inicio.tamanhoBloco);
      const segundos = (Date.now() - comeco) / 1000;
      const velocidade = segundos > 1 && bytesNestaSessao ? bytesNestaSessao / segundos : null;
      aoProgresso?.({
        feitos: feitos.size, total: inicio.blocosTotal, bytes: bytesFeitos, totalBytes: arquivo.size,
        retomado: inicio.retomado, velocidadeBps: velocidade, restanteS: velocidade ? (arquivo.size - bytesFeitos) / velocidade : null
      });
    };
    relatar();

    for (let indice = 0; indice < inicio.blocosTotal; indice += 1) {
      if (feitos.has(indice)) continue;
      interromper(sinal);
      const bloco = arquivo.slice(indice * inicio.tamanhoBloco, Math.min(arquivo.size, (indice + 1) * inicio.tamanhoBloco));
      let buffer;
      try {
        buffer = await bloco.arrayBuffer();
      } catch (erro) {
        // O arquivo sumiu, foi movido ou ficou travado no meio do envio. O que já subiu fica guardado.
        throw Object.assign(new Error(`O vídeo "${arquivo.name}" ficou indisponível durante o envio: ${window.Rede.motivoDoArquivo(erro)}. Escolha o arquivo de novo e o envio continua de onde parou.`), { definitivo: true, arquivo: true });
      }
      await comRetentativas(async () => {
        interromper(sinal);
        const resposta = await fetch(`/api/envios/recebimentos/${inicio.id}/blocos/${indice}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: buffer, signal: sinal
        });
        if (!resposta.ok) {
          const corpo = await window.Rede.lerResposta(resposta);
          // 422 = o bloco chegou incompleto: é só enviar de novo.
          throw Object.assign(new Error(corpo.mensagem), { definitivo: corpo.status !== 422 && corpo.status < 500 });
        }
      }, aoEspera).catch((erro) => { throw traduzir(erro, arquivo.name); });
      feitos.add(indice);
      bytesNestaSessao += buffer.byteLength;
      relatar();
    }

    return comRetentativas(async () => {
      interromper(sinal);
      const resposta = await fetch(`/api/envios/recebimentos/${inicio.id}/finalizar`, { method: 'POST', signal: sinal });
      const corpo = await window.Rede.lerResposta(resposta);
      if (!corpo.ok) throw Object.assign(new Error(corpo.mensagem), { definitivo: corpo.status < 500 && corpo.status !== 422 });
      return corpo.dados;
    }, aoEspera, 3).catch((erro) => { throw traduzir(erro, arquivo.name); });
  }

  window.UploadBlocos = { enviarVideoEmBlocos, MINIMO_PARA_BLOCOS };
}());
