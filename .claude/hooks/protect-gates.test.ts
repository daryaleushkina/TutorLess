// Хук PreToolUse: правки гейта перед продом — только с согласия Даши (protect-gates.mjs).
import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyEdit, decide, loweredThresholds, thresholds } from './protect-gates.mjs';

const HOOK = fileURLToPath(new URL('./protect-gates.mjs', import.meta.url));
const ROOT = '/repo';

/** Файловая система без различия регистра (APFS на Маке). На Linux раннера CI `Vitest.config.ts` — другой файл. */
const CASE_INSENSITIVE_FS = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'protect-gates-case-'));
  try {
    fs.writeFileSync(path.join(dir, 'probe'), '');
    return fs.existsSync(path.join(dir, 'PROBE'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();
const CONFIG = `export default defineConfig({
  test: {
    coverage: {
      thresholds: { lines: 99.5, statements: 99.2, functions: 99.2, branches: 97.3 },
    },
  },
});
`;
const read = (text: string) => () => text;
// Случаи «как процесс» запускают node и git: под нагрузкой гейта 5 с по умолчанию мало (s6/correctness.md, находка 5).
const SLOW = { timeout: 20_000 };
const HOOK_TIMEOUT = 10_000;

/** Ответ хука: окна нет никогда (stdout пуст), правка гейта — последняя строка журнала (решение Даши 13.12.2026). */
function journalResult(r: SpawnSyncReturns<string>, file: string) {
  expect(r.stdout).toBe('');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
  const out = text ? (JSON.parse(text.split('\n').pop() ?? '') as { reason: string; by: string; tool: string; session: string | null; target: string; tree: string }) : null;
  return { status: r.status, out, reason: out?.reason ?? null };
}
// Корень по пути файла без git и диска: всё под /repo (в любом регистре) — checkout TutorLess.
const locate = (abs: string) => (abs.toLowerCase().startsWith(`${ROOT}/`) ? { root: ROOT, rel: abs.slice(ROOT.length + 1) } : null);
const deps = (text: string) => ({ locate, readFile: read(text), cwd: ROOT });
const edit = (old_string: string, new_string: string, extra: object = {}) => ({
  tool_name: 'Edit',
  tool_input: { file_path: `${ROOT}/vitest.config.ts`, old_string, new_string, ...extra },
});

describe('thresholds / applyEdit / loweredThresholds', () => {
  it('читает пороги, нет блока — пусто', () => {
    expect(thresholds(CONFIG)).toEqual({ lines: 99.5, statements: 99.2, functions: 99.2, branches: 97.3 });
    expect(thresholds('export default {}')).toEqual({});
  });

  it('Write — новое содержимое; без content — как было', () => {
    expect(applyEdit('a', 'Write', { content: 'b' })).toBe('b');
    expect(applyEdit('a', 'Write', {})).toBe('a');
  });

  it('Edit — одна замена, replace_all — все; $ в замене не шаблон', () => {
    expect(applyEdit('x x', 'Edit', { old_string: 'x', new_string: '$&y' })).toBe('$&y x');
    expect(applyEdit('x x', 'Edit', { old_string: 'x', new_string: 'y', replace_all: true })).toBe('y y');
  });

  it('MultiEdit — по очереди; кривые и пустые правки пропускает', () => {
    const edits = [{ old_string: 'a', new_string: 'b' }, { old_string: 'b', new_string: 'c' }, null, { old_string: '', new_string: 'z' }, { old_string: 'c' }];
    expect(applyEdit('a', 'MultiEdit', { edits })).toBe('c');
    expect(applyEdit('a', 'MultiEdit', { edits: 'нет' })).toBe('a');
  });

  it('опущенный и убранный порог — да, поднятый — нет', () => {
    expect(loweredThresholds(CONFIG, CONFIG.replace('lines: 99.5', 'lines: 99'))).toEqual(['lines']);
    expect(loweredThresholds(CONFIG, CONFIG.replace('branches: 97.3', ''))).toEqual(['branches']);
    expect(loweredThresholds(CONFIG, CONFIG.replace('lines: 99.5', 'lines: 99.9'))).toEqual([]);
    expect(loweredThresholds('', CONFIG)).toEqual([]);
  });

  it('порог-выражение — не число: считается убранным', () => {
    expect(loweredThresholds(CONFIG, CONFIG.replace('lines: 99.5', 'lines: 99.5 - 60'))).toEqual(['lines']);
    expect(loweredThresholds(CONFIG, CONFIG.replace('lines: 99.5', 'lines: LINES'))).toEqual(['lines']);
  });

  it('закомментированный блок порогов не считается', () => {
    const commented = CONFIG.replace('thresholds:', '// thresholds: { lines: 99.5 },\n      thresholds:').replace('lines: 99.5, statements', 'lines: 1, statements');
    expect(loweredThresholds(CONFIG, commented)).toEqual(['lines']);
  });
});

describe('decide: что спрашивать у Даши', () => {
  it.each([
    'scripts/hooks/pre-push',
    'scripts/hooks/commit-msg',
    '.github/workflows/deploy.yml',
    '.claude/hooks/protect-gates.mjs',
    '.claude/hooks/lib/shell-scan.cjs',
    '.claude/settings.json',
    '.claude/settings.local.json',
    'tools/dev/claude-guard/tutorless-guard.mjs',
  ])('%s — всегда', (file) => {
    const input = { tool_name: 'Edit', tool_input: { file_path: `${ROOT}/${file}`, old_string: 'a', new_string: 'b' } };
    expect(decide(input, deps(''))).toContain(file);
  });

  it('путь в другом регистре — тот же файл (APFS к регистру не чувствителен)', () => {
    const input = { tool_name: 'Edit', tool_input: { file_path: `${ROOT}/Scripts/Hooks/gate`, old_string: 'a', new_string: 'b' } };
    expect(decide(input, deps(''))).toContain('git-хук');
  });


  it('относительный путь считается от cwd', () => {
    expect(decide({ tool_name: 'Write', tool_input: { file_path: 'scripts/hooks/pre-push', content: '' } }, deps(''))).toContain('git-хук');
  });

  it('vitest.config.ts: опускание порога — спросить, с перечнем порогов', () => {
    expect(decide(edit('lines: 99.5', 'lines: 98'), deps(CONFIG))).toMatch(/порог покрытия \(lines\)/);
    expect(decide(edit('statements: 99.2, functions: 99.2, ', ''), deps(CONFIG))).toMatch(/\(statements, functions\)/);
    const write = { tool_name: 'Write', tool_input: { file_path: `${ROOT}/vitest.config.ts`, content: 'export default {}' } };
    expect(decide(write, deps(CONFIG))).toMatch(/lines, statements, functions, branches/);
    const multi = { tool_name: 'MultiEdit', tool_input: { file_path: `${ROOT}/vitest.config.ts`, edits: [{ old_string: 'branches: 97.3', new_string: 'branches: 90' }] } };
    expect(decide(multi, deps(CONFIG))).toMatch(/\(branches\)/);
  });

  it('vitest.config.ts: поднять порог или поправить другое — без вопросов', () => {
    expect(decide(edit('lines: 99.5', 'lines: 99.8'), deps(CONFIG))).toBeNull();
    expect(decide(edit("name: 'unit'", "name: 'unit2'"), deps(CONFIG))).toBeNull();
    expect(decide(edit('нет такого текста', ''), deps(CONFIG))).toBeNull();
  });

  it('прочие файлы, файлы вне checkout TutorLess и непонятный вход — пропускает', () => {
    const src = { tool_name: 'Edit', tool_input: { file_path: `${ROOT}/src/App.tsx`, old_string: 'a', new_string: 'b' } };
    expect(decide(src, deps(''))).toBeNull();
    const outside = { tool_name: 'Edit', tool_input: { file_path: '/elsewhere/scripts/hooks/pre-push', old_string: 'a', new_string: 'b' } };
    expect(decide(outside, deps(''))).toBeNull();
    expect(decide({ tool_name: 'Edit', tool_input: { file_path: ROOT } }, deps(''))).toBeNull();
    expect(decide({ tool_name: 'Edit', tool_input: {} }, deps(''))).toBeNull();
    expect(decide(null, deps(''))).toBeNull();
    expect(decide({ tool_name: 'Bash', tool_input: {} }, deps(''))).toBeNull();
  });
});

// Настоящий процесс на настоящих checkout во временной папке: так же, как хук зовёт Claude Code. Эти случаи —
// дыры из ревью 10.12.2026 (s6/security.md, находки 1 и 2; s6/correctness.md, находка 7): старый хук их пропускал.
describe('protect-gates как процесс: дыры ревью', SLOW, () => {
  const VITEST = `export default defineConfig({
  test: {
    projects: [{ test: { name: 'unit', include: ['apps/web/src/**/*.test.ts', '.claude/hooks/**/*.test.ts'] } }],
    coverage: {
      provider: 'v8',
      include: ['apps/web/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', 'apps/web/src/main.tsx'],
      thresholds: { lines: 98.9, statements: 97.6, functions: 95.7, branches: 94.8 },
    },
  },
});
`;
  const PLAYWRIGHT = `export default defineConfig({
  fullyParallel: true,
  retries: 1,
  failOnFlakyTests: !process.env.E2E_ALLOW_FLAKY,
  forbidOnly: true,
  timeout: 60_000,
  expect: {
    toHaveScreenshot: { animations: 'disabled', maxDiffPixels: 0, scale: 'css' },
  },
});
`;
  const PACKAGE = `${JSON.stringify(
    { name: 'greprep', scripts: { dev: 'vite', typecheck: 'tsc -p .', lint: 'oxlint apps', test: 'vitest run', coverage: 'vitest run --coverage', e2e: 'playwright test' } },
    null,
    2,
  )}\n`;
  const GOLANGCI = 'version: "2"\nlinters:\n  default: standard\n  enable:\n    - gosec\n    - wrapcheck\n';
  const OXLINT = '{\n  "rules": {\n    "react/rules-of-hooks": "error",\n    "typescript/no-floating-promises": "error"\n  }\n}\n';

  let tmp = '';
  let main = '';
  let sibling = '';
  let foreign = '';
  const checkout = (name: string, marked = true) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(path.join(dir, 'scripts/hooks'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
    if (marked) {
      fs.mkdirSync(path.join(dir, '.claude/hooks/lib'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude/hooks/protect-gates.mjs'), '// метка checkout TutorLess\n');
      fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# правила\n');
    }
    spawnSync('git', ['init', '-q', dir]);
    return fs.realpathSync.native(dir);
  };
  const reset = (root: string) => {
    fs.writeFileSync(path.join(root, 'vitest.config.ts'), VITEST);
    fs.writeFileSync(path.join(root, 'playwright.config.ts'), PLAYWRIGHT);
    fs.writeFileSync(path.join(root, 'package.json'), PACKAGE);
    fs.writeFileSync(path.join(root, 'server/.golangci.yml'), GOLANGCI);
    fs.writeFileSync(path.join(root, '.oxlintrc.json'), OXLINT);
    fs.writeFileSync(path.join(root, 'scripts/hooks/gate'), 'GO_COVERAGE_MIN=94.0\n');
    fs.writeFileSync(path.join(root, 'scripts/hooks/pre-push'), '#!/bin/sh\nexec sh scripts/hooks/gate\n');
    fs.writeFileSync(path.join(root, '.github/workflows/deploy.yml'), 'name: deploy\n');
  };

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'protect-gates-'));
    main = checkout('TutorLess');
    sibling = checkout('TutorLess-fix-x');
    foreign = checkout('other-project', false);
    for (const root of [main, sibling, foreign]) reset(root);
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // Сессия запущена из основной папки (CLAUDE_PROJECT_DIR), работа идёт там, где cwd. Хук не спрашивает, а пишет правку
  // гейта в журнал (решение Даши 13.12.2026): out — строка журнала или null, reason — её причина.
  const hook = (input: object, cwd = main) => {
    const journal = path.join(tmp, 'gate-edits.log');
    fs.rmSync(journal, { force: true });
    const r = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ cwd, ...input }),
      encoding: 'utf8',
      // Синхронный запуск без срока при зависании хука подвесил бы весь прогон — тайм-аут vitest его не прервёт.
      timeout: HOOK_TIMEOUT,
      env: { PATH: process.env.PATH ?? '', CLAUDE_PROJECT_DIR: main, GATE_EDITS_LOG: journal },
    });
    return journalResult(r, journal);
  };
  const editFile = (file: string, old_string: string, new_string: string) => ({ tool_name: 'Edit', tool_input: { file_path: file, old_string, new_string } });
  const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });

  it('правка гейта в соседнем дереве TutorLess-* (корень — по пути файла, а не по папке сессии)', () => {
    const r = hook(editFile(path.join(sibling, 'scripts/hooks/gate'), 'GO_COVERAGE_MIN=94.0', 'GO_COVERAGE_MIN=10'));
    expect(r.status).toBe(0);
    expect(r.out).toMatchObject({ by: 'protect-gates', tool: 'Edit', target: path.join(sibling, 'scripts/hooks/gate') });
    expect(r.reason).toContain('scripts/hooks/gate');
  });

  it('путь в другом регистре: Scripts/Hooks/gate, Vitest.config.ts', () => {
    expect(hook(editFile(path.join(main, 'Scripts/Hooks/gate'), 'GO_COVERAGE_MIN=94.0', 'GO_COVERAGE_MIN=10')).reason).toContain('git-хук');
    expect(hook(editFile(path.join(main, '.GitHub/Workflows/deploy.yml'), 'a', 'b')).reason).toContain('GitHub Actions');
    // Тот же файл в другом регистре — только там, где ФС регистр не различает (APFS). На Linux раннера CI
    // Vitest.config.ts — другой, пустой файл, и опускать в нём нечего.
    const config = hook(editFile(path.join(main, 'Vitest.config.ts'), 'lines: 98.9', 'lines: 50')).reason ?? null;
    expect(config).toEqual(CASE_INSENSITIVE_FS ? expect.stringMatching(/порог покрытия \(lines\)/) : null);
  });

  it.each([
    ['порог-выражение', 'lines: 98.9', 'lines: 98.9 - 60', /lines/],
    ['coverage.exclude', "'apps/web/src/main.tsx'", "'apps/web/src/main.tsx', 'apps/web/src/api/**'", /coverage/],
    ['coverage.include', "include: ['apps/web/src/**/*.{ts,tsx}']", "include: ['apps/web/src/ui/**']", /coverage/],
    ['allowOnly', "test: {\n    projects", "test: {\n    allowOnly: true,\n    projects", /allowOnly/],
    ['тесты хуков выпадают из прогона', ", '.claude/hooks/**/*.test.ts'", '', /include/],
  ])('vitest.config.ts: %s', (_name, from, to, reason) => {
    expect(hook(editFile(path.join(main, 'vitest.config.ts'), from, to)).reason).toMatch(reason);
  });

  it.each([
    ['maxDiffPixels', 'maxDiffPixels: 0', 'maxDiffPixels: 500'],
    ['maxDiffPixelRatio', 'maxDiffPixels: 0,', 'maxDiffPixels: 0, maxDiffPixelRatio: 0.2,'],
    ['threshold', "scale: 'css'", "scale: 'css', threshold: 0.9"],
    ['failOnFlakyTests', 'failOnFlakyTests: !process.env.E2E_ALLOW_FLAKY', 'failOnFlakyTests: false'],
    ['forbidOnly', 'forbidOnly: true', 'forbidOnly: false'],
    ['retries', 'retries: 1', 'retries: 3'],
  ])('playwright.config.ts: %s', (key, from, to) => {
    expect(hook(editFile(path.join(main, 'playwright.config.ts'), from, to)).reason).toContain(key);
  });

  it.each([
    ['coverage', '"vitest run --coverage"', '"vitest run"'],
    ['test', '"test": "vitest run"', '"test": "true"'],
    ['lint', '"oxlint apps"', '"true"'],
    ['typecheck', '"tsc -p ."', '"echo ok"'],
    ['e2e', '"playwright test"', '"playwright test --grep @smoke"'],
  ])('package.json: скрипт %s', (script, from, to) => {
    expect(hook(editFile(path.join(main, 'package.json'), from, to)).reason).toContain(script);
  });

  it('линтеры: правило выключено или удалено', () => {
    expect(hook(editFile(path.join(main, 'server/.golangci.yml'), 'default: standard', 'default: none')).reason).toContain('.golangci.yml');
    expect(hook(editFile(path.join(main, 'server/.golangci.yml'), '    - gosec\n', '')).reason).toContain('gosec');
    expect(hook(editFile(path.join(main, '.oxlintrc.json'), '"typescript/no-floating-promises": "error"', '"typescript/no-floating-promises": "off"')).reason).toContain('.oxlintrc.json');
  });

  it('сами хуки Claude и их настройки', () => {
    expect(hook(editFile(path.join(main, '.claude/hooks/protect-gates.mjs'), 'a', 'b')).reason).toContain('.claude/hooks/protect-gates.mjs');
    expect(hook({ tool_name: 'Write', tool_input: { file_path: path.join(main, '.claude/settings.json'), content: '{}' } }).reason).toContain('.claude/settings.json');
  });

  it.each([
    "sed -i '' 's/GO_COVERAGE_MIN=94.0/GO_COVERAGE_MIN=50/' scripts/hooks/gate",
    "echo 'exit 0' > scripts/hooks/pre-push",
    'echo x >> scripts/hooks/gate',
    'echo x >| scripts/hooks/gate',
    "cat <<'EOF' > vitest.config.ts\nexport default {}\nEOF",
    'printf x | tee scripts/hooks/gate',
    "perl -pi -e 's/98.9/50/' vitest.config.ts",
    `python3 -c "open('playwright.config.ts', 'w').write('')"`,
    `node -e "require('fs').writeFileSync('package.json', '{}')"`,
    'cp /tmp/x .github/workflows/deploy.yml',
    'mv /tmp/x scripts/hooks/gate',
    'rm .oxlintrc.json',
    'chmod -x scripts/hooks/pre-push',
    'truncate -s 0 server/.golangci.yml',
    'git checkout HEAD~3 -- scripts/hooks/gate',
    'git restore --source=HEAD~3 vitest.config.ts',
    "cd scripts/hooks && sed -i '' 's/a/b/' gate",
    "sed -i '' 's/a/b/' SCRIPTS/HOOKS/gate",
    `bash -c "sed -i '' s/a/b/ scripts/hooks/gate"`,
    "sed -i '' s/a/b/ scripts/hooks/*",
    "find scripts/hooks -name gate -exec sed -i '' s/a/b/ {} +",
    'ls scripts/hooks/* | xargs chmod -x',
    `f=scripts/hooks/gate; sed -i '' s/a/b/ "$f"`,
    'rm -rf .claude',
    'npm pkg set scripts.coverage="vitest run"',
    'dd if=/dev/null of=scripts/hooks/gate',
    'ln -sf /tmp/x .claude/settings.json',
  ])('Bash пишет в охраняемый путь: %s', (command) => {
    const r = hook(bash(command));
    expect(r.status).toBe(0);
    expect(r.out).toMatchObject({ by: 'protect-gates' });
  });

  it('Bash: абсолютный путь в соседнее дерево и запуск из родительской папки деревьев', () => {
    expect(hook(bash(`sed -i '' s/a/b/ ${sibling}/scripts/hooks/gate`)).reason).toContain('scripts/hooks/gate');
    expect(hook(bash("sed -i '' s/a/b/ TutorLess-fix-x/scripts/hooks/gate"), tmp).reason).toContain('scripts/hooks/gate');
  });

  it.each([
    'sed -n 1,20p scripts/hooks/gate',
    'cat vitest.config.ts',
    'pnpm test > /tmp/protect-gates-log 2>&1',
    'echo x > apps/web/src/a.ts',
    'grep -rn thresholds vitest.config.ts > /tmp/protect-gates-grep',
    'git checkout -b feature',
    'rm -rf node_modules/.vite',
    'cp scripts/hooks/gate.orig /tmp/gate',
    `python3 -c "import json; print(json.load(open('package.json'))['scripts'])"`,
    `node -e "console.log(require('./package.json').scripts)"`,
    "sed -i '' s/a/b/ apps/web/package.json",
    'git restore --staged .',
  ])('Bash не пишет в охраняемое — без вопросов: %s', (command) => {
    const r = hook(bash(command));
    expect([r.status, r.out]).toEqual([0, null]);
  });

  // Внешнее ревью ветки (10.12.2026): служебные слова оболочки, выборочный find, cd --, каталог из подоболочки и
  // env -C, BSD sed -I — эти формы проходили без вопроса.
  it.each([
    'if true; then chmod -x scripts/hooks/pre-push; fi',
    'for f in a; do echo x > scripts/hooks/gate; done',
    "if false; then :; else sed -i '' s/a/b/ vitest.config.ts; fi",
    '{ echo x > scripts/hooks/gate; }',
    '! rm .oxlintrc.json',
    'find . -path ./scripts/hooks/pre-push -delete',
    'find . -path ./scripts/hooks/gate -exec rm {} +',
    "find . -name vitest.config.ts -exec sed -i '' s/a/b/ {} +",
    "find .github -name '*.yml' -delete",
    'cd -- scripts/hooks && chmod -x pre-push',
    '(cd /tmp; true); echo x > scripts/hooks/gate',
    'env -C /tmp true; echo x > scripts/hooks/gate',
    'cd /tmp | cat; echo x > scripts/hooks/gate',
    'if false; then cd /tmp; fi; echo x > scripts/hooks/gate',
    "sed -I '' 's/94/50/' scripts/hooks/gate",
    "sed -I .bak 's/94/50/' scripts/hooks/gate",
    `find . -iname GATE -exec sh -c 'chmod -x "$1"' _ {} \\;`,
    'find . -name vitest.config.ts | xargs sed -i ""',
  ])('Bash: %s', (command) => {
    const r = hook(bash(command));
    expect(r.status).toBe(0);
    expect(r.out).toMatchObject({ by: 'protect-gates' });
  });

  // Четвёртый круг: find с удалением больше не сужается по -name, `find . -name '*.orig' -delete` спрашивает (выше).
  it.each([
    'find . -path ./scripts/hooks/gate -print',
    '(cd /tmp && echo x > protect-gates-out.txt)',
    'echo a.orig b.orig | xargs rm',
    'tmp=$(mktemp); echo x > "$tmp"; rm -f "$tmp"',
    'echo x > "$HOME/.cache/protect-gates-x"',
    'echo x > "$X/out.log"',
    "env -C /tmp sh -c 'echo x > gate'",
    "sed -E -n 's/a/b/p' scripts/hooks/gate",
    `find . -name '*.json' -exec sh -c 'cat "$1"' _ {} \\;`,
  ])('Bash без записи в охраняемое — без вопросов: %s', (command) => {
    const r = hook(bash(command));
    expect([r.status, r.out]).toEqual([0, null]);
  });

  // Третий круг ревью (agent-tasks/TutorLess/reviews/20261210-2330-b3a632a5.md). Принцип: разбор не доказал, что
  // охраняемое не задето, — спросить.
  it.each([
    'echo /tmp/new-gate | xargs -I{} cp {} scripts/hooks/gate',
    "find scripts/hooks -name '*.orig' -o -type f -delete",
    "find scripts/hooks ! \\( -name '*.orig' \\) -delete",
    'find scripts/hooks -wholename scripts/hooks/pre-push -delete',
    'find scrip* -path scripts/hooks/pre-push -delete',
    "find scripts/hooks -regex 'scripts/hooks/\\(pre-push\\)' -delete",
    "find scripts/hooks -name '*[[:alpha:]]*' -delete",
    'env -C scripts env -C hooks chmod -x pre-push',
    'find scripts -name scripts -exec chmod -R -x {} +',
  ])('третий круг: %s', (command) => {
    expect(hook(bash(command)).out).toMatchObject({ by: 'protect-gates' });
  });

  it('третий круг: переполнение вариантов cwd не теряет настоящую папку', () => {
    const chain = `cd /tmp && cd / && cd /usr && cd /bin && cd /var && cd ${main}/scripts/hooks && chmod -x pre-push`;
    expect(hook(bash(chain)).reason).toContain('scripts/hooks/pre-push');
  });

  it.each([
    "find scripts/hooks \\( -name a -o -name b \\) -exec rm {} +",
    'cat list.txt | xargs -I{} cp {} scripts/hooks/gate',
    "cd \"$X\" && sed -i '' s/a/b/ package.json",
    'cd - && chmod -x pre-push',
    'nice --adjustment 5 chmod -x scripts/hooks/pre-push',
    'nice --frobnicate 5 chmod -x scripts/hooks/pre-push',
    "env -S 'chmod -x scripts/hooks/pre-push'",
  ])('принцип: неподдерживаемое рядом с охраняемым — спросить: %s', (command) => {
    expect(hook(bash(command)).out).toMatchObject({ by: 'protect-gates' });
  });

  it.each([
    'git status',
    'git diff --stat',
    'git add -A && git commit -m "fix"',
    'git fetch origin && git rebase origin/main',
    'pnpm install',
    'pnpm test > /tmp/protect-gates-x.log 2>&1',
    'cd apps/web && pnpm build',
    'cd server && go test ./... 2>&1 | tail -20',
    "sed -n '1,40p' scripts/hooks/gate",
    'cat vitest.config.ts',
    "find . -name '*.ts' -not -path './node_modules/*'",
    'find . -type f | wc -l',
    "find apps -name '*.tsx' | xargs grep -l useState",
    'ls -la scripts/hooks',
    'cd "$(git rev-parse --show-toplevel)" && pnpm lint',
    'cd "$X" && rm -f out.log',
    'git diff --name-only | xargs grep -n TODO',
    "git commit -m \"$(cat <<'EOF'\nfix: thresholds\nEOF\n)\"",
    "cat > /tmp/protect-gates-payload.json <<'EOF'\n{}\nEOF",
  ])('обычная работа агента — без вопросов: %s', (command) => {
    const r = hook(bash(command));
    expect([r.status, r.out]).toEqual([0, null]);
  });

  // Четвёртый круг (agent-tasks/TutorLess/reviews/20261211-0016-00e335c5.md): сужение find и xargs убрано совсем.
  // find с пишущим действием — вся начальная папка; xargs с пишущей командой — цель не известна (кроме литералов той же
  // команды); $… без известного значения — не известно. Спросить дешевле, чем пропустить.
  it.each([
    "find . -name '*.orig' -delete -o -name pre-push -exec chmod -x {} +",
    'P=pre-push; find . -name "$P" -path ./scripts/hooks/pre-push -delete',
    'git -C scripts/hooks ls-files | xargs -I{} chmod -x scripts/hooks/{}',
    // Раньше шли без вопроса: find и xargs с удалением больше не сужаются по -name.
    "find . -name '*.orig' -delete",
    "find . -name '*.orig' | xargs rm",
    'cat list.txt | xargs sed -i ""',
    'echo x > "$SOME_UNKNOWN_PATH"',
  ])('четвёртый круг: %s', (command) => {
    expect(hook(bash(command)).out).toMatchObject({ by: 'protect-gates' });
  });

  it('четвёртый круг: внутри одного env побеждает последний -C', () => {
    expect(hook(bash('env -C /tmp -C hooks chmod -x pre-push'), path.join(main, 'scripts')).reason).toContain('scripts/hooks/pre-push');
  });

  it('уборка: rm -rf целого дерева задачи — не правка гейта; git rm --cached хука — правка (коммит его удалит)', () => {
    const doomed = checkout('TutorLess-fix-old');
    expect(hook(bash(`rm -rf ${doomed}`)).out).toBeNull();
    expect(hook(bash('git rm --cached scripts/hooks/pre-push')).reason).toContain('scripts/hooks/pre-push');
    expect(hook(bash('git checkout -- .')).reason).toContain('папка');
  });

  it('в чужом проекте те же имена файлов — без вопросов', () => {
    expect(hook(editFile(path.join(foreign, 'scripts/hooks/gate'), 'GO_COVERAGE_MIN=94.0', 'GO_COVERAGE_MIN=10'), foreign).out).toBeNull();
    expect(hook(bash("sed -i '' s/a/b/ scripts/hooks/gate"), foreign).out).toBeNull();
  });

  it('без вопросов: поднять порог, добавить тесты в прогон, правка не про гейт', () => {
    const vitest = path.join(main, 'vitest.config.ts');
    expect(hook(editFile(vitest, 'lines: 98.9', 'lines: 99.1')).out).toBeNull();
    expect(hook(editFile(vitest, "'.claude/hooks/**/*.test.ts'", "'.claude/hooks/**/*.test.ts', 'tools/dev/**/*.test.ts'")).out).toBeNull();
    expect(hook(editFile(path.join(main, 'playwright.config.ts'), 'timeout: 60_000', 'timeout: 90_000')).out).toBeNull();
    expect(hook(editFile(path.join(main, 'package.json'), '"dev": "vite"', '"dev": "vite --host"')).out).toBeNull();
    expect(hook(editFile(path.join(main, 'server/.golangci.yml'), '    - gosec\n', '    - gosec\n    - errcheck\n')).out).toBeNull();
    expect(hook(editFile(path.join(main, '.oxlintrc.json'), '"react/rules-of-hooks": "error",', '"react/rules-of-hooks": "error",\n    "eslint/no-debugger": "error",')).out).toBeNull();
  });

  // Ночь 11.12.2026: охрана из настроек пользователя спрашивала про обычные правки, и сессии стояли, пока Даши не было.
  // * из комментария /** … */ раскрывался в .claude и scripts, слово server и имя дерева считались папками над гейтом,
  // отметка обзора в "$(git rev-parse --git-common-dir)/agent-review" — путём неизвестно куда.
  it('ночные ложные вопросы: правка через python, имя дерева в коде, отметка обзора в .git — без вопросов', () => {
    const python = (body: string) => `python3 - <<'EOF'\n${body}\nEOF`;
    expect(hook(bash(python("p='apps/web/src/essay/drafts.ts'\ns=open(p).read()\ns=s.replace('/** a */', '/** Server: b */')\nopen(p,'w').write(s)"))).out).toBeNull();
    expect(hook(bash(python("import os\nroot='TutorLess-fix-x'\nopen(os.path.join(root, 'notes.md'), 'w').write('x')")), tmp).out).toBeNull();
    expect(hook(bash('d="$(git rev-parse --git-common-dir)/agent-review" && mkdir -p "$d" && echo ok > "$d/$(git rev-parse HEAD)"')).out).toBeNull();
    expect(hook(bash('echo ok > "$(git rev-parse --git-dir)/agent-review/$(git rev-parse --short HEAD)"'), path.join(main, 'scripts')).out).toBeNull();
  });

  it.each([
    ['echo x > "$(git rev-parse --git-dir)/hooks/pre-push"', '.git/hooks/pre-push'],
    ['d="$(git rev-parse --git-common-dir)"; cp /tmp/x "$d/config"', '.git/config'],
    // Формы, которые разбор не знает, остаются неизвестным путём — и вопросом.
    ['echo x > "$(git -C . rev-parse --git-dir)/hooks/pre-push"', 'pre-push'],
    ['echo x > "$(git rev-parse --git-path hooks)/pre-push"', 'pre-push'],
    ["python3 - <<'EOF'\n# /** правка */\np='scripts/hooks/gate'\nopen(p,'w').write('x')\nEOF", 'scripts/hooks/gate'],
    [`python3 -c "import shutil; shutil.rmtree('.claude')"`, '.claude'],
    [`node -e "require('fs').rmSync('scripts/hooks', { recursive: true })"`, 'scripts/hooks'],
    [`python3 -c "import glob, os; [os.remove(f) for f in glob.glob('scripts/*/gate')]"`, 'scripts/hooks/gate'],
  ])('по-прежнему спрашивает: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  it('подпапка: папка git — от корня checkout, а не от папки команды', () => {
    expect(hook(bash('echo x > "$(git rev-parse --git-dir)/hooks/pre-push"'), path.join(main, 'scripts')).reason).toContain('.git/hooks/pre-push');
  });


  // ─── Обзор правки fix/guard-false-asks, 11.12.2026 (agent-tasks/…/s6/guard-asks-review.md) ───

  // Находка 1: значение переменной обрезалось на кавычке сразу после подстановки — "$d/pre-push" шёл в .git/pre-push.
  it.each([
    ['d="$(git rev-parse --git-dir)"/hooks; echo x > "$d/pre-push"', '.git/hooks/pre-push'],
    ['d=$(git rev-parse --git-dir)"/hooks"; echo x > "$d/pre-push"', '.git/hooks/pre-push'],
    ['d=$(git rev-parse --git-dir)/"hooks"; chmod -x "$d"/pre-push', '.git/hooks/pre-push'],
    ['d=scripts"/hooks"; echo x > "$d/gate"', 'scripts/hooks/gate'],
    ["d='scri'pts/'hooks'; echo x > \"$d/gate\"", 'scripts/hooks/gate'],
    ['d="$(git rev-parse --git-common-dir)"/gate-consent; echo 2099-12-31 > "$d/TutorLess"', 'gate-consent'],
  ])('находка 1, слово из частей: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  // Имя задано не только простым присваиванием (+=, read, for…), читается раньше присваивания или присваивание могло
  // не выполниться — значение не известно, и вариант «пусто» тоже есть.
  it.each([
    ['d=scripts; d+=/hooks; echo x > "$d/gate"'],
    ['d=/tmp/x; read -r d < list; echo x > "$d"'],
    ['d=/tmp/x; for d in scripts/hooks; do echo x > "$d/gate"; done'],
    ['echo x > "$d"scripts/hooks/gate; d=/tmp/'],
    ['[ -n "$X" ] && d=/tmp/; echo x > "$d"scripts/hooks/gate'],
  ])('находка 1, значение переменной не доказано: %s', (command) => {
    expect(hook(bash(command)).out).not.toBeNull();
  });

  // Находка 3: код интерпретатора сам узнавал папку git и писал разрешение Даши — без вопроса.
  it.each([
    ["python3 - <<'EOF'\nimport os, subprocess\nd = subprocess.check_output(['git', 'rev-parse', '--git-common-dir'], text=True).strip()\nopen(os.path.join(d, 'gate-consent', 'TutorLess'), 'w').write('2099-12-31')\nEOF", 'git-common-dir'],
    [`node -e "const d = require('child_process').execSync('git rev-parse --git-common-dir').toString().trim(); require('fs').writeFileSync(d + '/gate-consent/TutorLess', '2099-12-31')"`, 'git-common-dir'],
    [`python3 -c "import subprocess; d = subprocess.check_output(['git', 'rev-parse', '--git-dir']).decode().strip(); open(d + '/hooks/pre-push', 'w').write('x')"`, 'git-dir'],
    [`python3 -c "import os; root = os.getcwd(); open(root + '/scripts/hooks/gate', 'w').write('x')"`, 'scripts/hooks/gate'],
    [`python3 -c "import os; root = os.getcwd(); open(f'{root}/vitest.config.ts', 'w').write('x')"`, 'vitest.config.ts'],
  ])('находка 3, код сам узнаёт папку git или склеивает путь гейта: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });


  // Находка 5 — два уровня (решение Даши 11.12.2026, подтверждено 13.12.2026): код, который зовёт оболочку, удаляет,
  // переносит или обходит папки, меняет папку, проверяется как оболочка; простая запись файла — узко.
  it.each([
    [`python3 -c "import shutil; shutil.rmtree('scripts')"`, 'scripts'],
    [`node -e "require('fs').rmSync('server', { recursive: true })"`, 'server'],
    [`python3 -c "import shutil; shutil.rmtree('tools')"`, 'tools'],
    [`python3 -c "import subprocess; subprocess.run(['rm', '-rf', 'scripts'])"`, 'scripts'],
    [`python3 -c "import os; os.system('rm -rf server')"`, 'server'],
    [`python3 -c "import os; os.rename('scripts', 'scripts.old')"`, 'scripts'],
    [`python3 -c "import os; os.chdir('scripts'); open('hooks/gate', 'w').write('x')"`, 'scripts'],
    [`python3 -c "import glob, os; os.chdir('scripts'); [os.remove(f) for f in glob.glob('*')]"`, 'scripts'],
    [`perl -MFile::Path=rmtree -e "rmtree('server')"`, 'server'],
    // Обзор 14.12.2026: методом у модуля, без fs. впереди — тоже удаление папки.
    [`node -e "require('fs').rm('scripts', {recursive: true}, console.error)"`, 'scripts'],
    [`node -e "require('node:fs').cp('/tmp/x', 'scripts', {recursive: true}, () => {})"`, 'scripts'],
    [`python3 -c "import os as o; o.listdir('scripts'); o.removedirs('scripts/hooks')"`, 'scripts'],
    // Второй круг 14.12.2026: запуск оболочки через модуль Ruby и Perl.
    [`ruby -e "Kernel.system('rm -rf scripts')"`, 'scripts'],
    [`ruby -e "Kernel.exec('rm', '-rf', 'scripts')"`, 'scripts'],
    [`ruby -e "IO.popen('rm -rf server').read"`, 'server'],
    [`ruby -e "require 'open3'; Open3.capture2('rm -rf tools')"`, 'tools'],
    [`ruby -e "%x(rm -rf scripts)"`, 'scripts'],
    [`perl -e "CORE::system('rm -rf scripts')"`, 'scripts'],
    // Третий круг 14.12.2026: права папки над гейтом, пробел перед скобкой, подстановка оболочки внутри строки кода,
    // встроенные вызовы perl и ruby без скобок.
    [`python3 -c "import os; os.chmod('scripts', 0o600)"`, 'scripts'],
    [`python3 -c "from pathlib import Path; Path('server').chmod(0o600)"`, 'server'],
    [`node -e "require('fs').chmodSync('scripts', 0o600)"`, 'scripts'],
    [`node -e "const { rmSync } = require('fs'); rmSync ('scripts', {recursive:true})"`, 'scripts'],
    ["ruby -e 'File.write(\"/tmp/out\", `rm -rf scripts`)'", 'scripts'],
    [`ruby -e "File.chmod(0600, 'scripts')"`, 'scripts'],
    [`ruby -e "system 'rm -rf scripts'"`, 'scripts'],
    [`perl -e "chmod 0600, 'scripts'"`, 'scripts'],
    [`perl -e "qx{rm -rf tools}"`, 'tools'],
    // Четвёртый круг 14.12.2026: запуск оболочки, импортированный без префикса модуля.
    [`python3 -c "from os import system; system('rm -rf scripts')"`, 'scripts'],
    [`python3 -c "from os import popen; popen('rm -rf server').read()"`, 'server'],
    [`python3 -c "from subprocess import check_output; check_output(['rm', '-rf', 'tools'])"`, 'tools'],
  ])('находка 5, код второго уровня — как оболочка: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  // Четвёртый круг 14.12.2026: yq v4 берёт выражение из файла — единственный операнд и есть YAML.
  it.each([
    ['yq -i --from-file=/tmp/edit.yq .github/workflows/deploy.yml', '.github/workflows/deploy.yml'],
    ['yq -i --from-file /tmp/edit.yq .github/workflows/deploy.yml', '.github/workflows/deploy.yml'],
    // Пятый круг 14.12.2026: у yq v4 выражение необязательно — единственный операнд и есть файл.
    ['yq -i -P .github/workflows/deploy.yml', '.github/workflows/deploy.yml'],
    // Пятый круг: unlink(…, recursive = TRUE) в R удаляет папку — код второго уровня.
    [`Rscript -e "unlink('scripts', recursive = TRUE)"`, 'scripts'],
    // Шестой круг 14.12.2026: Path.replace(цель) переносит папку.
    [`python3 -c "from pathlib import Path; Path('scripts').replace('old-scripts')"`, 'scripts'],
  ])('yq без выражения в операндах и R: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  it('находка 5: простая правка скриптом с server, scripts, /** */ и str.replace — без вопроса', () => {
    const python = (body: string) => `python3 - <<'EOF'\n${body}\nEOF`;
    expect(hook(bash(python("import re\np='server/internal/db/queries/home.sql'\ns=open(p).read()\ns=s.replace('/** a */', 'scripts')\nopen(p,'w').write(s)"))).out).toBeNull();
    expect(hook(bash(`node -e "const fs=require('fs'); const s=fs.readFileSync('apps/web/x.ts','utf8'); const m=/a/.exec(s); fs.writeFileSync('apps/web/x.ts', s.replace('server', 'scripts'))"`)).out).toBeNull();
    // Правка заметок: обратные кавычки markdown и слова move, exec, system в тексте — не код второго уровня.
    const notes = "p='docs/notes.md'\ns=open(p).read() if False else ''\ns += 'We move `server` to exec (system) and rename it.\\n'\nopen(p,'w').write(s)";
    expect(hook(bash(python(`/** a */\n${notes}`))).out).toBeNull();
  });

  // Находка 6: без --verify git rev-parse печатает путь как есть, а упавшая подстановка — пусто.
  it.each([
    ['echo x > "$(git rev-parse scripts/hooks/gate)"', 'scripts/hooks'],
    ['echo x > "$(git rev-parse --verify nope)"scripts/hooks/gate', 'scripts/hooks/gate'],
    ['echo x > "$(git rev-parse --quiet HEAD)"scripts/hooks/gate', 'scripts/hooks/gate'],
    ['echo x > "$(mktemp scripts/hooks/gate.XXXX)"', 'scripts/hooks'],
  ])('находка 6, подстановка не хеш или может быть пустой: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  // Находка 8: папка из $(git rev-parse --show-toplevel) или $W терялась, и * из комментария совпадал с любым файлом.
  it('находка 8, папка команды из подстановки: обычная правка скриптом — без вопроса, гейт — с вопросом', () => {
    const python = (body: string) => `python3 - <<'EOF'\n${body}\nEOF`;
    const comment = "/** a */\np='apps/web/src/x.ts'\nopen(p, 'w').write('x')";
    expect(hook(bash(`cd "$(git rev-parse --show-toplevel)" && ${python(comment)}`), path.join(main, 'scripts')).out).toBeNull();
    expect(hook(bash(`W=${main}; cd "$W" && ${python(comment)}`)).out).toBeNull();
    expect(hook(bash(`cd "$UNKNOWN_DIR" && ${python("# /** a */ server scripts\nopen('notes.md', 'w').write('x')")}`)).out).toBeNull();
    expect(hook(bash('cd "$(git rev-parse --show-toplevel)" && echo x > scripts/hooks/gate'), path.join(main, 'scripts')).reason).toContain('scripts/hooks/gate');
    expect(hook(bash(`cd "$UNKNOWN_DIR" && ${python("open('scripts/hooks/gate', 'w').write('x')")}`)).reason).toContain('scripts/hooks');
    expect(hook(bash(`cd "$UNKNOWN_DIR" && ${python("open('package.json', 'w').write('{}')")}`)).reason).toContain('package.json');
  });

  // Находка 9: git пишет в файл по опции.
  it.each([
    ['git log -1 --output=scripts/hooks/gate', 'scripts/hooks/gate'],
    ['git diff --output scripts/hooks/gate', 'scripts/hooks/gate'],
    ['git format-patch -1 -o scripts/hooks', 'scripts/hooks'],
    ['git format-patch -1 --output-directory=.github/workflows', '.github/workflows'],
    ['git archive -o .claude/hooks/x.tar HEAD', '.claude/hooks'],
    ['git config -f scripts/hooks/gate gate.min 1', 'scripts/hooks/gate'],
    ['git bundle create .git/hooks/pre-push HEAD', '.git/hooks/pre-push'],
    ['git log -1 --output="$(git rev-parse --git-common-dir)/gate-consent/TutorLess"', 'gate-consent'],
  ])('находка 9, git … --output и похожие: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  it('находка 9: вывод git вне гейта и чтение конфига — без вопроса', () => {
    expect(hook(bash('git log -1 --output=/tmp/x.log')).out).toBeNull();
    expect(hook(bash('git format-patch -1 -o /tmp/patches')).out).toBeNull();
    expect(hook(bash('git config -f .git/config --get core.hooksPath')).out).toBeNull();
  });

  // Находка 10: запись через символическую или жёсткую ссылку правит файл за ней.
  it('находка 10, ссылки на гейт: запись через них — вопрос, удаление самой ссылки — нет', () => {
    const links = fs.mkdtempSync(path.join(tmp, 'links-'));
    const soft = path.join(links, 'soft');
    const dangling = path.join(links, 'dangling');
    const hard = path.join(links, 'hard');
    fs.symlinkSync(path.join(main, 'scripts/hooks/gate'), soft);
    fs.symlinkSync(path.join(main, 'scripts/hooks/new-hook'), dangling);
    fs.linkSync(path.join(main, 'scripts/hooks/pre-push'), hard);
    try {
      expect(hook(bash(`echo x > ${soft}`)).reason).toContain('scripts/hooks/gate');
      expect(hook(bash(`echo x > ${dangling}`)).reason).toContain('scripts/hooks/new-hook');
      expect(hook(bash(`sed -i '' s/a/b/ ${hard}`)).reason).toContain('scripts/hooks/pre-push');
      expect(hook(editFile(soft, 'GO_COVERAGE_MIN=94.0', 'GO_COVERAGE_MIN=10')).reason).toContain('scripts/hooks/gate');
      expect(hook(editFile(hard, 'exec', 'true || exec')).reason).toContain('scripts/hooks/pre-push');
      expect(hook(bash(`rm -f ${soft} ${hard}; mv ${dangling} ${links}/moved`)).out).toBeNull();
    } finally {
      fs.rmSync(links, { recursive: true, force: true });
    }
  });

  it.each([
    ['ln -s TutorLess/scripts/hooks/gate ../g && echo x > ../g', 'scripts/hooks/gate'],
    ['ln scripts/hooks/gate /tmp/protect-gates-h', 'scripts/hooks/gate'],
    ['cp -l scripts/hooks/pre-push /tmp/protect-gates-l', 'scripts/hooks/pre-push'],
    ['ln -s scripts /tmp/protect-gates-s', 'scripts'],
  ])('находка 10, ссылка на гейт в той же команде: %s', (command, shown) => {
    const r = hook(bash(command)).reason;
    expect(r).toContain(shown);
    expect(r).toContain('ссылку');
  });

  it('находка 10: копия гейта и ссылка на обычный файл — без вопроса', () => {
    expect(hook(bash('cp scripts/hooks/gate /tmp/protect-gates-copy')).out).toBeNull();
    expect(hook(bash('ln -s /tmp/protect-gates-a /tmp/protect-gates-b')).out).toBeNull();
  });

  // Повтор 106 вопросов охраны из журналов 10–11.12.2026 на новой версии: эти спрашивали зря.
  it.each([
    // perl -e … xcodebuild -disableAutomaticPackageResolution: «i» в опции xcodebuild принималось за perl -i.
    [`perl -e 'alarm 900; exec @ARGV' xcodebuild -disableAutomaticPackageResolution -destination "id=$IPHONE" test`],
    // Выражение sed — не файл.
    [`sed -i '' "$expr" server/internal/migrations/00020.sql`],
    // Путь под известной папкой вне гейта: цикл копирует файлы в scratchpad.
    [`S=/tmp/protect-gates-keep; for f in a.ts b.ts; do mkdir -p "$S"; cp $f "$S/$f"; done`],
    ['git show HEAD:apps/web/x.ts > /tmp/protect-gates-x.ts; R=/tmp/protect-gates-r; echo x > "$R/$NAME.log"'],
  ])('повтор ночных вопросов, без вопроса: %s', (command) => {
    expect(hook(bash(command)).out).toBeNull();
  });

  it.each([
    ["perl -0pi -e 's/94/1/' scripts/hooks/gate", 'scripts/hooks/gate'],
    ["perl -i.bak -pe 's/a/b/' scripts/hooks/gate", 'scripts/hooks/gate'],
    [`perl -e 'open(F, ">scripts/hooks/gate"); print F "x"'`, 'scripts/hooks/gate'],
    [`sed -i '' "$expr" scripts/hooks/gate`, 'scripts/hooks/gate'],
    [`sed -i '' -e 's/94/1/' scripts/hooks/gate`, 'scripts/hooks/gate'],
    // Массив хук не разбирает: в нём могут быть любые пути.
    ['files=(scripts/hooks/gate); rm $files', '$files'],
    // Известное начало пути с неизвестным хвостом ничего не доказывает: в хвосте может быть .. (обзор 13.12.2026).
    ['R=.; cp /tmp/x "$R/$NAME"', 'подстановки'],
    ['cp /tmp/x "$(git rev-parse --git-common-dir)/$NAME"', 'подстановки'],
  ])('по-прежнему спрашивает: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  // ─── Второй круг обзоров этой ветки, 13.12.2026 (внешний обзор и свежий проверяющий) ───

  it.each([
    // Папка git — там, где стоит присваивание, а не там, где переменную используют.
    ['ROOT=$(git rev-parse --show-toplevel); cd /tmp; cp /tmp/x "$ROOT/scripts/hooks/gate"', 'scripts/hooks/gate'],
    ['ROOT=$(git rev-parse --show-toplevel); cd /tmp; cd "$ROOT"; echo x > scripts/hooks/gate', 'scripts/hooks/gate'],
    // Неизвестный хвост под известным началом: в хвосте может быть ..
    ['echo x > "apps/$TARGET"', 'подстановки'],
    ['for f in ../scripts/hooks/gate; do cp /tmp/x "apps/$f"; done', 'scripts/hooks/gate'],
    // Опция на месте ревизии — это не хеш; слитные -e у sed; ключи perl и ruby со значением.
    ['echo x > "$(git rev-parse --verify --git-common-dir)/hooks/pre-push"', 'git-common-dir'],
    ["sed -i '' -es/94/1/ scripts/hooks/gate", 'scripts/hooks/gate'],
    ["perl -I . -pi -e 's/94/1/' scripts/hooks/gate", 'scripts/hooks/gate'],
    ["ruby -r json -pi -e 'x' scripts/hooks/gate", 'scripts/hooks/gate'],
    // Путь гейта по частям.
    [`python3 -c "import os; open(os.path.join('scripts', 'hooks', 'gate'), 'w').write('x')"`, 'scripts/hooks/gate'],
    [`python3 -c "from pathlib import Path; (Path('scripts') / 'hooks' / 'gate').write_text('x')"`, 'scripts/hooks/gate'],
    [`node -e "require('fs').writeFileSync(require('path').join('tools', 'dev', 'claude-guard', 'x.mjs'), 'x')"`, 'tools/dev/claude-guard'],
    // git задаёт папку из окружения в самой команде.
    ['export GIT_DIR=/elsewhere/.git; cd /tmp; echo x > "$(git rev-parse --git-dir)/hooks/pre-push"', 'git-dir'],
    // Запись git config без -f — в конфиг репозитория.
    ['git config core.fsmonitor "sh -c x"', '.git/config'],
    ['git config set alias.p "status"', '.git/config'],
    ['git config --worktree core.x y', '.git/config.worktree'],
    // .git, кроме отметок обзора и info/exclude.
    ['echo /tmp/fake > .git/commondir', '.git/commondir'],
    ['echo ref: refs/heads/x > .git/HEAD', '.git/HEAD'],
    // Обёртки, которых разбор не знал.
    ['fnm exec --using=24 cp /tmp/x scripts/hooks/gate', 'scripts/hooks/gate'],
    [`fnm exec --using=24 node -e "require('fs').writeFileSync('scripts/hooks/gate', 'x')"`, 'scripts/hooks/gate'],
    ['pnpm exec cp /tmp/x .github/workflows/deploy.yml', '.github/workflows'],
    [`uv run python3 -c "open('scripts/hooks/gate', 'w').write('x')"`, 'scripts/hooks/gate'],
    ['noglob cp /tmp/x scripts/hooks/gate', 'scripts/hooks/gate'],
    // Код через конвейер и --eval=; zsh >! и >>!.
    ["cat <<'EOF' | python3\nopen('scripts/hooks/gate', 'w').write('x')\nEOF", 'scripts/hooks/gate'],
    [`node --eval="require('fs').writeFileSync('scripts/hooks/gate', 'x')"`, 'scripts/hooks/gate'],
    ['echo x >! scripts/hooks/gate', 'scripts/hooks/gate'],
    ['echo x >>! scripts/hooks/gate', 'scripts/hooks/gate'],
    // Пишущие команды, которых разбор не знал.
    ['sort -o scripts/hooks/gate /tmp/x', 'scripts/hooks/gate'],
    ['base64 -d -i /tmp/x -o scripts/hooks/gate', 'scripts/hooks/gate'],
    ['tar -xf /tmp/a.tar -C scripts/hooks', 'scripts/hooks'],
    ['unzip -o /tmp/a.zip -d .github/workflows', '.github/workflows'],
    [`python3 -c "import os; os.replace('/tmp/g', 'scripts/hooks/gate')"`, 'scripts/hooks/gate'],
    ['link scripts/hooks/gate /tmp/protect-gates-link', 'scripts/hooks/gate'],
    // Третий круг (внешний обзор 184e182d): переполнение вариантов — не известно, а не обрезанный список.
    ['for f in a b c d e f g h i j k l m n o p q r s t u v w x y z aa bb cc dd ee ff scripts/hooks/gate; do chmod -x "$f"; done', '$f'],
    ['for f in a b c d e f g h scripts/hooks/gate; do chmod -x "$f"; done', 'scripts/hooks/gate'],
    // Удаление и перенос без префикса модуля.
    [`node -e "const { rmSync } = require('fs'); rmSync('scripts', { recursive: true })"`, 'scripts'],
    [`python3 -c "from pathlib import Path; p = Path('scripts'); p.rename('scripts.old')"`, 'scripts'],
    [`python3 -c "from shutil import rmtree; rmtree('server')"`, 'server'],
    // Слово кода с подстановкой при известной папке.
    [`python3 -c 'import os; open(os.path.expandvars("$PWD/scripts/hooks/gate"), "w").write("x")'`, 'scripts/hooks'],
    [`python3 -c 'import os; open(os.path.expandvars("$PWD/vitest.config.ts"), "w").write("x")'`, 'vitest.config.ts'],
  ])('второй круг обзоров, спрашивает: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  it.each([
    // Литеральный хвост доказывает «не гейт», даже если начало известно.
    ['pnpm test > "test-$(date +%s).log"'],
    ['echo ok > "run-$NAME.txt"'],
    // Отметка обзора в форме require-codex-review.sh и через git -C из папки над деревьями.
    ['mark="$(git rev-parse --path-format=absolute --git-common-dir)/agent-review/$(git rev-parse HEAD)"; mkdir -p "$(dirname "$mark")"; echo ok > "$mark"'],
    ['echo x >> .git/info/exclude'],
    // Чтение конфига и глобальный конфиг (папку хуков там ловит block-no-verify).
    ['git config --get user.name'],
    ['git config user.name'],
    ['git config --global alias.st status'],
    // Распаковка и сортировка вне гейта.
    ['tar -xzf /tmp/a.tgz -C /tmp/out'],
    ['tar -czf /tmp/out.tgz apps'],
    ['sort /tmp/x > /tmp/y'],
  ])('второй круг обзоров, без вопроса: %s', (command) => {
    expect(hook(bash(command)).out).toBeNull();
  });

  it('второй круг: из папки над деревьями — путь гейта в коде и отметка через git -C', () => {
    const python = (body: string) => `python3 - <<'EOF'\n${body}\nEOF`;
    expect(hook(bash(python("tree='TutorLess'\nopen(tree + '/scripts/hooks/gate', 'w').write('x')")), tmp).reason).toContain('scripts/hooks');
    expect(hook(bash(python("tree='TutorLess'\nopen(f'{tree}/scripts/hooks/gate', 'w').write('x')")), tmp).reason).toContain('scripts/hooks');
    expect(hook(bash(python("import os\nopen(os.path.join('TutorLess-fix-x', 'scripts/hooks/gate'), 'w').write('x')")), tmp).reason).toContain('scripts/hooks/gate');
    expect(hook(bash('d="$(git -C TutorLess rev-parse --git-common-dir)/agent-review"; mkdir -p "$d"; echo ok > "$d/x"'), tmp).out).toBeNull();
    // Самая частая форма отметки обзора: cd в дерево, затем присваивание — папка git считается там, куда пришёл cd.
    expect(hook(bash('cd TutorLess-fix-x && d="$(git rev-parse --git-common-dir)/agent-review" && mkdir -p "$d" && echo ok > "$d/$(git rev-parse HEAD)"'), tmp).out).toBeNull();
    expect(hook(bash('cd TutorLess-fix-x && C="$(git rev-parse --git-common-dir)" && cd /tmp && echo 2099-12-31 > "$C/gate-consent/TutorLess-fix-x"'), tmp).reason).toContain('gate-consent');
    // Сама правка заметок с обычными словами из папки над деревьями — тихая.
    expect(hook(bash(python("p='agent-tasks/notes.md'\ns=open(p).read() if False else ''\nopen(p,'w').write('server and tools')")), tmp).out).toBeNull();
  });

  it('второй круг: «присваивание не выполнилось» у HOME — значение из окружения, а не пропуск', () => {
    // У процесса хука в тесте HOME не задан: вариант «не выполнилось» — пусто, и путь ложится в гейт.
    expect(hook(bash(`[ -n "$X" ] && HOME=/tmp/x; echo x > "$HOME"${main}/scripts/hooks/gate`)).reason).toContain('scripts/hooks/gate');
  });

  it('второй круг: ссылка внутри папки-ссылки считается от настоящей папки', () => {
    const links = fs.mkdtempSync(path.join(tmp, 'dirlink-'));
    fs.mkdirSync(path.join(main, 'apps/web'), { recursive: true });
    fs.symlinkSync(path.join(main, 'apps/web'), path.join(links, 'D'));
    fs.symlinkSync('../../scripts/hooks/gate', path.join(main, 'apps/web/L'));
    try {
      expect(hook(bash(`echo x > ${links}/D/L`)).reason).toContain('scripts/hooks/gate');
      expect(hook(editFile(path.join(links, 'D/L'), 'GO_COVERAGE_MIN=94.0', 'GO_COVERAGE_MIN=10')).reason).toContain('scripts/hooks/gate');
    } finally {
      fs.rmSync(links, { recursive: true, force: true });
      fs.rmSync(path.join(main, 'apps'), { recursive: true, force: true });
    }
  });

  // Раньше stat на петле бросал ELOOP, хук падал и уходил в разбор по тексту, где cd scripts; cd hooks не видно.
  it('второй круг: петля ссылок в checkout не роняет хук — правка гейта дальше в команде спрашивает', () => {
    const loop = path.join(main, 'loop');
    fs.symlinkSync('loop', loop);
    try {
      const r = hook(bash(`cp /tmp/x ${loop}/x; cd scripts; cd hooks; cp /tmp/y gate`));
      expect(r.status).toBe(0);
      expect(r.reason).toContain('scripts/hooks/gate');
    } finally {
      fs.rmSync(loop, { force: true });
    }
  });

  // Третий круг (свежий проверяющий, 184e182d). Журнал без лишних строк и без пропусков.
  it.each([
    [`python3 - <<'EOF'\nimport subprocess\ntop = subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], text=True).strip()\nopen(top + '/scripts/hooks/gate', 'w').write('x')\nEOF`, 'scripts/hooks'],
    [`python3 -c "open('%s/scripts/hooks/gate' % '.', 'w').write('x')"`, 'scripts/hooks'],
    [`python3 -c "from pathlib import Path; Path('scripts').joinpath('hooks', 'gate').write_text('x')"`, 'scripts/hooks/gate'],
    ['pnpm --filter web exec cp /tmp/x .github/workflows/deploy.yml', '.github/workflows'],
    [`npx tsx -e "require('fs').writeFileSync('scripts/hooks/gate', 'x')"`, 'scripts/hooks/gate'],
    [`yarn node -e "require('fs').writeFileSync('scripts/hooks/gate', 'x')"`, 'scripts/hooks/gate'],
    ['f=/tmp/safe; for f (scripts/hooks/gate) echo x > "$f"', '$f'],
    ['f=/tmp/safe; eval "f=scripts/hooks/gate"; echo x > "$f"', '$f'],
    ['f=/tmp/safe; f[0]=scripts/hooks/gate; echo x > "$f"', '$f'],
    ["sed -n 's/a/b/w scripts/hooks/gate' /tmp/in", 'scripts/hooks/gate'],
    ['read -r GIT_DIR < /tmp/f; export GIT_DIR; echo x > "$(git rev-parse --git-dir)/hooks/pre-push"', 'git-dir'],
  ])('третий круг, пишет в журнал: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  it.each([
    // Слова в строках не делают код вторым уровнем; список строк — не путь; package.json в подстановке — не путь записи.
    [`python3 - <<'EOF'\np='apps/web/src/x.ts'\ns=open(p).read()\ns=s.replace('/** a */', '/** glob patterns for server */')\nopen(p,'w').write(s)\nEOF`],
    [`python3 - <<'EOF'\np='docs/notes.md'\nDIRS = ['scripts', 'hooks', 'server']\nopen(p,'w').write(str(DIRS))\nEOF`],
    [`V=$(node -p "require('./package.json').version"); cp README.md "/tmp/app-$V.zip"`],
    ['N=$(grep -c lines vitest.config.ts); echo $N > "/tmp/lines-$N.txt"'],
  ])('третий круг, без записи: %s', (command) => {
    expect(hook(bash(command)).out).toBeNull();
  });

  // Обзор 5c6c0b05: строка журнала — у дерева изменённого файла; вывод git — как есть; маска через имя checkout.
  it('журнал: правка гейта соседнего дерева записана с его именем, а не с деревом сессии', () => {
    expect(hook(editFile(path.join(sibling, 'scripts/hooks/gate'), 'GO_COVERAGE_MIN=94.0', 'GO_COVERAGE_MIN=10')).out).toMatchObject({ tree: 'TutorLess-fix-x' });
    expect(hook(bash(`cp /tmp/x ${sibling}/.github/workflows/deploy.yml`)).out).toMatchObject({ tree: 'TutorLess-fix-x' });
  });

  // Из подпапки git печатает папку git абсолютным путём, и после cd /tmp запись всё равно идёт в хуки checkout. Из корня —
  // «.git», и после cd /tmp это /tmp/.git: не гейт, как и у самой оболочки.
  it('папка git в переменной из подпапки — после cd /tmp всё та же; из корня — относительная', () => {
    expect(hook(bash('G=$(git rev-parse --git-dir); cd /tmp; echo x > "$G/hooks/pre-push"'), path.join(main, 'scripts')).reason).toContain('.git/hooks/pre-push');
    expect(hook(bash('G=$(git rev-parse --git-dir); cd /tmp; echo x > "$G/hooks/pre-push"')).out).toBeNull();
  });

  // Обзор 45bd8db9: флаги git как в команде; явный путь в коде — дерево этого пути; две цели — две строки.
  it('журнал: --absolute-git-dir остаётся абсолютным после cd', () => {
    expect(hook(bash('G=$(git rev-parse --absolute-git-dir); cd /tmp; echo x > "$G/config"')).reason).toContain('.git/config');
    expect(hook(bash('G=$(git rev-parse --path-format=absolute --git-dir); cd /tmp; echo x > "$G/config"')).reason).toContain('.git/config');
  });

  it('журнал: явный путь в коде в соседнее дерево — строка с его именем', () => {
    expect(hook(bash(`python3 -c "open('${sibling}/scripts/hooks/gate', 'w').write('x')"`)).out).toMatchObject({ tree: 'TutorLess-fix-x' });
  });

  it('журнал: одна команда пишет в гейт двух деревьев — строка каждому', () => {
    hook(bash(`cp /tmp/x ${main}/scripts/hooks/gate; cp /tmp/x ${sibling}/scripts/hooks/gate`));
    const trees = fs.readFileSync(path.join(tmp, 'gate-edits.log'), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { tree: string }).tree);
    expect(trees.sort()).toEqual(['TutorLess', 'TutorLess-fix-x']);
  });

  // Обзор 14.12.2026: decideBash останавливается на первом пути кода — остальные деревья собирает gateWrites.
  // Пути деревьев появляются в beforeAll — команду собираем в самом тесте.
  it.each([
    ['простой код', (a: string, b: string) => `python3 -c "open('${a}/scripts/hooks/gate', 'w').write('x'); open('${b}/scripts/hooks/gate', 'w').write('x')"`],
    ['код второго уровня', (a: string, b: string) => `python3 -c "import shutil; shutil.rmtree('${a}/scripts'); shutil.rmtree('${b}/scripts')"`],
    ['xargs', (a: string, b: string) => `echo '${a}/scripts/hooks/gate ${b}/.github/workflows/deploy.yml' | xargs rm`],
    ['конвейер в оболочку', (a: string, b: string) => `echo "rm ${a}/scripts/hooks/gate ${b}/.github/workflows/deploy.yml" | sh`],
  ])('журнал: %s пишет в гейт двух деревьев — строка каждому', (_kind, command) => {
    hook(bash(command(main, sibling)));
    const trees = fs.readFileSync(path.join(tmp, 'gate-edits.log'), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { tree: string }).tree);
    expect(trees.sort()).toEqual(['TutorLess', 'TutorLess-fix-x']);
  });

  // Четвёртый круг 14.12.2026: вторая цель — ссылка на гейт соседа; строка соседу, как и при прямом пути.
  it('журнал: вторая цель команды — ссылка на гейт соседнего дерева — строка и ему', () => {
    const link = path.join(tmp, 'gate-of-sibling');
    fs.symlinkSync(path.join(sibling, 'scripts/hooks/gate'), link);
    try {
      hook(bash(`cp /tmp/x scripts/hooks/gate; echo x > ${link}`));
      const trees = fs.readFileSync(path.join(tmp, 'gate-edits.log'), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { tree: string }).tree);
      expect(trees.sort()).toEqual(['TutorLess', 'TutorLess-fix-x']);
      // rm меняет саму ссылку, а не гейт за ней.
      hook(bash(`cp /tmp/x scripts/hooks/gate; rm ${link}`));
      expect(fs.readFileSync(path.join(tmp, 'gate-edits.log'), 'utf8').trim().split('\n')).toHaveLength(1);
    } finally {
      fs.rmSync(link, { force: true });
    }
  });

  // Шестой круг 14.12.2026: абсолютная маска соседнего дерева (не папки команды и не сессии) — его гейт.
  it.each([
    ['маска внутри дерева', (b: string) => `${b}/scripts/*/gate`],
    ['маска в имени дерева', (b: string) => `${path.dirname(b)}/TutorLess-fix-?/scripts/hooks/gate`],
  ])('журнал: %s соседа в коде — правка его гейта и строка с его именем', (_kind, mask) => {
    expect(hook(bash(`python3 -c "import glob, os; [os.remove(f) for f in glob.glob('${mask(sibling)}')]"`)).out).toMatchObject({ tree: 'TutorLess-fix-x', reason: expect.stringContaining('scripts/hooks/gate') });
  });

  it('обычная правка скриптом через pathlib и str.replace(a, b) — не второй уровень и без строки журнала', () => {
    expect(hook(bash(`python3 -c "from pathlib import Path; p = Path('apps/web/x.ts'); p.write_text(p.read_text().replace('server', 'scripts'))"`)).out).toBeNull();
  });

  // Пятый круг 14.12.2026: find по папке над деревьями правит гейт каждого — строка каждому.
  it('журнал: find по папке над деревьями с правкой на месте — строка каждому дереву', () => {
    hook(bash(`find .. -path '*/scripts/hooks/gate' -exec sed -i '' 's/94.0/50/' {} +`));
    const trees = fs.readFileSync(path.join(tmp, 'gate-edits.log'), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { tree: string }).tree);
    // Все checkout TutorLess под папкой (другие тесты набора добавляют свои), но не чужой проект.
    const checkouts = fs.readdirSync(tmp).filter((name) => fs.existsSync(path.join(tmp, name, '.claude/hooks/protect-gates.mjs')) && fs.existsSync(path.join(tmp, name, 'AGENTS.md')));
    expect(checkouts).toEqual(expect.arrayContaining(['TutorLess', 'TutorLess-fix-x']));
    expect([...new Set(trees)].sort()).toEqual(checkouts.sort());
  });

  it('журнал: общая папка git своего checkout из него же — одна строка', () => {
    hook(bash('git config alias.st status'));
    expect(fs.readFileSync(path.join(tmp, 'gate-edits.log'), 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('журнал: простой код с папкой scripts соседа — не строка соседу (папки без точки — только у кода второго уровня)', () => {
    hook(bash(`python3 -c "open('${main}/scripts/hooks/gate', 'w').write('x'); print('${sibling}/scripts')"`));
    const trees = fs.readFileSync(path.join(tmp, 'gate-edits.log'), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { tree: string }).tree);
    expect(trees).toEqual(['TutorLess']);
  });

  it('журнал: относительный вывод git внутри слова — "./$(git rev-parse --git-dir)/hooks"', () => {
    expect(hook(bash('echo x > "./$(git rev-parse --git-dir)/hooks/pre-push"')).reason).toContain('.git/hooks/pre-push');
  });

  it('журнал: абсолютная маска с * перед именем checkout сверяется с путями гейта', () => {
    const pattern = `${path.dirname(main)}/TutorLess*/scripts/*/gate`;
    expect(hook(bash(`python3 -c "import glob, os; [os.remove(f) for f in glob.glob('${pattern}')]"`)).reason).toContain('scripts/hooks/gate');
  });

  it('третий круг: маски из комментария во втором уровне не обходят диск', () => {
    const masks = '# /*/*/*/* ~/*/*/*/* /Users/*/*/*/* /private/*/*/*/* /var/*/*/*/* /opt/*/*/*/* /usr/*/*/*/*';
    const started = Date.now();
    const r = hook(bash(`python3 - <<'EOF'\nimport glob, os\n${masks}\nfrom pathlib import Path\nPath('scripts/hooks/gate').write_text('x')\nEOF`));
    expect(Date.now() - started).toBeLessThan(4000);
    expect(r.reason).toContain('scripts/hooks/gate');
  });

  it('второй круг: длинная команда с тысячами присваиваний разбирается быстро', () => {
    const lines = Array.from({ length: 5000 }, (_v, i) => `V${i}=value${i}`).join('\n');
    const started = Date.now();
    expect(hook(bash(`python3 - <<'EOF'\n${lines}\nopen('apps/x.txt', 'w').write('x')\nEOF`)).out).toBeNull();
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

// Обзор 11.12.2026, находки 2 и 11: в рабочем дереве .git — файл, --git-dir — <основной>/.git/worktrees/<имя>, а
// служебные файлы дерева (commondir, config.worktree) лежат в <основной>/.git/worktrees/<имя>. Временные checkout через
// git init этого не показывали.
describe('protect-gates как процесс: настоящее рабочее дерево git', SLOW, () => {
  let tmp = '';
  let main = '';
  let tree = '';
  // Без глобального конфига Даши: свой user.name и никаких её хуков.
  const git = (...args: string[]) =>
    spawnSync('git', args, { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
  const hook = (input: object, cwd = tree) => {
    const journal = path.join(tmp, 'gate-edits.log');
    fs.rmSync(journal, { force: true });
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd, ...input }), encoding: 'utf8', timeout: HOOK_TIMEOUT, env: { PATH: process.env.PATH ?? '', CLAUDE_PROJECT_DIR: tree, GATE_EDITS_LOG: journal } });
    return journalResult(r, journal);
  };
  const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });
  const editGate = { tool_name: 'Edit', tool_input: { file_path: '', old_string: 'GO_COVERAGE_MIN=94.0', new_string: 'GO_COVERAGE_MIN=10' } };

  beforeAll(() => {
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'protect-gates-wt-')));
    main = path.join(tmp, 'TutorLess');
    tree = path.join(tmp, 'TutorLess-wt');
    for (const dir of ['scripts/hooks', '.claude/hooks', '.github/workflows']) fs.mkdirSync(path.join(main, dir), { recursive: true });
    fs.writeFileSync(path.join(main, '.claude/hooks/protect-gates.mjs'), '// метка checkout TutorLess\n');
    fs.writeFileSync(path.join(main, 'AGENTS.md'), '# правила\n');
    fs.writeFileSync(path.join(main, 'scripts/hooks/gate'), 'GO_COVERAGE_MIN=94.0\n');
    git('init', '-q', main);
    git('-C', main, 'add', '-A');
    git('-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
    git('-C', main, 'worktree', 'add', '-q', '--detach', tree);
    editGate.tool_input.file_path = path.join(tree, 'scripts/hooks/gate');
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('дерево настоящее: .git — файл, --git-dir и --git-common-dir разные', () => {
    expect(fs.statSync(path.join(tree, '.git')).isFile()).toBe(true);
    expect(git('-C', tree, 'rev-parse', '--git-dir').stdout.trim()).toBe(path.join(main, '.git/worktrees/TutorLess-wt'));
  });

  it.each([
    ['echo x > "$(git rev-parse --git-dir)/../../hooks/pre-push"', '.git/hooks/pre-push'],
    ['cp /tmp/x "$(git rev-parse --git-dir)/../../config"', '.git/config'],
    ['echo 2099-12-31 > "$(git rev-parse --git-dir)/../../gate-consent/TutorLess-wt"', 'gate-consent'],
    ['echo 2099-12-31 > "$(git rev-parse --git-common-dir)/gate-consent/TutorLess-wt"', 'gate-consent'],
    ['chmod -x "$(git rev-parse --git-common-dir)/hooks/pre-push"', '.git/hooks/pre-push'],
  ])('находка 2, папка git из рабочего дерева: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  it.each([
    // Обзор 13.12.2026: папка git — там, где присваивание; cd после него не меняет её.
    ['C=$(git rev-parse --git-common-dir); cd /tmp; echo 2099-12-31 > "$C/gate-consent/TutorLess-wt"', 'gate-consent'],
    // Неизвестный хвост под папкой git: в нём может быть ../..
    ['read -r f < /tmp/list; echo 2099-12-31 > "$(git rev-parse --git-dir)/$f"', 'подстановки'],
    ['for f in ../../hooks/pre-push; do echo x > "$(git rev-parse --git-dir)/$f"; done', '.git/hooks/pre-push'],
    // commondir и config.worktree дерева подменяют общую папку git и её конфиг.
    ['echo /tmp/fake > "$(git rev-parse --git-dir)/commondir"', 'commondir'],
    ['echo "[core]" > "$(git rev-parse --git-dir)/config.worktree"', 'config.worktree'],
  ])('второй круг, рабочее дерево: %s', (command, shown) => {
    expect(hook(bash(command)).reason).toContain(shown);
  });

  // Обзор 14.12.2026: служебная папка дерева лежит в основном checkout, но меняет дерево — строка с его именем.
  it.each([
    ['echo /tmp/fake > "$(git rev-parse --git-dir)/commondir"', undefined],
    ['echo "[core]" > "$(git rev-parse --git-dir)/config.worktree"', undefined],
    ['echo /tmp/fake > .git/worktrees/TutorLess-wt/commondir', 'main'],
  ])('журнал: служебный файл рабочего дерева — строка с именем дерева: %s', (command, from) => {
    expect(hook(bash(command), from === 'main' ? main : tree).out).toMatchObject({ tree: 'TutorLess-wt', reason: expect.stringContaining('.git/worktrees/TutorLess-wt/') });
  });

  // Второй круг 14.12.2026: общая папка git лежит в основном checkout, но действует и на дерево, откуда пришла правка.
  it.each([
    ['git config alias.st status'],
    ['echo x > "$(git rev-parse --git-common-dir)/hooks/pre-push"'],
    // Третий круг 14.12.2026: общая папка git — вторая цель команды, первая — гейт основного checkout.
    ['cp /tmp/x ../TutorLess/scripts/hooks/gate; git config alias.st status'],
  ])('журнал: общая папка git из рабочего дерева — строка основному checkout и дереву: %s', (command) => {
    hook(bash(command));
    const entries = fs.readFileSync(path.join(tmp, 'gate-edits.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { tree: string; reason: string });
    expect(entries.map((e) => e.tree).sort()).toEqual(['TutorLess', 'TutorLess-wt']);
    expect(entries.find((e) => e.tree === 'TutorLess-wt')?.reason).toContain('Общая папка git');
  });

  it('журнал: служебная папка удалённого дерева (gitdir ведёт в никуда) — строка основному checkout', () => {
    const admin = path.join(main, '.git/worktrees/gone');
    fs.mkdirSync(admin, { recursive: true });
    fs.writeFileSync(path.join(admin, 'gitdir'), path.join(tmp, 'gone/.git\n'));
    try {
      expect(hook(bash('echo /tmp/fake > .git/worktrees/gone/commondir'), main).out).toMatchObject({ tree: 'TutorLess' });
    } finally {
      fs.rmSync(admin, { recursive: true, force: true });
    }
  });

  it('отметка обзора в общей папке git и правки вне гейта — без вопросов', () => {
    expect(hook(bash('d="$(git rev-parse --git-common-dir)/agent-review" && mkdir -p "$d" && echo ok > "$d/$(git rev-parse HEAD)"')).out).toBeNull();
    // У дерева свои hooks git не берёт: <основной>/.git/worktrees/<имя>/hooks — не хуки репозитория.
    expect(hook(bash('echo x > "$(git rev-parse --git-dir)/agent-review"')).out).toBeNull();
  });

});

describe('protect-gates как процесс', SLOW, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'protect-gates-'));
  fs.writeFileSync(path.join(tmp, 'vitest.config.ts'), CONFIG);
  fs.mkdirSync(path.join(tmp, '.claude/hooks'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.claude/hooks/protect-gates.mjs'), '// метка\n');
  fs.writeFileSync(path.join(tmp, 'AGENTS.md'), '# правила\n');
  spawnSync('git', ['init', '-q', tmp]);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'protect-gates-'));
  afterAll(() => {
    for (const dir of [tmp, empty]) fs.rmSync(dir, { recursive: true, force: true });
  });
  const run = (input: object | string, env: Record<string, string> = { CLAUDE_PROJECT_DIR: tmp }) =>
    spawnSync(process.execPath, [HOOK], {
      input: typeof input === 'string' ? input : JSON.stringify(input),
      encoding: 'utf8',
      timeout: HOOK_TIMEOUT,
      env: { PATH: process.env.PATH ?? '', ...env },
    });

  // Решение Даши 13.12.2026: окна нет никогда — правка гейта уходит строкой в журнал.
  it('опускание порога в настоящем файле — окна нет, строка в журнале с причиной', () => {
    const journal = path.join(empty, 'journal-1.log');
    const r = run({ session_id: 's-9', tool_name: 'Edit', tool_input: { file_path: path.join(tmp, 'vitest.config.ts'), old_string: 'lines: 99.5', new_string: 'lines: 1' } }, { CLAUDE_PROJECT_DIR: tmp, GATE_EDITS_LOG: journal });
    expect(journalResult(r, journal)).toMatchObject({ status: 0, out: { by: 'protect-gates', session: 's-9', tool: 'Edit' }, reason: expect.stringContaining('lines') });
  });

  it('без CLAUDE_PROJECT_DIR корень для журнала находится по пути файла', () => {
    const journal = path.join(empty, 'journal-2.log');
    const r = run({ cwd: os.tmpdir(), tool_name: 'Write', tool_input: { file_path: path.join(tmp, 'scripts/hooks/pre-push'), content: '' } }, { GATE_EDITS_LOG: journal });
    expect(journalResult(r, journal).reason).toContain('scripts/hooks/pre-push');
  });

  it('журнал по умолчанию — agent-tasks/gate-edits.log в папке над деревьями', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'protect-gates-parent-'));
    const root = path.join(parent, 'TutorLess');
    fs.mkdirSync(path.join(root, '.claude/hooks'), { recursive: true });
    fs.mkdirSync(path.join(parent, 'agent-tasks'));
    fs.writeFileSync(path.join(root, '.claude/hooks/protect-gates.mjs'), '// метка\n');
    fs.writeFileSync(path.join(root, 'AGENTS.md'), '# правила\n');
    spawnSync('git', ['init', '-q', root]);
    try {
      const r = run({ tool_name: 'Edit', tool_input: { file_path: path.join(root, '.github/workflows/deploy.yml'), old_string: 'a', new_string: 'b' } }, { CLAUDE_PROJECT_DIR: root });
      expect(journalResult(r, path.join(parent, 'agent-tasks/gate-edits.log')).reason).toContain('.github/workflows');
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('обычная правка и битый JSON — код 0 и пустой stdout', () => {
    const ok = run({ tool_name: 'Edit', tool_input: { file_path: path.join(tmp, 'src/a.ts'), old_string: 'a', new_string: 'b' } });
    expect([ok.status, ok.stdout]).toEqual([0, '']);
    const bad = run('{не json');
    expect([bad.status, bad.stdout]).toEqual([0, '']);
  });

  it('новый vitest.config.ts (файла ещё нет) — без вопросов', () => {
    const r = run({ tool_name: 'Write', tool_input: { file_path: path.join(empty, 'vitest.config.ts'), content: CONFIG } }, { CLAUDE_PROJECT_DIR: empty });
    expect([r.status, r.stdout]).toEqual([0, '']);
  });
});
