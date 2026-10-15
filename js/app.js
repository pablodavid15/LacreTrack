const formulario = document.getElementById('form-equipamento');
const lista = document.getElementById('lista-equipamentos');
const mensagem = document.getElementById('mensagem');

let equipamentoEditando = null;

function mostrarMensagem(texto, tipo = 'sucesso') {
    mensagem.textContent = texto;
    mensagem.className = tipo;
}

function valor(id) {
    return document.getElementById(id).value.trim();
}

function preencherFormulario(equipamento) {
    document.getElementById('codigo').value = equipamento.codigo;
    document.getElementById('nome').value = equipamento.nome;
    document.getElementById('codigo_caixa').value = equipamento.codigo_caixa || '';
    document.getElementById('codigo_mecanico').value = equipamento.codigo_mecanico || '';
    document.getElementById('observacoes').value = equipamento.observacoes || '';
}

function limparFormulario() {
    formulario.reset();
    equipamentoEditando = null;
    document.getElementById('titulo-formulario').textContent = 'Cadastrar equipamento';
    document.getElementById('botao-salvar').textContent = 'Cadastrar equipamento';
    document.getElementById('botao-cancelar').hidden = true;
}

async function carregarEquipamentos() {
    try {
        const resposta = await fetch('/api/equipamentos');
        if (!resposta.ok) throw new Error('Não foi possível consultar os equipamentos.');

        const equipamentos = await resposta.json();
        lista.replaceChildren();

        document.getElementById('contador').textContent =
            `${equipamentos.length} equipamento(s) cadastrado(s)`;

        if (equipamentos.length === 0) {
            const linha = document.createElement('tr');
            const celula = document.createElement('td');
            celula.colSpan = 5;
            celula.textContent = 'Nenhum equipamento cadastrado.';
            linha.appendChild(celula);
            lista.appendChild(linha);
            return;
        }

        for (const equipamento of equipamentos) {
            const linha = document.createElement('tr');

            for (const campo of ['codigo', 'nome', 'codigo_caixa', 'codigo_mecanico']) {
                const celula = document.createElement('td');
                celula.textContent = equipamento[campo] || '—';
                linha.appendChild(celula);
            }

            const celulaAcoes = document.createElement('td');
            const acoes = document.createElement('div');
            acoes.className = 'acoes';

            const editar = document.createElement('button');
            editar.type = 'button';
            editar.className = 'secundario';
            editar.textContent = 'Editar';
            editar.addEventListener('click', () => {
                equipamentoEditando = equipamento.id;
                preencherFormulario(equipamento);
                document.getElementById('titulo-formulario').textContent =
                    'Editar equipamento';
                document.getElementById('botao-salvar').textContent =
                    'Salvar alterações';
                document.getElementById('botao-cancelar').hidden = false;
                window.scrollTo({ top: 0, behavior: 'smooth' });
            });

            const excluir = document.createElement('button');
            excluir.type = 'button';
            excluir.className = 'perigo';
            excluir.textContent = 'Excluir';
            excluir.addEventListener('click', async () => {
                if (!confirm(`Deseja excluir o equipamento ${equipamento.codigo}?`)) return;

                try {
                    const resultado = await fetch(`/api/equipamentos/${equipamento.id}`, {
                        method: 'DELETE'
                    });
                    const dados = await resultado.json();

                    if (!resultado.ok) throw new Error(dados.erro || 'Falha ao excluir.');

                    mostrarMensagem(dados.mensagem);
                    if (equipamentoEditando === equipamento.id) limparFormulario();
                    await carregarEquipamentos();
                } catch (erro) {
                    mostrarMensagem(erro.message, 'erro');
                }
            });

            acoes.append(editar, excluir);
            celulaAcoes.appendChild(acoes);
            linha.appendChild(celulaAcoes);
            lista.appendChild(linha);
        }
    } catch (erro) {
        document.getElementById('contador').textContent = 'Falha ao carregar a lista.';
        mostrarMensagem(erro.message, 'erro');
    }
}

formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();

    const dados = {
        codigo: valor('codigo'),
        nome: valor('nome'),
        codigo_caixa: valor('codigo_caixa'),
        codigo_mecanico: valor('codigo_mecanico'),
        observacoes: valor('observacoes')
    };

    if (!/^\d{6}$/.test(dados.codigo)) {
        mostrarMensagem('O código deve conter exatamente 6 números.', 'erro');
        return;
    }

    const editar = equipamentoEditando !== null;
    const url = editar
        ? `/api/equipamentos/${equipamentoEditando}`
        : '/api/equipamentos';

    try {
        const resposta = await fetch(url, {
            method: editar ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(dados)
        });

        const resultado = await resposta.json();

        if (!resposta.ok) {
            throw new Error(resultado.erro || 'Não foi possível salvar.');
        }

        mostrarMensagem(resultado.mensagem);
        limparFormulario();
        await carregarEquipamentos();
    } catch (erro) {
        mostrarMensagem(erro.message, 'erro');
    }
});

document.getElementById('botao-cancelar').addEventListener('click', () => {
    limparFormulario();
    mostrarMensagem('Edição cancelada.');
});

document.getElementById('botao-atualizar').addEventListener('click', carregarEquipamentos);

carregarEquipamentos();