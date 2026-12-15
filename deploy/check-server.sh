#!/bin/sh
# Проверка настройки сервера до bootstrap: Caddyfile (caddy fmt и validate), юниты systemd (systemd-analyze verify) и
# файрвол (nft -c) — в контейнере Debian 13 с теми же пакетами, что на сервере (deploy/check/Dockerfile). Ошибка в
# настройке иначе всплыла бы только на сервере, посреди setup.sh. Гонит задание infra в Actions
# (.github/workflows/deploy.yml); на Маке — тем же скриптом, нужен Docker.
#   sh deploy/check-server.sh
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"
# Образ временный: свой на запуск и убирается при любом исходе (общее правило Даши — образы *-check не копить).
image="tutorless-server-check:$$"
trap 'docker image rm -f "$image" >/dev/null 2>&1 || true' EXIT
echo "check-server: образ Debian 13 с systemd, nftables и Caddy" >&2
docker build --quiet --tag "$image" "$root/deploy/check" >/dev/null
# Сеть не нужна: всё проверяется на месте. NET_ADMIN — для nft -c: он сверяет правила с ядром в сети контейнера.
docker run --rm --network none --cap-add NET_ADMIN --volume "$root/deploy/server:/src:ro" "$image" check-server
