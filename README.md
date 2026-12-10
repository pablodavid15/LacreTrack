# LacreTrack

<img src="public/icons/lacretrack-logo.png" alt="LacreTrack" width="280">

Sistema web para cadastrar e acompanhar lacres, equipamentos, clientes, conjuntos e mídias de inspeção.

A interface responsiva reúne o resumo dos equipamentos, gráficos por modelo e cliente, atividade recente e acesso aos cadastros em um painel de navegação lateral.

## Recursos

- **Clientes e conjuntos:** organize equipamentos por cliente, local e conjunto.
- **Modelos e partes configuráveis:** crie modelos genéricos e defina quais partes compõem cada equipamento.
- **Cadastro de equipamentos:** associe modelo, cliente e conjunto; registre um código de seis dígitos para cada parte.
- **Fotos e vídeos:** anexe fotos por parte e, opcionalmente, um vídeo de teste.
- **Consulta e gerenciamento:** pesquise equipamentos, filtre registros e faça ações individuais ou em lote.
- **Integração com Telegram:** envie os dados e as mídias para um chat e, opcionalmente, para um grupo.
- **Central de Envios:** acompanhe processamento, progresso, tentativas e falhas; pause, retome, cancele ou reenvie trabalhos.
- **Envio de vídeos grandes:** o navegador envia o vídeo em blocos e pode retomar blocos pendentes se a conexão cair.
- **PWA:** instale o LacreTrack como aplicativo em navegadores compatíveis.

## Tecnologias

- Node.js
- Express
- SQLite
- HTML, CSS e JavaScript
- FFmpeg para compressão de vídeo antes do envio ao Telegram

## Requisitos

- Node.js e npm
- FFmpeg quando a compressão de vídeos estiver habilitada
- Um bot do Telegram configurado para usar os envios

## Executar localmente

Clone o repositório e instale as dependências:

~~~bash
git clone https://github.com/pablodavid15/LacreTrack.git
cd LacreTrack
npm ci
~~~

Crie o arquivo de configuração local a partir do modelo:

**Windows PowerShell**

~~~powershell
Copy-Item .env.example .env
~~~

**Linux ou macOS**

~~~bash
cp .env.example .env
~~~

Edite o **.env** com as configurações necessárias e inicie o sistema:

~~~bash
npm run dev
~~~

Abra **http://localhost:3000**.

Para iniciar em modo normal, use:

~~~bash
npm start
~~~

## Configuração

As variáveis são definidas no **.env**. Não coloque tokens ou credenciais no repositório.

| Variável | Padrão | Descrição |
| --- | --- | --- |
| **PORT** | 3000 | Porta HTTP do servidor. |
| **LACRETRACK_DATA_DIR** | ./data | Pasta opcional para banco, uploads e arquivos de suporte. |
| **MAX_UPLOAD_MB** | 200 | Tamanho máximo de cada foto ou vídeo recebido. |
| **TELEGRAM_BOT_TOKEN** | — | Token do bot usado para enviar mídias. |
| **TELEGRAM_CHAT_ID** | — | Chat principal que recebe os envios. |
| **TELEGRAM_GROUP_CHAT_ID** | — | Grupo opcional que também recebe os envios. |
| **TELEGRAM_MAX_FILE_MB** | 50 | Limite-alvo por arquivo enviado ao Telegram. |
| **TELEGRAM_COMPRESS_VIDEO** | true | Comprime vídeos grandes antes do envio. Defina false para desativar. |
| **BLOCO_MB** | 4 | Tamanho de cada bloco nos uploads retomáveis. |
| **RETENCAO_DIAS** | 7 | Retenção dos arquivos temporários de processamento. |
| **VIDEO_PRESET** | fast | Preset de compressão do FFmpeg. |

Para ativar o Telegram, crie um bot com o BotFather, adicione-o ao chat desejado e preencha **TELEGRAM_BOT_TOKEN** e **TELEGRAM_CHAT_ID**. Para enviar também a um grupo, configure **TELEGRAM_GROUP_CHAT_ID**.

## Dados e arquivos

Por padrão, o LacreTrack armazena os dados na pasta **data/**:

- **lacretrack.db:** banco SQLite;
- **uploads/**: fotos e vídeos originais;
- **cache-telegram/**: cópias temporárias preparadas para envio;
- **recebimentos/**: estado dos uploads recebidos em blocos;
- **logs/**: registros de processamento e envio.

Use **LACRETRACK_DATA_DIR** para manter os dados em outro local, por exemplo, em uma instalação de servidor. Faça backup da pasta de dados antes de atualizar ou mover a aplicação. Não versione **.env**, banco de dados, uploads ou logs.

## Instalar como aplicativo

O LacreTrack inclui manifest e service worker para instalação como PWA. Use a opção **Instalar aplicativo** ou **Adicionar à tela inicial** do navegador. Para acessar câmera e instalação a partir de outros dispositivos na rede, configure HTTPS; navegadores restringem esses recursos em páginas HTTP abertas por IP local.

## Estrutura do projeto

~~~text
config/              caminhos e localização dos dados
database/            conexão e inicialização do SQLite
public/              interface web, estilos, scripts e assets do PWA
routes/              rotas da API
services/envios/     fila, processamento de mídia e integração com Telegram
server.js            inicialização do servidor Express
start_lacretrack     auxiliar para reiniciar serviço systemd e acompanhar logs
~~~

## Comandos

~~~bash
npm run dev     # desenvolvimento com Nodemon
npm start       # iniciar o servidor
npm test        # executar testes Node.js
~~~

A API é servida sob **/api**; o endpoint **GET /api/status** informa o estado do serviço.