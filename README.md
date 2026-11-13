# LacreTrack

Esqueleto inicial do sistema de controle de lacres e equipamentos.

## Stack

- Node.js
- Express
- SQLite
- HTML, CSS e JavaScript no frontend

## Executar

```bash
npm install
npm run dev
```

A aplicação ficará disponível em `http://localhost:3000`.

O tamanho máximo de cada foto ou vídeo é configurável pela variável
`MAX_UPLOAD_MB` no `.env` (por exemplo, `MAX_UPLOAD_MB=1000` para 1 GB) e o
padrão é 200 MB; reinicie o servidor depois de mudar. A tela de cadastro
mostra o limite em uso. Arquivos maiores podem ser
armazenados e visualizados pelo LacreTrack, mas o envio ao Telegram depende
do limite aceito pela API do Telegram. O sistema usa `TELEGRAM_MAX_FILE_MB=50`
para não tentar enviar mídias acima do limite; nesse caso, as demais mídias
são enviadas e a legenda informa qual arquivo ficou somente no armazenamento
local. Com `TELEGRAM_COMPRESS_VIDEO=true`, vídeos maiores são comprimidos
automaticamente em um arquivo temporário somente para o envio; o vídeo
original não é alterado. O FFmpeg é necessário. No Raspberry Pi ele é
instalado pelo script de instalação. No Windows, instale o FFmpeg e deixe o
comando `ffmpeg` disponível no PATH.

## Instalar no Raspberry Pi

No Raspberry Pi OS, depois de clonar o repositório, execute:

```bash
chmod +x scripts/install-raspberry-pi.sh
./scripts/install-raspberry-pi.sh
```

O script instala Node.js e as ferramentas necessárias para compilar o SQLite,
cria `data/uploads/`, cria o `.env` a partir de `.env.example`, instala as
dependências com `npm ci` e configura o serviço `lacretrack` no systemd.
O banco `data/lacretrack.db`, os uploads e o `.env` são criados localmente e
não são enviados para o Git.

Para acompanhar o serviço:

```bash
sudo systemctl status lacretrack
sudo journalctl -u lacretrack -f
```

Para abrir pelo celular na mesma rede, use o endereço IP do Raspberry Pi:
`http://IP_DO_RASPBERRY:3000`.

### Atualizar pelo Git

Depois que uma nova versão for publicada no GitHub, atualize o Raspberry Pi
sem alterar o `.env`, o banco ou os uploads:

```bash
cd ~/LacreTrack
chmod +x scripts/update_app
./scripts/update_app
```

Após executar o instalador do Raspberry, o comando também fica disponível
globalmente:

```bash
update_app
```

Ele pode ser executado de qualquer pasta e atualiza o projeto instalado pelo
script. Para instalações manuais ou múltiplos projetos, informe o projeto e o
serviço:

O script cancela a atualização se houver alterações rastreadas locais, baixa
a versão mais recente da branch `main`, instala as dependências e reinicia o
serviço `lacretrack`. Ele também pode ficar em uma pasta central de scripts.
Nesse caso, informe a pasta do projeto como primeiro argumento e o nome do
serviço como segundo argumento:

Se o `package-lock.json` não mudou desde a última atualização, o script pula
o `npm ci` para concluir mais rápido. Quando as dependências mudarem, ele
executa a instalação novamente.

```bash
sudo chmod +x /srv/scripts/update_app
/srv/scripts/update_app /srv/LacreTrack lacretrack
```

O segundo argumento é opcional quando o serviço se chama `lacretrack`.
O projeto informado precisa ser um clone Git e não pode ter alterações
rastreadas locais pendentes.

Para iniciar/reiniciar o serviço e deixar o terminal acompanhando os logs:

```bash
start_lacretrack
```

O terminal permanecerá aberto mostrando as movimentações e erros. Para sair
da visualização sem parar o serviço, use `Ctrl+C`.

## Instalar como aplicativo

O LacreTrack possui suporte a PWA. Em um navegador compatível, abra o sistema
e use **Instalar aplicativo** ou **Adicionar à tela inicial** no menu do
navegador. Para instalar no celular acessando o computador pela rede, use
HTTPS; navegadores normalmente não permitem instalar PWA nem acessar a câmera
por HTTP usando o IP local.

O logotipo fornecido para o LacreTrack é usado no ícone do aplicativo e no
cabeçalho das páginas.

## Cadastro de equipamentos

1. Cadastre as **partes** e os **modelos genéricos**. Nenhuma parte é fixa no
   código: caixa de comando, parte mecânica, painel elétrico, caixa do MCC,
   sensor etc. são cadastros comuns, que podem ser criados, renomeados e
   excluídos. Em **Modelos genéricos → Novo modelo**, o botão **Gerenciar
   partes** abre a lista de todas as partes cadastradas, com **Editar** e
   **Excluir** em cada uma e um campo para criar uma nova (ela já fica marcada
   no modelo). Cada parte é independente: um modelo pode ter, por exemplo, só
   painel elétrico e sensor. No cadastro do equipamento, cada parte tem código
   de 6 dígitos e foto. Ao excluir uma parte que já está em equipamentos, o
   sistema pede confirmação, pois o código e a foto dela são removidos desses
   equipamentos.
   Instalação nova: o banco começa sem nenhuma parte, modelo ou cliente; o
   usuário cadastra o que precisa. Em bancos antigos, as cinco partes que eram
   fixas são convertidas automaticamente em partes normais na primeira
   inicialização (com todos os códigos e fotos preservados) e é criada uma
   cópia de segurança em `data/lacretrack.antes-das-partes.bak`.
   Na página **Clientes**, ao tocar em um cliente aparece a lista dos conjuntos
   (ETEN) dele, com os equipamentos de cada um, e os botões **Editar** e
   **Excluir** em cada conjunto. Excluir um conjunto que já tem equipamentos
   exige confirmação e apaga também esses equipamentos (fotos, vídeo e mensagens
   do Telegram).
2. No cadastro do equipamento, selecione o modelo.
3. O sistema exibirá somente os campos das partes marcadas no modelo. Em
   **Partes incluídas neste equipamento**, desmarque o que não faz parte
   daquele equipamento (por exemplo, para vender só o sensor ou só a caixa);
   a parte desmarcada fica sem código e sem foto. Pelo menos uma parte deve
   permanecer marcada.
   Cada parte usa um código de exatamente 6 dígitos numéricos. O equipamento
   não possui um código geral.
4. A página de equipamentos permite cadastrar, consultar, visualizar, editar e
   excluir os registros. Ao editar ou excluir, o envio salvo no Telegram é
   removido e a versão atualizada é sincronizada.
5. O cadastro aceita uma foto de cada parte selecionada e um vídeo único do
   teste do equipamento, todos opcionais. As
   fotos e o vídeo de cada equipamento são enviados juntos no mesmo álbum do
   Telegram, identificados por parte. Durante a seleção ou edição, cada mídia
   possui o botão **Remover**; ao salvar uma edição, o arquivo removido também
   é apagado de `data/uploads/` depois que o registro é atualizado.
   Salvar uma edição **não** mexe no Telegram: as alterações só vão quando você
   aperta o botão **Telegram** do equipamento (em Gerenciar equipamentos). Se ele
   já tinha sido enviado, a mensagem antiga é apagada e a nova toma o lugar.
   Se o grupo do Telegram virar supergrupo, o ID muda (passa a começar com
   `-100`). O sistema percebe, usa o ID novo e mostra no terminal a linha para
   atualizar no `.env` (`TELEGRAM_CHAT_ID=...`).
   No registro visual, a opção **Este equipamento tem vídeo de teste** vem
   marcada. Desmarque nos equipamentos que não precisam de vídeo: a caixa de
   vídeo some e, ao editar, um vídeo que já existia é removido.
   O envio ao Telegram roda em **segundo plano**: ao apertar **Telegram** (ou
   **Enviar selecionados**) o equipamento entra numa fila e a tela fica livre;
   o servidor envia um de cada vez e cada equipamento mostra o estado (na fila,
   enviando, enviado, alterado depois do envio ou erro). A fila fica na memória:
   se o servidor reiniciar no meio, o que estava pendente aparece com erro e é
   só enviar de novo. A mensagem leva o ID do equipamento (o mesmo `#` mostrado
   na lista) e só apaga as próprias mensagens antigas ao reenviar.
   A página **Fila de envio** (menu lateral, com um selo mostrando quantos envios
   estão pendentes) acompanha cada envio ao vivo, como um gerenciador de
   downloads: fase atual (na fila, removendo mensagens antigas, comprimindo o
   vídeo, enviando), porcentagem geral e de cada etapa, tempo decorrido e
   restante, MB enviados e velocidade do upload. Ao terminar mostra se foi
   enviado ou o motivo da falha, os tempos de compressão e upload e um log
   com horário de cada passo. Dá para cancelar o que ainda está na fila,
   reenviar e limpar o histórico (guardam-se os últimos 200 envios).
   Cada cliente tem os seus próprios conjuntos: o código (ex.: `ETEN_001`) só
   não pode se repetir dentro do mesmo cliente; outros clientes podem usar os
   mesmos códigos.
   O campo **Nome / identificação** é opcional: use quando o equipamento tem
   um nome próprio (ex.: `VALVULA_AM_1A`) diferente do modelo genérico. Em
   branco, vale o nome do modelo. A identificação aparece nas listas, na busca
   e na mensagem do Telegram.
   Fotos e vídeo também podem ser **arrastados** para a caixa correspondente
   (ou para a área de registro visual, que distribui pelas caixas vazias) e
   **colados** com Ctrl+V: a caixa destacada em azul recebe a imagem copiada,
   como um print de tela.
   Em celulares acessados pela rede local via HTTP, os botões de câmera usam a
   câmera nativa do seletor de arquivos. A câmera ao vivo dentro da página
   exige HTTPS ou acesso por `localhost`.

Os modelos ficam na tabela `modelos_equipamentos` e os equipamentos
preenchidos ficam na tabela `equipamentos_cadastrados`. Os arquivos enviados
são armazenados localmente em `data/uploads/`.

## Clientes

Na página **Clientes**, é possível cadastrar, editar e excluir clientes.
No cadastro, você informa o nome e o código do cliente, por exemplo `its_001`,
e, opcionalmente, o **local**. O mesmo código de cliente pode ser usado em
locais diferentes; o que não pode se repetir é a combinação código + local.
O local aparece nas listas, nos filtros e no envio para o Telegram.
O cliente pode ter vários conjuntos de equipamentos, e cada conjunto também
recebe um código informado por você, por exemplo `ETEN_001`. Cliente e conjunto
são obrigatórios no cadastro de equipamentos. Assim, equipamentos do mesmo
modelo podem ser distribuídos entre conjuntos diferentes. Os nomes e códigos
do cliente e do conjunto são incluídos no envio para o Telegram.

## Enviar para o Telegram

Crie um bot pelo `@BotFather`, adicione o bot ao chat desejado e copie
`.env.example` para `.env`. Preencha `TELEGRAM_BOT_TOKEN` com o token do bot
e `TELEGRAM_CHAT_ID` com o ID do chat. Para enviar também para um grupo,
crie o grupo no Telegram, adicione o bot como membro e preencha
`TELEGRAM_GROUP_CHAT_ID` com o ID do grupo. O bot não cria o grupo nem
adiciona pessoas automaticamente. A Home e a lista de equipamentos
terão um botão **Telegram** para enviar o modelo, os códigos e as fotos
separadas da caixa/mecânica, além do vídeo completo, agrupados em um único
álbum quando houver mais de um arquivo. Quando o grupo estiver configurado,
cada envio será feito para os dois destinos.

## Estrutura

```text
database/   conexão e inicialização do SQLite
public/     interface web
routes/     rotas da API
server.js   entrada do servidor
scripts/    instalação, atualização e suporte do Raspberry Pi
scripts/update_app  atualização segura pelo Git
```

## Mapa do código

- `server.js`: inicializa o Express, serve o frontend, expõe uploads e
  registra o endpoint de saúde da aplicação.
- `database/db.js`: cria o SQLite e executa migrações incrementais das tabelas.
- `routes/index.js`: contém rotas gerais da API.
- `routes/equipamentos.js`: implementa clientes, conjuntos, modelos,
  equipamentos, validação de códigos, uploads, exclusão de mídias e Telegram.
- `public/index.html` e `public/js/home.js`: visão geral e ações rápidas.
- `public/clientes.html` e `public/js/clientes.js`: clientes e conjuntos.
- `public/equipamentos-genericos.html` e
  `public/js/equipamentos-genericos.js`: modelos de equipamento.
- `public/equipamentos.html` e `public/js/equipamentos.js`: cadastro, edição,
  câmera e pré-visualização de fotos/vídeos.
- `public/gerenciar-equipamentos.html` e
  `public/js/gerenciar-equipamentos.js`: filtros, seleção em lote e ações
  administrativas.
- `public/js/navigation.js`: menu responsivo, preferência da sidebar e
  registro do service worker.
- `public/manifest.webmanifest`: nome, ícones e configurações de instalação
  do PWA.
- `public/service-worker.js`: cache do shell do PWA; APIs e uploads ficam
  sempre fora do cache.
- `scripts/install-raspberry-pi.sh`: instala Node.js, FFmpeg, dependências e
  o serviço systemd.
- `scripts/update_app`: baixa a versão do Git, instala dependências e reinicia o
  serviço sem alterar `.env`, banco ou uploads.

## Scripts do package.json

- `npm start`: inicia o servidor em modo normal.
- `npm run dev`: inicia com Nodemon e reinicia após alterações no código.
- `npm test`: executa os testes reconhecidos pelo Node.js.

Os arquivos de dados não ficam no Git: `.env` guarda configurações locais,
`data/lacretrack.db` guarda o banco e `data/uploads/` guarda as mídias.
