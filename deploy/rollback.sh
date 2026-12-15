#!/bin/sh
# Откат боя на прежнюю сборку, которая ещё лежит на сервере (tutorless-activate хранит пять): без сборки и без
# стороннего кода рядом с ключом выкладки (.github/workflows/deploy.yml, задание prod, — при красном smoke).
#   sh deploy/rollback.sh deploy@<сервер> <выложенный коммит> <прежний коммит>
# Ссылка current — не на выложенном коммите и не на прежнем: бой переключили руками после нас, не откатываем, иначе
# затёрли бы ту сборку. На прежнем она остаётся, когда активация вернула 4 (сервер уже новый, а ссылку веба переставить
# не удалось), — тогда откат нужен. Окно между этой сверкой и замком активации закроет сверка внутри
# tutorless-activate (порция D4).
# Коммиты уходят на сервер через stdin, а не строкой команды ssh: их там проверяет сам tutorless-activate.
set -eu
target="${1:?usage: sh deploy/rollback.sh deploy@<сервер> <выложенный коммит> <прежний коммит>}"
failed="${2:?usage: sh deploy/rollback.sh deploy@<сервер> <выложенный коммит> <прежний коммит>}"
previous="${3:?usage: sh deploy/rollback.sh deploy@<сервер> <выложенный коммит> <прежний коммит>}"
current="$(ssh "$target" 'readlink -f /opt/tutorless/prod/current')"
case "$current" in
  */releases/"$failed" | */releases/"$previous") ;;
  *)
    echo "rollback: бой уже не на $failed и не на $previous ($current) — его переключили после нас, откат отменён" >&2
    exit 1
    ;;
esac
echo "rollback: бой $failed → $previous" >&2
printf '%s\n' "$previous" | ssh "$target" 'read -r sha && sudo /usr/local/sbin/tutorless-activate prod "$sha"'
