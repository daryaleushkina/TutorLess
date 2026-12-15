#!/bin/sh
# Репетиция восстановления копии на Маке, в Docker. Берёт настоящие deploy/server/pgbackrest.conf и
# postgres-archive.conf (как на сервере), только хранилище — папка, а не Backblaze B2: S3 до B2 проверяют
# `pgbackrest check` и пробное восстановление на самом сервере (docs/HANDOFF.md, «Копия базы у другого провайдера»).
#
# Что проверяет: создание хранилища, архив WAL, полную и разностную копии, verify, шифрование файлов хранилища,
# восстановление в чистый кластер («новый сервер») на момент времени и до конца журнала.
#   sh deploy/backup-drill.sh
# Свои контейнеры, том, сеть и образ убирает при любом исходе.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
tag="tutorless-backup-drill-$$"
image="$tag:local"
repo="$tag-repo"
# Второе хранилище — для опыта с переполненной очередью: в первом журнал должен остаться непрерывным.
repo_d="$tag-repo-d"
pgdata=/var/lib/postgresql/18/docker
cipher="$(openssl rand -base64 36)"
work="$(mktemp -d)"

# -v у docker rm: образ Postgres объявляет VOLUME, и у каждого контейнера свой безымянный том с кластером.
cleanup() {
  docker rm -f -v "$tag-a" "$tag-b" "$tag-c" "$tag-d" >/dev/null 2>&1 || true
  docker volume rm -f "$repo" "$repo_d" >/dev/null 2>&1 || true
  docker image rm -f "$image" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

say() { printf '\n== %s\n' "$*"; }
fail() {
  echo "backup-drill: $*" >&2; exit 1
}

say "образ: Postgres 18.6 (как в compose.yaml) и pgBackRest из PGDG"
# Подключение файла архива — как setup.sh кладёт его в conf.d. Скрипт первого запуска — в образе: смонтированный
# с Мака Docker Desktop отдаёт исполняемым, но запустить не даёт.
cat >"$work/10-archive.sh" <<'EOF'
#!/bin/sh
echo "include '/etc/tutorless/postgres-archive.conf'" >> "$PGDATA/postgresql.conf"
EOF
cat >"$work/Dockerfile" <<'EOF'
FROM postgres:18.6
RUN apt-get update -q && apt-get install -y -q --no-install-recommends pgbackrest jq \
 && rm -rf /var/lib/apt/lists/* \
 && install -d -o postgres -g postgres -m 750 /var/spool/pgbackrest /var/log/pgbackrest /var/lib/pgbackrest
COPY --chmod=755 10-archive.sh /docker-entrypoint-initdb.d/10-archive.sh
EOF
docker build -q -t "$image" "$work" >/dev/null

# Пароль шифрования — как его кладёт put-secret.sh в repo.conf; остальное из repo.conf (корзина, ключи B2) здесь
# не нужно: хранилище — папка на томе, общем для «старого» и «нового» сервера.
printf '[global]\nrepo1-cipher-pass=%s\n' "$cipher" >"$work/repo.conf"
chmod 644 "$work/repo.conf"

run_pg() { # $1 — имя контейнера; дальше — аргументы docker run до образа
  name="$1"; shift
  # Без --rm: упавший контейнер оставляет журнал для docker logs; убирает его cleanup при любом исходе.
  docker run -d --name "$name" \
    -e POSTGRES_HOST_AUTH_METHOD=trust \
    -e PGBACKREST_REPO1_TYPE=posix -e PGBACKREST_REPO1_PATH=/var/lib/pgbackrest \
    -e PGBACKREST_PG1_PATH="$pgdata" -e PGBACKREST_LOG_LEVEL_CONSOLE=warn \
    -v "$here/server/pgbackrest.conf:/etc/pgbackrest/pgbackrest.conf:ro" \
    -v "$work/repo.conf:/etc/pgbackrest/conf.d/repo.conf:ro" \
    -v "$here/server/postgres-archive.conf:/etc/tutorless/postgres-archive.conf:ro" \
    -v "$here/server/tutorless-offsite:/opt/tutorless-offsite:ro" \
    -v "${vol:-$repo}:/var/lib/pgbackrest" "$@" >/dev/null
}
as_pg() {
  name="$1"; shift
  docker exec -u postgres "$name" "$@"
}
sql() { as_pg "$1" psql -XAtq -v ON_ERROR_STOP=1 -c "$2"; }
wait_ready() {
  i=0
  # По TCP: временный сервер первого запуска образа (initdb) слушает только сокет, а настройки из 10-archive.sh
  # действуют лишь у основного.
  until as_pg "$1" pg_isready -q -h 127.0.0.1 2>/dev/null && as_pg "$1" psql -XAtq -h 127.0.0.1 -c 'select 1' >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 120 ] || {
      docker logs "$1" >&2 || true
      fail "Postgres в $1 не поднялся"
    }
    sleep 1
  done
}

say "«старый сервер»: кластер, хранилище, архив WAL"
docker volume create "$repo" >/dev/null
# Том хранилища создаётся от root, а pgBackRest пишет от postgres.
docker run --rm -v "$repo:/repo" "$image" chown postgres:postgres /repo
run_pg "$tag-a" "$image"
wait_ready "$tag-a"
archive_mode="$(sql "$tag-a" "select current_setting('archive_mode')")" || fail "не прочитать archive_mode"
[ "$archive_mode" = on ] || fail "archive_mode не включился"
as_pg "$tag-a" pgbackrest --stanza=main stanza-create
as_pg "$tag-a" pgbackrest --stanza=main check

say "данные, полная копия, verify"
# Базы боя и стенда — их наличие проверяет tutorless-offsite restore-test.
sql "$tag-a" "create database tutorless_prod"
sql "$tag-a" "create database tutorless_stage"
sql "$tag-a" "create table drill (n int primary key, phase text not null)"
sql "$tag-a" "insert into drill select n, 'before-full' from generate_series(1, 1000) n"
as_pg "$tag-a" pgbackrest --stanza=main backup --type=full
as_pg "$tag-a" pgbackrest --stanza=main verify
# Хранилище зашифровано: даже служебный backup.info не читается как текст.
if docker run --rm -v "$repo:/repo" "$image" grep -q '\[backrest\]' /repo/backup/main/backup.info; then
  fail "backup.info в хранилище не зашифрован"
fi

say "ещё данные, точка восстановления, разностная копия, данные после точки"
sql "$tag-a" "insert into drill select n, 'before-target' from generate_series(1001, 1500) n"
target="$(sql "$tag-a" "select clock_timestamp()")"
sleep 1
as_pg "$tag-a" pgbackrest --stanza=main backup --type=diff
sql "$tag-a" "insert into drill select n, 'after-target' from generate_series(1501, 2000) n"
# check переключает WAL и ждёт, пока файл ляжет в хранилище: всё записанное — в архиве.
as_pg "$tag-a" pgbackrest --stanza=main check

say "tutorless-offsite restore-test — пробное восстановление рядом с живой базой, как по воскресеньям на сервере"
# Скрипт — через bash, а не запуском: смонтированный с Мака файл Docker Desktop запустить не даёт. Настройки
# доступа в образе Postgres лежат в папке данных, а не в /etc, как в Debian.
# Метка в очереди живой базы: restore стирает очередь своей папки, и проба не должна задеть общую.
as_pg "$tag-a" sh -c 'mkdir -p /var/spool/pgbackrest/archive/main && touch /var/spool/pgbackrest/archive/main/drill-marker'
as_pg "$tag-a" env TUTORLESS_PG_HBA="$pgdata/pg_hba.conf" TUTORLESS_PG_IDENT="$pgdata/pg_ident.conf" \
  bash /opt/tutorless-offsite restore-test
as_pg "$tag-a" test -e /var/spool/pgbackrest/archive/main/drill-marker || fail "restore-test стёр очередь архива живой базы"
# Пробный кластер не писал свой журнал в хранилище: линия времени настоящей базы осталась первой.
as_pg "$tag-a" pgbackrest --stanza=main check
docker rm -f -v "$tag-a" >/dev/null

restore_into() { # $1 — контейнер, дальше — параметры pgbackrest restore
  name="$1"; shift
  # archive-mode=off: пробное восстановление не пишет свой журнал в хранилище настоящей базы — иначе его новая
  # линия времени стала бы «последней» для следующего восстановления.
  # shellcheck disable=SC2016 # скрипт для sh -c внутри контейнера: переменные раскрывает он
  run_pg "$name" --entrypoint sh "$image" -c '
    set -e
    install -d -o postgres -g postgres -m 700 "$PGDATA"
    gosu postgres pgbackrest --stanza=main restore --archive-mode=off "$@"
    exec docker-entrypoint.sh postgres' sh "$@"
  wait_ready "$name"
  # После восстановления на момент времени сервер выходит из восстановления сам (target-action=promote).
  i=0
  until recovery="$(sql "$name" 'select pg_is_in_recovery()')" && [ "$recovery" = f ]; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || fail "$name не вышел из восстановления"
    sleep 1
  done
}

say "«новый сервер»: восстановление на момент $target"
restore_into "$tag-b" --type=time "--target=$target" --target-action=promote
got="$(sql "$tag-b" "select count(*) || ' ' || count(*) filter (where phase = 'after-target') from drill")"
[ "$got" = "1500 0" ] || fail "на момент времени ждали 1500 строк без after-target, получили: $got"
docker rm -f -v "$tag-b" >/dev/null

say "«новый сервер»: восстановление до конца журнала"
restore_into "$tag-c"
got="$(sql "$tag-c" "select count(*) from drill")"
[ "$got" = 2000 ] || fail "до конца журнала ждали 2000 строк, получили: $got"

docker rm -f -v "$tag-c" >/dev/null

say "переполненная очередь: pgBackRest выбрасывает WAL, tutorless-offsite wal поднимает тревогу до новой полной"
vol="$repo_d"
docker volume create "$repo_d" >/dev/null
docker run --rm -v "$repo_d:/repo" "$image" chown postgres:postgres /repo
run_pg "$tag-d" "$image"
wait_ready "$tag-d"
as_pg "$tag-d" pgbackrest --stanza=main stanza-create
as_pg "$tag-d" pgbackrest --stanza=main backup --type=full
as_pg "$tag-d" bash /opt/tutorless-offsite wal || fail "архив исправен, а wal поднял тревогу"
# Хранилище «недоступно» (как B2 в сбое), очередь — две страницы журнала вместо 4 ГБ.
docker exec -u root "$tag-d" chmod 000 /var/lib/pgbackrest/archive/main
sql "$tag-d" "alter system set archive_command = 'pgbackrest --stanza=main --archive-push-queue-max=32MiB archive-push %p'"
sql "$tag-d" "select pg_reload_conf()" >/dev/null
sql "$tag-d" "create table churn (n int)"
i=0
until as_pg "$tag-d" sh -c "grep -qs 'dropped WAL file' /var/log/pgbackrest/main-archive-push*.log"; do
  i=$((i + 1))
  [ "$i" -lt 90 ] || fail "pgBackRest так и не выбросил WAL из переполненной очереди"
  sql "$tag-d" "insert into churn select generate_series(1, 20000)"
  sql "$tag-d" "select pg_switch_wal()" >/dev/null
  sleep 2
done
# Архиватор Postgres тем временем видит «успех» — тревогу даёт только журнал pgBackRest.
if as_pg "$tag-d" bash /opt/tutorless-offsite wal 2>"$work/wal.err"; then
  fail "журнал выброшен, а tutorless-offsite wal молчит"
fi
grep -q 'выброшен' "$work/wal.err" || {
  cat "$work/wal.err" >&2
  fail "wal упал не из-за выброшенного журнала"
}
# Хранилище вернулось, новая полная копия — непрерывность восстановлена, тревога снимается.
docker exec -u root "$tag-d" chmod 750 /var/lib/pgbackrest/archive/main
sql "$tag-d" "alter system reset archive_command"
sql "$tag-d" "select pg_reload_conf()" >/dev/null
sleep 2
# Новая полная — настоящим путём tutorless-offsite full: замок, check, копия, verify с разбором отчёта и restore-test.
sql "$tag-d" "create database tutorless_prod"
sql "$tag-d" "create database tutorless_stage"
as_pg "$tag-d" env TUTORLESS_PG_HBA="$pgdata/pg_hba.conf" TUTORLESS_PG_IDENT="$pgdata/pg_ident.conf" \
  bash /opt/tutorless-offsite full || fail "tutorless-offsite full не прошёл"
as_pg "$tag-d" bash /opt/tutorless-offsite wal || fail "после новой полной копии wal всё ещё поднимает тревогу"

say "репетиция прошла: копия восстанавливается на момент времени и до конца журнала, выброшенный журнал виден"
