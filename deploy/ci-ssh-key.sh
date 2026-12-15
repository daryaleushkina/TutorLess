#!/bin/sh
# Ключ выкладки в Actions (.github/workflows/deploy.yml, задания stage и prod): закрытый ключ пользователя deploy и ключ
# сервера — из секретов. Задание сборки ключа не получает: сторонний код pnpm install и сборки его не видит.
set -eu
: "${DEPLOY_SSH_KEY:?нет секрета DEPLOY_SSH_KEY}"
: "${DEPLOY_KNOWN_HOSTS:?нет секрета DEPLOY_KNOWN_HOSTS}"
install -d -m 700 "$HOME/.ssh"
(
  umask 077
  printf '%s\n' "$DEPLOY_SSH_KEY" >"$HOME/.ssh/id_ed25519"
)
printf '%s\n' "$DEPLOY_KNOWN_HOSTS" >"$HOME/.ssh/known_hosts"
