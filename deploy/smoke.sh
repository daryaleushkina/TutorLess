#!/bin/sh
# Проверка среды после выкладки: та ли версия, отдаются ли сайт и мини-апп, закрыт ли вход подменой.
#   sh deploy/smoke.sh stage https://stage.tutorless.app <коммит>   (STAGE_DEV_AUTH=stage:<пароль>)
#   sh deploy/smoke.sh prod https://tutorless.app <коммит>
# На стенде вход подменой без пароля — 401, с паролем — сессия и /api/me; в бою он отвечает 404.
set -eu

env="${1:?usage: sh deploy/smoke.sh <prod|stage> <base-url> <sha>}"
base="${2:?usage: sh deploy/smoke.sh <prod|stage> <base-url> <sha>}"
sha="${3:?usage: sh deploy/smoke.sh <prod|stage> <base-url> <sha>}"

fail() {
  echo "smoke: $env: $*" >&2
  exit 1
}

health="$(curl -fsS --max-time 10 "$base/api/health")" || fail "нет ответа /api/health"
case "$health" in
  *"\"version\":\"$sha\""*) ;;
  *) fail "в /api/health не $sha: $health" ;;
esac

for path in / /tg/ /progress; do
  body="$(curl -fsS --max-time 10 "$base$path")" || fail "$path не открылся"
  case "$body" in
    *'<div id="root">'*) ;;
    *) fail "$path — не страница приложения" ;;
  esac
done

dev='{"name":"smoke","transport":"bearer"}'
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 -X POST -H 'content-type: application/json' --data "$dev" "$base/api/auth/dev")"
if [ "$env" = prod ]; then
  [ "$code" = 404 ] || fail "вход подменой в бою отвечает $code, а не 404"
else
  [ "$code" = 401 ] || fail "вход подменой на стенде открыт без пароля ($code)"
  [ -n "${STAGE_DEV_AUTH:-}" ] || fail "нет STAGE_DEV_AUTH — нечем проверить вход подменой"
  token="$(curl -fsS --max-time 10 -u "$STAGE_DEV_AUTH" -X POST -H 'content-type: application/json' --data "$dev" \
    "$base/api/auth/dev" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
  [ -n "$token" ] || fail "вход подменой не выдал токен"
  curl -fsS --max-time 10 -o /dev/null -H "Authorization: Bearer $token" "$base/api/me" || fail "/api/me не ответил"
fi

echo "smoke: $env ($base) на $sha — зелёный" >&2
