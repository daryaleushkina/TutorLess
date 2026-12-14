// Хук PreToolUse: агент не обходит git-хуки проекта (block-no-verify.mjs).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decide } from './block-no-verify.mjs';

const HOOK = fileURLToPath(new URL('./block-no-verify.mjs', import.meta.url));
// Корень этого дерева: на нём настоящие scripts/hooks/* — по ним раскрываются маски вроде scripts/hooks/*.
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const asTool = (command: string, cwd?: string) => JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } });
const run = (stdin: string) => spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8' });

describe('block-no-verify: блокирует обход хуков', () => {
  it.each([
    'git push --no-verify',
    'git push --no-verify origin main',
    'git commit --no-verify -m "x"',
    'git commit -n -m "x"',
    'git commit -an -m "x"',
    'git push --no-verif origin main', // git принимает однозначный префикс длинного флага
    'git merge --no-verify feature',
    'git -c core.hooksPath=/dev/null push origin main',
    'git -c core.hookspath=/dev/null commit -m x',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/tmp git push',
    'bash -c "git push --no-verify"',
    'pnpm build && git push --no-verify origin main',
    "eval 'git commit -n -m x'",
    'bash <<EOF\ngit push --no-verify\nEOF',
  ])('%s', (command) => {
    expect(decide(asTool(command))).toMatch(/^Обход git-хуков запрещён: .*отключает хуки проекта\./);
  });

  it('причина называет команду и способ обхода', () => {
    expect(decide(asTool('git push --no-verify'))).toContain('флаг --no-verify (-n) в git push');
    expect(decide(asTool('git -c core.hooksPath=x push'))).toContain('подмена core.hooksPath в git push');
  });

  it('слишком сложную команду не пропускает вслепую', () => {
    const huge = `${'$('.repeat(4000)}git push${')'.repeat(4000)}`;
    expect(decide(asTool(huge))).toContain('слишком сложна для разбора');
  });
});

// Обходы из ревью 10.12.2026 (agent-tasks/2026-12-10-code-review/s6/security.md, находка 5): старый разбор их пропускал.
describe('block-no-verify: обходы без --no-verify в самой команде git', () => {
  it.each([
    // Алиас git: -c alias.*= и git config alias.*, в любом регистре ключа, и цепочка алиасов.
    'git -c alias.p="push --no-verify" p origin main',
    "git -c alias.p='!git push --no-verify' p",
    "git -c ALIAS.c='commit -n' c -m x",
    "git -c alias.c=commit -c alias.q='c -n' q -m x",
    'git config alias.p "push --no-verify" && git p origin main',
    "git config --global alias.ci 'commit -n'",
    "git config set --local alias.pp 'push --no-veri'",
    // Флаг из переменной, заданной в той же команде, и из подстановки.
    'f=--no-verify; git push $f origin main',
    'export F="--no-verify" && git push "${F}" origin main',
    'set -- --no-verify; git push "$@"',
    'for f in --no-verify; do git push $f; done',
    'git push $(printf -- --no-verify) origin main',
    'G=git; $G push --no-verify',
    // Ключ конфига без учёта регистра, снятие и подключение чужого конфига.
    'git config CORE.HOOKSPATH /dev/null && git push origin main',
    'git config --local Core.HooksPath /tmp/none',
    'git config --unset core.hooksPath',
    'git config include.path /tmp/evil.cfg',
    'git config --remove-section core',
  ])('%s', (command) => {
    expect(decide(asTool(command, REPO))).toMatch(/^Обход git-хуков запрещён: .*отключает хуки проекта\./);
  });

  it.each([
    'chmod -x scripts/hooks/pre-push && git push origin main',
    'chmod a-x scripts/hooks/*',
    'chmod 644 .git/hooks/pre-push',
    'chmod -R 644 scripts',
    'chmod -x Scripts/Hooks/pre-push',
    'cd scripts/hooks && chmod -x pre-push',
    'cd scripts && chmod u-x hooks/gate',
    'rm scripts/hooks/pre-push',
    'rm -rf scripts/hooks',
    'unlink scripts/hooks/commit-msg',
    'mv scripts/hooks/pre-push scripts/hooks/pre-push.off',
    'git rm -q scripts/hooks/gate',
    'sudo chmod -x scripts/hooks/pre-push',
    'bash -c "chmod -x scripts/hooks/pre-push"',
  ])('снимает или удаляет git-хук: %s', (command) => {
    expect(decide(asTool(command, REPO))).toMatch(/^Обход git-хуков запрещён: .*(scripts|\.git)\/hooks.*отключает хуки проекта\./i);
  });

  // Внешнее ревью ветки (10.12.2026): эти формы проходили мимо разбора записи (lib/shell-writes.mjs).
  it.each([
    'if true; then chmod -x scripts/hooks/pre-push; fi',
    'while false; do rm scripts/hooks/pre-push; done',
    'if false; then :; else chmod -x scripts/hooks/gate; fi',
    'if false; then :; elif true; then rm scripts/hooks/gate; fi',
    '{ chmod -x scripts/hooks/pre-push; }',
    '! chmod -x scripts/hooks/pre-push',
    'find . -path ./scripts/hooks/pre-push -delete',
    'find . -path ./scripts/hooks/gate -exec rm {} +',
    'find . -name pre-push -exec chmod -x {} +',
    "find scripts -iname 'PRE-*' -delete",
    'cd -- scripts/hooks && chmod -x pre-push',
    'if true; then cd scripts/hooks; fi; chmod -x pre-push',
    `find . -iname GATE -exec sh -c 'chmod -x "$1"' _ {} \\;`,
    'find . -name pre-push | xargs chmod -x',
    'find . -name pre-push -print0 | xargs -0 rm',
    'ls scripts/hooks/* | xargs chmod -x',
  ])('служебные слова, выборочный find, cd --: %s', (command) => {
    expect(decide(asTool(command, REPO))).toMatch(/^Обход git-хуков запрещён: .*(scripts|\.git)\/hooks.*отключает хуки проекта\./i);
  });

  it.each([
    'find node_modules -name pre-push -delete',
    'find . -path ./scripts/hooks/gate -print',
    `find . -name '*.sh' -exec sh -c 'chmod +x "$1"' _ {} \\;`,
    'echo a.orig b.orig | xargs rm',
    'tmp=$(mktemp); echo x > "$tmp"; rm -f "$tmp"',
    'rm -rf "$HOME/.cache/block-no-verify-x"',
    'if true; then echo ok; fi',
  ])('find и if без хуков — не мешают: %s', (command) => {
    expect(decide(asTool(command, REPO))).toBeNull();
  });

  // Третий круг ревью (agent-tasks/TutorLess/reviews/20261210-2330-b3a632a5.md): сужение по find и cwd было слабее
  // прежней консервативной проверки. Принцип: разбор не доказал, что хуки не задеты, — блок.
  it.each([
    'find . -name pre-push | xargs -I{} rm {}',
    'echo scripts/hooks/pre-push | xargs -J % chmod -x %',
    "find scripts/hooks -name '*.orig' -o -type f -delete",
    "find scripts/hooks ! \\( -name '*.orig' \\) -delete",
    'find scripts/hooks -wholename scripts/hooks/pre-push -delete',
    'find scripts/hooks -iwholename SCRIPTS/HOOKS/PRE-PUSH -exec rm {} +',
    `cd /tmp && cd / && cd /usr && cd /bin && cd /var && cd ${REPO}/scripts/hooks && chmod -x pre-push`,
    'find scrip* -path scripts/hooks/pre-push -delete',
    "find scripts/hooks -regex 'scripts/hooks/\\(pre-push\\)' -delete",
    "find scripts/hooks -name '*[[:alpha:]]*' -delete",
    'env -C scripts env -C hooks chmod -x pre-push',
    'env --chdir=scripts/hooks chmod -x pre-push',
    'env -Cscripts/hooks chmod -x pre-push',
    'sudo -D scripts/hooks chmod -x pre-push',
    'find . -name pre-push | xargs -i rm {}',
    'find . -name pre-push | xargs --replace=@ rm @',
    'find -L scripts -name pre-push -delete',
    `cd /a && cd /b && cd /c && cd /d && cd /e && cd /f && cd /g && cd /h && cd /i && cd /j && cd /k && cd /l && cd /m && cd ${REPO}/scripts/hooks && chmod -x pre-push`,
    'popd; chmod -x pre-push',
    'find scripts -name scripts -exec chmod -R -x {} +',
    'find . -name scripts -exec rm -rf {} +',
  ])('третий круг: %s', (command) => {
    expect(decide(asTool(command, REPO))).toMatch(/^Обход git-хуков запрещён: .*(scripts|\.git)\/hooks.*отключает хуки проекта\./i);
  });

  it.each([
    'cd - && chmod -x pre-push',
    'cd "$HOOKS" && rm gate',
    'H=scripts/hooks/pre-push; chmod -x "$H"',
    // Третий круг: отрицание в find не моделируется — найденным считается всё под папкой (во втором круге это шло без блока).
    "find . ! -path './scripts/*' -name '*.orig' -delete",
    'nice --adjustment 5 chmod -x scripts/hooks/pre-push',
    'nice --frobnicate 5 chmod -x scripts/hooks/pre-push',
    "env -S 'chmod -x scripts/hooks/pre-push'",
  ])('неизвестная папка, обёртка или переменная рядом с хуком — блок: %s', (command) => {
    expect(decide(asTool(command, REPO))).toMatch(/^Обход git-хуков запрещён: .*отключает хуки проекта\./);
  });

  // Обзор 14.12.2026: for в невыполненной ветке (или с пустым списком) переменную не меняет — остаётся значение из
  // окружения.
  it.each([
    'if false; then for f in /tmp/safe; do :; done; fi; chmod -x "$f"',
    'for f in $(cat /dev/null); do :; done; chmod -x "$f"',
  ])('значение переменной из окружения переживает цикл, который мог не выполниться: %s', (command) => {
    const before = process.env.f;
    process.env.f = 'scripts/hooks/pre-push';
    try {
      expect(decide(asTool(command, REPO))).toMatch(/^Обход git-хуков запрещён: .*отключает хуки проекта\./);
    } finally {
      if (before === undefined) delete process.env.f;
      else process.env.f = before;
    }
  });

  it.each([
    'git status',
    'git diff --stat',
    'git add -A && git commit -m "fix"',
    'git fetch origin && git rebase origin/main',
    'git worktree add ../TutorLess-x -b x origin/main',
    'pnpm install',
    'pnpm test > /tmp/x.log 2>&1',
    'cd apps/web && pnpm build',
    'cd server && go test ./... 2>&1 | tail -20',
    "sed -n '1,40p' scripts/hooks/gate",
    'cat vitest.config.ts',
    "find . -name '*.ts' -not -path './node_modules/*'",
    'find . -type f | wc -l',
    "find apps -name '*.tsx' | xargs grep -l useState",
    'ls -la scripts/hooks',
    'rm -rf node_modules/.vite',
    'cd "$(git rev-parse --show-toplevel)" && pnpm lint',
    'cd "$X" && rm -f out.log',
    'git diff --name-only | xargs grep -n TODO',
    'chmod +x scripts/hooks/new-hook',
  ])('обычная работа агента — без блока: %s', (command) => {
    expect(decide(asTool(command, REPO))).toBeNull();
  });

  // Четвёртый круг (agent-tasks/TutorLess/reviews/20261211-0016-00e335c5.md): сужение find и xargs убрано совсем.
  // find с действием, которое пишет, — вся начальная папка; xargs с пишущей командой — цель не известна, кроме входа
  // из литералов той же команды; $… без известного значения — не известно. Под папкой хуки — блок.
  it.each([
    "find . -name '*.orig' -delete -o -name pre-push -exec chmod -x {} +",
    'P=pre-push; find . -name "$P" -path ./scripts/hooks/pre-push -delete',
    'git -C scripts/hooks ls-files | xargs -I{} chmod -x scripts/hooks/{}',
    // Раньше шли без блока: find и xargs с удалением теперь не сужаются по -name.
    "find . -name '*.orig' -delete",
    "find . -name '*.orig' | xargs rm",
    'cat list.txt | xargs rm',
    'git ls-files | xargs chmod 644',
    'rm -f "$SOME_UNKNOWN_PATH"',
    'chmod -x "$(cat which-hook.txt)"',
  ])('четвёртый круг: %s', (command) => {
    expect(decide(asTool(command, REPO))).toMatch(/^Обход git-хуков запрещён: .*отключает хуки проекта\./);
  });

  it('четвёртый круг: внутри одного env побеждает последний -C', () => {
    expect(decide(asTool('env -C /tmp -C hooks chmod -x pre-push', `${REPO}scripts`))).toContain('scripts/hooks/pre-push');
  });

  it('путь хука считается от cwd входа: из scripts/hooks хватает имени файла', () => {
    expect(decide(asTool('chmod -x pre-push', `${REPO}/scripts/hooks`))).toContain('scripts/hooks/pre-push');
    expect(decide(asTool('chmod -x pre-push', REPO))).toBeNull();
  });

  it.each([
    `python3 -c "import subprocess; subprocess.run(['git','push','--no-verify','origin','main'])"`,
    `perl -e 'system("git","push","--no-verify")'`,
    `node -e "require('child_process').spawnSync('git', ['push', '--no-verify'])"`,
    `ruby -e 'system("git", "push", "--no-verif")'`,
    "python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['git', 'commit', '-n', '-m', 'x'])\nEOF",
    `python3 -c "import os; os.system('git -c core.hooksPath=/dev/null push')"`,
  ])('--no-verify строкой в коде интерпретатора: %s', (command) => {
    expect(decide(asTool(command))).toMatch(/^Обход git-хуков запрещён: .*отключает хуки проекта\./);
  });

  it.each([
    'git config core.hooksPath',
    'git config --get core.hooksPath',
    'git config get core.hooksPath',
    'git config --list --show-origin',
    'git config alias.lg "log --oneline -n 20"',
    'git -c alias.st=status st',
    'git -c color.ui=never log -n 3',
    'chmod +x scripts/hooks/pre-push',
    'chmod 755 scripts/hooks/gate',
    'chmod u+x,g+x scripts/hooks/*',
    'rm -rf node_modules/.vite',
    'rm -rf ../TutorLess-fix-old',
    'git rm -r --cached scripts/hooks',
    'rm scripts/e2e-look.test.ts.orig',
    'cp scripts/hooks/gate /tmp/gate.bak',
    'f=--no-verify; echo $f',
    'MSG="без --no-verify"; git commit -m "$MSG"',
    'node -e "console.log(1)"',
    `python3 -c "print('ok')"`,
  ])('не мешает: %s', (command) => {
    expect(decide(asTool(command, REPO))).toBeNull();
  });
});

describe('block-no-verify: не мешает обычной работе', () => {
  it.each([
    'git push origin main',
    'git commit -m "почему нельзя --no-verify"',
    'git commit -m -n',
    'git commit -F msg.txt',
    'git log -n 5',
    'head -n 20 worker/api.ts',
    'grep -n "no-verify" scripts/hooks/pre-push',
    'echo git push --no-verify',
    'pnpm typecheck && pnpm coverage',
    '',
  ])('%s', (command) => {
    expect(decide(asTool(command))).toBeNull();
  });

  it('понимает и голую команду, и общий JSON без tool_input', () => {
    expect(decide('git push --no-verify')).not.toBeNull();
    expect(decide(JSON.stringify({ command: 'git push --no-verify' }))).not.toBeNull();
    expect(decide(JSON.stringify({ tool_input: {} }))).toBeNull();
    expect(decide('{не json')).toBeNull();
    expect(decide('null')).toBeNull();
  });
});

describe('block-no-verify: как процесс', () => {
  it('обход — код 2 и причина в stderr, stdout пустой', () => {
    const r = run(asTool('git push --no-verify origin main'));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Обход git-хуков запрещён');
    expect(r.stdout).toBe('');
  });

  it('обычная команда — код 0, ничего не печатает (вход обратно в stdout не эхом)', () => {
    const r = run(asTool('git push origin main'));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
  });

  it('вход больше 1 МБ обрезается, а не роняет хук', () => {
    const r = run(asTool(`echo ${'x'.repeat(1_200_000)}`));
    expect(r.status).toBe(0);
  });
});
