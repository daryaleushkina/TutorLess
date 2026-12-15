#!/bin/sh
# Сборка одного коммита для выкладки: сервер Go под linux/amd64 и веб — для стенда (с входом подменой) и для боя.
#   sh deploy/build.sh <папка>
# В Actions собирает задание build — без секретов и без кэша (.github/workflows/deploy.yml), стенд и бой получают её
# артефактом: в бой уходит тот же сервер, что прошёл проверку на стенде. Руками сборку делает release.sh.
# Веб получает только свои переменные: все VITE_* из окружения снимаются (иначе случайная переменная оболочки или CI
# попала бы в сборку).
set -eu

out="${1:?usage: sh deploy/build.sh <папка>}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
sha="$(git rev-parse HEAD)"
short="$(printf %s "$sha" | cut -c1-7)"

echo "build: $sha — сервер" >&2
(cd server && go mod verify >&2 && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags='-s -w' -o "$out/greprep" ./cmd/greprep)

for env in stage prod; do
  echo "build: $sha — веб ($env)" >&2
  (
    for name in $(env | sed -n 's/^\(VITE_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$name"; done
    # Вход подменой на экране входа виден только в сборке стенда; в бою сервер ответил бы на него 404.
    if [ "$env" = stage ]; then
      VITE_DEV_SIGN_IN=1 GP_APP_VERSION="$short" pnpm build >&2
    else
      GP_APP_VERSION="$short" pnpm build >&2
    fi
  )
  rm -rf "$out/web-$env"
  cp -R apps/web/dist "$out/web-$env"
  # .br и .zst рядом с текстовыми файлами — Caddy отдаёт их без сжатия на лету (scripts/precompress.ts).
  node scripts/precompress.ts "$out/web-$env"
done
printf 'APP_VERSION=%s\n' "$sha" >"$out/release.env"
echo "build: $sha — готово в $out" >&2
