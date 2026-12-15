#!/bin/sh
# smoke до трёх попыток через 15 с (ревью s5, п. 6): сразу после переключения Caddy и прогрев сервера иногда отвечают
# не с первого раза, а красный smoke боя откатывает выкладку — ложная тревога стоила бы отката.
#   sh deploy/smoke-retry.sh <prod|stage> <адрес> <коммит>   (аргументы и окружение — как у smoke.sh)
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
for attempt in 1 2 3; do
  if sh "$here/smoke.sh" "$@"; then exit 0; fi
  if [ "$attempt" != 3 ]; then
    echo "smoke-retry: попытка $attempt красная — повтор через 15 с" >&2
    sleep 15
  fi
done
exit 1
