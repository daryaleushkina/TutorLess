#!/bin/sh
# Ставит диспетчер охраны TutorLess (tutorless-guard.mjs) в настройки пользователя Claude Code — решение Даши
# 10.12.2026: хуки проекта не загружаются в сессиях, запущенных из ~/work/tutorless, а диспетчер в ~/.claude работает
# во всех сессиях и зовёт хуки нужного checkout сам.
# Копирует диспетчер в ~/.claude/hooks/tutorless-guard.mjs и печатает в stdout фрагмент для ~/.claude/settings.json
# (hooks.PreToolUse: Bash и Edit|Write|MultiEdit). Сами настройки не правит: записи из фрагмента добавить к тем, что
# уже есть в hooks.PreToolUse. После правки tutorless-guard.mjs — запустить снова: копия сама не обновится.
# Команда хука сначала ищет node: без него — выход 0 и одна строка в stderr, работа в других проектах не ломается.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
hooks="${HOME:?install.sh: не задан HOME}/.claude/hooks"
guard="$hooks/tutorless-guard.mjs"
# Путь идёт в команду в одинарных кавычках внутри строки JSON: кавычки и обратная косая её бы сломали.
case "$guard" in
  *\"* | *\'* | *\\*)
    echo "install.sh: в пути $guard кавычка или обратная косая — команду хука так не собрать" >&2
    exit 1
    ;;
esac

mkdir -p "$hooks"
cp "$here/tutorless-guard.mjs" "$guard.tmp"
mv -f "$guard.tmp" "$guard"

command_for() {
  printf "command -v node >/dev/null 2>&1 || { echo 'tutorless-guard: нет node в PATH — охрана TutorLess пропущена' >&2; exit 0; }; node '%s' %s" "$guard" "$1"
}

cat <<EOF
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "$(command_for block-no-verify)", "timeout": 15 },
          { "type": "command", "command": "$(command_for protect-gates)", "timeout": 15 }
        ]
      },
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          { "type": "command", "command": "$(command_for protect-gates)", "timeout": 15 }
        ]
      }
    ]
  }
}
EOF
echo "install.sh: диспетчер — $guard; фрагмент выше добавить в hooks.PreToolUse файла ~/.claude/settings.json" >&2
