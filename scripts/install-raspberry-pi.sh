#!/usr/bin/env bash
# Instala o ambiente do LacreTrack e registra o serviço no systemd.
set -Eeuo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE_NAME="lacretrack"
RUN_USER="${SUDO_USER:-${USER}}"

if [[ "${EUID}" -eq 0 ]]; then
  echo "Execute este script como o usuário que vai executar o LacreTrack, sem sudo."
  exit 1
fi

if ! command -v sudo >/dev/null 2>&1; then
  echo "O comando sudo é necessário para instalar os pacotes do sistema."
  exit 1
fi

echo "==> Instalando ferramentas do sistema..."
sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  nodejs npm python3 make g++ build-essential libsqlite3-dev ffmpeg

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js não foi instalado corretamente."
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [[ "${NODE_MAJOR}" -lt 18 ]]; then
  echo "Node.js 18 ou superior é necessário. Versão encontrada: $(node --version)"
  exit 1
fi

cd "${PROJECT_DIR}"
echo "==> Criando diretórios ignorados pelo Git..."
mkdir -p data/uploads

if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "Arquivo .env criado. Preencha TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID se usar Telegram."
else
  echo "Arquivo .env existente preservado."
fi

echo "==> Instalando dependências do package-lock.json..."
npm ci --omit=dev

echo "==> Instalando comando global update_app..."
GLOBAL_UPDATE="/usr/local/bin/update_app"
sudo tee "${GLOBAL_UPDATE}" >/dev/null <<EOF
#!/usr/bin/env bash
exec "${PROJECT_DIR}/update_app" "${PROJECT_DIR}" "${SERVICE_NAME}"
EOF
sudo chmod +x "${GLOBAL_UPDATE}"

echo "==> Inicializando banco e verificando a aplicação..."
node -e "require('./database/db'); setTimeout(() => process.exit(0), 1000)"

if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
  SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
  echo "==> Criando serviço ${SERVICE_NAME}..."
  sudo tee "${SERVICE_FILE}" >/dev/null <<EOF
[Unit]
Description=LacreTrack
After=network.target

[Service]
Type=simple
User=${RUN_USER}
WorkingDirectory=${PROJECT_DIR}
ExecStart=$(command -v node) ${PROJECT_DIR}/server.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF
  sudo systemctl daemon-reload
  sudo systemctl enable "${SERVICE_NAME}"
  sudo systemctl restart "${SERVICE_NAME}"
  echo "Serviço instalado e iniciado."
else
  echo "systemd não encontrado; inicie manualmente com: npm start"
fi

echo
echo "LacreTrack pronto."
echo "Diretório: ${PROJECT_DIR}"
echo "Acesso local: http://localhost:3000"
echo "Ver status: sudo systemctl status ${SERVICE_NAME}"
echo "Ver logs: sudo journalctl -u ${SERVICE_NAME} -f"
