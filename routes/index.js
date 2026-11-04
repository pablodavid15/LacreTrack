const express = require('express');

// Rotas gerais da API. As rotas de equipamentos ficam em um módulo separado.
const router = express.Router();

router.get('/', (_req, res) => {
  res.json({
    nome: 'LacreTrack API',
    status: 'online',
    recursos: []
  });
});

module.exports = router;
