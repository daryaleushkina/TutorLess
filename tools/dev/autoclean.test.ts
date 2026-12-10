// Автоуборка брошенного (autoclean.mjs): решения — чистыми функциями, git — на настоящих временных репозиториях.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { clean, dockerPlan, IDLE_MS, isBusy, parseTime, parseWorktrees, worktreeVerdict } from './autoclean.mjs';

const HOUR = 3600_000;
// Каждый случай — десятки процессов git: под нагрузкой гейта 5 с по умолчанию мало.
const SLOW = { timeout: 60_000 };

describe('решения без git', () => {
  it('разбирает список деревьев: ветка, отвязанный HEAD, замок, пропавшая папка', () => {
    const text = [
      'worktree /w/TutorLess', 'HEAD aaa', 'branch refs/heads/main', '',
      'worktree /w/TutorLess-fix', 'HEAD bbb', 'branch refs/heads/fix/x', 'locked работает гейт', '',
      'worktree /w/TutorLess-review', 'HEAD ccc', 'detached', '',
      'worktree /w/TutorLess-gone', 'HEAD ddd', 'detached', 'prunable gitdir file points to non-existent location', '',
    ].join('\n');
    expect(parseWorktrees(text)).toEqual([
      { path: '/w/TutorLess', head: 'aaa', branch: 'main', locked: false, prunable: false, bare: false },
      { path: '/w/TutorLess-fix', head: 'bbb', branch: 'fix/x', locked: true, prunable: false, bare: false },
      { path: '/w/TutorLess-review', head: 'ccc', branch: null, locked: false, prunable: false, bare: false },
      { path: '/w/TutorLess-gone', head: 'ddd', branch: null, locked: false, prunable: true, bare: false },
    ]);
  });

  const idle = { main: false, locked: false, merged: true, dirty: false, busy: false, lastActivity: 0 };
  it.each([
    [{ main: true }, 'основная папка'],
    [{ locked: true }, 'заперто (git worktree lock)'],
    [{ merged: false }, 'есть коммиты не в origin/main'],
    [{ dirty: true }, 'есть правки или новые файлы'],
    [{ busy: true }, 'в папке работает процесс'],
    [{ lastActivity: IDLE_MS - HOUR }, 'менялось меньше суток назад'],
  ])('дерево остаётся: %o → %s', (change, reason) => {
    expect(worktreeVerdict({ ...idle, ...change }, IDLE_MS)).toBe(reason);
  });

  it('влитое, чистое, свободное и простоявшее сутки дерево — убрать', () => {
    expect(worktreeVerdict(idle, IDLE_MS)).toBeNull();
  });

  it('процесс в папке дерева или глубже держит его; соседняя папка с тем же началом имени — нет', () => {
    expect(isBusy(['/w/TutorLess-fix'], '/w/TutorLess-fix/')).toBe(true);
    expect(isBusy(['/w/TutorLess-fix/apps/apple'], '/w/TutorLess-fix')).toBe(true);
    expect(isBusy(['/w/TutorLess-fix-2', '/w'], '/w/TutorLess-fix')).toBe(false);
  });

  it('время Docker: наносекунды и смещение пояса; мусор — null', () => {
    expect(parseTime('2026-12-11T00:32:11.123456789Z')).toBe(Date.UTC(2026, 11, 11, 0, 32, 11, 123));
    expect(parseTime('2026-12-11T07:32:11+07:00')).toBe(Date.UTC(2026, 11, 11, 0, 32, 11));
    expect(parseTime('not a date')).toBeNull();
  });

  it('Docker: только объекты слотов e2e, без контейнеров и старше 10 минут; слот 0 и чужие — никогда', () => {
    const now = Date.UTC(2026, 11, 11, 12);
    const old = now - HOUR;
    const young = now - 60_000;
    const plan = dockerPlan({
      now,
      containers: [
        { id: '1', name: 'greprep-e2e-3-browsers-1', project: 'greprep-e2e-3', state: 'exited', idleSince: old, volumes: ['greprep-e2e-3_npmcache'] },
        { id: '2', name: 'greprep-e2e-4-browsers-1', project: 'greprep-e2e-4', state: 'running', idleSince: old, volumes: ['greprep-e2e-4_npmcache'] },
        { id: '3', name: 'greprep-e2e-5-browsers-1', project: 'greprep-e2e-5', state: 'created', idleSince: young, volumes: ['greprep-e2e-5_npmcache'] },
        { id: '4', name: 'greprep-browsers-1', project: 'greprep', state: 'exited', idleSince: old, volumes: ['greprep_npmcache'] },
        { id: '5', name: 'other-db-1', project: 'other', state: 'exited', idleSince: old, volumes: [] },
      ],
      volumes: [
        { name: 'greprep-e2e-3_npmcache', createdAt: old }, // контейнер уходит — том тоже
        { name: 'greprep-e2e-4_npmcache', createdAt: old }, // занят живым контейнером
        { name: 'greprep-e2e-5_npmcache', createdAt: old }, // занят только что созданным
        { name: 'greprep-e2e-7_npmcache', createdAt: old },
        { name: 'greprep-e2e-8_pgdata', createdAt: young }, // слот поднимается прямо сейчас
        { name: 'greprep_npmcache', createdAt: old },
        { name: 'greprep_pgdata', createdAt: old },
        { name: 'other_data', createdAt: old },
      ],
      networks: [
        { name: 'greprep-e2e-3_default', createdAt: old, attached: 0 },
        { name: 'greprep-e2e-4_default', createdAt: old, attached: 1 },
        { name: 'greprep-e2e-8_default', createdAt: young, attached: 0 },
        { name: 'greprep-e2e-9_default', createdAt: null, attached: 0 },
        { name: 'greprep_default', createdAt: old, attached: 0 },
      ],
    });
    expect(plan).toEqual({
      containers: ['greprep-e2e-3-browsers-1'],
      volumes: ['greprep-e2e-3_npmcache', 'greprep-e2e-7_npmcache'],
      networks: ['greprep-e2e-3_default'],
    });
  });
});

describe('уборка на настоящих репозиториях', () => {
  let tmp = '';
  let origin = '';
  let main = '';
  const sh = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (cwd: string, file: string) => {
    fs.writeFileSync(path.join(cwd, file), file);
    sh(cwd, 'add', file);
    sh(cwd, 'commit', '-q', '-m', file);
    return sh(cwd, 'rev-parse', 'HEAD');
  };
  const tree = (name: string, ...args: string[]) => {
    const dir = path.join(tmp, name);
    sh(main, 'worktree', 'add', '-q', ...args, dir);
    return dir;
  };
  const branches = (cwd: string, ...refs: string[]) => sh(cwd, 'for-each-ref', '--format=%(refname:short)', ...refs).split('\n').filter(Boolean).sort();

  beforeAll(() => {
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tutorless-autoclean-')));
    // Чужие настройки git Даши (хуки, автор, includeIf) в тест не попадают.
    const config = path.join(tmp, 'gitconfig');
    fs.writeFileSync(config, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL', config);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    origin = path.join(tmp, 'origin.git');
    sh(tmp, 'init', '-q', '--bare', origin);
    main = path.join(tmp, 'TutorLess');
    sh(tmp, 'clone', '-q', origin, main);
    commit(main, 'a');
    sh(main, 'push', '-q', 'origin', 'main');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('убирает брошенное, оставляет живое и подтягивает основную папку', SLOW, () => {
    const done = tree('TutorLess-done', '-b', 'done');
    const review = tree('TutorLess-review', '--detach');
    const dirty = tree('TutorLess-dirty', '--detach');
    fs.writeFileSync(path.join(dirty, 'a'), 'правка');
    const ahead = tree('TutorLess-ahead', '-b', 'feature');
    commit(ahead, 'b');
    const busy = tree('TutorLess-busy', '--detach');
    const locked = tree('TutorLess-locked', '--detach');
    sh(main, 'worktree', 'lock', locked);
    sh(main, 'branch', 'old-merged');
    const scratch = tree('TutorLess-scratch', '-b', 'unmerged');
    commit(scratch, 'c');
    sh(main, 'worktree', 'remove', scratch);
    sh(main, 'push', '-q', 'origin', 'main:refs/heads/old-remote', 'unmerged:refs/heads/remote-unmerged');
    // Кто-то влил в main после того, как основная папка в последний раз подтягивалась.
    const other = path.join(tmp, 'other');
    sh(tmp, 'clone', '-q', origin, other);
    const fresh = commit(other, 'e');
    sh(other, 'push', '-q', 'origin', 'main');

    const log = clean({ root: main, now: Date.now() + 2 * IDLE_MS, cwds: [busy], docker: false });

    expect(fs.existsSync(done)).toBe(false);
    expect(fs.existsSync(review)).toBe(false);
    for (const kept of [dirty, ahead, busy, locked]) expect(fs.existsSync(kept)).toBe(true);
    expect(branches(main, 'refs/heads')).toEqual(['feature', 'main', 'unmerged']);
    expect(branches(origin, 'refs/heads')).toEqual(['main', 'remote-unmerged']);
    expect(sh(main, 'rev-parse', 'HEAD')).toBe(fresh);
    expect(log).toEqual(expect.arrayContaining([
      'убрала дерево TutorLess-done (влито, без правок, простаивало сутки)', 'убрала ветку done (влита)',
      'убрала дерево TutorLess-review (влито, без правок, простаивало сутки)', 'убрала ветку old-merged (влита)',
      'убрала ветки на GitHub (влиты): old-remote',
    ]));
  });

  it('свежее дерево и только что созданная ветка остаются, даже влитые', SLOW, () => {
    const fresh = tree('TutorLess-fresh', '-b', 'just-started');
    sh(main, 'branch', 'just-branched');
    const log = clean({ root: main, cwds: [], docker: false });
    expect(fs.existsSync(fresh)).toBe(true);
    expect(branches(main, 'refs/heads')).toEqual(expect.arrayContaining(['just-branched', 'just-started']));
    expect(log.filter((l) => l.startsWith('убрала'))).toEqual([]);
  });

  it('пробный прогон ничего не трогает, а только перечисляет', SLOW, () => {
    const log = clean({ root: main, now: Date.now() + 2 * IDLE_MS, cwds: [], docker: false, dryRun: true });
    expect(fs.existsSync(path.join(tmp, 'TutorLess-fresh'))).toBe(true);
    expect(log).toContain('убрала бы дерево TutorLess-fresh (влито, без правок, простаивало сутки)');
    expect(branches(main, 'refs/heads')).toEqual(expect.arrayContaining(['just-branched', 'just-started']));
  });

  it('без lsof деревья не трогаются вовсе', SLOW, () => {
    const log = clean({ root: main, now: Date.now() + 2 * IDLE_MS, cwds: null, docker: false, dryRun: true });
    expect(log).toContain('нет lsof — деревья не трогаю');
    expect(log.some((l) => l.includes('дерево'))).toBe(false);
  });
});
