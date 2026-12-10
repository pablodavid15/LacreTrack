const path = require('node:path');

// Por padrão, preserva a estrutura atual. Instâncias no mesmo servidor podem
// apontar para pastas de dados diferentes usando LACRETRACK_DATA_DIR.
const caminhoConfigurado = process.env.LACRETRACK_DATA_DIR?.trim();
const dataDirectory = path.resolve(
  caminhoConfigurado || path.join(__dirname, '..', 'data')
);

module.exports = {
  dataDirectory,
  databasePath: path.join(dataDirectory, 'lacretrack.db'),
  uploadsDirectory: path.join(dataDirectory, 'uploads'),
  telegramCacheDirectory: path.join(dataDirectory, 'cache-telegram'),
  receiptsDirectory: path.join(dataDirectory, 'recebimentos'),
  logsDirectory: path.join(dataDirectory, 'logs')
};
