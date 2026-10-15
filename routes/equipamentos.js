
const express = require('express');
const router = express.Router();
const db = require('../database/db');

function validarEquipamento(dados) {
    const codigo = String(dados.codigo ?? '').trim();
    const nome = String(dados.nome ?? '').trim();

    if (!/^\d{6}$/.test(codigo)) {
        return 'O código deve conter exatamente 6 números.';
    }

    if (!nome) {
        return 'O nome do equipamento é obrigatório.';
    }

    return null;
}

// Listar equipamentos
router.get('/', (req, res) => {
    db.all(
        'SELECT * FROM equipamentos ORDER BY id DESC',
        [],
        (err, equipamentos) => {
            if (err) {
                console.error(err);
                return res.status(500).json({ erro: 'Erro ao consultar equipamentos.' });
            }

            res.json(equipamentos);
        }
    );
});

// Consultar equipamento por ID
router.get('/:id', (req, res) => {
    db.get(
        'SELECT * FROM equipamentos WHERE id = ?',
        [req.params.id],
        (err, equipamento) => {
            if (err) {
                console.error(err);
                return res.status(500).json({ erro: 'Erro ao consultar equipamento.' });
            }

            if (!equipamento) {
                return res.status(404).json({ erro: 'Equipamento não encontrado.' });
            }

            res.json(equipamento);
        }
    );
});

// Cadastrar equipamento
router.post('/', (req, res) => {
    const erroValidacao = validarEquipamento(req.body);

    if (erroValidacao) {
        return res.status(400).json({ erro: erroValidacao });
    }

    const {
        codigo,
        nome,
        codigo_caixa = '',
        codigo_mecanico = '',
        observacoes = ''
    } = req.body;

    db.run(
        `INSERT INTO equipamentos
        (codigo, nome, codigo_caixa, codigo_mecanico, observacoes)
        VALUES (?, ?, ?, ?, ?)`,
        [
            String(codigo).trim(),
            String(nome).trim(),
            String(codigo_caixa).trim(),
            String(codigo_mecanico).trim(),
            String(observacoes).trim()
        ],
        function (err) {
            if (err) {
                if (err.code === 'SQLITE_CONSTRAINT') {
                    return res.status(409).json({
                        erro: 'Já existe um equipamento com esse código.'
                    });
                }

                console.error(err);
                return res.status(500).json({ erro: 'Erro ao cadastrar equipamento.' });
            }

            res.status(201).json({
                mensagem: 'Equipamento cadastrado com sucesso.',
                id: this.lastID
            });
        }
    );
});

// Editar equipamento
router.put('/:id', (req, res) => {
    const erroValidacao = validarEquipamento(req.body);

    if (erroValidacao) {
        return res.status(400).json({ erro: erroValidacao });
    }

    const {
        codigo,
        nome,
        codigo_caixa = '',
        codigo_mecanico = '',
        observacoes = ''
    } = req.body;

    db.run(
        `UPDATE equipamentos
        SET codigo = ?,
            nome = ?,
            codigo_caixa = ?,
            codigo_mecanico = ?,
            observacoes = ?,
            atualizado_em = CURRENT_TIMESTAMP
        WHERE id = ?`,
        [
            String(codigo).trim(),
            String(nome).trim(),
            String(codigo_caixa).trim(),
            String(codigo_mecanico).trim(),
            String(observacoes).trim(),
            req.params.id
        ],
        function (err) {
            if (err) {
                if (err.code === 'SQLITE_CONSTRAINT') {
                    return res.status(409).json({
                        erro: 'Já existe um equipamento com esse código.'
                    });
                }

                console.error(err);
                return res.status(500).json({ erro: 'Erro ao editar equipamento.' });
            }

            if (this.changes === 0) {
                return res.status(404).json({ erro: 'Equipamento não encontrado.' });
            }

            res.json({ mensagem: 'Equipamento atualizado com sucesso.' });
        }
    );
});

// Excluir equipamento
router.delete('/:id', (req, res) => {
    db.run(
        'DELETE FROM equipamentos WHERE id = ?',
        [req.params.id],
        function (err) {
            if (err) {
                console.error(err);
                return res.status(500).json({ erro: 'Erro ao excluir equipamento.' });
            }

            if (this.changes === 0) {
                return res.status(404).json({ erro: 'Equipamento não encontrado.' });
            }

            res.json({ mensagem: 'Equipamento excluído com sucesso.' });
        }
    );
});

module.exports = router;
