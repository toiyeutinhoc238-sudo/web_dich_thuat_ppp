#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# PPP Translate — 1-Click Installer for Oracle Cloud Always Free (24 GB ARM64)
# Runs: Docker + iptables 80/443 + Automatic Free HTTPS + Ollama (Qwen 2.5 7B)
#       + LibreTranslate + LanguageTool + PPP Translate Web
# ==============================================================================

echo "================================================================"
echo "  PPP Translate — Oracle Cloud Always Free (24 GB RAM ARM64)"
echo "================================================================"

# 1. Open ports 80 & 443 in Oracle Ubuntu iptables (required in addition to OCI Security List)
if command -v iptables >/dev/null 2>&1; then
  echo "[1/5] Opening firewall ports 80 & 443..."
  sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT || true
  sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT || true
  if command -v netfilter-persistent >/dev/null 2>&1; then
    sudo netfilter-persistent save || true
  fi
fi

# 2. Install Docker + Compose plugin if missing
if ! command -v docker >/dev/null 2>&1; then
  echo "[2/5] Installing Docker & Docker Compose..."
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
else
  echo "[2/5] Docker already installed."
fi

# 3. Prepare .env with automatic free HTTPS domain via sslip.io (needed for Google Sign-In)
if [ ! -f .env ]; then
  PUB_IP=$(curl -fsSL https://api.ipify.org 2>/dev/null || echo "")
  DEFAULT_DOMAIN=""
  if [ -n "$PUB_IP" ]; then
    DEFAULT_DOMAIN="${PUB_IP}.sslip.io"
  fi
  echo "[3/5] Creating .env configuration..."
  cat > .env <<EOF
PUBLIC_DOMAIN=${DEFAULT_DOMAIN}
GOOGLE_CLIENT_ID=976502172307-q6lsed0gssm2udppc8cda0ai8u5e4alg.apps.googleusercontent.com
MONGODB_DB=web_dich_thuat
MONGODB_URI=
GEMINI_API_KEY=
GROQ_API_KEY=
LLM_PROVIDER=ollama
OLLAMA_MODEL=qwen2.5:7b
DAILY_TRANSLATION_LIMIT=50
EOF
  echo "  -> Created .env with PUBLIC_DOMAIN=${DEFAULT_DOMAIN}"
  echo "  -> Edit .env to add MONGODB_URI / GEMINI_API_KEY if desired (nano .env)"
else
  echo "[3/5] Using existing .env"
fi

# 4. Build and start all 5 ARM64 containers (Caddy HTTPS + Web + Ollama + LibreTranslate + LanguageTool)
echo "[4/5] Building & starting PPP Translate + Ollama + LibreTranslate + LanguageTool..."
sudo docker compose -f docker-compose.oracle.yml up -d --build

# 5. Pull Qwen 2.5 7B model into Ollama (fits comfortably in 24 GB RAM!)
MODEL=$(grep -E '^OLLAMA_MODEL=' .env | cut -d= -f2- || echo "qwen2.5:7b")
MODEL=${MODEL:-qwen2.5:7b}
echo "[5/5] Pulling Ollama model (${MODEL})... (first time takes ~2-4 min)"
sudo docker exec ppp-ollama ollama pull "${MODEL}"

DOMAIN=$(grep -E '^PUBLIC_DOMAIN=' .env | cut -d= -f2- || echo "")
echo ""
echo "================================================================"
echo "  DONE! PPP Translate is LIVE 24/7 on Oracle Cloud Free!"
if [ -n "$DOMAIN" ]; then
  echo "  URL: https://${DOMAIN}"
  echo "  Remember to add https://${DOMAIN} to Google Cloud OAuth Authorized JavaScript Origins!"
fi
echo "================================================================"
