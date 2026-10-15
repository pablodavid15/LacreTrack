
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

const dataDir = path.join(__dirname, '..', 'data');

if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'lacretrack.db');

const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('Erro ao conectar ao SQLite:', err.message);
        return;
    }

    console.log('Banco SQLite conectado:', dbPath);

    db.serialize(() => {
        db.run(`
            CREATE TABLE IF NOT EXISTS equipamentos (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                codigo TEXT NOT NULL UNIQUE,
                nome TEXT NOT NULL,
                codigo_caixa TEXT,
                codigo_mecanico TEXT,
                observacoes TEXT,
                criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                atualizado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        `, (error) => {
            if (error) {
                console.error('Erro ao criar tabela equipamentos:', error.message);
            } else {
                console.log('Tabela equipamentos verificada.');
            }
        });
    });
});

module.exports = db;
