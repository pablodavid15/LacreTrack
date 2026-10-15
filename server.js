
const express = require('express');
const path = require('path');
const db = require('./database/db');
const equipamentosRoutes = require('./routes/equipamentos');

const app = express();
app.use('/api/equipamentos', equipamentosRoutes);
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/status', (req, res) => {
    db.get('SELECT 1 AS banco_ok', (err, row) => {
        if (err) {
            return res.status(500).json({
                sistema: 'LacreTrack',
                status: 'erro',
                banco: 'indisponível'
            });
        }

        res.json({
            sistema: 'LacreTrack',
            status: 'online',
            banco: row ? 'conectado' : 'indisponível',
            versao: '1.0.0'
        });
    });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`LacreTrack disponível em http://localhost:${PORT}`);
});
