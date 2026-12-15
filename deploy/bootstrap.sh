#!/bin/sh
# Первая настройка сервера и любая правка его настроек (deploy/server/*): копирует папку на сервер и запускает
# setup.sh от root. Повторный запуск безопасен.
#   sh deploy/bootstrap.sh root@62.83.173.55 [публичный ключ выкладки GitHub Actions]
set -eu

target="${1:?usage: sh deploy/bootstrap.sh root@<host> [deploy-public-key]}"
pubkey="${2:-}"
here="$(cd "$(dirname "$0")" && pwd)"

# tar поверх ssh, а не rsync: rsync на macOS (openrsync) не понимает --chmod, а свежий Debian ставится без rsync.
# Папка каждый раз собирается заново — удалённые из git файлы на сервере не остаются.
tar -C "$here/server" -cf - . | ssh "$target" '
  set -eu
  rm -rf /root/tutorless-setup
  install -d -m 700 /root/tutorless-setup
  tar -C /root/tutorless-setup --no-same-owner -xf -
  chmod -R go-rwx /root/tutorless-setup
'
# Ключ передаётся через окружение: в командной строке ssh он виден, но это публичная часть.
# shellcheck disable=SC2029 # ключ подставляется здесь, на Маке, — так и задумано
ssh "$target" "DEPLOY_PUBKEY='$pubkey' bash /root/tutorless-setup/setup.sh"
