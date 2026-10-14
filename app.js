const express = require('express');
const path = require('path');
const os = require('os');

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function obterIPs() {
    const interfaces = os.networkInterfaces();
    const ips = [];

    for (const nome of Object.keys(interfaces)) {
        for (const info of interfaces[nome] || []) {
            if (info.family === 'IPv4' && !info.internal) {
                ips.push({
                    interface: nome,
                    ip: info.address
                });
            }
        }
    }

    return ips;
}

app.get('/api/status', (req, res) => {
    res.json({
        sistema: 'LacreTrack',
        status: 'online',
        versao: '1.0.0',
        porta: PORT,
        ips: obterIPs()
    });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log('\n===================================');
    console.log('       LACRETRACK SERVER');
    console.log('===================================');
    console.log('Status: ONLINE');
    console.log(`Porta: ${PORT}`);
    console.log('\nEndereços para acessar:');

    const ips = obterIPs();

    if (ips.length === 0) {
        console.log('Nenhum IP de rede encontrado.');
    }

    for (const item of ips) {
        console.log(`- ${item.interface}: http://${item.ip}:${PORT}`);
    }

    console.log('\n===================================\n');
});
