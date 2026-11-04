const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3').verbose();

// Dados persistentes ficam fora do código para não serem enviados ao Git.
const dataDirectory = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDirectory, { recursive: true });

const database = new sqlite3.Database(path.join(dataDirectory, 'lacretrack.db'));

database.serialize(() => {
  // Tabela legada mantida para compatibilidade com instalações antigas.
  database.run(`
    CREATE TABLE IF NOT EXISTS equipamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      codigo TEXT NOT NULL UNIQUE,
      nome TEXT NOT NULL,
      observacoes TEXT,
      criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      atualizado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  database.run(`
    CREATE TABLE IF NOT EXISTS modelos_equipamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL UNIQUE,
      tem_caixa_comando INTEGER NOT NULL DEFAULT 0 CHECK (tem_caixa_comando IN (0, 1)),
      tem_parte_mecanica INTEGER NOT NULL DEFAULT 0 CHECK (tem_parte_mecanica IN (0, 1)),
      tem_painel_eletrico INTEGER NOT NULL DEFAULT 0 CHECK (tem_painel_eletrico IN (0, 1)),
      tem_caixa_sensor INTEGER NOT NULL DEFAULT 0 CHECK (tem_caixa_sensor IN (0, 1)),
      tem_sensor INTEGER NOT NULL DEFAULT 0 CHECK (tem_sensor IN (0, 1)),
      criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Clientes agrupam conjuntos; conjuntos agrupam os equipamentos cadastrados.
  database.run(`
    CREATE TABLE IF NOT EXISTS clientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      codigo TEXT NOT NULL UNIQUE,
      criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  database.run(`
    CREATE TABLE IF NOT EXISTS conjuntos_equipamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente_id INTEGER NOT NULL,
      nome TEXT,
      codigo TEXT NOT NULL UNIQUE,
      criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (cliente_id) REFERENCES clientes (id)
    )
  `);

  database.run(`
    CREATE TABLE IF NOT EXISTS equipamentos_cadastrados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      modelo_id INTEGER NOT NULL,
      cliente_id INTEGER,
      conjunto_id INTEGER,
      caixa_comando TEXT,
      parte_mecanica TEXT,
      painel_eletrico TEXT,
      caixa_sensor TEXT,
      sensor TEXT,
      observacoes TEXT,
      foto_url TEXT,
      foto_caixa_url TEXT,
      foto_mecanica_url TEXT,
      foto_painel_url TEXT,
      foto_caixa_sensor_url TEXT,
      foto_sensor_url TEXT,
      video_url TEXT,
      telegram_message_ids TEXT,
      criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (modelo_id) REFERENCES modelos_equipamentos (id)
      ,FOREIGN KEY (cliente_id) REFERENCES clientes (id)
    )
  `);

  // Migrações incrementais permitem atualizar instalações existentes sem apagar dados.
  database.all('PRAGMA table_info(equipamentos_cadastrados)', (error, columns) => {
    if (error) {
      console.error('Não foi possível verificar a estrutura dos equipamentos:', error.message);
      return;
    }

    const nomes = columns.map((column) => column.name);
    const codigo = columns.find((column) => column.name === 'codigo');
    if (codigo) {
      database.run('ALTER TABLE equipamentos_cadastrados RENAME TO equipamentos_cadastrados_antiga');
      database.run(`
        CREATE TABLE equipamentos_cadastrados (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          modelo_id INTEGER NOT NULL,
          caixa_comando TEXT,
          parte_mecanica TEXT,
          observacoes TEXT,
          foto_url TEXT,
          video_url TEXT,
          criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (modelo_id) REFERENCES modelos_equipamentos (id)
        )
      `);
      database.run(`
        INSERT INTO equipamentos_cadastrados
          (id, modelo_id, caixa_comando, parte_mecanica, observacoes, foto_url, video_url, criado_em)
        SELECT id, modelo_id, caixa_comando, parte_mecanica, observacoes, foto_url, video_url, criado_em
        FROM equipamentos_cadastrados_antiga
      `);
      database.run('DROP TABLE equipamentos_cadastrados_antiga');
      return;
    }
    if (!nomes.includes('foto_url')) {
      database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN foto_url TEXT');
    }
    if (!nomes.includes('foto_caixa_url')) {
      database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN foto_caixa_url TEXT');
    }
    if (!nomes.includes('foto_mecanica_url')) {
      database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN foto_mecanica_url TEXT');
    }
    if (!nomes.includes('telegram_message_ids')) {
      database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN telegram_message_ids TEXT');
    }
    if (!nomes.includes('cliente_id')) {
      database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN cliente_id INTEGER');
    }
    if (!nomes.includes('conjunto_id')) {
      database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN conjunto_id INTEGER');
    }
    if (!nomes.includes('video_url')) {
      database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN video_url TEXT');
    }
    if (!nomes.includes('foto_painel_url')) database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN foto_painel_url TEXT');
    if (!nomes.includes('foto_caixa_sensor_url')) database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN foto_caixa_sensor_url TEXT');
    if (!nomes.includes('foto_sensor_url')) database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN foto_sensor_url TEXT');
    if (!nomes.includes('painel_eletrico')) database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN painel_eletrico TEXT');
    if (!nomes.includes('caixa_sensor')) database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN caixa_sensor TEXT');
    if (!nomes.includes('sensor')) database.run('ALTER TABLE equipamentos_cadastrados ADD COLUMN sensor TEXT');
  });

  database.all('PRAGMA table_info(modelos_equipamentos)', (error, columns) => {
    if (error) return;
    const nomes = columns.map((column) => column.name);
    for (const nome of ['tem_painel_eletrico', 'tem_caixa_sensor', 'tem_sensor']) {
      if (!nomes.includes(nome)) {
        database.run(`ALTER TABLE modelos_equipamentos ADD COLUMN ${nome} INTEGER NOT NULL DEFAULT 0`);
      }
    }
  });
});

module.exports = database;
