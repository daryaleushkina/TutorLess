#!/bin/sh
# Поведение Caddyfile на живом Caddy (зовёт inside.sh в образе deploy/check/Dockerfile): общий блок app — тот же, что
# на сервере, — на тестовом адресе по http, сборка веба — заглушки, сервер API — подставной Caddy с заголовками API
# (httpx.SecureHeaders). validate видит только синтаксис; здесь — что Caddy отвечает: язык лендинга, дубли адресов,
# заголовки ошибок и API, файлы, сжатые заранее, сокет администрирования.
set -eu

base=http://localhost:8080
web=/opt/tutorless/test/current/web
install -d -m 755 "$web/assets" /opt/tutorless/test/assets
# Папка сокета администрирования — такой, какой её создаст systemd по вставке в юнит (caddy.service.conf): убранная
# или переименованная папка уронит запуск Caddy ниже — сокет из Caddyfile открыть будет негде (обзор D3).
runtime_dir="$(sed -n 's/^RuntimeDirectory=//p' /src/caddy.service.conf)"
runtime_mode="$(sed -n 's/^RuntimeDirectoryMode=//p' /src/caddy.service.conf)"
if [ -z "$runtime_dir" ] || [ "$runtime_mode" != 0700 ]; then
  echo "check-server: Caddy — во вставке в юнит нет RuntimeDirectory или права не 0700: сокет увидят чужие" >&2
  exit 1
fi
install -d -m "$runtime_mode" "/run/$runtime_dir"
printf 'app\n' >"$web/index.html"
printf 'landing-ru\n' >"$web/landing.html"
printf 'brotli\n' >"$web/landing.html.br"
printf 'landing-en\n' >"$web/landing-en.html"
printf 'plain\n' >"$web/assets/app-AbCd1234.js"
# Содержимое .br Caddy не распаковывает — отдаёт как есть с Content-Encoding: br; по нему и видно, какой файл ушёл.
printf 'brotli\n' >"$web/assets/app-AbCd1234.js.br"

cat >/etc/caddy/test.caddy <<'CADDY'
import /etc/caddy/Caddyfile

http://localhost:8080 {
	import app test 9000
}

# Подставной сервер API: заголовки — как у httpx.SecureHeaders; адрес без имени — прокси передаёт Host страницы.
http://:9000 {
	header Referrer-Policy "no-referrer"
	header Content-Security-Policy "default-src 'none'; frame-ancestors 'none'"
	respond "api" 200
}
CADDY
# Боевые адреса из Caddyfile без сети сертификатов не получат — это ожидаемо и тесту не мешает; журнал Caddy — только
# при провале.
log=/tmp/caddy.log
if ! caddy start --config /etc/caddy/test.caddy --adapter caddyfile >"$log" 2>&1; then
  cat "$log" >&2
  exit 1
fi

fails=0
# expect <что проверяем> <ответ> <шаблон grep -E> — без учёта регистра: имена заголовков Go пишет по-своему.
expect() {
  if ! printf '%s\n' "$2" | grep -Eiq -- "$3"; then
    echo "check-server: Caddy — $1: в ответе нет /$3/:" >&2
    printf '%s\n' "$2" | sed 's/^/    /' >&2
    fails=$((fails + 1))
  fi
}
reject() {
  if printf '%s\n' "$2" | grep -Eiq -- "$3"; then
    echo "check-server: Caddy — $1: в ответе лишнее /$3/:" >&2
    printf '%s\n' "$2" | sed 's/^/    /' >&2
    fails=$((fails + 1))
  fi
}
# Ответ целиком: строка статуса, заголовки и тело.
get() { curl -sS --include "$@" | tr -d '\r'; }

r="$(get -H 'Accept-Language: ru-RU,ru;q=0.9' "$base/")"
expect "/ по-русски" "$r" '^landing-ru$'
expect "/ — Vary" "$r" '^vary: Cookie, Accept-Language$'
r="$(get -H 'Accept-Language: en-US,en;q=0.9' "$base/")"
expect "/ по-английски" "$r" '^landing-en$'
r="$(get -H 'Accept-Language: en-US' -H 'Cookie: a=1; greprep.locale=ru' "$base/")"
expect "/ — выбор переключателя главнее браузера" "$r" '^landing-ru$'
r="$(get -H 'Accept-Language: ru' -H 'Cookie: greprep.locale=en' "$base/")"
expect "/ — английский выбором" "$r" '^landing-en$'
for page in landing.html landing-en.html; do
  r="$(get "$base/$page")"
  expect "/$page — на /" "$r" '^HTTP/1.1 301 '
  expect "/$page — на /" "$r" '^location: /$'
done
r="$(get "$base/tg/home")"
expect "/tg/home — приложение" "$r" '^app$'
expect "страница — HSTS" "$r" '^strict-transport-security: max-age=63072000; includeSubDomains; preload$'
expect "страница — Referrer-Policy" "$r" '^referrer-policy: strict-origin-when-cross-origin$'
reject "страница — Server" "$r" '^server:'

r="$(get -H 'Accept-Encoding: br, gzip' "$base/assets/app-AbCd1234.js")"
expect "файл сборки — сжатый заранее" "$r" '^content-encoding: br$'
expect "файл сборки — сжатый заранее" "$r" '^brotli$'
expect "файл сборки — навсегда" "$r" '^cache-control: public, max-age=31536000, immutable$'
r="$(get "$base/assets/app-AbCd1234.js")"
expect "файл сборки без br" "$r" '^plain$'
# Не GET к файлу: Caddy file_server ставит заголовки сжатого файла раньше, чем отказывает в методе (обзор D3) —
# ошибка не должна унести их с собой: клиент стал бы распаковывать текст ошибки.
for path in /assets/app-AbCd1234.js /; do
  r="$(get -X POST -H 'Accept-Encoding: br, zstd' "$base$path")"
  expect "POST $path — 405" "$r" '^HTTP/1.1 405 '
  expect "POST $path — Allow" "$r" '^allow: GET, HEAD$'
  reject "POST $path — заголовки сжатого файла" "$r" '^content-encoding:'
  expect "POST $path — текст ошибки" "$r" '^405 Method Not Allowed$'
  reject "POST $path — длина сжатого файла" "$r" '^content-length: 7$'
done
r="$(get "$base/assets/gone-AbCd1234.js")"
expect "нет файла — 404" "$r" '^HTTP/1.1 404 '
expect "ошибка — HSTS" "$r" '^strict-transport-security: '
expect "ошибка — nosniff" "$r" '^x-content-type-options: nosniff$'
expect "ошибка — не кэшируется" "$r" '^cache-control: no-store$'
reject "ошибка — Server" "$r" '^server:'

r="$(get "$base/api/health")"
expect "API — ответ" "$r" '^api$'
expect "API — своя Referrer-Policy" "$r" '^referrer-policy: no-referrer$'
reject "API — чужая Referrer-Policy" "$r" '^referrer-policy: strict-origin'
expect "API — своя CSP" "$r" "^content-security-policy: default-src 'none'; frame-ancestors 'none'$"
expect "API — HSTS" "$r" '^strict-transport-security: '

# Администрирование — только сокет: порт 2019 закрыт, сокет отвечает, папка сокета — только владельцу.
if curl -sS --max-time 2 -o /dev/null http://localhost:2019/config/ 2>/dev/null; then
  echo "check-server: Caddy — администрирование отвечает на localhost:2019" >&2
  fails=$((fails + 1))
fi
r="$(curl -sS --unix-socket /run/caddy/admin.sock http://localhost/config/apps/http/servers 2>&1 || true)"
expect "администрирование через сокет" "$r" 'srv'

caddy stop --config /etc/caddy/test.caddy --adapter caddyfile >>"$log" 2>&1 || true
if [ "$fails" -ne 0 ]; then
  echo "check-server: Caddy — не сошлось проверок: $fails" >&2
  exit 1
fi
