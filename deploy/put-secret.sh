#!/bin/sh
# Кладёт секрет прямо в настройки сервера: он не попадает ни в чат, ни в вывод, ни в историю команд. Значение —
# из буфера обмена Мака (сначала скопировать, потом запустить) или со стандартного входа, если он не терминал:
#   sh deploy/put-secret.sh root@62.83.173.55 prod BOT_TOKEN     — токен боевого бота (@BotFather)
#   sh deploy/put-secret.sh root@62.83.173.55 prod ANTHROPIC_API_KEY — ключ Claude API для оценки эссе
#   security find-generic-password -s tutorless-stage-dev-auth -w |
#     sh deploy/put-secret.sh root@62.83.173.55 stage STAGE_DEV_AUTH   — пароль входа подменой на стенде
# Значение проверяется по виду, старое заменяется. Токены уходят в /etc/tutorless/<env>.env, и сервер среды
# перезапускается (если в нём есть сборка); пароль стенда — bcrypt-хэшем в /etc/caddy/stage-dev-auth, Caddy
# перечитывает настройки. Пароль стенда тот же, что в секрете Actions STAGE_DEV_AUTH (stage:<пароль>): им smoke
# проверяет вход подменой.
#
# Область server — настройки всего сервера, а не среды (docs/HANDOFF.md, «Копия базы у другого провайдера»):
#   B2_BUCKET, B2_ENDPOINT, B2_KEY_ID, B2_APP_KEY, BACKUP_CIPHER_PASS — копия pgBackRest в Backblaze B2;
#   HC_PING_KEY — ключ отметок Healthchecks.io.
#   Записывает их на сервере deploy/server/tutorless-server-secret — его ставит deploy/bootstrap.sh, он же потом
#   включает копию. Пароль шифрования задаётся один раз: со сменой старые копии не прочитать, поэтому другой пароль
#   поверх существующего не записывается.
#   security find-generic-password -s tutorless-backup-cipher -w |
#     sh deploy/put-secret.sh root@62.83.173.55 server BACKUP_CIPHER_PASS
set -eu

usage='usage: sh deploy/put-secret.sh root@<host> <prod|stage|server> <NAME>'
target="${1:?$usage}"
env="${2:?$usage}"
name="${3:?$usage}"
case "$env" in prod | stage | server) ;; *)
  echo "put-secret: область prod, stage или server" >&2; exit 2
  ;;
esac
case "$env:$name" in
  prod:BOT_TOKEN | stage:BOT_TOKEN) pattern='^[0-9]{6,}:[A-Za-z0-9_-]{30,}$' ;;
  prod:TELEGRAM_OIDC_CLIENT_SECRET | stage:TELEGRAM_OIDC_CLIENT_SECRET) pattern='^[A-Za-z0-9_.~-]{16,}$' ;;
  stage:STAGE_DEV_AUTH) pattern='^[A-Za-z0-9_.~-]{16,}$' ;;
  # Ключ Claude API для оценки эссе (console.anthropic.com → API keys; лимит трат ставится там же).
  prod:ANTHROPIC_API_KEY | stage:ANTHROPIC_API_KEY) pattern='^sk-ant-[A-Za-z0-9_-]{40,}$' ;;
  # Вход подменой есть только на стенде: в бою сервер с DEV_AUTH не стартует.
  *:STAGE_DEV_AUTH)
    echo "put-secret: STAGE_DEV_AUTH — только для stage" >&2; exit 2
    ;;
  # Имя корзины B2 (6–63 знака), адрес её S3 (страница корзины в Backblaze, Endpoint) и ключ приложения,
  # ограниченный этой корзиной: keyID — 25 шестнадцатеричных знаков, applicationKey — 31 знак с «K» в начале.
  server:B2_BUCKET) pattern='^[a-z0-9][a-z0-9-]{4,61}[a-z0-9]$' ;;
  server:B2_ENDPOINT) pattern='^s3\.[a-z0-9-]+\.backblazeb2\.com$' ;;
  server:B2_KEY_ID) pattern='^[0-9a-f]{25}$' ;;
  server:B2_APP_KEY) pattern='^K[0-9A-Za-z+/]{30}$' ;;
  server:BACKUP_CIPHER_PASS) pattern='^[A-Za-z0-9+/=]{40,}$' ;;
  server:HC_PING_KEY) pattern='^[A-Za-z0-9_-]{20,40}$' ;;
  *)
    echo "put-secret: неизвестный секрет $name для $env" >&2; exit 2
    ;;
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
if [ "$env" = server ]; then
  # Куда и с какими правами писать — знает tutorless-server-secret на сервере (его ставит setup.sh).
  if ! ssh "$target" test -x /usr/local/sbin/tutorless-server-secret; then
    echo "put-secret: на сервере ещё нет tutorless-server-secret — сначала sh deploy/bootstrap.sh $target" >&2
    exit 1
  fi
  # shellcheck disable=SC2029 # имя секрета — из списка выше, подставляется здесь
  printf '%s\n' "$value" | ssh "$target" /usr/local/sbin/tutorless-server-secret "$name"
elif [ "$name" = STAGE_DEV_AUTH ]; then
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
  # shellcheck disable=SC2029 # путь в скрипте собирается здесь из проверенного имени среды
  printf '%s\n' "$value" | ssh "$target" "sh -c '
    set -eu
    read -r v
    f=/etc/tutorless/$env.env
    tmp=\$(mktemp /etc/tutorless/.env.XXXXXX)
    grep -v \"^$name=\" \"\$f\" > \"\$tmp\" || true
    printf \"%s=%s\\n\" \"$name\" \"\$v\" >> \"\$tmp\"
    chown root:tutorless \"\$tmp\"
    chmod 640 \"\$tmp\"
    cp -p \"\$f\" \"\$f.prev\"
    mv \"\$tmp\" \"\$f\"
    # Новый секрет берёт свежая копия сервера: та же сборка выкладывается заново (tutorless-activate) — без паузы.
    # Не поднялась с ним — прежний файл обратно: люди на прежней копии, а неверный секрет не дожидался бы на диске
    # следующего перезапуска.
    # Код 4 — новая копия уже живая с новым значением (не удался только хвост выкладки): файл не возвращаем.
    rc=0
    if [ -e /opt/tutorless/$env/current ]; then
      /usr/local/sbin/tutorless-activate $env \$(basename \$(readlink /opt/tutorless/$env/current)) || rc=\$?
    fi
    if [ \"\$rc\" -ne 0 ] && [ \"\$rc\" -ne 4 ]; then
      mv \"\$f.prev\" \"\$f\"
      echo \"put-secret: сервер не поднялся с новым значением — прежнее возвращено\" >&2
      exit 1
    fi
    rm -f \"\$f.prev\"
  '"
fi
echo "put-secret: $name для $env записан на сервер" >&2
