#!/bin/sh
# Проверки внутри образа deploy/check/Dockerfile; зовёт deploy/check-server.sh, папка deploy/server — в /src. Файлы
# ложатся туда же, куда их кладёт setup.sh, а секреты и адреса копий — заглушками.
set -eu

src=/src
say() { echo "check-server: $*" >&2; }

say "caddy fmt"
if ! caddy fmt "$src/Caddyfile" | diff -u "$src/Caddyfile" - >&2; then
  say "Caddyfile не в формате caddy fmt (выше — разница): поправить по ней"
  exit 1
fi

caddy_version="$(caddy version)"
say "caddy validate (${caddy_version%% *})"
install -m 644 "$src/Caddyfile" /etc/caddy/Caddyfile
printf 'import app prod 8090\n' >/etc/caddy/tutorless-prod.caddy
printf 'import app stage 8091\n' >/etc/caddy/tutorless-stage.caddy
stage_hash="$(caddy hash-password --plaintext check)"
printf 'stage %s\n' "$stage_hash" >/etc/caddy/stage-dev-auth
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

say "Caddy в работе (deploy/check/caddy-test.sh)"
sh /usr/local/lib/check-server/caddy-test.sh

say "systemd-analyze verify"
install -d -m 755 /etc/systemd/system/caddy.service.d /usr/local/sbin
install -m 644 "$src/caddy.service.conf" /etc/systemd/system/caddy.service.d/tutorless.conf
for unit in "$src"/*.service "$src"/*.timer; do
  install -m 644 "$unit" "/etc/systemd/system/${unit##*/}"
done
for script in tutorless-backup tutorless-offsite; do
  install -m 755 "$src/$script" "/usr/local/sbin/$script"
done
# Postgres (Requires= у сервера) здесь не ставится — нужен только его юнит, чтобы verify проверил связи.
printf '[Unit]\nDescription=PostgreSQL (stub)\n[Service]\nType=oneshot\nExecStart=/bin/true\n' \
  >/etc/systemd/system/postgresql.service
# Сервер Go в копии кладёт выкладка (tutorless-activate) — здесь заглушка: verify проверяет, что ExecStart исполним.
install -d -m 755 /opt/tutorless/slots/prod-blue
printf '#!/bin/sh\n' >/opt/tutorless/slots/prod-blue/greprep
chmod 755 /opt/tutorless/slots/prod-blue/greprep
# Неверное значение или неизвестный ключ verify лишь называет («ignoring») и выходит с 0, а systemd на сервере так же
# молча пропустит строку — поэтому провал любой его вывод: на чистых юнитах он молчит.
status=0
report="$(systemd-analyze verify --man=no caddy.service tutorless-api@prod-blue.service tutorless-backup.service \
  tutorless-backup.timer tutorless-offsite@full.service tutorless-offsite-full.timer tutorless-offsite-diff.timer \
  tutorless-offsite-wal.timer 2>&1)" || status=$?
if [ "$status" -ne 0 ] || [ -n "$report" ]; then
  echo "$report" >&2
  say "systemd-analyze verify нашёл замечания (выше) — systemd пропустил бы эти строки"
  exit 1
fi

say "nft -c"
nft -c -f "$src/nftables.conf"
say "готово"
