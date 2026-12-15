#!/bin/bash
# Подготовка сервера Tutorless (Debian 13) с нуля: пакеты, пользователи, Postgres, Caddy, юниты systemd,
# файрвол, SSH только по ключу, обновления безопасности, ночные копии базы. Идемпотентна: повторный запуск
# дописывает недостающее и ничего не ломает (пароли базы и файлы окружения не перезаписываются).
#
# Запуск с Мака (файлы deploy/server/* должны лежать рядом, их копирует deploy/bootstrap.sh):
#   sh deploy/bootstrap.sh root@<адрес>
#
# Раскладка на сервере:
#   /opt/tutorless/<prod|stage>/releases/<коммит>/   сборка: greprep, web/, release.env (APP_VERSION)
#   /opt/tutorless/<prod|stage>/current               ссылка на действующую сборку — её веб (меняет tutorless-activate)
#   /opt/tutorless/slots/<prod|stage>-<blue|green>    сборка каждой из двух копий сервера (tutorless-api@…)
#   /etc/caddy/tutorless-<prod|stage>.caddy           адрес живой копии для Caddy (переписывает tutorless-activate)
#   /run/caddy/admin.sock                             API администрирования Caddy: только caddy и root
#   /etc/tutorless/<prod|stage>.env                   настройки и секреты (root:tutorless 640, вне git)
#   /var/backups/tutorless/                           ночные копии баз (pg_dump), 14 дней
#   /etc/pgbackrest/pgbackrest.conf, conf.d/repo.conf копия у другого провайдера (pgBackRest → Backblaze B2);
#                                                      repo.conf — корзина, ключи и пароль, кладёт deploy/put-secret.sh
#   /etc/tutorless/monitoring.env                     ключ отметок Healthchecks.io (deploy/put-secret.sh)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
export DEBIAN_FRONTEND=noninteractive
# SSH с Мака передаёт LC_CTYPE=UTF-8, которой в Debian нет: perl сыплет предупреждениями, а кластер Postgres
# создался бы с непредсказуемой локалью. C.UTF-8 есть в любой системе.
export LANG=C.UTF-8 LC_ALL=C.UTF-8
unset LANGUAGE LC_CTYPE

log() { printf '\n== %s\n' "$*"; }

# Ключ, которым GitHub Actions выкладывает сборки: открытая часть без опций — «тип ключ [комментарий]» (закрытая — в
# секретах окружений stage и production, docs/HANDOFF.md, «Смена ключа выкладки»).
deploy_pubkey="${DEPLOY_PUBKEY:-}"

log "пакеты"
apt-get update -q
apt-get -y -q upgrade
apt-get install -y -q --no-install-recommends \
  ca-certificates curl gnupg jq nftables unattended-upgrades apt-listchanges rsync sudo \
  debian-keyring debian-archive-keyring apt-transport-https

# Postgres 18 — из репозитория PGDG: в Debian 13 своя версия 17, а локально и в тестах у нас 18.
install -d /usr/share/postgresql-common/pgdg
curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
  https://www.postgresql.org/media/keys/ACCC4CF8.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main" \
  >/etc/apt/sources.list.d/pgdg.list
# Caddy — из репозитория проекта Caddy: в Debian версия отстаёт, а TLS и HTTP/3 лучше брать свежие.
curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
  | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
  >/etc/apt/sources.list.d/caddy-stable.list
apt-get update -q
apt-get install -y -q postgresql-18 pgbackrest caddy

log "подкачка 2 ГБ"
# У VPS netcup подкачки нет; без неё всплеск памяти (сборка индекса, два сервера и Postgres) убивает процесс.
if ! swapon --show | grep -q /swapfile; then
  if [ ! -f /swapfile ]; then
    fallocate -l 2G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile
  fi
  swapon /swapfile
fi
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
printf 'vm.swappiness=10\n' >/etc/sysctl.d/90-tutorless.conf
sysctl -q --system

log "пользователи и папки"
# tutorless — от него работает сервер, без входа; deploy — им GitHub Actions кладёт сборки и вызывает
# tutorless-activate через sudo (только эту команду).
id tutorless >/dev/null 2>&1 || useradd --system --home-dir /opt/tutorless --shell /usr/sbin/nologin tutorless
id deploy >/dev/null 2>&1 || useradd --create-home --shell /bin/bash deploy
install -d -m 755 -o root -g root /opt/tutorless
# Папка среды — root: в ней current и assets, которые пишет root (tutorless-activate). Будь она у deploy, он
# подменил бы assets ссылкой на /etc и через sudo писал бы туда от root. deploy пишет только в releases.
for env in prod stage; do
  install -d -m 755 -o root -g root "/opt/tutorless/$env"
  install -d -m 755 -o deploy -g deploy "/opt/tutorless/$env/releases"
  # Что могло остаться от владения deploy: assets, current.tmp — не ссылки, current — только ссылка.
  [ ! -L "/opt/tutorless/$env/assets" ] || rm -f -- "/opt/tutorless/$env/assets"
  rm -f -- "/opt/tutorless/$env/current.tmp"
  if [ -e "/opt/tutorless/$env/current" ] && [ ! -L "/opt/tutorless/$env/current" ]; then
    echo "setup: /opt/tutorless/$env/current is not a link" >&2
    exit 1
  fi
done
install -d -m 750 -o root -g tutorless /etc/tutorless
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
if [ -n "$deploy_pubkey" ]; then
  # Строкой «restrict <ключ>», прежняя строка с этим ключом заменяется; негодный ключ останавливает setup до правки.
  sh "$here/install-deploy-key" /home/deploy/.ssh/authorized_keys "$deploy_pubkey" deploy:deploy
fi
install -m 755 -o root -g root "$here/tutorless-activate" /usr/local/sbin/tutorless-activate
install -m 755 -o root -g root "$here/tutorless-backup" /usr/local/sbin/tutorless-backup
install -m 755 -o root -g root "$here/tutorless-offsite" /usr/local/sbin/tutorless-offsite
install -m 700 -o root -g root "$here/tutorless-server-secret" /usr/local/sbin/tutorless-server-secret
printf 'deploy ALL=(root) NOPASSWD: /usr/local/sbin/tutorless-activate\n' >/etc/sudoers.d/tutorless-deploy
chmod 440 /etc/sudoers.d/tutorless-deploy
visudo -cq

log "Postgres: настройки, роли и базы"
# Слушает только localhost (так по умолчанию в Debian). Память — с расчётом на две базы и два сервера на 8 ГБ.
cat >/etc/postgresql/18/main/conf.d/tutorless.conf <<'EOF'
listen_addresses = 'localhost'
shared_buffers = 1GB
effective_cache_size = 4GB
work_mem = 16MB
maintenance_work_mem = 256MB
max_connections = 60
password_encryption = scram-sha-256
EOF
# Копия у другого провайдера (pgBackRest → Backblaze B2, решения Даши 05.12 и 07.12.2026). Настройки pgBackRest
# ставятся всегда, а архив WAL включается, только когда deploy/put-secret.sh положил корзину, адрес, ключи и пароль
# шифрования: без них archive_command падал бы, а журнал копился бы на диске.
install -d -m 755 /etc/pgbackrest
install -m 644 "$here/pgbackrest.conf" /etc/pgbackrest/pgbackrest.conf
install -d -m 750 -o root -g postgres /etc/pgbackrest/conf.d
install -d -m 750 -o postgres -g postgres /var/spool/pgbackrest /var/log/pgbackrest
# Замок копий (tutorless-offsite): файл — у postgres, иначе, созданный здесь от root, он не открылся бы копиям.
offsite_lock=/var/spool/pgbackrest/tutorless-offsite.lock
[ -e "$offsite_lock" ] || install -m 640 -o postgres -g postgres /dev/null "$offsite_lock"
offsite=no
if [ -f /etc/pgbackrest/conf.d/repo.conf ]; then
  offsite=yes
  for option in repo1-s3-bucket repo1-s3-endpoint repo1-s3-region repo1-s3-key repo1-s3-key-secret repo1-cipher-pass; do
    grep -q "^$option=." /etc/pgbackrest/conf.d/repo.conf || offsite=no
  done
fi
if [ "$offsite" = yes ]; then
  install -m 644 "$here/postgres-archive.conf" /etc/postgresql/18/main/conf.d/archive.conf
else
  rm -f /etc/postgresql/18/main/conf.d/archive.conf
fi
# Перезапуск — под замком копий: идущую копию он оборвал бы, и пришла бы ложная тревога. Ждём её до 3 часов.
if ! flock -w 10800 "$offsite_lock" systemctl restart postgresql; then
  echo "setup: Postgres не перезапущен — копия идёт дольше 3 часов или перезапуск не удался (journalctl -u postgresql@18-main)" >&2
  exit 1
fi
# Кластер, восстановленный из копии (docs/HANDOFF.md, «Восстановить после гибели сервера»), сначала проигрывает журнал
# и до конца восстановления только читает: роли и хранилище копий — после. Ждём, пока кластер жив, — до часа, со
# строкой раз в минуту; упал — сразу ошибка (restart postgresql в Debian сам падение кластера не замечает).
waited=0
until recovery="$(runuser -u postgres -- psql -XAtqc 'select pg_is_in_recovery()' 2>/dev/null)" && [ "$recovery" = f ]; do
  if ! systemctl is-active --quiet postgresql@18-main; then
    echo "setup: Postgres не запустился — journalctl -u postgresql@18-main" >&2
    exit 1
  fi
  waited=$((waited + 1))
  if [ "$waited" -ge 3600 ]; then
    echo "setup: Postgres за час не вышел из восстановления" >&2
    exit 1
  fi
  [ $((waited % 60)) -ne 0 ] || echo "setup: Postgres ещё восстанавливается — $((waited / 60)) мин"
  sleep 1
done

# Пароль — через стандартный вход psql, а не аргументом: в списке процессов его не видно.
set_role() { # $1 — create или alter, $2 — роль, $3 — пароль
  printf "%s role %s with login password '%s';\n" "$1" "$2" "$3" | runuser -u postgres -- psql -q -v ON_ERROR_STOP=1
}

for env in prod stage; do
  role="tutorless_$env"
  envfile="/etc/tutorless/$env.env"
  if [ -f "$envfile" ]; then
    # Пароль роли — из файла окружения: у кластера, восстановленного из копии, роли со старыми паролями, а файлы
    # окружения нового сервера завёл первый запуск setup. На живом сервере пароль тот же — ничего не меняется.
    pass="$(sed -n "s|^DATABASE_URL=postgres://$role:\([^@]*\)@.*|\1|p" "$envfile")"
    if [ -n "$pass" ] && runuser -u postgres -- psql -tAc "select 1 from pg_roles where rolname = '$role'" | grep -q 1; then
      set_role alter "$role" "$pass"
    fi
  else
    pass="$(openssl rand -hex 24)"
    if runuser -u postgres -- psql -tAc "select 1 from pg_roles where rolname = '$role'" | grep -q 1; then
      set_role alter "$role" "$pass"
    else
      set_role create "$role" "$pass"
    fi
    if [ "$env" = prod ]; then
      port=8090
      extra=$'APP_ENV=production\n# Токен боевого бота (@tutorlessbot) — кладёт deploy/put-secret.sh, не руками в чат.\nBOT_TOKEN='
    else
      port=8091
      extra=$'APP_ENV=staging\n# Вход подменой — только на стенде; /api/auth/dev закрыт паролем в Caddy.\nDEV_AUTH=1\nBOT_TOKEN='
    fi
    umask 027
    cat >"$envfile" <<EOF
# Настройки сервера Tutorless ($env). Секреты — только здесь; в git — server/.env.example.
$extra
HTTP_ADDR=127.0.0.1:$port
DATABASE_URL=postgres://$role:$pass@127.0.0.1:5432/$role?sslmode=disable
EOF
    umask 022
    chown root:tutorless "$envfile"
    chmod 640 "$envfile"
  fi
  if ! runuser -u postgres -- psql -tAc "select 1 from pg_database where datname = '$role'" | grep -q 1; then
    runuser -u postgres -- createdb -O "$role" "$role"
  fi
done

log "systemd: две копии сервера на среду и ночные копии базы"
# Копии сервера (решение Даши 11.12.2026): у каждой свой порт — файл копии читается после файла среды и задаёт
# HTTP_ADDR. Первую выкладку после этой настройки tutorless-activate делает в green, переводит Caddy на неё и гасит
# прежний сервер tutorless@<среда> — без паузы для людей.
install -m 644 "$here/tutorless-api@.service" /etc/systemd/system/tutorless-api@.service
install -d -m 755 -o root -g root /opt/tutorless/slots
for env in prod stage; do
  if [ "$env" = prod ]; then ports="blue:8090 green:8092"; else ports="blue:8091 green:8093"; fi
  for slot in $ports; do
    name="$env-${slot%%:*}"
    printf 'HTTP_ADDR=127.0.0.1:%s\n' "${slot##*:}" >"/etc/tutorless/slot-$name.env"
    chown root:tutorless "/etc/tutorless/slot-$name.env"
    chmod 640 "/etc/tutorless/slot-$name.env"
    install -d -m 755 "/etc/systemd/system/tutorless-api@$name.service.d"
    printf '[Service]\nEnvironmentFile=/etc/tutorless/%s.env\nEnvironmentFile=/etc/tutorless/slot-%s.env\n' "$env" "$name" \
      >"/etc/systemd/system/tutorless-api@$name.service.d/slot.conf"
  done
done
install -m 644 "$here/tutorless-backup.service" /etc/systemd/system/tutorless-backup.service
install -m 644 "$here/tutorless-backup.timer" /etc/systemd/system/tutorless-backup.timer
install -m 644 "$here/tutorless-offsite@.service" /etc/systemd/system/tutorless-offsite@.service
for timer in full diff wal; do
  install -m 644 "$here/tutorless-offsite-$timer.timer" "/etc/systemd/system/tutorless-offsite-$timer.timer"
done
install -d -m 750 -o postgres -g postgres /var/backups/tutorless
systemctl daemon-reload
systemctl enable --now tutorless-backup.timer >/dev/null
if [ "$offsite" = yes ]; then
  # Хранилище создаётся один раз, когда его ещё нет: stanza-create берёт все блокировки pgBackRest без ожидания и
  # упал бы, пока идёт копия или отправка WAL. Существующее проверяет check — блокировок он не берёт, а кластер, не
  # совпадающий с хранилищем (свежий рядом с копиями старого сервера), не примет: setup остановится, а не перепишет
  # копии. Всё — под замком копий (tutorless-offsite), чтобы не столкнуться с ночной; не дождались замка — код 200
  # (у ошибок pgBackRest коды до 125).
  # Архив выключается обратно, только когда копия включается впервые (таймера wal ещё нет — без него сбой архива
  # остался бы без тревоги) или кластер не совпадает с хранилищем. На живой копии разовый сбой (B2, долгая копия)
  # архив не трогает: таймеры уже стоят, и тревогу даст db-wal.
  offsite_off() {
    echo "setup: $1 — архив WAL выключен снова" >&2
    rm -f /etc/postgresql/18/main/conf.d/archive.conf
    flock -w 10800 "$offsite_lock" systemctl restart postgresql || true
    exit 1
  }
  first_enable=no
  systemctl is-enabled --quiet tutorless-offsite-wal.timer || first_enable=yes
  # Код 1 у pgBackRest — «missing stanza path»: хранилища ещё нет.
  if ! stanza_code="$(runuser -u postgres -- pgbackrest --stanza=main info --output=json | jq -re '.[0].status.code')"; then
    [ "$first_enable" = no ] || offsite_off "pgbackrest info не ответил при первом включении"
    echo "setup: pgbackrest info не ответил — архив и таймеры как были, повторите setup" >&2
    exit 1
  fi
  check_status=0
  # shellcheck disable=SC2016 # скрипт для sh -c под замком: переменные раскрывает он
  check_out="$(runuser -u postgres -- flock -E 200 -w 10800 "$offsite_lock" sh -c '
    if [ "$1" = 1 ]; then pgbackrest --stanza=main stanza-create; fi
    pgbackrest --stanza=main check
  ' sh "$stanza_code" 2>&1)" || check_status=$?
  [ -z "$check_out" ] || printf '%s\n' "$check_out"
  case "$check_status" in
    0) ;;
    200)
      echo "setup: копия идёт дольше 3 часов — повторите setup позже; архив и таймеры как были" >&2
      exit 1
      ;;
    *)
      if printf '%s' "$check_out" | grep -qi 'do not match'; then
        offsite_off "кластер не совпадает с хранилищем копий (новый сервер — восстановить из копии, docs/HANDOFF.md)"
      fi
      [ "$first_enable" = no ] || offsite_off "хранилище копий не создалось или не проверилось при первом включении"
      echo "setup: проверка хранилища не прошла (сбой B2?) — архив и таймеры как были, повторите setup" >&2
      exit 1
      ;;
  esac
  systemctl enable --now tutorless-offsite-full.timer tutorless-offsite-diff.timer tutorless-offsite-wal.timer >/dev/null
  # Полная копия сразу, а не в воскресенье, если копий ещё нет или последняя — с другой линии времени (кластер
  # восстановлен из копии и пошёл своей линией): разностной не на что опереться. Сбой info — ошибка setup, а не
  # лишняя полная копия.
  info="$(runuser -u postgres -- pgbackrest --stanza=main info --output=json)"
  last_timeline="$(printf '%s' "$info" | jq -r '.[0].backup[-1].archive.start // "" | .[0:8]')"
  # Отдельной строкой: сбой psql внутри printf давал линию времени 00000000 и лишнюю полную копию (ревью s5, п. 19).
  timeline_id="$(runuser -u postgres -- psql -XAtqc 'select timeline_id from pg_control_checkpoint()')"
  timeline="$(printf '%08X' "$timeline_id")"
  if [ "$last_timeline" != "$timeline" ]; then
    systemctl start --no-block tutorless-offsite@full.service
  fi
else
  systemctl disable --now tutorless-offsite-full.timer tutorless-offsite-diff.timer tutorless-offsite-wal.timer >/dev/null 2>&1 || true
  echo "setup: копия у другого провайдера выключена — нет корзины, ключей или пароля в /etc/pgbackrest/conf.d/repo.conf" \
    "(docs/HANDOFF.md, «Копия базы у другого провайдера»)" >&2
fi

log "журналы"
install -d /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=500M\n' >/etc/systemd/journald.conf.d/tutorless.conf
systemctl restart systemd-journald

log "Caddy"
# Файлы веба Caddy берёт из общей папки assets (её ведёт tutorless-activate). Сборка, выложенная до появления
# папки, кладёт туда свои файлы сейчас — до новой настройки Caddy, иначе действующий сайт остался бы без JS.
# Читает nobody, как в tutorless-activate: папку сборки пишет deploy.
for env in prod stage; do
  install -d -m 755 -o root -g root "/opt/tutorless/$env/assets"
  for src in "/opt/tutorless/$env/current/web/assets"/*; do
    name="${src##*/}"
    [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || continue
    dst="/opt/tutorless/$env/assets/$name"
    [ -e "$dst" ] && continue
    runuser -u nobody -- cat -- "$src" >"$dst.incoming"
    chmod 644 "$dst.incoming"
    mv -f -- "$dst.incoming" "$dst"
  done
done
# Вставка в юнит — до нового Caddyfile: прежний Caddyfile с ней работает (папка просто есть), а новый без неё — нет,
# и оборвись bootstrap между ними, после перезагрузки сервера Caddy не открыл бы сокет (обзор D3).
caddy_unit=/etc/systemd/system/caddy.service.d/tutorless.conf
restart_caddy=no
if ! cmp -s "$here/caddy.service.conf" "$caddy_unit"; then
  install -d -m 755 "${caddy_unit%/*}"
  install -m 644 "$here/caddy.service.conf" "$caddy_unit"
  systemctl daemon-reload
  restart_caddy=yes
fi
install -m 644 "$here/Caddyfile" /etc/caddy/Caddyfile
# Адрес живой копии сервера ведёт tutorless-activate; до первой выкладки на две копии — прежний порт среды.
for env in prod stage; do
  if [ "$env" = prod ]; then port=8090; else port=8091; fi
  [ -f "/etc/caddy/tutorless-$env.caddy" ] || printf 'import app %s %s\n' "$env" "$port" >"/etc/caddy/tutorless-$env.caddy"
  chmod 644 "/etc/caddy/tutorless-$env.caddy"
done
# Пароль входа подменой на стенде — вне git; файла нет — Caddy не стартует, поэтому заглушка, которая не
# пускает никого (хэш случайной строки), пока deploy/put-secret.sh не положит настоящий.
if [ ! -f /etc/caddy/stage-dev-auth ]; then
  # Каждый шаг отдельной строкой: сбой openssl или caddy внутри подстановки оставил бы хэш пустой строки.
  stage_pass="$(openssl rand -hex 32)"
  stage_hash="$(caddy hash-password --plaintext "$stage_pass")"
  printf 'stage %s\n' "$stage_hash" >/etc/caddy/stage-dev-auth
  chown root:caddy /etc/caddy/stage-dev-auth
  chmod 640 /etc/caddy/stage-dev-auth
fi
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
# Вставка в юнит (папка сокета API администрирования) действует только после перезапуска: reload по новой настройке
# искал бы сокет, которого у работающего Caddy ещё нет. Поэтому её смена — перезапуск (секунда без сайта), и он же,
# если сокета нет (прошлый bootstrap оборвался до перезапуска, обзор D3); иначе — перечитать настройку без обрыва
# запросов.
systemctl enable caddy >/dev/null
if [ "$restart_caddy" = yes ] || [ ! -S /run/caddy/admin.sock ]; then
  # daemon-reload — и при повторе: обрыв мог прийтись между вставкой и ним, и без него нет папки сокета.
  systemctl daemon-reload
  systemctl restart caddy
else
  systemctl reload-or-restart caddy
fi

log "обновления безопасности"
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
# Ядро и libc требуют перезагрузки: она ночью по Москве (04:00 MSK = 01:00 UTC), когда людей меньше всего.
cat >/etc/apt/apt.conf.d/52tutorless-unattended <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "01:00";
EOF
timedatectl set-timezone UTC

log "SSH только по ключу"
# Сюда приходят только с ключом: пароль root из письма netcup больше не работает.
cat >/etc/ssh/sshd_config.d/10-tutorless.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
EOF
sshd -t
systemctl reload ssh

log "файрвол"
# Снаружи открыты только SSH, HTTP и HTTPS (TCP и QUIC для HTTP/3); Postgres и серверы — на localhost.
install -m 644 "$here/nftables.conf" /etc/nftables.conf
nft -c -f /etc/nftables.conf
systemctl enable nftables >/dev/null
systemctl restart nftables

log "готово"
echo "копия у другого провайдера: $offsite"
for env in prod stage; do
  slot="$(cat "/etc/caddy/tutorless-$env.caddy" 2>/dev/null || true)"
  printf '%s: %s; ' "$env" "$slot"
  for unit in "tutorless@$env" "tutorless-api@$env-blue" "tutorless-api@$env-green"; do
    printf '%s %s ' "$unit" "$(systemctl is-active "$unit" 2>/dev/null || true)"
  done
  echo
done
