# Проверка настройки сервера (deploy/check-server.sh) — в той же ОС, что сервер (Debian 13), с пакетами из тех же
# источников, что ставит deploy/server/setup.sh: systemd и nftables — из Debian, Caddy — из репозитория проекта Caddy.
# Образ Debian закреплён хэшем (его обновляет Dependabot); пакеты — свежие, какие получит и сервер при bootstrap.
# netbase (/etc/protocols) в полной Debian стоит всегда: без него nft не знает имён протоколов (ipv6-icmp).
FROM debian:13-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl gpg netbase systemd nftables \
  && curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
  | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg \
  && curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt >/etc/apt/sources.list.d/caddy-stable.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends caddy \
  && rm -rf /var/lib/apt/lists/*

COPY inside.sh /usr/local/bin/check-server
COPY caddy-test.sh /usr/local/lib/check-server/caddy-test.sh
