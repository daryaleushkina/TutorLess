// Гейт после бэкенда: Apple, Android и веб параллельно (решение Даши 10.12.2026) — во временном репозитории с
// подменёнными частями. Настоящий scripts/hooks/gate, его соседи apple-touched и android-touched — копии.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const HOOKS = path.dirname(fileURLToPath(import.meta.url));
const PROCESS_TIMEOUT_MS = 30000;
const temporaryDirs: string[] = [];

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

type Parts = Partial<Record<'apple' | 'android' | 'web', string>>;

// Части ждут друг друга: каждая отмечается и ждёт отметок остальных. Идут по очереди — первая не дождётся и
// упадёт, так что зелёный прогон доказывает, что они шли одновременно.
const barrier = (name: string, all: string[]) => `
touch "$GP_TEST_DIR/started-${name}"
i=0
until ${all.map((p) => `[ -f "$GP_TEST_DIR/started-${p}" ]`).join(' && ')}; do
  i=$((i + 1)); [ "$i" -lt 100 ] || { echo "части идут не параллельно" >&2; exit 3; }
  sleep 0.1
done`;

function fixture(parts: Parts, { node = '24' } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-gate-parallel-')));
  temporaryDirs.push(dir);
  const write = (file: string, body: string, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), body);
    fs.chmodSync(path.join(dir, file), mode);
  };
  for (const script of ['gate', 'apple-touched', 'android-touched']) {
    write(`hooks/${script}`, fs.readFileSync(path.join(HOOKS, script), 'utf8'), 0o755);
  }
  for (const [name, body] of Object.entries(parts)) write(`hooks/gate-${name}`, `#!/bin/sh\nset -eu\n${body}\n`, 0o755);
  // Изменения против базы — после всех частей: какие части прошли и какие отчёты они оставили.
  write('hooks/gate-diff-cover', 'echo "$*" >"$GP_TEST_DIR/diff-cover-parts"\nls "$GATE_REPORTS" >"$GP_TEST_DIR/diff-cover-reports"\n');
  write('bin/node', `#!/bin/sh\necho ${node}\n`, 0o755);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  if (parts.apple) write('repo/apps/apple/project.yml', '');
  if (parts.android) write('repo/apps/android/settings.gradle.kts', '');
  write('repo/package.json', '{}');
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  // Гейт, внутри которого идут эти тесты, сам задаёт GATE_BASE, GATE_E2E и GATE_E2E_WORKERS (в Actions — ещё
  // GITHUB_ACTIONS): здесь они не должны решать, какие части и как идут.
  const {
    GATE_BASE: _base,
    GATE_E2E: _e2e,
    GATE_E2E_WORKERS: _workers,
    GITHUB_ACTIONS: _actions,
    GATE_CI_RUN: _ciRun,
    GATE_APPLE_MODE: _appleMode,
    GATE_REPORTS: _reports,
    ...outer
  } = process.env;
  const env = {
    ...outer,
    PATH: `${path.join(dir, 'bin')}:${process.env.PATH ?? ''}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    // Журналы частей — во временную папку теста, а не в общий TMPDIR.
    TMPDIR: dir,
    GP_TEST_DIR: dir,
  };
  const gate = path.join(dir, 'hooks/gate');
  const run = () => spawnSync('/bin/sh', [gate], { cwd: repo, encoding: 'utf8', env, timeout: PROCESS_TIMEOUT_MS });
  return { dir, repo, env, gate, run };
}

describe('gate — части после бэкенда параллельно', { timeout: PROCESS_TIMEOUT_MS + 5000 }, () => {
  const all = ['apple', 'android', 'web'];

  it('все части зелёные — идут одновременно, строки «gate:» частей на экране, итог зелёный', () => {
    const { run } = fixture({
      apple: `${barrier('apple', all)}\necho "gate: Apple — шаг" >&2\necho "подробности Apple" >&2`,
      android: `${barrier('android', all)}\necho "gate: Android — шаг" >&2`,
      web: `${barrier('web', all)}\necho "gate: веб — шаг" >&2`,
    });
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('gate: параллельно — Apple Android веб, журналы:');
    for (const line of ['gate: Apple — шаг', 'gate: Android — шаг', 'gate: веб — шаг']) expect(r.stderr).toContain(line);
    for (const name of ['Apple', 'Android', 'веб']) expect(r.stderr).toMatch(new RegExp(`gate: ${name} — готово за \\d+ мин \\d+ с`));
    // Подробности остаются в журнале части, на экран идут только строки «gate:».
    expect(r.stderr).not.toContain('подробности Apple');
    expect(r.stderr).toContain('gate: зелёный — Apple Android веб');
  });

  it('после зелёных частей — gate-diff-cover с их списком и общей папкой отчётов; после гейта папки нет', () => {
    const report = (name: string) => `${barrier(name, all)}\necho "<coverage/>" >"$GATE_REPORTS/${name}.xml"\necho "$GATE_REPORTS" >"$GP_TEST_DIR/reports-${name}"`;
    const { run, dir } = fixture({ apple: report('apple'), android: report('android'), web: report('web') });
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'diff-cover-parts'), 'utf8').trim()).toBe('apple android web');
    expect(fs.readFileSync(path.join(dir, 'diff-cover-reports'), 'utf8').split('\n').filter(Boolean)).toEqual(['android.xml', 'apple.xml', 'web.xml']);
    const folders = new Set(['apple', 'android', 'web'].map((name) => fs.readFileSync(path.join(dir, `reports-${name}`), 'utf8').trim()));
    expect(folders.size).toBe(1);
    expect(fs.existsSync([...folders][0] ?? '')).toBe(false);
  });

  it('красная часть — до gate-diff-cover дело не доходит', () => {
    const { run, dir } = fixture({ android: `${barrier('android', ['android', 'web'])}\nexit 3`, web: barrier('web', ['android', 'web']) });
    expect(run().status).toBe(1);
    expect(fs.existsSync(path.join(dir, 'diff-cover-parts'))).toBe(false);
  });

  it('одна часть красная — остальные доходят до конца, на экране конец её журнала, итог красный', () => {
    const { run, dir } = fixture({
      apple: `${barrier('apple', all)}\nsleep 1\ntouch "$GP_TEST_DIR/apple-done"\necho "gate: Apple — дошла" >&2`,
      android: `${barrier('android', all)}\necho "gate: Android — шаг" >&2\necho "e: Fakes.kt:78 не компилируется" >&2\nfalse\necho "не дойдёт" >&2`,
      web: `${barrier('web', all)}\necho "gate: веб — шаг" >&2`,
    });
    const r = run();
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toMatch(/gate: Android — красный \(код 1\) через \d+ мин \d+ с, конец журнала .*\/android\.log:/);
    expect(r.stderr).toContain('  | e: Fakes.kt:78 не компилируется');
    expect(r.stderr).not.toContain('не дойдёт');
    expect(fs.existsSync(path.join(dir, 'apple-done'))).toBe(true);
    expect(r.stderr).toMatch(/gate: Apple — готово/);
    expect(r.stderr).toMatch(/gate: красный — Android \(журналы: /);
    expect(r.stderr).not.toContain('gate: зелёный');
  });

  it('рядом с Apple сквозные тесты веба — в три потока, без Apple — как задано в playwright.config.ts', () => {
    const web = 'echo "gate: веб — потоков ${GATE_E2E_WORKERS:-по умолчанию}" >&2';
    const withApple = fixture({ apple: barrier('apple', ['apple', 'web']), web: `${barrier('web', ['apple', 'web'])}\n${web}` }).run();
    expect(withApple.status, withApple.stderr).toBe(0);
    expect(withApple.stderr).toContain('gate: веб — потоков 3');
    const withoutApple = fixture({ android: barrier('android', ['android', 'web']), web: `${barrier('web', ['android', 'web'])}\n${web}` }).run();
    expect(withoutApple.status, withoutApple.stderr).toBe(0);
    expect(withoutApple.stderr).toContain('gate: веб — потоков по умолчанию');
    expect(withoutApple.stderr).toContain('gate: параллельно — Android веб, журналы:');
  });

  it('свой GATE_E2E_WORKERS главнее', () => {
    const { gate, repo, env } = fixture({
      apple: barrier('apple', ['apple', 'web']),
      web: `${barrier('web', ['apple', 'web'])}\necho "gate: веб — потоков $GATE_E2E_WORKERS" >&2`,
    });
    const r = spawnSync('/bin/sh', [gate], { cwd: repo, encoding: 'utf8', env: { ...env, GATE_E2E_WORKERS: '5' }, timeout: PROCESS_TIMEOUT_MS });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('gate: веб — потоков 5');
  });

  it('перед пушем (GATE_E2E=actions) e2e — в «пропущено», на Маке и с GATE_E2E=local — нет', () => {
    const parts = { android: barrier('android', ['android', 'web']), web: barrier('web', ['android', 'web']) };
    const spawnWith = (extra: Record<string, string>) => {
      const { gate, repo, env } = fixture(parts);
      return spawnSync('/bin/sh', [gate], { cwd: repo, encoding: 'utf8', env: { ...env, ...extra }, timeout: PROCESS_TIMEOUT_MS });
    };
    const actions = spawnWith({ GATE_E2E: 'actions' });
    expect(actions.status, actions.stderr).toBe(0);
    expect(actions.stderr).toMatch(/gate: зелёный — .*\(пропущено:.* e2e\)/);
    const local = spawnWith({ GATE_E2E: 'local' });
    expect(local.status, local.stderr).toBe(0);
    expect(local.stderr).not.toContain('e2e');
    // shards пропускает e2e только в GitHub Actions: на Маке переменная без GITHUB_ACTIONS ничего не меняет.
    const shardsOnMac = spawnWith({ GATE_E2E: 'shards' });
    expect(shardsOnMac.stderr).not.toContain('e2e');
  });

  it('журналы частей остаются после гейта — по ним разбирают упавший прогон', () => {
    const { run } = fixture({
      android: `${barrier('android', ['android', 'web'])}\necho "полный вывод gradle" >&2\nexit 5`,
      web: `${barrier('web', ['android', 'web'])}`,
    });
    const r = run();
    expect(r.status, r.stderr).toBe(1);
    const log = /конец журнала (.*\/android\.log):/.exec(r.stderr)?.[1];
    expect(log, r.stderr).toBeDefined();
    expect(fs.readFileSync(log ?? '', 'utf8')).toContain('полный вывод gradle');
    expect(r.stderr).toContain('(код 5)');
  });

  it('не Node 24 — отказ до всех частей', () => {
    const { run, dir } = fixture({ apple: 'touch "$GP_TEST_DIR/apple-ran"', web: 'touch "$GP_TEST_DIR/web-ran"' }, { node: '22' });
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('gate: веб — нужен Node 24 (.node-version), сейчас: 22');
    expect(fs.existsSync(path.join(dir, 'apple-ran'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'web-ran'))).toBe(false);
  });

  it('одна часть — как раньше, прямо на экран и без папки журналов', () => {
    const { run, dir } = fixture({ web: 'echo "gate: веб — шаг" >&2\necho "подробности веба" >&2' });
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('подробности веба');
    expect(r.stderr).not.toContain('параллельно');
    expect(fs.existsSync(path.join(dir, 'tutorless-gate'))).toBe(false);
  });

  it('TERM гейту — части останавливаются со всеми потомками, их уборка идёт сразу', async () => {
    // Части ждут в долгом шаге переднего плана, как xcodebuild: без остановки потомков ловушка части ждала бы его.
    const long = (name: string) => `
trap 'touch "$GP_TEST_DIR/cleanup-${name}"; exit 143' TERM
${barrier(name, ['apple', 'web'])}
sh -c 'echo $$ > "$GP_TEST_DIR/sleep-${name}.pid"; exec sleep 60'`;
    const { dir, env, gate, repo } = fixture({ apple: long('apple'), web: long('web') });
    const child = spawn('/bin/sh', [gate], { cwd: repo, env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    const pids = ['apple', 'web'].map((name) => path.join(dir, `sleep-${name}.pid`));
    await expect.poll(() => pids.every((file) => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() !== ''), { timeout: 10000 }).toBe(true);

    const killedAt = Date.now();
    child.kill('SIGTERM');
    expect(await exited, stderr).toBe(143);
    // Шаг опроса гейта — 2 с: дольше ловушка гейта не откладывается.
    expect(Date.now() - killedAt).toBeLessThan(5000);
    for (const name of ['apple', 'web']) {
      await expect.poll(() => fs.existsSync(path.join(dir, `cleanup-${name}`)), { timeout: 5000 }).toBe(true);
    }
    for (const file of pids) {
      const pid = Number(fs.readFileSync(file, 'utf8'));
      await expect
        .poll(() => {
          try {
            process.kill(pid, 0);
            return 'жив';
          } catch {
            return 'остановлен';
          }
        }, { timeout: 5000 })
        .toBe('остановлен');
    }
  });
});
