#!/bin/sh
# Сборка и выкладка одной среды: сервер Go под linux/amd64 и веб, загрузка на сервер, переключение
# (tutorless-activate: миграции, перезапуск, сверка версии, откат при сбое).
#   sh deploy/release.sh stage deploy@62.83.173.55 [готовая сборка]
#   sh deploy/release.sh prod deploy@62.83.173.55 [готовая сборка]
# Выкладывается HEAD. GitHub Actions зовёт этот же скрипт (.github/workflows/deploy.yml) со сборкой задания build:
# вливание в main выкладывает сначала стенд, после зелёной проверки на нём — бой (решение Даши 06.10.2026).
set -eu

env="${1:-}"
target="${2:-}"
case "$env" in
  prod | stage) ;;
  *)
    echo "usage: sh deploy/release.sh <prod|stage> deploy@<host> [сборка]" >&2; exit 2
    ;;
esac
[ -n "$target" ] || {
  echo "usage: sh deploy/release.sh <prod|stage> deploy@<host> [сборка]" >&2; exit 2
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
own=""
trap 'rm -rf "$out"; if [ -n "$own" ]; then rm -rf "$own"; fi' EXIT
# mktemp -d создаёт папку 700, а rsync переносит её права на папку сборки: сервер (пользователь tutorless) не смог
# бы прочитать свою же сборку.
chmod 755 "$out"

# Готовая сборка (deploy/build.sh; в Actions — артефакт задания build) — третьим аргументом; без неё собираем здесь.
built="${3:-}"
if [ -z "$built" ]; then
  built="$(mktemp -d)"
  own="$built"
  sh deploy/build.sh "$built"
fi
grep -qx "APP_VERSION=$sha" "$built/release.env" || {
  echo "release: сборка в $built не от $sha" >&2
  exit 1
}
cp "$built/greprep" "$built/release.env" "$out/"
# Артефакт Actions не хранит права файлов — сервер должен остаться исполняемым.
chmod 755 "$out/greprep"
cp -R "$built/web-$env" "$out/web"

echo "release: $env $sha — загрузка и переключение" >&2
# Загрузка — в свою временную папку рядом (у каждой выкладки своя: ручная и CI одного коммита не мешают друг
# другу); на место её переносит tutorless-activate под замком среды. Оборванная загрузка не оставит полусборку, а
# повторная выкладка действующего коммита не тронет его папку.
upload=".upload-$sha-$(date +%s)$$"
rsync -az "$out/" "$target:/opt/tutorless/$env/releases/$upload/"
# shellcheck disable=SC2029 # среда, коммит и папка проверены выше и подставляются здесь
ssh "$target" sudo /usr/local/sbin/tutorless-activate "$env" "$sha" "$upload"
