// Acesso ao SQLite (o mesmo banco do restante do sistema) com Promises.
const db = require('../../database/db');

const consultar = (sql, params = []) => new Promise((resolve, reject) => {
  db.all(sql, params, (erro, linhas) => (erro ? reject(erro) : resolve(linhas)));
});

const consultarUm = (sql, params = []) => new Promise((resolve, reject) => {
  db.get(sql, params, (erro, linha) => (erro ? reject(erro) : resolve(linha)));
});

const executar = (sql, params = []) => new Promise((resolve, reject) => {
  db.run(sql, params, function callback(erro) {
    return erro ? reject(erro) : resolve({ lastID: this.lastID, changes: this.changes });
  });
});

async function inserir(tabela, dados) {
  const colunas = Object.keys(dados);
  const resultado = await executar(
    `INSERT INTO ${tabela} (${colunas.join(', ')}) VALUES (${colunas.map(() => '?').join(', ')})`,
    colunas.map((coluna) => dados[coluna])
  );
  return resultado.lastID;
}

async function atualizar(tabela, id, campos) {
  const colunas = Object.keys(campos);
  if (!colunas.length) return;
  await executar(
    `UPDATE ${tabela} SET ${colunas.map((coluna) => `${coluna} = ?`).join(', ')} WHERE id = ?`,
    [...colunas.map((coluna) => campos[coluna]), id]
  );
}

async function configuracao(chave) {
  const linha = await consultarUm('SELECT valor FROM configuracoes WHERE chave = ?', [chave]).catch(() => null);
  return linha ? linha.valor : null;
}

async function salvarConfiguracao(chave, valor) {
  await executar('INSERT OR REPLACE INTO configuracoes (chave, valor) VALUES (?, ?)', [chave, String(valor)]);
}

module.exports = { db, consultar, consultarUm, executar, inserir, atualizar, configuracao, salvarConfiguracao };
