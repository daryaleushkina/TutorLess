#!/bin/sh
# Живая сборка боя перед выкладкой (.github/workflows/deploy.yml, задание prod) — на неё откатываемся при красном
# smoke, и коммит старее её не выкладывается (ревью s5, п. 27): Deploy прошлого коммита, перезапущенный руками, затёр
# бы новый. Версия — со ссылки current на сервере, а не из /api/health: тот отвечает 503 и без базы, а сверка нужна
# именно тогда. Нет связи с сервером — отказ: выложить без неё всё равно нельзя.
#   sh deploy/live-before.sh deploy@<сервер> <коммит>   → печатает «sha=<живая>» для $GITHUB_OUTPUT
# Нужна история git (checkout с fetch-depth: 0).
set -eu
target="${1:?usage: sh deploy/live-before.sh deploy@<сервер> <коммит>}"
sha="${2:?usage: sh deploy/live-before.sh deploy@<сервер> <коммит>}"
current="$(ssh "$target" 'readlink -f /opt/tutorless/prod/current')"
live="${current##*/}"
case "$live" in
  *[!0-9a-f]* | '')
    echo "live-before: ссылка current боя — не сборка коммита ($current)" >&2
    exit 1
    ;;
  *) ;;
esac
if [ "${#live}" != 40 ]; then
  echo "live-before: ссылка current боя — не сборка коммита ($current)" >&2
  exit 1
fi
if ! git merge-base --is-ancestor "$live" "$sha" 2>/dev/null; then
  echo "live-before: в бою $live — он не предок $sha: коммит старее живого не выкладывается (намеренный откат — руками, docs/HANDOFF.md, «Откат»)" >&2
  exit 1
fi
echo "live-before: в бою $live — предок $sha" >&2
echo "sha=$live"
