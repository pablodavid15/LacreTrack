const express = require('express');

const router = express.Router();

router.get('/', (_req, res) => {
  res.json({
    nome: 'LacreTrack API',
    status: 'online',
    recursos: []
  });
});

module.exports = router;
