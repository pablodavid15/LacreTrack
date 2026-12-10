// Comunicação com o servidor com mensagens claras (nunca "Unexpected token < in JSON"), tentativas
// automáticas quando a conexão cai e verificação de arquivos que ficaram indisponíveis.
(function () {
  class ErroDeRede extends Error {
    constructor(mensagem, extra = {}) {
      super(mensagem);
      this.name = 'ErroDeRede';
      Object.assign(this, extra);
    }
  }

  const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const SEM_CONEXAO = 'Sem conexão com o servidor. Confira se o LacreTrack está ligado e se o Wi-Fi/rede está funcionando.';
  const CONEXAO_CAIU = 'A conexão caiu durante o envio.';

  function mensagemPorStatus(status) {
    if (status === 413) return 'O arquivo é maior do que o servidor aceita.';
    if (status === 408 || status === 504) return 'O servidor demorou demais para responder. Tente novamente.';
    if (status === 502 || status === 503) return 'O servidor não está respondendo agora. Aguarde um instante e tente novamente.';
    if (status === 404) return 'O endereço pedido não foi encontrado no servidor (talvez a página esteja desatualizada: use Ctrl+F5).';
    if (status === 401 || status === 403) return 'O servidor não permitiu esta operação.';
    if (status >= 500) return 'O servidor encontrou um erro ao processar o pedido.';
    return `O servidor respondeu algo inesperado (código ${status}).`;
  }

  // Lê o corpo da resposta com segurança: se não for JSON, devolve uma mensagem em português.
  function interpretar(status, texto) {
    const ok = status >= 200 && status < 300;
    if (!texto || !texto.trim()) {
      return { ok, status, dados: {}, mensagem: ok ? '' : mensagemPorStatus(status) };
    }
    try {
      const dados = JSON.parse(texto);
      return { ok, status, dados, mensagem: ok ? '' : (dados.erro || mensagemPorStatus(status)) };
    } catch {
      return { ok, status, dados: {}, mensagem: ok ? 'O servidor respondeu em um formato inesperado. Atualize a página (Ctrl+F5).' : mensagemPorStatus(status) };
    }
  }

  async function lerResposta(resposta) {
    return interpretar(resposta.status, await resposta.text().catch(() => ''));
  }

  // fetch + JSON com erros claros. Devolve os dados ou lança Error com a mensagem para o usuário.
  async function requisicao(url, opcoes) {
    let resposta;
    try {
      resposta = await fetch(url, opcoes);
    } catch {
      throw new ErroDeRede(SEM_CONEXAO, { rede: true });
    }
    const resultado = await lerResposta(resposta);
    if (!resultado.ok) throw Object.assign(new Error(resultado.mensagem), { status: resultado.status, dados: resultado.dados });
    return resultado.dados;
  }

  async function esperarConexao() {
    if (navigator.onLine !== false) return;
    await new Promise((resolve) => {
      window.addEventListener('online', resolve, { once: true });
      setTimeout(resolve, 5 * 60 * 1000);
    });
  }

  // Envia um formulário (com arquivos) mostrando o progresso do upload. Se a conexão cair, tenta de
  // novo sozinho (o chamador manda um token para o servidor não cadastrar duas vezes).
  function enviarFormulario(url, metodo, corpo, { aoProgresso, aoTentar, tentativas = 3 } = {}) {
    const uma = () => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(metodo, url);
      xhr.upload.onprogress = (evento) => {
        if (evento.lengthComputable) aoProgresso?.({ enviado: evento.loaded, total: evento.total });
      };
      xhr.onload = () => {
        const resultado = interpretar(xhr.status, xhr.responseText);
        if (resultado.ok) return resolve(resultado.dados);
        return reject(Object.assign(new Error(resultado.mensagem), { status: xhr.status, dados: resultado.dados }));
      };
      xhr.onerror = () => reject(new ErroDeRede(`${CONEXAO_CAIU} Verifique o Wi-Fi/rede.`, { rede: true }));
      xhr.onabort = () => reject(new ErroDeRede('O envio foi cancelado.', { rede: true }));
      xhr.ontimeout = () => reject(new ErroDeRede('O envio demorou demais e foi interrompido.', { rede: true }));
      xhr.send(corpo);
    });
    return (async () => {
      for (let tentativa = 1; ; tentativa += 1) {
        try {
          return await uma();
        } catch (erro) {
          if (!erro.rede || tentativa >= tentativas) throw erro;
          const espera = 2000 * tentativa;
          aoTentar?.({ tentativa, total: tentativas, espera });
          await esperarConexao();
          await esperar(espera);
        }
      }
    })();
  }

  // Confirma que o arquivo escolhido ainda pode ser lido: ele pode ter sido movido, apagado, estar
  // aberto em outro programa ou ser um arquivo de nuvem ainda não baixado.
  async function verificarArquivo(arquivo, { lerTudo = false } = {}) {
    try {
      if (!arquivo.size) throw Object.assign(new Error('vazio'), { name: 'ArquivoVazio' });
      if (lerTudo) {
        await arquivo.arrayBuffer();
      } else {
        await arquivo.slice(0, 65536).arrayBuffer();
        if (arquivo.size > 65536) await arquivo.slice(arquivo.size - 65536).arrayBuffer();
      }
    } catch (erro) {
      throw new ErroDeRede(motivoDoArquivo(erro), { arquivo: true, tipoErro: erro.name });
    }
  }

  function motivoDoArquivo(erro) {
    const nome = erro?.name;
    if (nome === 'ArquivoVazio') return 'o arquivo está vazio (0 bytes)';
    if (nome === 'NotFoundError') return 'o arquivo foi movido, renomeado ou apagado depois de escolhido';
    if (nome === 'NotReadableError') return 'o arquivo ficou indisponível (está aberto em outro programa, ainda não foi baixado da nuvem ou o acesso foi negado)';
    if (nome === 'SecurityError') return 'o navegador não tem permissão para ler o arquivo';
    return 'não foi possível ler o arquivo';
  }

  window.Rede = { ErroDeRede, requisicao, lerResposta, interpretar, enviarFormulario, verificarArquivo, motivoDoArquivo, mensagemPorStatus, SEM_CONEXAO };
}());
