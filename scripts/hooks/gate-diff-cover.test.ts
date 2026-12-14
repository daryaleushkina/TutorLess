// gate-diff-cover во временном репозитории: база (pre-push, Actions, нет базы), обязательные отчёты частей, порог
// покрытия изменённых строк и новые копии в тестах. diff-cover, pipx и go — заглушки; jscpd — настоящий из node_modules
// репозитория: копии ищет он сам, проверяется и его настройка.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

const HOOKS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HOOKS, '../..');
const PROCESS_TIMEOUT_MS = 30000;
const temporaryDirs: string[] = [];

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Заглушки — одни на файл: macOS проверяет каждый новый исполняемый файл при первом запуске (≈ 0,4 с). Системные команды
// — ссылками, заглушки — жёсткими ссылками на один файл: второй проверки нет. PATH теста — только эти папки, поэтому
// настоящие uvx и pipx машины в прогон не попадают.
let shared: { withUv: string; withPipx: string; bare: string; realGo: string } | undefined;

afterAll(() => {
  if (shared) fs.rmSync(path.dirname(shared.bare), { recursive: true, force: true });
});

function which(command: string) {
  const found = spawnSync('/bin/sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim();
  if (!found) throw new Error(`нет команды ${command}`);
  return found;
}

function stubs() {
  if (shared) return shared;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-diff-cover-stubs-')));
  const executable = (file: string, body: string) => fs.writeFileSync(path.join(dir, file), `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
  // diff-cover: записывает вызов и кладёт отчёты, которые задал тест.
  executable('diff-cover', `
echo "\${0##*/} $*" >>"$GP_TEST_DIR/calls"
prev=""
for arg do
  if [ "$prev" = --format ]; then formats="$arg"; fi
  prev="$arg"
done
json="\${formats#json:}"
printf '%s' "$GP_TEST_DIFF_COVER" >"\${json%%,*}"
echo "## Diff Coverage" >"\${formats##*markdown:}"`);
  executable('go', `
echo "go $*" >>"$GP_TEST_DIR/calls"
[ "$*" = "tool -modfile=tools/go.mod gocover-cobertura -ignore-non-code-lines -strict" ]
echo "<coverage from=\\"$(wc -l)\\"/>"`);
  const bins = { withUv: path.join(dir, 'uv'), withPipx: path.join(dir, 'pipx'), bare: path.join(dir, 'bare'), realGo: path.join(dir, 'real-go') };
  const system = ['cat', 'dirname', 'git', 'mkdir', 'mktemp', 'rm', 'sh', 'tar', 'wc'].map((c) => [c, which(c)] as const);
  for (const bin of Object.values(bins)) {
    fs.mkdirSync(bin);
    for (const [name, real] of system) fs.symlinkSync(real, path.join(bin, name));
    fs.symlinkSync(process.execPath, path.join(bin, 'node'));
    if (bin === bins.realGo) fs.symlinkSync(which('go'), path.join(bin, 'go'));
    else fs.linkSync(path.join(dir, 'go'), path.join(bin, 'go'));
  }
  fs.linkSync(path.join(dir, 'diff-cover'), path.join(bins.withUv, 'uvx'));
  fs.linkSync(path.join(dir, 'diff-cover'), path.join(bins.realGo, 'uvx'));
  fs.linkSync(path.join(dir, 'diff-cover'), path.join(bins.withPipx, 'pipx'));
  shared = bins;
  return shared;
}

// Кусок теста больше 100 токенов: его копия — «копия в тестах».
const block = (name: string) => `
it('${name}', () => {
  const plan = { words: ['alpha', 'beta', 'gamma', 'delta'], minutes: 25, attempts: 3, strict: true };
  const answers = plan.words.map((word, index) => ({ word, index, upper: word.toUpperCase(), size: word.length }));
  expect(answers.filter((a) => a.size > 4).map((a) => a.upper)).toEqual(['ALPHA', 'GAMMA', 'DELTA']);
  expect(plan.minutes * plan.attempts).toBe(75);
});
`;

type Run = { base?: string; reports?: Record<string, string>; parts?: string[]; bin?: keyof NonNullable<typeof shared>; diffCover?: object; env?: Record<string, string> };

function fixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-diff-cover-')));
  temporaryDirs.push(dir);
  const repo = path.join(dir, 'repo');
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const git = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' }).stdout.trim();
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  // jscpd — из node_modules корня, как в гейте; ссылку jscpd в обход не читает.
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'));
  write('.gitignore', 'node_modules\n');
  write('package.json', '{}\n');
  write('apps/web/src/a.test.ts', block('a'));
  write('apps/web/src/b.test.ts', block('a'));
  const commit = (message: string) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const base = commit('base');

  const run = ({ base: from, reports, parts = [], bin = 'withUv', diffCover = { src_stats: {} }, env = {} }: Run = {}) => {
    let reportDir = '';
    if (reports) {
      // Папка отчётов — своя на каждый прогон, как у гейта: прошлый прогон не подкладывает свои.
      reportDir = fs.mkdtempSync(path.join(dir, 'reports-'));
      for (const [name, text] of Object.entries(reports)) fs.writeFileSync(path.join(reportDir, name), text);
    }
    fs.writeFileSync(path.join(dir, 'calls'), '');
    const r = spawnSync('/bin/sh', [path.join(HOOKS, 'gate-diff-cover'), ...parts], {
      cwd: repo,
      encoding: 'utf8',
      timeout: PROCESS_TIMEOUT_MS,
      env: {
        HOME: dir,
        TMPDIR: dir,
        PATH: stubs()[bin],
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GP_TEST_DIR: dir,
        GP_TEST_DIFF_COVER: JSON.stringify(diffCover),
        ...(from === undefined ? {} : { GATE_BASE: from }),
        ...(reportDir ? { GATE_REPORTS: reportDir } : {}),
        ...env,
      },
    });
    return { ...r, calls: fs.readFileSync(path.join(dir, 'calls'), 'utf8') };
  };
  return { dir, repo, base, write, commit, git, run };
}

/** Отчёт diff-cover: покрыто covered строк файла, не покрыты uncovered. */
const coverage = (covered: number, uncovered: number[]) => ({
  src_stats: { 'apps/web/src/screen.ts': { covered_lines: Array.from({ length: covered }, (_, i) => 50 + i), violation_lines: uncovered } },
});

describe('gate-diff-cover', { timeout: PROCESS_TIMEOUT_MS + 5000 }, () => {
  it('без базы (запуск руками) — пропуск с сообщением, ничего не запускается', () => {
    const r = fixture().run({ reports: { 'web.xml': '<coverage/>' }, parts: ['web'] });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('gate: изменения — пропуск: нет базы');
    expect(r.calls).toBe('');
  });

  it('покрыто 8 из 10 изменённых строк — красный со списком непокрытых строк', () => {
    const { run, base } = fixture();
    const r = run({ base, reports: { 'web.xml': '<coverage/>' }, parts: ['web'], diffCover: coverage(8, [12, 13]) });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain('покрыто 80.00% изменённых строк (8 из 10), порог 90%');
    expect(r.stderr).toContain('  apps/web/src/screen.ts: 12-13');
    expect(r.stderr).toContain('gate: изменения — красный: покрытие');
    expect(r.calls).toContain(`--compare-branch=${base} --diff-range-notation=.. --ignore-staged --ignore-unstaged`);
  });

  it('9 из 10 — зелёный; 4 строки без единого теста — тоже: правка меньше 5 строк', () => {
    const { run, base } = fixture();
    const reports = { 'web.xml': '<coverage/>' };
    const enough = run({ base, reports, parts: ['web'], diffCover: coverage(9, [12]) });
    expect(enough.status, enough.stderr).toBe(0);
    expect(enough.stderr).toContain('покрыто 90.00% изменённых строк (9 из 10)');
    const small = run({ base, reports, parts: ['web'], diffCover: coverage(0, [1, 2, 3, 4]) });
    expect(small.status, small.stderr).toBe(0);
    expect(small.stderr).toContain('правка меньше 5 строк — порог не применяется');
  });

  it('часть прошла, а отчёта нет — красный до diff-cover: её строки выпали бы молча', () => {
    const { run, base } = fixture();
    const r = run({ base, reports: { 'web.xml': '<coverage/>' }, parts: ['android', 'web'] });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain('части прошли, а отчётов покрытия нет: android.xml');
    expect(r.calls).toBe('');
  });

  it('бэкенд (go): профиль go test — в Cobertura, корни Kotlin — для отчёта Kover; пропущенные части не нужны', () => {
    const { run, base, write, commit } = fixture();
    write('server/go.mod', 'module x\n');
    write('apps/android/app/src/main/kotlin/A.kt', 'class A\n');
    commit('backend and android');
    const r = run({ base, reports: { 'go.coverprofile': 'mode: atomic\nx/a.go:1.1,2.2 1 1\n', 'web.xml': '<coverage/>' }, parts: ['go', 'web'] });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toMatch(/^go tool -modfile=tools\/go.mod gocover-cobertura -ignore-non-code-lines -strict$/m);
    expect(r.calls).toMatch(/^uvx --quiet diff-cover==12\.0\.0 \S+\/go\.xml \S+\/web\.xml --src-roots apps\/android\/app\/src\/main\/kotlin --compare-branch=/m);
    const missingBackend = run({ base, reports: { 'web.xml': '<coverage/>' }, parts: ['go', 'web'] });
    expect(missingBackend.status).toBe(1);
    expect(missingBackend.stderr).toContain('отчётов покрытия нет: go.coverprofile');
  });

  // На Маке рядом с прогоном Actions (GATE_CI_RUN) бэкенд и веб не идут: остаются Apple и Android. Отчёт Go тогда не
  // нужен, хотя server/go.mod есть, а копии в тестах Go, веба и e2e ищет задание gate в Actions.
  it('бэкенд и веб не шли (на Маке рядом с прогоном Actions) — только покрытие Apple, без отчёта Go и без копий', () => {
    const { run, base, write, commit } = fixture();
    write('server/go.mod', 'module x\n');
    write('e2e/site/new.spec.ts', block('новая копия, которую ищет Actions'));
    commit('backend and a copy');
    const r = run({ base, reports: { 'apple.xml': '<coverage/>' }, parts: ['apple'] });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toMatch(/^uvx --quiet diff-cover==12\.0\.0 \S+\/apple\.xml --compare-branch=/m);
    expect(r.calls).not.toContain('gocover-cobertura');
    expect(r.stderr).toContain('gate: изменения — копии в тестах: бэкенд и веб в этом гейте не шли, пропуск');
    expect(r.stderr).not.toContain('новые копии в тестах (');
  });

  it('частей с отчётами нет (на Маке Apple и Android пропущены) — пропуск целиком, ничего не запускается', () => {
    const { run, base, write, commit } = fixture();
    write('server/go.mod', 'module x\n');
    commit('backend');
    const r = run({ base, reports: {} });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('gate: изменения — частей с отчётами покрытия в этом гейте нет');
    expect(r.calls).toBe('');
  });

  it('без uvx — diff-cover через pipx; нет ни того, ни другого — красный с подсказкой', () => {
    const { run, base } = fixture();
    const reports = { 'web.xml': '<coverage/>' };
    const pipx = run({ base, reports, parts: ['web'], bin: 'withPipx' });
    expect(pipx.status, pipx.stderr).toBe(0);
    expect(pipx.calls).toMatch(/^pipx run --spec diff-cover==12\.0\.0 diff-cover /m);
    const none = run({ base, reports, parts: ['web'], bin: 'bare' });
    expect(none.status).not.toBe(0);
    expect(none.stderr).toContain('нет ни uvx, ни pipx для diff-cover: brew install uv');
  });

  it('в Actions база гейта — сам коммит, поэтому сравнение идёт с before из события push; итог — в Job Summary', () => {
    const { run, base, dir, write, commit } = fixture();
    write('apps/web/src/screen.ts', 'export const x = 1;\n');
    const head = commit('change');
    const event = path.join(dir, 'event.json');
    fs.writeFileSync(event, JSON.stringify({ before: base, after: head }));
    const summary = path.join(dir, 'summary.md');
    const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event, GITHUB_STEP_SUMMARY: summary };
    const r = run({ base: head, reports: { 'web.xml': '<coverage/>' }, parts: ['web'], env, diffCover: coverage(5, []) });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toContain(`--compare-branch=${base} `);
    expect(fs.readFileSync(summary, 'utf8')).toContain('## Diff Coverage');
  });

  // Так pre-push проверяет коммит до пуша в main: ветка ci/<коммит> и Deploy на ней запуском руками
  // (scripts/hooks/ci-verified). В событии нет before; checkout — в глубину одного коммита.
  it('в Actions запуск руками — сравнение с общим предком с main на GitHub, а не с его вершиной; нет предка — красный', () => {
    const { run, base, dir, git, write, commit } = fixture();
    write('apps/web/src/screen.ts', 'export const x = 1;\n');
    const head = commit('change');
    // main на GitHub ушёл вперёд после ответвления: его правки — не правки этого коммита.
    git('checkout', '-q', '-b', 'moved', base);
    write('apps/web/src/other.ts', 'export const y = 2;\n');
    const ahead = commit('main moved on');
    git('checkout', '-q', head);
    const origin = path.join(dir, 'origin.git');
    spawnSync('git', ['init', '-q', '--bare', origin]);
    git('remote', 'add', 'origin', origin);
    git('push', '-q', 'origin', `${ahead}:refs/heads/main`, `${head}:refs/heads/ci/x`);
    const event = path.join(dir, 'event.json');
    fs.writeFileSync(event, JSON.stringify({ ref: 'refs/heads/ci/x', inputs: {} }));
    const summary = path.join(dir, 'summary.md');
    const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_EVENT_PATH: event, GITHUB_STEP_SUMMARY: summary };
    const r = run({ base: head, reports: { 'web.xml': '<coverage/>' }, parts: ['web'], env, diffCover: coverage(5, []) });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toContain(`--compare-branch=${base} `);
    // Общего предка нет (или не докачался): этот прогон — единственная проверка покрытия бэкенда и веба, Мак рядом с ним
    // её не делает. Красный, лечится повтором — а не зелёный с предупреждением, который пустил бы правку в main.
    git('push', '-q', 'origin', ':refs/heads/main');
    git('update-ref', '-d', 'refs/remotes/origin/main');
    const lost = run({ base: head, reports: { 'web.xml': '<coverage/>' }, parts: ['web'], env });
    expect(lost.status, lost.stderr).toBe(1);
    expect(lost.stdout).toMatch(/^::error title=Изменения против базы::нет общего предка с main на GitHub — повторить прогон/m);
    expect(lost.calls).toBe('');
  });

  it('на Маке коммита базы нет и он не докачивается — красный: pre-push только что сравнивал с этой вершиной', () => {
    const r = fixture().run({ base: 'f'.repeat(40), parts: ['web'] });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('gate: изменения — прежней вершины ffffffffffff нет на GitHub: git fetch origin и повторить');
  });

  // На Маке .git общий для всех рабочих деревьев: fetch --depth сделал бы полный клон неглубоким, история origin/main
  // оборвалась бы, а с ней merge-base и rebase во всех деревьях.
  it('на Маке недостающая база докачивается без --depth: репозиторий остаётся полным', () => {
    const { run, dir, git } = fixture();
    const origin = path.join(dir, 'origin.git');
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    git('remote', 'add', 'origin', origin);
    git('push', '-q', 'origin', 'main');
    // Вершина main на GitHub, которой на Маке ещё нет (её запушили не отсюда).
    const other = path.join(dir, 'other');
    spawnSync('git', ['clone', '-q', origin, other]);
    fs.writeFileSync(path.join(other, 'README.md'), 'с другого устройства\n');
    const otherGit = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: other, encoding: 'utf8' }).stdout.trim();
    otherGit('add', '-A');
    otherGit('commit', '-q', '-m', 'elsewhere');
    otherGit('push', '-q', 'origin', 'HEAD:refs/heads/main');
    const remoteTip = otherGit('rev-parse', 'HEAD');
    const r = run({ base: remoteTip, reports: { 'web.xml': '<coverage/>' }, parts: ['web'], diffCover: coverage(5, []) });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toContain(`--compare-branch=${remoteTip} `);
    expect(git('rev-parse', '--is-shallow-repository')).toBe('false');
  });

  it('в Actions прежней вершины нет на GitHub (принудительный пуш) — пропуск с предупреждением, как у мутаций', () => {
    const { run, dir, git } = fixture();
    const head = git('rev-parse', 'HEAD');
    const event = path.join(dir, 'event.json');
    fs.writeFileSync(event, JSON.stringify({ before: 'f'.repeat(40), after: head, forced: true }));
    const summary = path.join(dir, 'summary.md');
    const r = run({ base: head, parts: ['web'], env: { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event, GITHUB_STEP_SUMMARY: summary } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^::warning title=Изменения против базы::прежней вершины ffffffffffff нет на GitHub \(принудительный пуш\)/m);
    expect(r.stderr).toContain('gate: изменения — пропуск: прежней вершины');
    expect(fs.readFileSync(summary, 'utf8')).toContain('не проверены');
    expect(r.calls).toBe('');
  });

  // Обычный push: before на GitHub есть, а не докачался — сбой; пропуск с предупреждением — только у принудительного.
  it('в Actions у обычного push база не докачалась — красный, повторить прогон', () => {
    const { run, dir, git } = fixture();
    const head = git('rev-parse', 'HEAD');
    const event = path.join(dir, 'event.json');
    fs.writeFileSync(event, JSON.stringify({ before: 'f'.repeat(40), after: head, forced: false }));
    const r = run({ base: head, parts: ['web'], env: { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event } });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^::error title=Изменения против базы::прежней вершины ffffffffffff нет на GitHub — повторить прогон/m);
  });

  it('каркас без веба (нет package.json) — копии не ищутся: jscpd ставит часть веба', () => {
    const { run, base, git, write, commit } = fixture();
    git('rm', '-q', 'package.json');
    write('apps/web/src/c.test.ts', block('a'));
    commit('no web part');
    const r = run({ base, parts: ['go'] });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('копии в тестах: нет package.json');
  });

  // Настоящий gocover-cobertura из server/tools/go.mod: какие строки Go он считает строками кода и что делает с
  // профилем пакета, которого нет. Кэш модулей и сборки — настоящие, иначе go скачивал бы всё заново.
  describe('Go: профиль → Cobertura (настоящий gocover-cobertura)', () => {
    const goEnv = () => {
      const out = spawnSync('go', ['env', 'GOPATH', 'GOMODCACHE', 'GOCACHE'], { encoding: 'utf8' }).stdout.trim().split('\n');
      return { GOPATH: out[0] ?? '', GOMODCACHE: out[1] ?? '', GOCACHE: out[2] ?? '', GOFLAGS: '', GOWORK: 'off' };
    };
    const SOURCE = ['package p', '', '// Sign — знак числа.', 'func Sign(x int) int {', '\t// комментарий — не код', '\tif x > 0 {', '\t\treturn 1', '\t}', '\treturn 0', '}', ''].join('\n');
    const goFixture = () => {
      const f = fixture();
      // Та же версия Go, что у сервера: по ней go выбирает сборку и для tools/go.mod.
      const goLine = /^go .+$/m.exec(fs.readFileSync(path.join(ROOT, 'server/go.mod'), 'utf8'))?.[0] ?? 'go 1.27';
      f.write('server/go.mod', `module example.com/server\n\n${goLine}\n`);
      f.write('server/p/p.go', SOURCE);
      for (const file of ['go.mod', 'go.sum']) f.write(`server/tools/${file}`, fs.readFileSync(path.join(ROOT, 'server/tools', file), 'utf8'));
      f.commit('go module');
      return f;
    };
    const profile = (...blocks: string[]) => `mode: atomic\n${blocks.map((b) => `example.com/server/${b}\n`).join('')}`;

    it('комментарий и закрывающая скобка внутри функции — не строки кода', () => {
      const { run, base } = goFixture();
      const reports = { 'go.coverprofile': profile('p/p.go:4.22,6.12 1 1', 'p/p.go:6.12,8.3 1 0', 'p/p.go:9.2,9.10 1 1') };
      const r = run({ base, reports, parts: ['go'], bin: 'realGo', env: goEnv() });
      expect(r.status, r.stderr).toBe(0);
      const go = /(\S+\/go\.xml)/.exec(r.calls)?.[1];
      expect(go, r.calls).toBeDefined();
      const lines = [...fs.readFileSync(go!, 'utf8').matchAll(/<line number="(\d+)" hits="(\d+)"/g)].map((m) => Number(m[1]));
      expect([...new Set(lines)].sort((a, b) => a - b)).toEqual([4, 6, 7, 9]);
    });

    it('профиль пакета, которого нет в модуле, — красный, а не тихий пропуск', () => {
      const { run, base } = goFixture();
      const r = run({ base, reports: { 'go.coverprofile': profile('p/p.go:9.2,9.10 1 1', 'gone/gone.go:3.1,4.2 1 1') }, parts: ['go'], bin: 'realGo', env: goEnv() });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/skipped/);
      expect(r.calls).not.toContain('uvx');
    });
  });

  describe('копии в тестах (настоящий jscpd)', () => {
    it('новая копия от 100 токенов в тесте — красный с местами копии', () => {
      const { run, base, write, commit } = fixture();
      write('server/internal/x/x_test.go', 'package x\n');
      write('e2e/site/new.spec.ts', block('новый'));
      commit('copy');
      const r = run({ base, parts: ['web'] });
      expect(r.status, r.stderr).toBe(1);
      expect(r.stderr).toContain('gate: изменения — новые копии в тестах (1)');
      expect(r.stderr).toMatch(/^ {2}apps\/web\/src\/a\.test\.ts:\d+-\d+ ↔ e2e\/site\/new\.spec\.ts:\d+-\d+ \(\d+ токенов, \d+ строк\)$/m);
      expect(r.stderr).toContain('gate: изменения — красный: копии');
    });

    // Отпечаток jscpd — хеш содержимого: правка внутри старой пары копий меняла его, и старая пара выглядела новой.
    // Старая копия узнаётся по месту — те же файлы, строки пересекаются с её местом на базе (через разницу git).
    it('правка внутри старой пары копий (обе стороны, одна переименована) — не новая копия', () => {
      const { run, base, git, write, commit } = fixture();
      const edited = block('a').replace('minutes: 25', 'minutes: 30').replace('toBe(75)', 'toBe(90)');
      git('mv', 'apps/web/src/a.test.ts', 'apps/web/src/renamed.test.ts');
      write('apps/web/src/renamed.test.ts', `// сверху добавлена строка\n${edited}`);
      write('apps/web/src/b.test.ts', edited);
      commit('edit inside the old copy');
      const r = run({ base, parts: ['web'] });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).not.toMatch(/новые копии в тестах \(\d/);
    });

    it('копия, которая была на базе, и копия вне тестов — не мешают', () => {
      const { run, base, write, commit } = fixture();
      write('apps/web/src/a.test.ts', `${block('a')}\n// правка рядом со старой копией\n`);
      write('apps/web/src/screen.ts', block('копия в коде, не в тесте'));
      commit('no new test copies');
      const r = run({ base, parts: ['web'] });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).not.toMatch(/новые копии в тестах \(\d/);
    });

    it('одинаковые строки import в двух тестах — не копия: это список помощников, а не логика', () => {
      const { run, base, write, commit } = fixture();
      const names = Array.from({ length: 30 }, (_, i) => `helper${i}`).join(', ');
      const imports = `import { ${names} } from '../helpers';\nimport { ${names} } from '../more';\n`;
      write('e2e/miniapp/one.spec.ts', `${imports}test('one', () => {});\n`);
      write('e2e/site/one.spec.ts', `${imports}test('two', async () => { await helper1(); });\n`);
      commit('same imports');
      const r = run({ base, parts: ['web'] });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).not.toMatch(/новые копии в тестах \(\d/);
    });

    it('на базе тестов не было — новая каждая копия', () => {
      const { run, git, write, commit } = fixture();
      git('rm', '-q', 'apps/web/src/a.test.ts', 'apps/web/src/b.test.ts');
      write('README.md', 'x\n');
      const empty = commit('no tests');
      write('apps/web/src/a.test.ts', block('a'));
      write('apps/web/src/b.test.ts', block('a'));
      commit('tests back');
      const r = run({ base: empty, parts: ['web'] });
      expect(r.status, r.stderr).toBe(1);
      expect(r.stderr).toContain('новые копии в тестах (1)');
    });
  });
});
