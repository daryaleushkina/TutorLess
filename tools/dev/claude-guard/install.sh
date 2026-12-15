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
  *) ;;
esac

mkdir -p "$hooks"
cp "$here/tutorless-guard.mjs" "$guard.tmp"
mv -f "$guard.tmp" "$guard"

command_for() {
  printf "command -v node >/dev/null 2>&1 || { echo 'tutorless-guard: нет node в PATH — охрана TutorLess пропущена' >&2; exit 0; }; node '%s' %s" "$guard" "$1"
}

block_cmd="$(command_for block-no-verify)"
gates_cmd="$(command_for protect-gates)"
cat <<EOF
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "$block_cmd", "timeout": 15 },
          { "type": "command", "command": "$gates_cmd", "timeout": 15 }
        ]
      },
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          { "type": "command", "command": "$gates_cmd", "timeout": 15 }
        ]
      }
    ]
  }
}
EOF
echo "install.sh: диспетчер — $guard; фрагмент выше добавить в hooks.PreToolUse файла ~/.claude/settings.json" >&2

# Деревья со старой охраной (до 14.12.2026 protect-gates спрашивал разрешения). Сессия, запущенная из такого дерева,
# берёт хук из его .claude/settings.json, и диспетчер этот вопрос не перехватит: хук проекта Claude Code зовёт сам, а
# «спросить» одного хука сильнее «разрешить» другого (обзор 14.12.2026). Такие деревья нужно перебазировать на main.
git -C "$here" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p' | while IFS= read -r tree; do
  hook="$tree/.claude/hooks/protect-gates.mjs"
  if [ -f "$hook" ] && grep -q permissionDecision "$hook"; then
    echo "install.sh: в дереве $tree старая охрана — в сессиях, запущенных из него, она спрашивает разрешения; перебазировать на main" >&2
  fi
done
