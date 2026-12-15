#!/bin/sh
# Живая версия боя перед выкладкой (.github/workflows/deploy.yml, задание prod) — на неё откатываемся при красном smoke,
# и коммит старее её не выкладывается (ревью s5, п. 27): Deploy прошлого коммита, перезапущенный руками, затёр бы новый.
#   sh deploy/live-before.sh <адрес> <коммит>   → печатает «sha=<живая>» для $GITHUB_OUTPUT («sha=» — сверять не с чем)
# Нужна история git (checkout с fetch-depth: 0). Бой не отвечает — выкладка идёт без отката: чинящий коммит не должен
# ждать, а затереть более новую живую версию тут нечем.
set -eu
base="${1:?usage: sh deploy/live-before.sh <адрес> <коммит>}"
sha="${2:?usage: sh deploy/live-before.sh <адрес> <коммит>}"
if ! health="$(curl -fsS --max-time 10 --retry 2 "$base/api/health")"; then
  echo "live-before: $base/api/health не ответил — сверять не с чем, отката не будет" >&2
  echo "sha="
  exit 0
fi
live="$(printf '%s' "$health" | sed -n 's/.*"version":"\([0-9a-f]\{40\}\)".*/\1/p')"
if [ -z "$live" ]; then
  echo "live-before: в ответе /api/health нет версии ($health) — сверять не с чем, отката не будет" >&2
  echo "sha="
  exit 0
fi
if ! git merge-base --is-ancestor "$live" "$sha" 2>/dev/null; then
  echo "live-before: в бою $live — он не предок $sha: коммит старее живого не выкладывается (намеренный откат — руками, docs/HANDOFF.md, «Откат»)" >&2
  exit 1
fi
echo "live-before: в бою $live — предок $sha" >&2
echo "sha=$live"
