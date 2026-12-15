#!/bin/sh
# Сборка и выкладка одной среды: сервер Go под linux/amd64 и веб, загрузка на сервер, переключение
# (tutorless-activate: миграции, перезапуск, сверка версии, откат при сбое).
#   sh deploy/release.sh stage deploy@62.83.173.55
#   sh deploy/release.sh prod deploy@62.83.173.55
# Выкладывается HEAD. GitHub Actions зовёт этот же скрипт (.github/workflows/deploy.yml): вливание в main
# выкладывает сначала стенд, после зелёной проверки на нём — бой (решение Даши 06.10.2026).
set -eu

env="${1:-}"
target="${2:-}"
case "$env" in
  prod | stage) ;;
  *)
    echo "usage: sh deploy/release.sh <prod|stage> deploy@<host>" >&2; exit 2
    ;;
esac
[ -n "$target" ] || {
  echo "usage: sh deploy/release.sh <prod|stage> deploy@<host>" >&2; exit 2
}

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
sha="$(git rev-parse HEAD)"
# Собранное должно совпадать с коммитом: иначе в бою окажется то, чего нет в истории. Проверяется всё дерево:
# сборку меняют и корневые package.json, pnpm-lock.yaml, pnpm-workspace.yaml, tsconfig.
dirty="$(git status --porcelain)"
if [ -z "${CI:-}" ] && [ -n "$dirty" ]; then
  echo "release: есть незакоммиченные изменения — выкладывается только закоммиченное" >&2
  git status --short >&2
  exit 1
fi

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
# mktemp -d создаёт папку 700, а rsync переносит её права на папку сборки: сервер (пользователь tutorless) не смог
# бы прочитать свою же сборку.
chmod 755 "$out"

echo "release: $env $sha — сервер" >&2
(cd server && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags='-s -w' -o "$out/greprep" ./cmd/greprep)

echo "release: $env $sha — веб" >&2
short="$(printf %s "$sha" | cut -c1-7)"
# Вход подменой на экране входа виден только в сборке стенда; в бою сервер ответил бы на него 404.
if [ "$env" = stage ]; then
  VITE_DEV_SIGN_IN=1 GP_APP_VERSION="$short" pnpm build >&2
else
  GP_APP_VERSION="$short" pnpm build >&2
fi
cp -R apps/web/dist "$out/web"
printf 'APP_VERSION=%s\n' "$sha" >"$out/release.env"

echo "release: $env $sha — загрузка и переключение" >&2
# Загрузка — в свою временную папку рядом (у каждой выкладки своя: ручная и CI одного коммита не мешают друг
# другу); на место её переносит tutorless-activate под замком среды. Оборванная загрузка не оставит полусборку, а
# повторная выкладка действующего коммита не тронет его папку.
upload=".upload-$sha-$(date +%s)$$"
rsync -az "$out/" "$target:/opt/tutorless/$env/releases/$upload/"
# shellcheck disable=SC2029 # среда, коммит и папка проверены выше и подставляются здесь
ssh "$target" sudo /usr/local/sbin/tutorless-activate "$env" "$sha" "$upload"
