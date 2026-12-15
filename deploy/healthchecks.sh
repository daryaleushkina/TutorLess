#!/bin/sh
# Заводит и обновляет проверки во внешнем мониторинге Healthchecks.io (решения Даши 06.10 и 07.12.2026: бесплатный
# сервис, тревога в Telegram). Запуск с Мака, ключ API проекта (Settings → API Access → API key, не read-only) —
# из буфера обмена, никуда не сохраняется:
#   sh deploy/healthchecks.sh
# Проверку с тем же slug сервис обновляет, а не дублирует (unique), так что запуск можно повторять. Тревога идёт во
# все интеграции проекта (channels="*"): Telegram Даша подключает в самом Healthchecks.
#
#   uptime-prod, uptime-stage — бой и стенд отвечают (.github/workflows/uptime.yml, раз в 5 минут). Расписание
#     GitHub неточное, поэтому тревога — через 30 минут без отметки; ответ с ошибкой — сразу.
#   db-wal     — архив WAL уходит в B2 (tutorless-offsite wal, раз в 10 минут);
#   db-backup  — копия в B2 (tutorless-offsite full|diff, каждую ночь в 02:00 UTC);
#   db-dump    — ночной pg_dump на самом сервере (tutorless-backup, 00:30 UTC).
set -eu

key="$(pbpaste | tr -d '\r\n ')"
printf %s "$key" | grep -Eq '^[A-Za-z0-9_-]{32,48}$' || {
  echo "healthchecks: в буфере не ключ API Healthchecks" >&2; exit 1
}

upsert() { # $1 — slug, $2 — срок между отметками (с), $3 — запас (с), $4 — описание
  body="$(printf '{"name":"%s","slug":"%s","timeout":%s,"grace":%s,"desc":"%s","channels":"*","unique":["slug"]}' \
    "$1" "$1" "$2" "$3" "$4")"
  # Ключ — заголовком из stdin (-H @-), а не аргументом: в списке процессов его не видно.
  code="$(printf 'X-Api-Key: %s\n' "$key" | curl -sS --max-time 20 -o /dev/null -w '%{http_code}' \
    -H @- -H 'Content-Type: application/json' --data "$body" https://healthchecks.io/api/v3/checks/)"
  case "$code" in
    200) echo "healthchecks: $1 обновлена" ;;
    201) echo "healthchecks: $1 создана" ;;
    *)
      echo "healthchecks: $1 — ответ $code" >&2; return 1
      ;;
  esac
}

upsert uptime-prod 600 1200 "https://tutorless.app отвечает (GitHub Actions uptime.yml)"
upsert uptime-stage 600 1200 "https://stage.tutorless.app отвечает (GitHub Actions uptime.yml)"
upsert db-wal 600 1200 "Архив WAL уходит в Backblaze B2 (tutorless-offsite wal)"
upsert db-backup 86400 10800 "Копия базы в Backblaze B2 (tutorless-offsite full и diff)"
upsert db-dump 86400 7200 "Ночной pg_dump на сервере (tutorless-backup)"
