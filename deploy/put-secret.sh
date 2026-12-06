#!/bin/sh
# Кладёт секрет прямо в настройки сервера: он не попадает ни в чат, ни в вывод, ни в историю команд. Значение —
# из буфера обмена Мака (сначала скопировать, потом запустить) или со стандартного входа, если он не терминал:
#   sh deploy/put-secret.sh root@62.83.173.55 prod BOT_TOKEN     — токен боевого бота (@BotFather)
#   security find-generic-password -s tutorless-stage-dev-auth -w |
#     sh deploy/put-secret.sh root@62.83.173.55 stage STAGE_DEV_AUTH   — пароль входа подменой на стенде
# Значение проверяется по виду, старое заменяется. Токены уходят в /etc/tutorless/<env>.env, и сервер среды
# перезапускается (если в нём есть сборка); пароль стенда — bcrypt-хэшем в /etc/caddy/stage-dev-auth, Caddy
# перечитывает настройки. Пароль стенда тот же, что в секрете Actions STAGE_DEV_AUTH (stage:<пароль>): им smoke
# проверяет вход подменой.
set -eu

target="${1:?usage: sh deploy/put-secret.sh root@<host> <prod|stage> <NAME>}"
env="${2:?usage: sh deploy/put-secret.sh root@<host> <prod|stage> <NAME>}"
name="${3:?usage: sh deploy/put-secret.sh root@<host> <prod|stage> <NAME>}"
case "$env" in prod | stage) ;; *) echo "put-secret: среда prod или stage" >&2; exit 2 ;; esac
case "$name" in
  BOT_TOKEN) pattern='^[0-9]{6,}:[A-Za-z0-9_-]{30,}$' ;;
  TELEGRAM_OIDC_CLIENT_SECRET) pattern='^[A-Za-z0-9_.~-]{16,}$' ;;
  STAGE_DEV_AUTH)
    pattern='^[A-Za-z0-9_.~-]{16,}$'
    # Вход подменой есть только на стенде: в бою сервер с DEV_AUTH не стартует.
    [ "$env" = stage ] || { echo "put-secret: STAGE_DEV_AUTH — только для stage" >&2; exit 2; }
    ;;
  *) echo "put-secret: неизвестный секрет $name" >&2; exit 2 ;;
esac

if [ -t 0 ]; then
  value="$(pbpaste | tr -d '\r\n ')"
  from="в буфере обмена"
else
  value="$(tr -d '\r\n ')"
  from="на входе"
fi
if ! printf %s "$value" | grep -Eq "$pattern"; then
  echo "put-secret: $from не $name — проверь значение" >&2
  exit 1
fi

# Значение идёт через stdin, не через аргументы: в списке процессов сервера его не видно.
if [ "$name" = STAGE_DEV_AUTH ]; then
  printf '%s\n' "$value" | ssh "$target" "sh -c '
    set -eu
    h=\$(caddy hash-password)
    case \"\$h\" in \\\$2a\\\$*) ;; *) echo \"put-secret: caddy не выдал bcrypt\" >&2; exit 1 ;; esac
    tmp=\$(mktemp /etc/caddy/.stage-dev-auth.XXXXXX)
    printf \"stage %s\\n\" \"\$h\" > \"\$tmp\"
    chown root:caddy \"\$tmp\"
    chmod 640 \"\$tmp\"
    mv \"\$tmp\" /etc/caddy/stage-dev-auth
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1
    systemctl reload caddy
  '"
else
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
fi
echo "put-secret: $name для $env записан на сервер" >&2
