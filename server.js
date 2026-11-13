require('dotenv').config();

// Ponto de entrada da aplicação: configura o Express, arquivos estáticos,
// APIs e o tratamento centralizado de erros.
const express = require('express');
const os = require('node:os');
const path = require('node:path');
const db = require('./database/db');
const apiRoutes = require('./routes');
const equipamentosRoutes = require('./routes/equipamentos');

const app = express();
// O servidor aceita PORT pelo .env para funcionar tanto no PC quanto no Raspberry.
const port = process.env.PORT || 3000;
const usarCores = Boolean(process.stdout.isTTY && !process.env.NO_COLOR);

const cores = {
  reset: '\x1b[0m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  gray: '\x1b[90m',
  bold: '\x1b[1m'
};

function colorir(cor, texto) {
  // Mantém os logs legíveis em terminais que não suportam códigos ANSI.
  return usarCores ? `${cores[cor]}${texto}${cores.reset}` : texto;
}

function horaAtual() {
  return new Date().toLocaleTimeString('pt-BR', { hour12: false });
}

function registrarRequisicao(req, res, next) {
  // Registra apenas falhas HTTP para evitar excesso de logs em produção.
  const inicio = Date.now();

  res.on('finish', () => {
    if (res.statusCode >= 400) {
      const ip = req.ip || req.socket.remoteAddress || 'desconhecido';
      const duracao = Date.now() - inicio;
      const emoji = res.statusCode >= 500 ? '🔴' : '🟡';
      console.error(
        `[${horaAtual()}] ${emoji} ${res.statusCode} ${req.method} ${req.originalUrl} ` +
        `(IP: ${ip} | ${duracao}ms)`
      );
    }
  });

  next();
}

// O Chrome com o DevTools aberto procura este arquivo sozinho; responder 204
// evita o aviso 404 no terminal.
app.get('/.well-known/appspecific/com.chrome.devtools.json', (_req, res) => res.sendStatus(204));
app.use(registrarRequisicao);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// O frontend é servido pelo mesmo processo que recebe os uploads e chama o Telegram.
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'data', 'uploads')));
app.use('/api', apiRoutes);
app.use('/api/equipamentos', equipamentosRoutes);

app.get('/api/status', (_req, res) => {
  // Endpoint simples usado para confirmar que o processo e o SQLite estão ativos.
  db.get('SELECT 1 AS banco_ok', (error, row) => {
    if (error) {
      return res.status(500).json({
        sistema: 'LacreTrack',
        status: 'erro',
        banco: 'indisponivel'
      });
    }

    return res.json({
      sistema: 'LacreTrack',
      status: 'online',
      banco: row ? 'conectado' : 'indisponivel',
      versao: '0.1.0',
      limiteUploadMb: Math.max(1, Number.parseInt(process.env.MAX_UPLOAD_MB || '200', 10) || 200)
    });
  });
});

app.use((error, _req, res, _next) => {
  // Converte erros de upload e falhas inesperadas em respostas compreensíveis.
  console.error(`${colorir('red', `[${horaAtual()}] 🔴 ERRO`)} ${error.message}`);
  if (error.code === 'LIMIT_FILE_SIZE') {
    const limite = Math.max(1, Number.parseInt(process.env.MAX_UPLOAD_MB || '200', 10) || 200);
    return res.status(413).json({ erro: `Cada arquivo pode ter no máximo ${limite} MB.` });
  }
  if (error.message && error.message.startsWith('Envie uma imagem')) {
    return res.status(400).json({ erro: error.message });
  }
  return res.status(500).json({ erro: 'Não foi possível concluir o upload.' });
});

if (require.main === module) {
  app.listen(port, () => {
    console.log('');
    console.log(colorir('bold', '🚀 === LacreTrack iniciado ==='));
    console.log(`💻 Acesso local: ${colorir('cyan', `http://localhost:${port}`)}`);
    const interfaces = Object.values(os.networkInterfaces())
      .flat()
      .filter((interfaceInfo) => interfaceInfo && interfaceInfo.family === 'IPv4' && !interfaceInfo.internal)
      .map((interfaceInfo) => interfaceInfo.address);
    console.log(`🌐 Acesso pela rede: ${colorir('cyan', interfaces.length ? interfaces.map((ip) => `http://${ip}:${port}`).join(', ') : 'nenhum IP de rede encontrado')}`);
    console.log(colorir('gray', '📋 O terminal mostra apenas movimentações importantes e erros.'));
    console.log('');
  });
}

module.exports = app;
