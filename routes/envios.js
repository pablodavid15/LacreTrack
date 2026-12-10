// API da Central de Envios (fila persistente, arquivos, tentativas) e do recebimento de vídeos
// em blocos retomáveis.
const express = require('express');
const orquestrador = require('../services/envios/orquestrador');
const recebimentos = require('../services/envios/recebimentos');
const fila = require('../services/envios/fila');
const registro = require('../services/envios/registro');

const router = express.Router();

// Erros "de negócio" (com status) viram resposta clara; o resto é registrado só no log local.
const tratar = (acao) => async (req, res) => {
  try {
    await acao(req, res);
  } catch (erro) {
    if (erro.status) {
      return res.status(erro.status).json({
        erro: erro.message,
        ...(erro.faltando ? { faltando: erro.faltando } : {}),
        ...(erro.indice !== undefined ? { indice: erro.indice } : {})
      });
    }
    registro.erro('Erro na API de envios', { rota: req.originalUrl, erro: erro.message });
    return res.status(500).json({ erro: 'Não foi possível concluir a operação.' });
  }
};

const ok = (res, mensagem) => res.json({ mensagem });

// ───────────── Central de Envios ─────────────
router.get('/central', tratar(async (req, res) => res.json(await orquestrador.central(Math.min(100, Number(req.query.limite) || 40)))));

router.post('/trabalhos/:id/pausar', tratar(async (req, res) => { await orquestrador.pausar(Number(req.params.id)); ok(res, 'Pausa pedida.'); }));
router.post('/trabalhos/:id/retomar', tratar(async (req, res) => { await orquestrador.retomar(Number(req.params.id)); ok(res, 'Trabalho retomado.'); }));
router.post('/trabalhos/:id/cancelar', tratar(async (req, res) => { await orquestrador.cancelar(Number(req.params.id)); ok(res, 'Cancelamento pedido.'); }));
router.post('/trabalhos/:id/reiniciar', tratar(async (req, res) => { await orquestrador.reiniciar(Number(req.params.id)); ok(res, 'Envio reiniciado do zero.'); }));
router.post('/arquivos/:id/reprocessar', tratar(async (req, res) => { await orquestrador.reprocessarArquivo(Number(req.params.id)); ok(res, 'Arquivo na fila para reprocessar.'); }));
router.post('/arquivos/:id/reenviar', tratar(async (req, res) => { await orquestrador.reenviarArquivo(Number(req.params.id)); ok(res, 'Arquivo na fila para reenviar.'); }));
router.get('/arquivos/:id/tentativas', tratar(async (req, res) => res.json(await fila.tentativasDoArquivo(Number(req.params.id)))));
router.delete('/historico', tratar(async (_req, res) => { await orquestrador.limparHistorico(); ok(res, 'Histórico limpo.'); }));

// ───────────── Recebimento de vídeos em blocos ─────────────
router.post('/recebimentos', tratar(async (req, res) => res.status(201).json(await recebimentos.iniciar(req.body || {}))));
router.get('/recebimentos/:id', tratar(async (req, res) => res.json(await recebimentos.status(req.params.id))));
router.put(
  '/recebimentos/:id/blocos/:indice',
  express.raw({ type: 'application/octet-stream', limit: '20mb' }),
  tratar(async (req, res) => {
    const conteudo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    res.json(await recebimentos.receberBloco(req.params.id, req.params.indice, conteudo));
  })
);
router.post('/recebimentos/:id/finalizar', tratar(async (req, res) => res.json(await recebimentos.finalizar(req.params.id))));
router.delete('/recebimentos/:id', tratar(async (req, res) => { await recebimentos.cancelar(req.params.id); ok(res, 'Recebimento cancelado.'); }));

module.exports = router;
