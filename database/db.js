const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3').verbose();
const { dataDirectory, databasePath } = require('../config/paths');

// Dados persistentes ficam fora do código para não serem enviados ao Git.
fs.mkdirSync(dataDirectory, { recursive: true });

const database = new sqlite3.Database(databasePath);

function executar(sql, params = []) {
  return new Promise((resolve, reject) => {
    database.run(sql, params, function (error) {
      return error ? reject(error) : resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function consultar(sql, params = []) {
  return new Promise((resolve, reject) => {
    database.all(sql, params, (error, linhas) => (error ? reject(error) : resolve(linhas)));
  });
}

function consultarUm(sql, params = []) {
  return new Promise((resolve, reject) => {
    database.get(sql, params, (error, linha) => (error ? reject(error) : resolve(linha)));
  });
}

function listarColunas(tabela) {
  return new Promise((resolve, reject) => {
    database.all(`PRAGMA table_info(${tabela})`, (error, colunas) => (error ? reject(error) : resolve(colunas)));
  });
}

// Bancos criados antes desta versão tinham UNIQUE apenas em clientes.codigo.
// O SQLite não remove essa restrição com ALTER TABLE, então a tabela é
// recriada preservando os mesmos ids (conjuntos e equipamentos continuam
// ligados aos clientes). Roda uma única vez e dentro de uma transação.
async function migrarClientesParaLocal() {
  try {
    const colunas = await listarColunas('clientes');
    if (!colunas.length || colunas.some((coluna) => coluna.name === 'local')) return;

    await executar('PRAGMA foreign_keys = OFF');
    await executar('BEGIN');
    try {
      await executar(`
        CREATE TABLE clientes_nova (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          nome TEXT NOT NULL,
          codigo TEXT NOT NULL,
          local TEXT NOT NULL DEFAULT '',
          criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE (codigo, local)
        )
      `);
      await executar(`
        INSERT INTO clientes_nova (id, nome, codigo, local, criado_em)
        SELECT id, nome, codigo, '', criado_em FROM clientes
      `);
      await executar('DROP TABLE clientes');
      await executar('ALTER TABLE clientes_nova RENAME TO clientes');
      await executar('COMMIT');
    } catch (error) {
      await executar('ROLLBACK').catch(() => {});
      throw error;
    }
  } catch (error) {
    console.error('Não foi possível atualizar a tabela de clientes:', error.message);
  }
}

// Antes, cinco partes eram fixas no código (caixa de comando, parte mecânica,
// painel elétrico, caixa do MCC e sensor), cada uma com colunas próprias.
// Agora TODAS as partes ficam na tabela partes_personalizadas e podem ser
// editadas ou excluídas. Esta migração roda uma única vez: cria as partes
// padrão que já estavam em uso e copia código e foto de cada equipamento para
// equipamento_partes. As colunas antigas continuam no banco como cópia de
// segurança, mas o sistema não as usa mais. Em uma instalação nova (sem
// dados) nenhuma parte é criada: o usuário cadastra as suas.
const PARTES_PADRAO = [
  { nome: 'Caixa de comando', flag: 'tem_caixa_comando', codigo: 'caixa_comando', foto: 'foto_caixa_url' },
  { nome: 'Parte mecânica', flag: 'tem_parte_mecanica', codigo: 'parte_mecanica', foto: 'foto_mecanica_url' },
  { nome: 'Painel elétrico', flag: 'tem_painel_eletrico', codigo: 'painel_eletrico', foto: 'foto_painel_url' },
  { nome: 'Caixa do MCC', flag: 'tem_caixa_sensor', codigo: 'caixa_sensor', foto: 'foto_caixa_sensor_url' },
  { nome: 'Sensor', flag: 'tem_sensor', codigo: 'sensor', foto: 'foto_sensor_url' }
];

async function unificarPartes() {
  try {
    await executar('CREATE TABLE IF NOT EXISTS configuracoes (chave TEXT PRIMARY KEY, valor TEXT)');
    const colunasPartes = await listarColunas('partes_personalizadas');
    if (!colunasPartes.some((coluna) => coluna.name === 'ordem')) {
      await executar('ALTER TABLE partes_personalizadas ADD COLUMN ordem INTEGER NOT NULL DEFAULT 0');
    }
    // Identificação própria do equipamento (ex.: VALVULA_AM_1A); vazia = usa o nome do modelo.
    const colunasEquipamentos = (await listarColunas('equipamentos_cadastrados')).map((coluna) => coluna.name);
    if (!colunasEquipamentos.includes('nome')) {
      await executar('ALTER TABLE equipamentos_cadastrados ADD COLUMN nome TEXT');
    }
    // Várias pessoas cadastrando ao mesmo tempo: a "versão" avisa quando alguém alterou o mesmo
    // equipamento, e o índice único impede que dois códigos iguais entrem no mesmo instante.
    if (!colunasEquipamentos.includes('versao')) {
      await executar('ALTER TABLE equipamentos_cadastrados ADD COLUMN versao INTEGER NOT NULL DEFAULT 1');
    }
    try {
      await executar("CREATE UNIQUE INDEX IF NOT EXISTS ux_equipamento_partes_codigo ON equipamento_partes (codigo) WHERE codigo != ''");
    } catch (error) {
      console.error('Não foi possível criar o índice de códigos únicos (há códigos repetidos no banco?):', error.message);
    }
    // Estado do envio ao Telegram (a fila roda em segundo plano): fila, enviando,
    // enviado, alterado ou erro.
    for (const coluna of ['telegram_status', 'telegram_erro', 'telegram_enviado_em']) {
      if (!colunasEquipamentos.includes(coluna)) {
        await executar(`ALTER TABLE equipamentos_cadastrados ADD COLUMN ${coluna} TEXT`);
      }
    }
    // Limpeza de registros soltos (sem dono). Cada tabela mantém o seu próprio id; estes
    // registros apontavam para clientes, equipamentos ou partes que já não existem.
    await executar(
      `DELETE FROM conjuntos_equipamentos
       WHERE cliente_id NOT IN (SELECT id FROM clientes)
         AND id NOT IN (SELECT conjunto_id FROM equipamentos_cadastrados WHERE conjunto_id IS NOT NULL)`
    );
    await executar('DELETE FROM equipamento_partes WHERE equipamento_id NOT IN (SELECT id FROM equipamentos_cadastrados)');
    await executar('DELETE FROM equipamento_partes WHERE parte_id NOT IN (SELECT id FROM partes_personalizadas)');
    await executar('DELETE FROM modelo_partes WHERE modelo_id NOT IN (SELECT id FROM modelos_equipamentos)');
    await executar('DELETE FROM modelo_partes WHERE parte_id NOT IN (SELECT id FROM partes_personalizadas)');
    // Histórico dos envios ao Telegram (página "Fila de envio"): um registro por envio, com
    // fases, tempos de compressão e upload, motivo do erro e log.
    await executar(`
      CREATE TABLE IF NOT EXISTS telegram_envios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        equipamento_id INTEGER NOT NULL,
        titulo TEXT,
        detalhe TEXT,
        status TEXT NOT NULL,
        progresso INTEGER NOT NULL DEFAULT 0,
        erro TEXT,
        tamanho_bytes INTEGER,
        compressao_ms INTEGER,
        upload_ms INTEGER,
        total_ms INTEGER,
        log TEXT,
        criado_em TEXT NOT NULL,
        iniciado_em TEXT,
        concluido_em TEXT
      )
    `);
    await executar(
      `UPDATE telegram_envios
       SET status = 'erro', erro = 'Interrompido porque o servidor foi reiniciado. Envie novamente.',
           concluido_em = ?
       WHERE status IN ('fila', 'apagando', 'comprimindo', 'enviando')`,
      [new Date().toISOString()]
    );
    // A fila fica na memória: o que estava pendente quando o servidor parou precisa ser reenviado.
    await executar(
      `UPDATE equipamentos_cadastrados
       SET telegram_status = 'erro', telegram_erro = 'Interrompido porque o servidor foi reiniciado. Envie novamente.'
       WHERE telegram_status IN ('fila', 'enviando')`
    );
    if (await consultarUm("SELECT valor FROM configuracoes WHERE chave = 'partes_unificadas'")) return;

    const colunasEquipamento = (await listarColunas('equipamentos_cadastrados')).map((coluna) => coluna.name);
    const colunasModelo = (await listarColunas('modelos_equipamentos')).map((coluna) => coluna.name);
    const dados = await consultarUm(
      'SELECT (SELECT COUNT(*) FROM modelos_equipamentos) AS modelos, (SELECT COUNT(*) FROM equipamentos_cadastrados) AS equipamentos'
    );
    if (dados.modelos || dados.equipamentos) {
      const backup = path.join(dataDirectory, 'lacretrack.antes-das-partes.bak');
      if (!fs.existsSync(backup)) {
        try {
          fs.copyFileSync(path.join(dataDirectory, 'lacretrack.db'), backup);
        } catch (error) {
          console.error('Não foi possível criar o backup do banco:', error.message);
        }
      }
    }

    await executar('BEGIN');
    try {
      for (const [indice, parte] of PARTES_PADRAO.entries()) {
        const modelos = colunasModelo.includes(parte.flag)
          ? await consultar(`SELECT id FROM modelos_equipamentos WHERE ${parte.flag} = 1`)
          : [];
        const codigo = colunasEquipamento.includes(parte.codigo) ? parte.codigo : 'NULL';
        const foto = colunasEquipamento.includes(parte.foto) ? parte.foto : 'NULL';
        const equipamentos = await consultar(
          `SELECT id, ${codigo} AS codigo, ${foto} AS foto FROM equipamentos_cadastrados
           WHERE (${codigo} IS NOT NULL AND TRIM(${codigo}) != '') OR ${foto} IS NOT NULL`
        );
        if (!modelos.length && !equipamentos.length) continue;

        // Fica antes das partes criadas pelo usuário (ordem negativa).
        await executar('INSERT OR IGNORE INTO partes_personalizadas (nome, ordem) VALUES (?, ?)', [parte.nome, indice - PARTES_PADRAO.length]);
        const linha = await consultarUm('SELECT id FROM partes_personalizadas WHERE nome = ? COLLATE NOCASE', [parte.nome]);
        for (const modelo of modelos) {
          await executar('INSERT OR IGNORE INTO modelo_partes (modelo_id, parte_id) VALUES (?, ?)', [modelo.id, linha.id]);
        }
        for (const equipamento of equipamentos) {
          await executar(
            'INSERT OR IGNORE INTO equipamento_partes (equipamento_id, parte_id, codigo, foto_url) VALUES (?, ?, ?, ?)',
            [equipamento.id, linha.id, String(equipamento.codigo || '').trim(), equipamento.foto || null]
          );
        }
      }
      await executar("INSERT OR REPLACE INTO configuracoes (chave, valor) VALUES ('partes_unificadas', ?)", [new Date().toISOString()]);
      await executar('COMMIT');
    } catch (error) {
      await executar('ROLLBACK').catch(() => {});
      throw error;
    }
  } catch (error) {
    console.error('Não foi possível migrar as partes padrão:', error.message);
  }
}

// O código do conjunto (ex.: ETEN_001) era único no sistema inteiro. Agora cada
// cliente tem os seus conjuntos: o código só não pode repetir dentro do mesmo
// cliente. O SQLite não remove uma restrição existente, então a tabela é
// recriada (mesmos ids e dados) uma única vez, com backup antes.
async function conjuntoPorCliente() {
  try {
    const indices = await consultar("PRAGMA index_list('conjuntos_equipamentos')");
    let codigoUnicoGlobal = false;
    for (const indice of indices) {
      if (!indice.unique) continue;
      const colunas = await consultar(`PRAGMA index_info('${indice.name}')`);
      if (colunas.length === 1 && colunas[0].name === 'codigo') codigoUnicoGlobal = true;
    }
    if (!codigoUnicoGlobal) return;

    const backup = path.join(dataDirectory, 'lacretrack.antes-dos-conjuntos.bak');
    if (!fs.existsSync(backup)) {
      try {
        fs.copyFileSync(path.join(dataDirectory, 'lacretrack.db'), backup);
      } catch (error) {
        console.error('Não foi possível criar o backup do banco:', error.message);
      }
    }
    // Conjuntos órfãos de clientes antigos não podem impedir a recriação da tabela.
    const chavesEstrangeiras = (await consultarUm('PRAGMA foreign_keys'))?.foreign_keys;
    await executar('PRAGMA foreign_keys = OFF');
    await executar('BEGIN');
    try {
      await executar('DROP TABLE IF EXISTS conjuntos_equipamentos_novo');
      await executar(`
        CREATE TABLE conjuntos_equipamentos_novo (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          cliente_id INTEGER NOT NULL,
          nome TEXT,
          codigo TEXT NOT NULL,
          criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (cliente_id) REFERENCES clientes (id),
          UNIQUE (cliente_id, codigo)
        )
      `);
      await executar(`
        INSERT INTO conjuntos_equipamentos_novo (id, cliente_id, nome, codigo, criado_em)
        SELECT id, cliente_id, nome, codigo, criado_em FROM conjuntos_equipamentos
      `);
      await executar('DROP TABLE conjuntos_equipamentos');
      await executar('ALTER TABLE conjuntos_equipamentos_novo RENAME TO conjuntos_equipamentos');
      await executar('COMMIT');
    } catch (error) {
      await executar('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      if (chavesEstrangeiras) await executar('PRAGMA foreign_keys = ON');
    }
  } catch (error) {
    console.error('Não foi possível ajustar os conjuntos por cliente:', error.message);
  }
}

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
  // O mesmo código de cliente pode se repetir em locais diferentes; o que não
  // pode se repetir é a combinação código + local.
  database.run(`
    CREATE TABLE IF NOT EXISTS clientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      codigo TEXT NOT NULL,
      local TEXT NOT NULL DEFAULT '',
      criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (codigo, local)
    )
  `);

  database.run(`
    CREATE TABLE IF NOT EXISTS conjuntos_equipamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente_id INTEGER NOT NULL,
      nome TEXT,
      codigo TEXT NOT NULL,
      criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (cliente_id) REFERENCES clientes (id),
      UNIQUE (cliente_id, codigo)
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

  // Partes personalizadas: criadas pelo usuário, ligadas a modelos e, em cada
  // equipamento, com código e foto próprios.
  database.run(`
    CREATE TABLE IF NOT EXISTS partes_personalizadas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
      ordem INTEGER NOT NULL DEFAULT 0,
      criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  database.run(`
    CREATE TABLE IF NOT EXISTS modelo_partes (
      modelo_id INTEGER NOT NULL,
      parte_id INTEGER NOT NULL,
      PRIMARY KEY (modelo_id, parte_id)
    )
  `);
  database.run(`
    CREATE TABLE IF NOT EXISTS equipamento_partes (
      equipamento_id INTEGER NOT NULL,
      parte_id INTEGER NOT NULL,
      codigo TEXT NOT NULL,
      foto_url TEXT,
      PRIMARY KEY (equipamento_id, parte_id)
    )
  `);

  migrarClientesParaLocal().then(unificarPartes).then(conjuntoPorCliente);
});

module.exports = database;
