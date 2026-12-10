// Tabelas da fila persistente de processamento e envio (SQLite). Tudo é criado com
// IF NOT EXISTS: instalações antigas ganham as tabelas na primeira inicialização.
const { executar, consultar } = require('./bd');

const TABELAS = [
  // Um trabalho = o envio de um equipamento ao Telegram.
  `CREATE TABLE IF NOT EXISTS envio_trabalhos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    codigo TEXT UNIQUE,
    equipamento_id INTEGER NOT NULL,
    titulo TEXT,
    detalhe TEXT,
    status TEXT NOT NULL DEFAULT 'fila',
    modo TEXT NOT NULL DEFAULT 'completo',
    tentativas INTEGER NOT NULL DEFAULT 0,
    erro TEXT,
    etapa_falha TEXT,
    status_anterior TEXT,
    erro_anterior TEXT,
    log TEXT,
    total_ms INTEGER,
    criado_em TEXT NOT NULL,
    iniciado_em TEXT,
    concluido_em TEXT
  )`,
  // Um arquivo = uma foto, um vídeo (ou parte de vídeo) ou a mensagem de texto do trabalho.
  `CREATE TABLE IF NOT EXISTS envio_arquivos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    codigo TEXT UNIQUE,
    trabalho_id INTEGER NOT NULL,
    equipamento_id INTEGER NOT NULL,
    tipo TEXT NOT NULL,
    rotulo TEXT,
    arquivo_original TEXT,
    nome_arquivo TEXT,
    tamanho_original INTEGER,
    sha256_original TEXT,
    arquivo_processado TEXT,
    tamanho_processado INTEGER,
    sha256_processado TEXT,
    formato TEXT,
    duracao_s REAL,
    largura INTEGER,
    altura INTEGER,
    parte_indice INTEGER NOT NULL DEFAULT 1,
    parte_total INTEGER NOT NULL DEFAULT 1,
    origem_id INTEGER,
    grupo INTEGER,
    status TEXT NOT NULL DEFAULT 'aguardando_processamento',
    tentativas INTEGER NOT NULL DEFAULT 0,
    etapa_falha TEXT,
    erro TEXT,
    processamento_ms INTEGER NOT NULL DEFAULT 0,
    envio_ms INTEGER NOT NULL DEFAULT 0,
    blocos_total INTEGER NOT NULL DEFAULT 0,
    blocos_concluidos INTEGER NOT NULL DEFAULT 0,
    recebimento_id INTEGER,
    destinos_ok TEXT,
    mensagem_ids TEXT,
    criado_em TEXT NOT NULL,
    atualizado_em TEXT,
    concluido_em TEXT
  )`,
  // Histórico de tentativas (processamento e envio) de cada arquivo.
  `CREATE TABLE IF NOT EXISTS envio_tentativas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trabalho_id INTEGER NOT NULL,
    arquivo_id INTEGER,
    numero INTEGER NOT NULL,
    etapa TEXT NOT NULL,
    resultado TEXT NOT NULL,
    erro TEXT,
    iniciado_em TEXT NOT NULL,
    concluido_em TEXT,
    duracao_ms INTEGER
  )`,
  // Recebimento de vídeos em blocos independentes (retomável) e o controle de cada bloco.
  `CREATE TABLE IF NOT EXISTS envio_recebimentos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    codigo TEXT UNIQUE,
    nome TEXT,
    tamanho INTEGER NOT NULL,
    mime TEXT,
    fingerprint TEXT,
    tamanho_bloco INTEGER NOT NULL,
    blocos_total INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'recebendo',
    erro TEXT,
    sha256_final TEXT,
    caminho_final TEXT,
    consumido INTEGER NOT NULL DEFAULT 0,
    equipamento_id INTEGER,
    criado_em TEXT NOT NULL,
    atualizado_em TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS envio_blocos (
    recebimento_id INTEGER NOT NULL,
    indice INTEGER NOT NULL,
    tamanho INTEGER NOT NULL,
    sha256 TEXT,
    status TEXT NOT NULL DEFAULT 'pendente',
    tentativas INTEGER NOT NULL DEFAULT 0,
    atualizado_em TEXT,
    PRIMARY KEY (recebimento_id, indice)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_envio_arquivos_trabalho ON envio_arquivos (trabalho_id)',
  'CREATE INDEX IF NOT EXISTS idx_envio_trabalhos_status ON envio_trabalhos (status)',
  'CREATE INDEX IF NOT EXISTS idx_envio_tentativas_arquivo ON envio_tentativas (arquivo_id)'
];

async function criarEsquema() {
  await executar('CREATE TABLE IF NOT EXISTS configuracoes (chave TEXT PRIMARY KEY, valor TEXT)');
  for (const comando of TABELAS) await executar(comando);
  // Compatibilidade: colunas de instalações que já tinham versões anteriores das tabelas.
  const colunas = (await consultar('PRAGMA table_info(envio_arquivos)')).map((coluna) => coluna.name);
  const colunasRecebimento = (await consultar('PRAGMA table_info(envio_recebimentos)')).map((coluna) => coluna.name);
  if (!colunasRecebimento.includes('equipamento_id')) await executar('ALTER TABLE envio_recebimentos ADD COLUMN equipamento_id INTEGER');
  if (!colunas.includes('destinos_ok')) await executar('ALTER TABLE envio_arquivos ADD COLUMN destinos_ok TEXT');
}

module.exports = { criarEsquema };
