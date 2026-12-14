// Мутации по изменённым строкам (scripts/hooks/gate-mutations): правила — функциями из gate-mutations.ts, вход целиком —
// во временном репозитории с подменёнными go, gremlins, pnpm и date.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  BLOCK_FROM, changedGoTests, changedTsTests, checkGoMark, checkTsMark, chooseBase, coveredBlocks, describeGo, findMarks, goOperatorAt, goSubsets, hash, isGoSource, run as runCommand, testCallRanges,
  isTsSource, isTsTest, parseDiff, pick, plan, resolveMode, summarize, tsDuplicates, tsSurvivors,
  type Changes, type GremlinsReport, type StrykerReport,
} from './gate-mutations.ts';

const HOOKS = path.dirname(fileURLToPath(import.meta.url));
const PROCESS_TIMEOUT_MS = 30000;
const temporaryDirs: string[] = [];

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const changes = (entries: Record<string, Record<number, string>>): Changes =>
  new Map(Object.entries(entries).map(([file, lines]) => [file, new Map(Object.entries(lines).map(([n, text]) => [Number(n), text]))]));

describe('gate-mutations — правила', () => {
  // ci-verified не засчитывает прогоны, начатые до перехода в блок; граница у него своя строка (задание verified в
  // Actions выкачивает только этот файл) — она обязана совпадать с BLOCK_FROM, полночью по Москве.
  it('граница прогонов в ci-verified — та же полночь BLOCK_FROM по Москве', () => {
    const text = fs.readFileSync(path.join(HOOKS, 'ci-verified'), 'utf8');
    const from = /CI_VERIFIED_MUTATIONS_BLOCK_FROM:-([0-9TZ:-]+)\}/.exec(text)?.[1];
    expect(from).toBe(new Date(`${BLOCK_FROM}T00:00:00+03:00`).toISOString().replace('.000Z', 'Z'));
  });

  it('режим по дате: по 2026-12-24 включительно — предупреждение, с 2026-12-25 — блок; GATE_MUTATIONS главнее даты', () => {
    expect(BLOCK_FROM).toBe('2026-12-25');
    expect(resolveMode(undefined, '2026-12-24')).toBe('warn');
    expect(resolveMode('', '2026-12-24')).toBe('warn');
    expect(resolveMode(undefined, '2026-12-25')).toBe('block');
    expect(resolveMode(undefined, '2027-01-10')).toBe('block');
    expect(resolveMode('warn', '2027-01-10')).toBe('warn');
    expect(resolveMode('block', '2026-12-11')).toBe('block');
    expect(() => resolveMode('off', '2026-12-11')).toThrow('GATE_MUTATIONS=off: можно только warn или block');
    expect(() => resolveMode(undefined, '11.12.2026')).toThrow('не ГГГГ-ММ-ДД');
  });

  it('разница: добавленные строки по файлам; «--- »/«+++ » в теле — строки, а не заголовок', () => {
    const diff = [
      'diff --git a/server/x.go b/server/x.go',
      'index 1..2 100644',
      '--- a/server/x.go',
      '+++ b/server/x.go',
      '@@ -3,0 +4,2 @@ func f() {',
      '+\tif a < b {',
      '+\t\treturn',
      '@@ -10 +12 @@',
      '--- comment removed',
      '++++ added line that starts with +++',
      'diff --git a/gone.go b/gone.go',
      'deleted file mode 100644',
      '--- a/gone.go',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-package gone',
      'diff --git a/apps/web/src/new.ts b/apps/web/src/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/apps/web/src/new.ts',
      '@@ -0,0 +1 @@',
      '+export const x = 1;',
      '\\ No newline at end of file',
    ].join('\n');
    const parsed = parseDiff(diff);
    expect([...parsed.keys()]).toEqual(['server/x.go', 'apps/web/src/new.ts']);
    expect([...(parsed.get('server/x.go') ?? [])]).toEqual([[4, '\tif a < b {'], [5, '\t\treturn'], [12, '+++ added line that starts with +++']]);
    expect([...(parsed.get('apps/web/src/new.ts') ?? [])]).toEqual([[1, 'export const x = 1;']]);
  });

  it('что мутируется: код Go без сгенерированного и помощников тестов, TS — ровно mutate из stryker.config.mjs', () => {
    expect(isGoSource('server/internal/service/essays.go')).toBe(true);
    expect(isGoSource('server/internal/service/essays_test.go')).toBe(false);
    for (const file of ['server/internal/api/oas_gen.go', 'server/internal/db/q.go', 'server/internal/testdb/testdb.go', 'server/internal/oidctest/x.go']) {
      expect(isGoSource(file), file).toBe(false);
    }
    expect(isTsSource('apps/web/src/essay/rules.ts')).toBe(true);
    expect(isTsSource('packages/api-client/src/client.ts')).toBe(true);
    for (const file of ['apps/web/src/essay/rules.test.ts', 'apps/web/src/App.tsx', 'apps/web/src/env.d.ts', 'apps/web/src/test/app.ts',
      'apps/web/src/leave.ts', 'apps/web/src/telegram/mockEnv.ts', 'packages/api-client/src/generated/x.ts', 'scripts/hooks/gate-mutations.ts']) {
      expect(isTsSource(file), file).toBe(false);
    }
    expect(isTsTest('apps/web/src/essay/rules.test.ts')).toBe(true);
    expect(isTsTest('apps/web/src/essay/Essay.test.tsx')).toBe(false);
    expect(isTsTest('scripts/hooks/gate-parallel.test.ts')).toBe(false);
  });

  it('пометки: причина только equivalent, time или logging; формы, которых инструмент не видит, — красные', () => {
    expect(checkGoMark('\treturn a + b //nomutant:arithmetic-base equivalent: b всегда 0')).toBeUndefined();
    expect(checkGoMark('\tdeadline := now.Add(-ttl) //nomutant:invert-negatives,arithmetic-base time')).toBeUndefined();
    expect(checkGoMark('\treturn a + b //nomutant:arithmetic-base')).toContain('причина — только equivalent, time, logging');
    expect(checkGoMark('\treturn a + b //nomutant:arithmetic-base flaky')).toContain('а здесь «flaky»');
    expect(checkGoMark('\treturn a + b // nomutant:arithmetic-base time')).toContain('gremlins такую пометку не видит');
    expect(checkGoMark('\treturn a + b //nomutant time')).toContain('gremlins такую пометку не видит');
    // Своя строка глушит весь следующий узел (функцию целиком), пометка у package — весь файл, all — все операторы:
    // только в конце строки с кодом и с названным оператором.
    expect(checkGoMark('\t//nomutant:arithmetic-base equivalent: b всегда 0')).toContain('только в конце строки с кодом');
    expect(checkGoMark('//nomutant:conditionals-boundary time')).toContain('только в конце строки с кодом');
    expect(checkGoMark('package calc //nomutant:arithmetic-base logging')).toContain('глушит весь файл');
    expect(checkGoMark('\treturn a + b //nomutant:all equivalent: x')).toContain('без all');
    expect(checkGoMark('\treturn a + b //nomutant:arithmetic-base,all equivalent: x')).toContain('без all');
    expect(checkGoMark('\t} //nomutant:conditionals-negation equivalent: x')).toContain('после закрывающей скобки');
    expect(checkTsMark('  // Stryker disable next-line EqualityOperator: equivalent — за границей массива undefined')).toBeUndefined();
    expect(checkTsMark('  // Stryker disable next-line all: logging')).toBeUndefined();
    expect(checkTsMark('  // Stryker disable next-line EqualityOperator')).toContain('только «// Stryker disable next-line');
    expect(checkTsMark('  // Stryker disable EqualityOperator: equivalent')).toContain('на одну строку');
    expect(checkTsMark('  // Stryker restore all')).toContain('на одну строку');
    expect(checkTsMark('  // Stryker disable next-line EqualityOperator: because')).toContain('а здесь «because»');

    const marks = findMarks(changes({
      'server/internal/x/x.go': { 3: '\tn++ //nomutant:increment-decrement logging', 7: '\tx := "//nomutant" // строка, а не пометка: тоже видна' },
      'apps/web/src/x.ts': { 2: '// Stryker disable next-line all: time', 9: 'const a = 1;' },
      'server/internal/x/x_test.go': { 1: '\t// nomutant в тесте не считается' },
      'scripts/hooks/gate-mutations.test.ts': { 1: "'//nomutant:x'" },
    }));
    expect(marks.map((m) => [m.file, m.line, m.problem === undefined])).toEqual([
      ['apps/web/src/x.ts', 2, true],
      ['server/internal/x/x.go', 3, true],
      ['server/internal/x/x.go', 7, false],
    ]);
  });

  it('отбор: не больше одного мутанта на строку и заданного числа на пуш, одинаково при каждом запуске', () => {
    const items = Array.from({ length: 30 }, (_, line) => [0, 1, 2].map((col) => ({ file: 'a.go', line, key: `a.go:${line}:${col}` }))).flat();
    const first = pick(items, 20);
    expect(first).toHaveLength(20);
    expect(new Set(first.map((i) => i.line)).size).toBe(20);
    expect(pick([...items].reverse(), 20)).toEqual(first);
    expect(pick(items.slice(0, 3))).toHaveLength(1);
  });

  it('что заменено в Go: оператор по столбцу gremlins (байты UTF-8) и замена по его таблице', () => {
    const line = '\tif len(«слово») < MinWords {';
    const column = Buffer.from(line.slice(0, line.indexOf('<')), 'utf8').length + 1;
    expect(goOperatorAt(line, column)).toBe('<');
    expect(describeGo('CONDITIONALS_BOUNDARY', line, column)).toMatchObject({ from: '<', to: '<=', mutator: 'conditionals-boundary' });
    expect(describeGo('CONDITIONALS_NEGATION', line, column)).toMatchObject({ from: '<', to: '>=' });
    expect(describeGo('ARITHMETIC_BASE', '\treturn a - b', 11)).toMatchObject({ from: '-', to: '+', mutator: 'arithmetic-base' });
    expect(describeGo('INCREMENT_DECREMENT', '\ti++', 3)).toMatchObject({ from: '++', to: '--' });
    expect(goOperatorAt('\t\tbreaker()', 3)).toBe('?');
  });

  it('выжившие TS — только в добавленных строках; тест-дубль — не убивает ничего, чего не убили бы другие', () => {
    const source = 'export const f = (a: number) => a > 1;\nexport const g = (a: number) => a + 1;\n';
    const report: StrykerReport = {
      files: {
        'apps/web/src/f.ts': {
          source,
          mutants: [
            { id: '1', mutatorName: 'EqualityOperator', replacement: 'a >= 1', status: 'Survived', location: { start: { line: 1, column: 33 }, end: { line: 1, column: 38 } } },
            { id: '2', mutatorName: 'ArithmeticOperator', replacement: 'a - 1', status: 'Survived', location: { start: { line: 2, column: 33 }, end: { line: 2, column: 38 } } },
            { id: '3', mutatorName: 'EqualityOperator', replacement: 'a <= 1', status: 'Killed', killedBy: ['t1', 't2'], location: { start: { line: 1, column: 33 }, end: { line: 1, column: 38 } } },
            { id: '4', mutatorName: 'BooleanLiteral', replacement: 'false', status: 'Killed', killedBy: ['t1'], coveredBy: ['t1', 't3'], location: { start: { line: 2, column: 33 }, end: { line: 2, column: 38 } } },
          ],
        },
      },
      testFiles: {
        'apps/web/src/f.test.ts': {
          tests: [
            { id: 't1', name: 'f > старый', location: { start: { line: 3, column: 3 } } },
            { id: 't2', name: 'f > новый-дубль', location: { start: { line: 8, column: 3 } } },
            { id: 't3', name: 'f > новый пустой', location: { start: { line: 12, column: 3 } } },
            { id: 't4', name: 'f > тексты', location: { start: { line: 16, column: 3 } } },
          ],
        },
      },
    };
    const changed = changes({ 'apps/web/src/f.ts': { 1: 'export const f = (a: number) => a > 1;' }, 'apps/web/src/f.test.ts': { 9: '  expect(f(0)).toBe(false);', 13: '  f(1);', 17: "  expect(text).toBe('…');" } });
    const survivors = tsSurvivors(report, changed);
    expect(survivors.map((s) => [s.file, s.line, s.from, s.to, s.mutator])).toEqual([['apps/web/src/f.ts', 1, 'a > 1', 'a >= 1', 'EqualityOperator']]);
    const duplicates = tsDuplicates(report, changed, new Map([['apps/web/src/f.ts', 'all']]));
    expect(duplicates.map((d) => [d.name, d.line, d.detail])).toEqual([
      ['f > новый-дубль', 8, 'убитых им мутантов — 1, и каждого убивает ещё другой тест'],
      ['f > новый пустой', 12, 'доходит до мутантов, но не убил ни одного'],
    ]);
    // «f > тексты» не доходит ни до одного мутанта (проверяет то, чего операторы не меняют) — судить не по чему.
    // Мутанты вне того, что прогон проверил заново (строки вне правки), в счёт не идут: их убийцы могли устареть.
    expect(tsDuplicates(report, changed, new Map([['apps/web/src/f.ts', new Set([2])]])).map((d) => d.name)).toEqual(['f > новый пустой']);
  });

  // У случаев it.each Stryker даёт одно место — после таблицы. Правка таблицы — правка этого теста, а не соседнего;
  // случаи таблицы — один тест.
  it('тесты TS: it.each — по всему вызову с таблицей, случаи — один тест', () => {
    const report: StrykerReport = {
      files: {},
      testFiles: {
        'apps/web/src/x.test.ts': { tests: [
          { id: 'a', name: 'прежний', location: { start: { line: 2, column: 1 } } },
          { id: 'b1', name: 'случай 1', location: { start: { line: 16, column: 1 } } },
          { id: 'b2', name: 'случай 2', location: { start: { line: 16, column: 1 } } },
        ] },
      },
    };
    const touched = changes({ 'apps/web/src/x.test.ts': { 6: "  ['новый случай', 1]," } });
    // Без разбора файла правка строки 6 доставалась прежнему тесту (его место — до следующего).
    expect(changedTsTests(report, touched).map((t) => t.name)).toEqual(['прежний']);
    const calls = () => [[1, 3], [5, 18]] as [number, number][];
    expect(changedTsTests(report, touched, calls)).toEqual([{ ids: ['b1', 'b2'], name: 'случай 1', file: 'apps/web/src/x.test.ts', line: 5 }]);
  });

  it('вызовы тестов в файле: it(…), it.each(таблица)(…) с таблицей, test.only; describe — нет', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-test-calls-')));
    temporaryDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'x.test.ts'), [
      "describe('группа', () => {",
      "  it('один', () => {",
      '    expect(1).toBe(1);',
      '  });',
      '  it.each([',
      '    [1, 2],',
      '    [2, 3],',
      "  ])('плюс %i', (a, b) => {",
      '    expect(a + 1).toBe(b);',
      '  });',
      "  test.only('два', () => {});",
      '});',
      '',
    ].join('\n'));
    expect(await testCallRanges(dir, 'x.test.ts')).toEqual([[2, 4], [5, 10], [11, 11]]);
  });

  it('тесты Go: изменённая функция Test… — по строкам тела; покрытие — выполненные блоки без помощников тестов', () => {
    const file = ['package x', '', 'func TestA(t *testing.T) {', '\tt.Log("a")', '}', '', 'func helper() {}', '', 'func TestB(t *testing.T) {', '\tt.Log("b")', '}', 'func TestMain(m *testing.M) {}'].join('\n');
    expect(changedGoTests(file, new Set([4]))).toEqual([{ name: 'TestA', line: 3 }]);
    expect(changedGoTests(file, new Set([7]))).toEqual([]);
    expect(changedGoTests(file, new Set([9, 12]))).toEqual([{ name: 'TestB', line: 9 }]);
    const profile = 'mode: set\nm/internal/x/x.go:1.1,2.2 1 1\nm/internal/x/x.go:3.1,4.2 1 0\nm/internal/testdb/testdb.go:1.1,2.2 1 1\n';
    expect([...coveredBlocks(profile)]).toEqual(['m/internal/x/x.go:1.1,2.2']);
    // Соседи теста — пакет без проверяемых тестов и одиночные прогоны остальных: два новых теста-близнеца — оба дубли.
    const own = new Map([['TestNew', new Set(['a', 'b'])], ['TestTwin', new Set(['a', 'b'])], ['TestUseful', new Set(['a', 'z'])]]);
    expect([...goSubsets(own, new Set(['a']))]).toEqual([['TestNew', 2], ['TestTwin', 2]]);
    expect([...goSubsets(new Map([['TestOnly', new Set(['a'])]]), new Set())]).toEqual([]);
  });

  it('база: своя переменная, в Actions — коммит до пуша или origin/main, иначе GATE_BASE от pre-push; нулей и пустоты нет', () => {
    const sha = 'a'.repeat(40);
    expect(chooseBase({ GATE_MUTATIONS_BASE: 'origin/main', GATE_BASE: sha })).toMatchObject({ base: 'origin/main' });
    const push = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: '/event.json', GATE_BASE: 'b'.repeat(40) };
    expect(chooseBase(push, () => JSON.stringify({ before: sha }))).toMatchObject({ base: sha });
    expect(chooseBase(push, () => JSON.stringify({ before: '0'.repeat(40) })).base).toBeUndefined();
    expect(chooseBase({ GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch' })).toMatchObject({ base: 'origin/main' });
    expect(chooseBase({ GATE_BASE: sha })).toMatchObject({ base: sha });
    expect(chooseBase({ GATE_BASE: '0'.repeat(40) }).base).toBeUndefined();
    expect(chooseBase({}).base).toBeUndefined();
  });

  it('еженедельный прогон: покрытые мутанты поровну по заданиям, итог — по пакетам и файлам', () => {
    const dry: GremlinsReport = {
      files: [{ file_name: 'internal/a/a.go', mutations: Array.from({ length: 40 }, (_, i) => ({ id: `a.go:F:T#${i}`, type: 'ARITHMETIC_BASE', status: i < 30 ? 'RUNNABLE' : 'NOT COVERED', line: i + 1, column: 2 })) }],
    };
    const shards = plan(dry, 4);
    expect(shards.flat().sort()).toEqual(Array.from({ length: 30 }, (_, i) => `a.go:F:T#${i}`).sort());
    expect(Math.min(...shards.map((s) => s.length))).toBeGreaterThan(0);
    const text = summarize([{ files: [{ file_name: 'internal/a/a.go', mutations: [
      { type: 'ARITHMETIC_BASE', status: 'KILLED', line: 1, column: 2 },
      { type: 'ARITHMETIC_BASE', status: 'LIVED', line: 2, column: 2 },
    ] }] }], { files: { 'apps/web/src/f.ts': { source: '', mutants: [{ id: '1', mutatorName: 'X', status: 'Survived', location: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } } }] } } });
    expect(text).toContain('### Go (gremlins): убито 1, выжили 1, эффективность 50.0 %');
    expect(text).toContain('| server/internal/a | 1 | 1 | 0 | 50.0 % |');
    expect(text).toContain('`server/internal/a/a.go:2:2` ARITHMETIC_BASE');
    expect(text).toContain('| apps/web/src/f.ts | 0 | 1 | 0 | 0.0 % |');
  });
});

describe('gate-mutations — запуск команд', () => {
  it('у каждой команды есть срок: зависший процесс останавливается, а не держит гейт', () => {
    const started = Date.now();
    const r = runCommand('/bin/sleep', ['5'], { cwd: os.tmpdir(), timeoutMs: 300 });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(r.timedOut).toBe(true);
    expect(r.status).toBeNull();
  });
});

// ─── Вход целиком ───

// Заглушки — одни на файл: macOS проверяет каждый новый исполняемый файл при первом запуске (≈ 0,4 с).
let shared: string | undefined;
afterAll(() => {
  if (shared) fs.rmSync(shared, { recursive: true, force: true });
});

function stubs() {
  if (shared) return shared;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-gate-mutations-stubs-')));
  fs.mkdirSync(path.join(dir, 'bin'));
  const executable = (file: string, body: string) => fs.writeFileSync(path.join(dir, file), body, { mode: 0o755 });
  // Дата перехода считается по Москве: с TZ=Europe/Moscow — GP_TEST_TODAY, иначе — местная дата Мака (GP_TEST_TODAY_LOCAL).
  executable('bin/date', '#!/bin/sh\nif [ "$*" = "+%Y-%m-%d" ]; then if [ "${TZ:-}" = Europe/Moscow ]; then echo "$GP_TEST_TODAY"; else echo "${GP_TEST_TODAY_LOCAL:-$GP_TEST_TODAY}"; fi; else exec /bin/date "$@"; fi\n');
  // go: установка gremlins (ссылка на общую заглушку) и go run разбора пометок (gomarks.go — настоящим go), остальное —
  // ошибка теста.
  const realGo = spawnSync('sh', ['-c', 'command -v go'], { encoding: 'utf8' }).stdout.trim();
  executable('bin/go', `#!/bin/sh
echo "go $*" >>"$GP_TEST_CALLS"
case "$1 $2" in
  "install ${'github.com/go-gremlins/gremlins/cmd/gremlins@v0.8.0'}") mkdir -p "$GOBIN" && ln -f "$GP_TEST_STUBS/gremlins" "$GOBIN/gremlins" ;;
  "run "*/gomarks.go) exec "${realGo}" "$@" ;;
  *) echo "неожиданный go $*" >&2; exit 2 ;;
esac
`);
  // gremlins: сухой прогон — GP_TEST_DRY; прогон --mutant — вердикт из GP_TEST_VERDICTS по числу воркеров.
  executable('gremlins', `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const value = (name) => args[args.indexOf(name) + 1];
fs.appendFileSync(process.env.GP_TEST_CALLS, 'gremlins ' + args.join(' ') + '\\n');
const dry = JSON.parse(process.env.GP_TEST_DRY);
let report = dry;
if (args.includes('--mutant')) {
  const ids = value('--mutant').split(',');
  // Вердикты — по числу воркеров, а со сроком «воркеры:срок» — для прогона с этим сроком; MISSING — мутанта нет в отчёте.
  const all = JSON.parse(process.env.GP_TEST_VERDICTS);
  const verdicts = all[value('--workers') + ':' + value('--timeout-min')] ?? all[value('--workers')] ?? {};
  if (verdicts === 'none') process.exit(1);
  report = { files: dry.files.map((f) => ({ ...f, mutations: f.mutations.filter((m) => ids.includes(m.id)).map((m) => ({ ...m, status: verdicts[m.id] ?? verdicts['*'] })).filter((m) => m.status !== 'MISSING') })) };
}
fs.writeFileSync(value('--output'), JSON.stringify(report));
`);
  // pnpm: установка — ничего, stryker — отчёт из GP_TEST_STRYKER в файл, который задаёт гейт.
  executable('bin/pnpm', `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GP_TEST_CALLS, 'pnpm ' + args.join(' ') + '\\n');
if (args[0] === 'exec' && args[1] === 'stryker') fs.writeFileSync(process.env.GATE_STRYKER_REPORT, process.env.GP_TEST_STRYKER);
`);
  shared = dir;
  return dir;
}

type Files = Record<string, string>;

function fixture(base: Files, change: Files) {
  const stubDir = stubs();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-gate-mutations-')));
  temporaryDirs.push(dir);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  // Гейт, внутри которого идут эти тесты, задаёт свои GATE_* и GITHUB_* (в Actions — GITHUB_ACTIONS): здесь они решать
  // не должны.
  const outer = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GATE_|GITHUB_)/.test(name)));
  const gitEnv = { ...outer, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, env: gitEnv, encoding: 'utf8' }).stdout.trim();
  const write = (files: Files) => {
    for (const [file, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), body);
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'x');
  };
  git('init', '-q', '-b', 'main');
  write({ 'README.md': 'x\n', ...base });
  const baseSha = git('rev-parse', 'HEAD');
  write(change);
  const calls = path.join(dir, 'calls');
  const run = (extra: Record<string, string> = {}) => {
    // Журнал вызовов — свой у каждого запуска.
    fs.writeFileSync(calls, '');
    const r = spawnSync('/bin/sh', [path.join(HOOKS, 'gate-mutations')], {
      cwd: repo, encoding: 'utf8', timeout: PROCESS_TIMEOUT_MS,
      env: {
        ...outer, ...gitEnv, PATH: `${path.join(stubDir, 'bin')}:${process.env.PATH ?? ''}`, TMPDIR: dir,
        GATE_MUTATIONS_BASE: baseSha, TEST_DATABASE_URL: 'postgres://stub', GP_TEST_STUBS: stubDir, GP_TEST_CALLS: calls,
        GP_TEST_TODAY: '2026-12-20', GP_TEST_DRY: '{"files":[]}', GP_TEST_VERDICTS: '{}', GP_TEST_STRYKER: '{"files":{}}', ...extra,
      },
    });
    return { ...r, calls: fs.readFileSync(calls, 'utf8') };
  };
  const touched = (extra: Record<string, string> = {}) => spawnSync('/bin/sh', [path.join(HOOKS, 'mutations-touched')], {
    cwd: repo, encoding: 'utf8', timeout: PROCESS_TIMEOUT_MS, env: { ...outer, ...gitEnv, GATE_MUTATIONS_BASE: baseSha, ...extra },
  });
  return { run, touched, repo };
}

const goFile = (body: string) => `package calc\n\nfunc Min(a, b int) int {\n${body}\treturn b\n}\n`;
// Строка 4 файла — «\tif a < b {»; столбец оператора «<» — 7.
const dryWith = (mutants: { id: string; line: number; column: number; type: string }[]): string =>
  JSON.stringify({ files: [{ file_name: 'internal/calc/calc.go', mutations: mutants.map((m) => ({ ...m, status: 'RUNNABLE' })) }] });
const boundary = { id: 'internal/calc/calc.go:Min:CONDITIONALS_BOUNDARY#1', line: 4, column: 7, type: 'CONDITIONALS_BOUNDARY' };

describe('gate-mutations — вход целиком', { timeout: PROCESS_TIMEOUT_MS + 5000 }, () => {
  it('запуск через путь со ссылкой — та же команда, а не молчаливый код 0', () => {
    const { repo } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'README.md': 'другое\n' });
    const link = path.join(path.dirname(repo), 'linked-gate-mutations.ts');
    fs.symlinkSync(path.join(HOOKS, 'gate-mutations.ts'), link);
    const outer = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GATE_|GITHUB_)/.test(name)));
    const r = spawnSync(process.execPath, [link, 'touched'], { cwd: repo, encoding: 'utf8', timeout: PROCESS_TIMEOUT_MS, env: { ...outer, GATE_MUTATIONS_BASE: 'HEAD~1' } });
    expect(r.status, r.stderr).toBe(3);
    expect(r.stdout).toContain('в пуше нет правок кода Go и TypeScript');
  });

  it('нет правок кода — пропуск, ни gremlins, ни Stryker не зовутся', () => {
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'README.md': 'другое\n', 'server/internal/calc/notes.txt': 'x\n' });
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('gate: мутации — пропуск: в пуше нет правок кода Go и TypeScript, который мутируется');
    expect(r.calls).toBe('');
  });

  it('mutations-touched: часть нужна, только когда изменён код Go или TS (или его тесты) и есть база', () => {
    const goChange = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile('\tif a < b {\n\t\treturn a\n\t}\n') });
    expect(goChange.touched().status).toBe(0);
    const noBase = goChange.touched({ GATE_MUTATIONS_BASE: '' });
    // «Пропустить» — свой код 3: код 1 у node — это и падение процесса (нет модуля, синтаксис), его не спутать с пропуском.
    expect(noBase.status).toBe(3);
    expect(noBase.stdout).toContain('базы нет');
    const docs = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'README.md': 'другое\n' }).touched();
    expect(docs.status).toBe(3);
    expect(docs.stdout).toContain('в пуше нет правок кода Go и TypeScript');
    expect(fixture({ 'apps/web/src/calc/min.test.ts': 'x\n' }, { 'apps/web/src/calc/min.test.ts': 'y\n' }).touched().status).toBe(0);
  });

  // Предупреждение — только у push, чьего before на GitHub больше нет (принудительный пуш). Запуск руками на ветке
  // ci/<коммит> — единственная проверка мутаций для пуша: недостижимая база там — сбой докачки, красный.
  it('база есть, но не докачалась: часть идёт; на Маке, при запуске руками и у обычного push — красный, у принудительного — предупреждение', () => {
    const fx = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile('\tif a < b {\n\t\treturn a\n\t}\n') });
    const gone = { GATE_MUTATIONS_BASE: 'f'.repeat(40) };
    expect(fx.touched(gone).status).toBe(0);
    const mac = fx.run(gone);
    expect(mac.status).toBe(1);
    expect(mac.stderr).toContain('git fetch origin');
    expect(mac.calls).toBe('');
    const manual = fx.run({ ...gone, GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch' });
    expect(manual.status, manual.stderr).toBe(1);
    expect(manual.stdout).toMatch(/^::error title=Мутации::база ffffffffffff .* повторить прогон/m);
    const summary = path.join(path.dirname(fx.repo), 'summary.md');
    const event = path.join(path.dirname(fx.repo), 'event.json');
    // Обычный push: before на GitHub есть, не докачался — сбой, повтор прогона.
    fs.writeFileSync(event, JSON.stringify({ before: 'f'.repeat(40), forced: false }));
    const plain = fx.run({ GATE_MUTATIONS_BASE: '', GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event });
    expect(plain.status, plain.stderr).toBe(1);
    expect(plain.stdout).toMatch(/^::error title=Мутации::.* повторить прогон/m);
    fs.writeFileSync(event, JSON.stringify({ before: 'f'.repeat(40), forced: true }));
    const forced = fx.run({ GATE_MUTATIONS_BASE: '', GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event, GITHUB_STEP_SUMMARY: summary });
    expect(forced.status, forced.stderr).toBe(0);
    expect(forced.stdout).toMatch(/^::warning title=Мутации::база ffffffffffff .* мутации правки не проверены$/m);
    expect(fs.readFileSync(summary, 'utf8')).toContain('**Мутации:** база ffffffffffff');
    expect(forced.calls).toBe('');
  });

  // checkout в Actions — в глубину одного коммита. Ветка длиннее 100 коммитов: общий предок с main находится не с первой
  // докачки, а глубже по шагам; без этого мутации остались бы без базы.
  it('в Actions неглубокий checkout: база дальше 100 коммитов находится докачкой по шагам', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-gate-mutations-deep-')));
    temporaryDirs.push(dir);
    const outer = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GATE_|GITHUB_)/.test(name)));
    const env = { ...outer, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const at = (cwd: string) => (...args: string[]) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    const w = at(work);
    w('init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(work, 'server/internal/calc'), { recursive: true });
    fs.writeFileSync(path.join(work, 'server/internal/calc/calc.go'), goFile(''));
    w('add', '-A');
    w('commit', '-q', '-m', 'base');
    w('checkout', '-q', '-b', 'ci/x');
    for (let i = 0; i < 120; i++) w('commit', '-q', '--allow-empty', '-m', `step ${i}`);
    fs.writeFileSync(path.join(work, 'server/internal/calc/calc.go'), goFile('\tif a < b {\n\t\treturn a\n\t}\n'));
    w('commit', '-q', '-am', 'change');
    const origin = path.join(dir, 'origin.git');
    spawnSync('git', ['clone', '-q', '--bare', work, origin], { env });
    const repo = path.join(dir, 'checkout');
    spawnSync('git', ['clone', '-q', '--depth=1', '--branch', 'ci/x', `file://${origin}`, repo], { env });
    expect(at(repo)('rev-parse', '--is-shallow-repository').stdout.trim()).toBe('true');
    const r = spawnSync('/bin/sh', [path.join(HOOKS, 'mutations-touched')], {
      cwd: repo, encoding: 'utf8', timeout: PROCESS_TIMEOUT_MS, env: { ...outer, ...env, GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch' },
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    expect(Number(at(repo)('rev-list', '--count', 'HEAD').stdout.trim())).toBeGreaterThan(100);
  });

  it('без базы (запуск руками) — пропуск с подсказкой', () => {
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile('\tif a < b {\n\t\treturn a\n\t}\n') });
    const r = run({ GATE_MUTATIONS_BASE: '' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('пропуск: базы нет (запуск руками) — задать GATE_MUTATIONS_BASE=origin/main');
    expect(r.calls).toBe('');
  });

  it('пометка без причины из списка — красный и в режиме предупреждения; с причиной — в списке новых пометок', () => {
    const before = { 'server/internal/calc/calc.go': goFile('') };
    const bad = fixture(before, { 'server/internal/calc/calc.go': goFile('\tif a < b { //nomutant:conditionals-boundary\n\t\treturn a\n\t}\n') }).run();
    expect(bad.status, bad.stderr).toBe(1);
    expect(bad.stderr).toContain('новые пометки-глушилки (1):');
    expect(bad.stderr).toContain('server/internal/calc/calc.go:4  if a < b { //nomutant:conditionals-boundary');
    expect(bad.stderr).toContain('красный: причина — только equivalent, time, logging (решение Даши 10.12.2026), а её нет');
    expect(bad.stderr).toContain('gate: мутации — красный: пометок без причины из списка — 1');

    const good = fixture(before, { 'server/internal/calc/calc.go': goFile('\tif a < b { //nomutant:conditionals-boundary equivalent: при a == b ответ тот же\n\t\treturn a\n\t}\n') }).run();
    expect(good.status, good.stderr).toBe(0);
    expect(good.stderr).toContain('новые пометки-глушилки (1):');
    expect(good.stderr).not.toContain('красный');
  });

  // gremlins привязывает пометку в конце строки ещё и к самой внешней инструкции, которая на ней кончается: на «}()» это
  // всё тело горутины. Такая пометка глушит больше своей строки — красный, как и другие формы шире строки.
  it('пометка в конце «}()» глушит всю инструкцию выше — красный и в режиме предупреждения; на строке с оператором — нет', () => {
    const wide = `\tgo func() {\n\t\t_ = a < b\n\t}() //nomutant:conditionals-boundary time\n`;
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile(wide) });
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('server/internal/calc/calc.go:6');
    expect(r.stderr).toContain('пометка глушит всю инструкцию со строки 4 по эту');
    const narrow = `\tgo func() {\n\t\t_ = a < b //nomutant:conditionals-boundary time\n\t}()\n`;
    const ok = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile(narrow) }).run();
    expect(ok.stderr).not.toContain('пометка глушит всю инструкцию');
  });

  it('выживший мутант: по 2026-12-24 — предупреждение и код 0, с 2026-12-25 — красный; GATE_MUTATIONS главнее даты', () => {
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile('\tif a < b {\n\t\treturn a\n\t}\n') });
    const lived = { GP_TEST_DRY: dryWith([boundary]), GP_TEST_VERDICTS: JSON.stringify({ 1: { '*': 'LIVED' } }) };
    const warn = run({ ...lived, GP_TEST_TODAY: '2026-12-24' });
    expect(warn.status, warn.stderr).toBe(0);
    expect(warn.stderr).toContain('режим: предупреждение (с 2026-12-25 — блок)');
    expect(warn.stderr).toContain('gate: мутации — выжили 1 из 1 проверенных строк');
    expect(warn.stderr).toContain('server/internal/calc/calc.go:4  `<` → `<=`  (conditionals-boundary)');
    expect(warn.stderr).toContain('что сделать: нет случая ровно на границе');
    expect(warn.stderr).toContain('//nomutant:conditionals-boundary equivalent|time|logging: почему');
    expect(warn.stderr).toContain('пока только предупреждение: с 2026-12-25 пуш с выжившими мутантами остановится');
    // Один мутант — один воркер, перепроверять нечего.
    expect(warn.calls).toContain(`--mutant ${boundary.id} --workers 1`);

    const block = run({ ...lived, GP_TEST_TODAY: '2026-12-25' });
    expect(block.status, block.stderr).toBe(1);
    expect(block.stderr).toContain('режим: блок');
    expect(block.stderr).toContain('gate: мутации — красный: выживших мутантов — 1');

    expect(run({ ...lived, GP_TEST_TODAY: '2026-12-25', GATE_MUTATIONS: 'warn' }).status).toBe(0);
    expect(run({ ...lived, GP_TEST_TODAY: '2026-12-24', GATE_MUTATIONS: 'block' }).status).toBe(1);
    const killed = run({ ...lived, GP_TEST_VERDICTS: JSON.stringify({ 1: { '*': 'KILLED' } }), GP_TEST_TODAY: '2026-12-25' });
    expect(killed.status, killed.stderr).toBe(0);
    expect(killed.stderr).toContain('выживших нет: проверено строк — 1');
  });

  it('по умолчанию мутанты Go — по одному; с GATE_MUTATIONS_GO_WORKERS — не больше 4, и «убит» перепроверяется одним воркером', () => {
    const body = Array.from({ length: 6 }, (_, i) => `\tif a < b+${i} {\n\t\treturn a\n\t}\n`).join('');
    const mutants = Array.from({ length: 6 }, (_, i) => ({ id: `internal/calc/calc.go:Min:CONDITIONALS_BOUNDARY#${i + 1}`, line: 4 + 3 * i, column: 7, type: 'CONDITIONALS_BOUNDARY' }));
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile(body) });
    const falseKill = mutants[2]?.id ?? '';
    const verdicts = JSON.stringify({ 4: { '*': 'KILLED' }, 1: { '*': 'KILLED', [falseKill]: 'LIVED' } });
    const sequential = run({ GP_TEST_DRY: dryWith(mutants), GP_TEST_VERDICTS: verdicts });
    expect(sequential.calls.split('\n').filter((line) => line.includes('--mutant')).map((line) => /--workers (\d)/.exec(line)?.[1])).toEqual(['1']);
    expect(sequential.stderr).toContain('server/internal/calc/calc.go:10  `<` → `<=`  (conditionals-boundary)\n');
    expect(run({ GATE_MUTATIONS_GO_WORKERS: '5' }).stderr).toContain('GATE_MUTATIONS_GO_WORKERS=5: от 1 до 4');

    const r = run({ GP_TEST_DRY: dryWith(mutants), GP_TEST_VERDICTS: verdicts, GATE_MUTATIONS_GO_WORKERS: '4' });
    expect(r.status, r.stderr).toBe(0);
    const runs = r.calls.split('\n').filter((line) => line.includes('--mutant'));
    expect(runs).toHaveLength(2);
    expect(runs[0]).toContain('--workers 4');
    expect(runs[0]).toContain('--cross-package');
    expect(runs[1]).toContain('--workers 1');
    expect(runs[1]?.split('--mutant ')[1]?.split(' ')[0]?.split(',')).toHaveLength(6);
    expect(r.stderr).toContain('server/internal/calc/calc.go:10  `<` → `<=`  (conditionals-boundary) — при параллельном прогоне — ложное «убит», одним воркером — выжил');
    // Сухой прогон — по модулю целиком, с разницей от базы.
    expect(r.calls).toMatch(/gremlins unleash --dry-run --diff [0-9a-f]{40} --coverpkg \.\/internal\/\.\.\. --exclude-files /);
  });

  it('не больше одного мутанта на строку и 20 на пуш', () => {
    const body = Array.from({ length: 30 }, (_, i) => `\tif a < b+${i} {\n\t\treturn a\n\t}\n`).join('');
    const mutants = Array.from({ length: 30 }, (_, i) => ['CONDITIONALS_BOUNDARY', 'CONDITIONALS_NEGATION'].map((type) => ({ id: `internal/calc/calc.go:Min:${type}#${i + 1}`, line: 4 + 3 * i, column: 7, type }))).flat();
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile(body) });
    const r = run({ GP_TEST_DRY: dryWith(mutants), GP_TEST_VERDICTS: JSON.stringify({ 1: { '*': 'LIVED' } }) });
    const ids = r.calls.split('\n').find((line) => line.includes('--mutant'))?.split('--mutant ')[1]?.split(' ')[0]?.split(',') ?? [];
    expect(ids).toHaveLength(20);
    const lines = ids.map((id) => mutants.find((m) => m.id === id)?.line);
    expect(new Set(lines).size).toBe(20);
    expect(r.stderr).toContain('gate: мутации — выжили 20 из 20 проверенных строк');
  });

  it('мутант строки не собрался (NOT VIABLE) — строку проверяет следующий мутант той же строки', () => {
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile('\tif a < b {\n\t\treturn a\n\t}\n') });
    const negation = { ...boundary, id: 'internal/calc/calc.go:Min:CONDITIONALS_NEGATION#1', type: 'CONDITIONALS_NEGATION' };
    const key = (m: typeof boundary) => `server/internal/calc/calc.go:${m.line}:${m.column}:${m.type}`;
    const [first, second] = [boundary, negation].sort((a, b) => (hash(key(a)) < hash(key(b)) ? -1 : 1));
    const r = run({ GP_TEST_DRY: dryWith([boundary, negation]), GP_TEST_VERDICTS: JSON.stringify({ 1: { [first?.id ?? '']: 'NOT VIABLE', [second?.id ?? '']: 'LIVED' } }) });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.split('\n').filter((line) => line.includes('--mutant')).map((line) => line.split('--mutant ')[1]?.split(' ')[0])).toEqual([first?.id, second?.id]);
    expect(r.stderr).toContain(`(${second?.type.toLowerCase().replace(/_/g, '-')})`);
  });

  it('TS: выживший в изменённой строке и новый тест-дубль — предупреждения; Stryker — по изменённым строкам и коду из импортов теста', () => {
    const { run } = fixture(
      { 'apps/web/src/calc/min.ts': 'export const min = (a: number, b: number) => b;\n', 'apps/web/src/calc/min.test.ts': "import { min } from './min';\n" },
      {
        'apps/web/src/calc/min.ts': 'export const min = (a: number, b: number) => b;\nexport const lt = (a: number, b: number) => a < b;\n',
        'apps/web/src/calc/min.test.ts': "import { min } from './min';\nit('дубль', () => expect(min(1, 2)).toBe(2));\n",
      },
    );
    const source = 'export const min = (a: number, b: number) => b;\nexport const lt = (a: number, b: number) => a < b;\n';
    const report: StrykerReport = {
      files: { 'apps/web/src/calc/min.ts': { source, mutants: [
        { id: '1', mutatorName: 'EqualityOperator', replacement: 'a <= b', status: 'Survived', location: { start: { line: 2, column: 45 }, end: { line: 2, column: 50 } } },
        { id: '2', mutatorName: 'ArrowFunction', replacement: '() => undefined', status: 'Killed', killedBy: ['0', '1'], location: { start: { line: 1, column: 20 }, end: { line: 1, column: 48 } } },
      ] } },
      testFiles: { 'apps/web/src/calc/min.test.ts': { tests: [{ id: '0', name: 'старый', location: { start: { line: 1, column: 1 } } }, { id: '1', name: 'дубль', location: { start: { line: 2, column: 1 } } }] } },
    };
    const r = run({ GP_TEST_STRYKER: JSON.stringify(report) });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toContain('pnpm install --frozen-lockfile --silent');
    // Без --incremental: вердикты прошлых пушей устаревают от правок помощников тестов, конфигов и зависимостей.
    expect(r.calls).toMatch(/pnpm exec stryker run stryker\.config\.mjs --mutate apps\/web\/src\/calc\/min\.ts --reporters json\n/);
    expect(r.stderr).toContain('apps/web/src/calc/min.ts:2  `a < b` → `a <= b`  (EqualityOperator)');
    expect(r.stderr).toContain('// Stryker disable next-line EqualityOperator: equivalent|time|logging — почему');
    expect(r.stderr).toContain('похоже на дубль (предупреждение, пуш не останавливает) — 1:');
    expect(r.stderr).toContain('apps/web/src/calc/min.test.ts:2  дубль — убитых им мутантов — 1, и каждого убивает ещё другой тест');
  });
  it('дата перехода — по Москве: на Маке уже 25-е, в Москве ещё 24-е — предупреждение', () => {
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile('\tif a < b {\n\t\treturn a\n\t}\n') });
    const lived = { GP_TEST_DRY: dryWith([boundary]), GP_TEST_VERDICTS: JSON.stringify({ 1: { '*': 'LIVED' } }) };
    const r = run({ ...lived, GP_TEST_TODAY: '2026-12-24', GP_TEST_TODAY_LOCAL: '2026-12-25' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('режим: предупреждение');
    expect(run({ ...lived, GP_TEST_TODAY: '2026-12-25', GP_TEST_TODAY_LOCAL: '2026-12-24' }).status).toBe(1);
  });

  it('мутанты без вердикта (ERRORED, нет в отчёте) считаются отдельно; большинство без вердикта — красный в режиме блока', () => {
    const body = Array.from({ length: 3 }, (_, i) => `\tif a < b+${i} {\n\t\treturn a\n\t}\n`).join('');
    const mutants = Array.from({ length: 3 }, (_, i) => ({ id: `internal/calc/calc.go:Min:CONDITIONALS_BOUNDARY#${i + 1}`, line: 4 + 3 * i, column: 7, type: 'CONDITIONALS_BOUNDARY' }));
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile(body) });
    // Первый — ERRORED, второго в отчёте нет вовсе, третий убит.
    const verdicts = JSON.stringify({ 1: { [mutants[0]?.id ?? '']: 'ERRORED', [mutants[1]?.id ?? '']: 'MISSING', [mutants[2]?.id ?? '']: 'KILLED' } });
    const block = run({ GP_TEST_DRY: dryWith(mutants), GP_TEST_VERDICTS: verdicts, GATE_MUTATIONS: 'block' });
    expect(block.status, block.stderr).toBe(1);
    expect(block.stderr).toContain('без вердикта — 2 из 3');
    expect(block.stderr).not.toContain('выживших нет');
    const warn = run({ GP_TEST_DRY: dryWith(mutants), GP_TEST_VERDICTS: verdicts, GATE_MUTATIONS: 'warn' });
    expect(warn.status, warn.stderr).toBe(0);
    expect(warn.stderr).toContain('без вердикта — 2 из 3');
  });

  // «Убит» при нескольких воркерах бывает ложным, поэтому вердикт — только перепроверки одним воркером: она не дала
  // отчёта или потеряла мутанта — без вердикта, а не прежнее «убит».
  it('перепроверка одним воркером не подтвердила «убит» — мутант без вердикта; не дала отчёта — ещё и ошибка части', () => {
    const body = Array.from({ length: 2 }, (_, i) => `\tif a < b+${i} {\n\t\treturn a\n\t}\n`).join('');
    const mutants = Array.from({ length: 2 }, (_, i) => ({ id: `internal/calc/calc.go:Min:CONDITIONALS_BOUNDARY#${i + 1}`, line: 4 + 3 * i, column: 7, type: 'CONDITIONALS_BOUNDARY' }));
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile(body) });
    const lost = run({ GP_TEST_DRY: dryWith(mutants), GP_TEST_VERDICTS: JSON.stringify({ 2: { '*': 'KILLED' }, 1: { '*': 'MISSING' } }), GATE_MUTATIONS_GO_WORKERS: '2', GATE_MUTATIONS: 'block' });
    expect(lost.status, lost.stderr).toBe(1);
    expect(lost.stderr).toContain('без вердикта — 2 из 2');
    const none = run({ GP_TEST_DRY: dryWith(mutants), GP_TEST_VERDICTS: JSON.stringify({ 2: { '*': 'KILLED' }, 1: 'none' }), GATE_MUTATIONS_GO_WORKERS: '2', GATE_MUTATIONS: 'block' });
    expect(none.status, none.stderr).toBe(1);
    expect(none.stderr).toContain('Go: перепроверка одним воркером не дала отчёта');
  });

  it('зависший мутант, чья перепроверка не дала отчёта, — без вердикта и ошибка, а не «убит»', () => {
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile('\tif a < b {\n\t\treturn a\n\t}\n') });
    const r = run({ GP_TEST_DRY: dryWith([boundary]), GP_TEST_VERDICTS: JSON.stringify({ 1: { '*': 'TIMED OUT' }, '1:4m': 'none' }), GATE_MUTATIONS: 'block' });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain('Go: перепроверка зависших мутантов не дала отчёта');
    expect(r.stderr).toContain('без вердикта — 1 из 1');
  });

  it('TIMED OUT перепроверяется в одиночку с двойным сроком: под нагрузкой «завис» бывает просто медленным прогоном', () => {
    const { run } = fixture({ 'server/internal/calc/calc.go': goFile('') }, { 'server/internal/calc/calc.go': goFile('\tif a < b {\n\t\treturn a\n\t}\n') });
    const r = run({ GP_TEST_DRY: dryWith([boundary]), GP_TEST_VERDICTS: JSON.stringify({ 1: { '*': 'TIMED OUT' }, '1:4m': { '*': 'LIVED' } }) });
    const runs = r.calls.split('\n').filter((line) => line.includes('--mutant'));
    expect(runs).toHaveLength(2);
    expect(runs[1]).toContain('--timeout-min 4m');
    expect(r.stderr).toContain('server/internal/calc/calc.go:4  `<` → `<=`  (conditionals-boundary)');
  });

  // Предел 20 строк — по строкам, где у Stryker есть мутант: комментарии, пустые строки и типы мутантов не дают. Имя
  // файла подобрано так, что прежний отбор по всем изменённым строкам строку 40 с оператором не брал.
  it('TS: предел 20 строк — по строкам с мутантами, комментарии и типы места у оператора не отнимают', () => {
    const lines = Array.from({ length: 50 }, (_, i) => (i % 2 === 0 ? `// заметка ${i + 1}` : `export type T${i + 1} = { a: number };`));
    lines[39] = 'export const big = (a: number) => a > 1;';
    const { run } = fixture({ 'apps/web/src/calc/remarks.ts': 'export {};\n' }, { 'apps/web/src/calc/remarks.ts': `${lines.join('\n')}\n` });
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(/--mutate (\S+)/.exec(r.calls)?.[1]).toBe('apps/web/src/calc/remarks.ts:40-40');
  });

  it('TS: файл, который Stryker не разобрал, — в выбор идут все изменённые строки, с заметкой', () => {
    const { run } = fixture({ 'apps/web/src/calc/broken.ts': 'export {};\n' }, { 'apps/web/src/calc/broken.ts': 'export const x = (a: number => a > 1;\n' });
    const r = run();
    expect(r.stderr).toContain('TS: apps/web/src/calc/broken.ts — мутанты не перечислились');
    expect(/--mutate (\S+)/.exec(r.calls)?.[1]).toBe('apps/web/src/calc/broken.ts:1-1');
  });

  // Stryker читает директиву и в многострочном «/* … */»: «Stryker disable all» глушит все мутанты файла ниже, а
  // построчный поиск такой комментарий не видел. Комментарии — тем же парсером, что у Stryker.
  it('TS: многострочная директива Stryker в изменённом коде — красный и в режиме предупреждения', () => {
    const { run } = fixture(
      { 'apps/web/src/calc/off.ts': 'export const lt = (a: number, b: number) => a < b;\n' },
      { 'apps/web/src/calc/off.ts': '/*\nStryker disable all\n*/\nexport const lt = (a: number, b: number) => a < b;\n' },
    );
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('apps/web/src/calc/off.ts:1');
    expect(r.stderr).toContain('только «// Stryker disable next-line <оператор>: <причина>»');
    // Однострочная пометка с оператором и причиной — в списке новых пометок, не красная.
    const fine = fixture(
      { 'apps/web/src/calc/off.ts': 'export const lt = (a: number, b: number) => a < b;\n' },
      { 'apps/web/src/calc/off.ts': '// Stryker disable next-line EqualityOperator: equivalent — граница не важна\nexport const lt = (a: number, b: number) => a < b;\n' },
    ).run();
    expect(fine.status, fine.stderr).toBe(0);
  });

  it('TS: в прогон Stryker идут не больше 20 изменённых строк и не больше 3 файлов из импортов изменённых тестов', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `export const f${i} = (a: number) => a > ${i};`).join('\n\n');
    const modules = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`apps/web/src/calc/m${i}.ts`, `export const m${i} = 1;\n`]));
    const imports = Array.from({ length: 5 }, (_, i) => `import { m${i} } from './m${i}';`).join('\n');
    const { run } = fixture(
      { 'apps/web/src/calc/big.ts': '', ...modules, 'apps/web/src/calc/m.test.ts': `${imports}\n` },
      { 'apps/web/src/calc/big.ts': `${lines}\n`, 'apps/web/src/calc/m.test.ts': `${imports}\nit('x', () => {});\n` },
    );
    const r = run();
    const mutate = /--mutate (\S+)/.exec(r.calls)?.[1]?.split(',') ?? [];
    const ranges = mutate.filter((m) => m.startsWith('apps/web/src/calc/big.ts:'));
    const covered = ranges.flatMap((m) => {
      const [a, b] = (m.split(':')[1] ?? '').split('-').map(Number);
      return Array.from({ length: (b ?? 0) - (a ?? 0) + 1 }, (_, k) => (a ?? 0) + k);
    }).filter((line) => line % 2 === 1);
    expect(covered.length).toBeGreaterThan(0);
    expect(covered.length).toBeLessThanOrEqual(20);
    expect(mutate.filter((m) => /\/m\d\.ts$/.test(m)).length).toBe(3);
    expect(r.stderr).toContain('не больше 3 файлов');
  });
});
