#!/bin/sh
# Кладёт секрет из буфера обмена Мака прямо в настройки сервера: он не попадает ни в чат, ни в вывод, ни в
# историю команд. Сначала скопировать значение (токен в @BotFather), потом запустить:
#   sh deploy/put-secret.sh root@62.83.173.55 prod BOT_TOKEN     — токен боевого бота
#   sh deploy/put-secret.sh root@62.83.173.55 stage BOT_TOKEN    — токен бота стенда
# Значение проверяется по виду, старое заменяется, сервер среды перезапускается (если в нём есть сборка).
set -eu

target="${1:?usage: sh deploy/put-secret.sh root@<host> <prod|stage> <NAME>}"
env="${2:?usage: sh deploy/put-secret.sh root@<host> <prod|stage> <NAME>}"
name="${3:?usage: sh deploy/put-secret.sh root@<host> <prod|stage> <NAME>}"
case "$env" in prod | stage) ;; *) echo "put-secret: среда prod или stage" >&2; exit 2 ;; esac
case "$name" in
  BOT_TOKEN) pattern='^[0-9]{6,}:[A-Za-z0-9_-]{30,}$' ;;
  TELEGRAM_OIDC_CLIENT_SECRET) pattern='^[A-Za-z0-9_.~-]{16,}$' ;;
  *) echo "put-secret: неизвестный секрет $name" >&2; exit 2 ;;
esac

value="$(pbpaste | tr -d '\r\n ')"
if ! printf %s "$value" | grep -Eq "$pattern"; then
  echo "put-secret: в буфере обмена не $name — скопируй значение ещё раз" >&2
  exit 1
fi

# Значение идёт через stdin, не через аргументы: в списке процессов сервера его не видно.
printf '%s\n' "$value" | ssh "$target" "sh -c '
  set -eu
  read -r v
  f=/etc/tutorless/$env.env
  tmp=\$(mktemp /etc/tutorless/.env.XXXXXX)
  grep -v \"^$name=\" \"\$f\" > \"\$tmp\" || true
  printf \"%s=%s\\n\" \"$name\" \"\$v\" >> \"\$tmp\"
  chown root:tutorless \"\$tmp\"
  chmod 640 \"\$tmp\"
  mv \"\$tmp\" \"\$f\"
  if [ -e /opt/tutorless/$env/current ]; then systemctl restart tutorless@$env; fi
'"
echo "put-secret: $name для $env записан на сервер" >&2
