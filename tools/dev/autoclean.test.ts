// Автоуборка брошенного (autoclean.mjs): решения — чистыми функциями, git — на настоящих временных репозиториях.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  clean, dockerPlan, IDLE_MS, isBusy, isRebuildable, parseLsofCwds, parseTime, parseWorktrees, reflogTime, takeLock, touchedSince,
  worktreeVerdict,
} from './autoclean.mjs';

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

  const idle = { locked: false, merged: true, dirty: false, inProgress: null, keptIgnored: null, nested: false, busy: false, lostCommits: false, lastActivity: 0 };
  it.each([
    [{ locked: true }, 'заперто (git worktree lock)'],
    [{ merged: false }, 'есть коммиты не в origin/main'],
    [{ dirty: true }, 'есть правки или новые файлы (или git status не ответил)'],
    [{ inProgress: 'rebase' }, 'не закончен rebase'],
    [{ keptIgnored: 'research_notes/' }, 'есть игнорируемое не из сборки: research_notes/'],
    [{ nested: true }, 'внутри другое дерево'],
    [{ busy: true }, 'в папке работает процесс'],
    [{ lostCommits: true }, 'в журнале HEAD есть коммиты, до которых больше не дойти'],
    [{ lastActivity: IDLE_MS - HOUR }, 'менялось меньше суток назад'],
  ])('дерево остаётся: %o → %s', (change, reason) => {
    expect(worktreeVerdict({ ...idle, ...change }, IDLE_MS)).toBe(reason);
  });

  it('влитое, чистое, без рабочего игнорируемого, свободное и простоявшее сутки дерево — убрать', () => {
    expect(worktreeVerdict(idle, IDLE_MS)).toBeNull();
  });

  it.each([
    ['node_modules/', true], ['apps/apple/build/', true], ['apps/android/app/build/', true], ['apps/android/.gradle/', true],
    ['apps/web/dist-e2e-7/', true], ['test-results-3/', true], ['coverage/', true], ['apps/apple/GrePrep.xcodeproj/', true],
    ['.DS_Store', true], ['design/.DS_Store', true], ['node_modules/.tmp/x.tsbuildinfo', true], ['.playwright-mcp/', true],
    ['.stryker/', true], ['coverage-e2e/', true], ['coverage-e2e-raw/', true], ['apps/apple/iphone.xcresult/', true],
    ['apps/android/captures/', false], ['notes.xcresult', false],
    ['research_notes/', false], ['reports/', false], ['e2e/_explore/', false], ['server/.env', false],
    ['.claude/worktrees/', false], ['screenshots/', false], ['notes.md', false], ['tools/build/.env', false], ['build/notes.md', false],
  ])('игнорируемое %s пересобирается: %s', (p, expected) => {
    expect(isRebuildable(p)).toBe(expected);
  });

  it('процесс в папке дерева или глубже держит его; соседняя папка с тем же началом имени — нет', () => {
    expect(isBusy(['/w/TutorLess-fix'], '/w/TutorLess-fix/')).toBe(true);
    expect(isBusy(['/w/TutorLess-fix/apps/apple'], '/w/TutorLess-fix')).toBe(true);
    expect(isBusy(['/w/TutorLess-fix-2', '/w'], '/w/TutorLess-fix')).toBe(false);
  });

  it('рабочие папки из lsof — все, кроме самой уборки', () => {
    const out = ['p10', 'n/w/TutorLess-fix', 'p42', 'n/w/TutorLess', 'p77', 'n/w/TutorLess-review', 'p78', 'ncwd (stat: Permission denied)'];
    expect(parseLsofCwds(out.join('\n'), 42)).toEqual(['/w/TutorLess-fix', '/w/TutorLess-review']);
  });

  it('время Docker: наносекунды и смещение пояса; мусор — null', () => {
    expect(parseTime('2026-12-11T00:32:11.123456789Z')).toBe(Date.UTC(2026, 11, 11, 0, 32, 11, 123));
    expect(parseTime('2026-12-11T07:32:11+07:00')).toBe(Date.UTC(2026, 11, 11, 0, 32, 11));
    expect(parseTime('not a date')).toBeNull();
  });

  it('время журнала ветки: из «ref@{unix}»; журнала нет — null', () => {
    expect(reflogTime('refs/heads/x@{1765400000}')).toBe(1765400000_000);
    expect(reflogTime('')).toBeNull();
  });

  it('Docker: только проекты слотов e2e, тома и сети — у проекта без контейнеров, старше 10 минут; слот 0 и чужие — никогда', () => {
    const now = Date.UTC(2026, 11, 11, 12);
    const old = now - HOUR;
    const young = now - 60_000;
    const plan = dockerPlan({
      now,
      containers: [
        { id: '1', name: 'greprep-e2e-3-browsers-1', project: 'greprep-e2e-3', state: 'exited', idleSince: old },
        { id: '2', name: 'greprep-e2e-4-browsers-1', project: 'greprep-e2e-4', state: 'running', idleSince: old },
        { id: '3', name: 'greprep-e2e-5-browsers-1', project: 'greprep-e2e-5', state: 'created', idleSince: young },
        { id: '4', name: 'greprep-browsers-1', project: 'greprep', state: 'exited', idleSince: old },
        { id: '5', name: 'other-db-1', project: 'other', state: 'exited', idleSince: old },
      ],
      volumes: [
        { name: 'greprep-e2e-3_pgdata', project: 'greprep-e2e-3', createdAt: old }, // контейнер уходит — том тоже
        { name: 'greprep-e2e-4_pgdata', project: 'greprep-e2e-4', createdAt: old }, // проект жив
        { name: 'greprep-e2e-5_pgdata', project: 'greprep-e2e-5', createdAt: old }, // контейнер только что создан
        { name: 'greprep-e2e-7_npmcache', project: 'greprep-e2e-7', createdAt: old },
        { name: 'greprep-e2e-8_pgdata', project: 'greprep-e2e-8', createdAt: young }, // слот поднимается прямо сейчас
        { name: 'greprep_npmcache', project: 'greprep', createdAt: old },
        { name: 'greprep_pgdata', project: 'greprep', createdAt: old },
        { name: 'greprep-e2e-9_x', project: 'greprep-e2e-9_x', createdAt: old }, // похоже по имени, но не слот
      ],
      networks: [
        { name: 'greprep-e2e-3_default', project: 'greprep-e2e-3', createdAt: old, attached: 0 },
        { name: 'greprep-e2e-5_default', project: 'greprep-e2e-5', createdAt: old, attached: 0 }, // между create и start
        { name: 'greprep-e2e-8_default', project: 'greprep-e2e-8', createdAt: young, attached: 0 },
        { name: 'greprep-e2e-9_default', project: 'greprep-e2e-9', createdAt: null, attached: 0 },
        { name: 'greprep_default', project: 'greprep', createdAt: old, attached: 0 },
      ],
    });
    expect(plan).toEqual({
      containers: ['greprep-e2e-3-browsers-1'],
      volumes: ['greprep-e2e-3_pgdata', 'greprep-e2e-7_npmcache'],
      networks: ['greprep-e2e-3_default'],
    });
  });
});

describe('файлы и замок', () => {
  let tmp = '';
  beforeAll(() => {
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tutorless-autoclean-fs-')));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const age = (p: string, ms: number) => {
    const t = (Date.now() - ms) / 1000;
    fs.utimesSync(p, t, t);
  };

  it('свежий файл где угодно, кроме пересобираемого, оживляет дерево; сама пересобираемая папка — тоже', () => {
    const tree = path.join(tmp, 'tree');
    fs.mkdirSync(path.join(tree, 'notes'), { recursive: true });
    fs.mkdirSync(path.join(tree, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(tree, 'notes', 'a.md'), 'x');
    fs.writeFileSync(path.join(tree, 'node_modules', 'pkg', 'index.js'), 'x');
    for (const p of ['notes/a.md', 'notes', 'node_modules/pkg/index.js', 'node_modules/pkg', 'node_modules', '.']) age(path.join(tree, p), 2 * IDLE_MS);
    const since = Date.now() - IDLE_MS;
    expect(touchedSince(tree, since)).toBe(false);
    age(path.join(tree, 'node_modules', 'pkg', 'index.js'), 0); // внутрь node_modules не заглядываем
    expect(touchedSince(tree, since)).toBe(false);
    age(path.join(tree, 'node_modules'), 0); // но сборку в нём видно по времени самой папки
    expect(touchedSince(tree, since)).toBe(true);
    age(path.join(tree, 'node_modules'), 2 * IDLE_MS);
    age(path.join(tree, 'notes', 'a.md'), 0);
    expect(touchedSince(tree, since)).toBe(true);
  });

  it('замок: свободный берётся, занятый живым процессом — нет, брошенный мёртвым — снимается', () => {
    const lock = path.join(tmp, 'autoclean.lock');
    expect(takeLock(lock)).toBe(true);
    expect(fs.readFileSync(path.join(lock, 'pid'), 'utf8')).toBe(String(process.pid));
    expect(takeLock(lock)).toBe(false); // держит живой процесс (этот)
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
    fs.writeFileSync(path.join(lock, 'pid'), dead);
    expect(takeLock(lock)).toBe(true);
    fs.rmSync(lock, { recursive: true });
    fs.mkdirSync(lock); // pid ещё не записан: свежий замок уважаем
    expect(takeLock(lock)).toBe(false);
    fs.writeFileSync(path.join(lock, 'pid'), '1'); // pid жив (launchd), но замку четыре часа: номер достался другому
    age(lock, 4 * HOUR);
    expect(takeLock(lock)).toBe(true);
    expect(fs.readFileSync(path.join(lock, 'pid'), 'utf8')).toBe(String(process.pid));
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
  const commit = (cwd: string, file: string, env: Record<string, string> = {}) => {
    fs.writeFileSync(path.join(cwd, file), file);
    sh(cwd, 'add', file);
    const r = spawnSync('git', ['commit', '-q', '-m', file], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
    if (r.status !== 0) throw new Error(r.stderr);
    return sh(cwd, 'rev-parse', 'HEAD');
  };
  const tree = (name: string, ...args: string[]) => {
    const dir = path.join(tmp, name);
    sh(main, 'worktree', 'add', '-q', ...args, dir);
    return dir;
  };
  const branches = (cwd: string, ...refs: string[]) => sh(cwd, 'for-each-ref', '--format=%(refname:short)', ...refs).split('\n').filter(Boolean).sort();
  const later = () => Date.now() + 2 * IDLE_MS;

  beforeAll(() => {
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tutorless-autoclean-')));
    // Чужие настройки git Даши (хуки, автор, includeIf, глобальный ignore) в тест не попадают.
    const config = path.join(tmp, 'gitconfig');
    fs.writeFileSync(config, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL', config);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    origin = path.join(tmp, 'origin.git');
    sh(tmp, 'init', '-q', '--bare', origin);
    main = path.join(tmp, 'TutorLess');
    sh(tmp, 'clone', '-q', origin, main);
    fs.writeFileSync(path.join(main, '.gitignore'), 'node_modules/\nresearch_notes/\n.claude/worktrees/\n');
    sh(main, 'add', '.gitignore');
    commit(main, 'a');
    sh(main, 'push', '-q', 'origin', 'main');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('убирает брошенное, оставляет живое и подтягивает основную папку', SLOW, () => {
    const done = tree('TutorLess-done', '-b', 'done');
    fs.mkdirSync(path.join(done, 'node_modules', 'pkg'), { recursive: true }); // пересобираемое не держит дерево
    const review = tree('TutorLess-review', '--detach');
    const dirty = tree('TutorLess-dirty', '--detach');
    fs.writeFileSync(path.join(dirty, 'a'), 'правка');
    const notes = tree('TutorLess-notes', '--detach');
    fs.mkdirSync(path.join(notes, 'research_notes'));
    fs.writeFileSync(path.join(notes, 'research_notes', 'находки.md'), 'игнорируется, но это работа');
    const outer = tree('TutorLess-outer', '--detach');
    sh(main, 'worktree', 'add', '-q', '--detach', path.join(outer, '.claude', 'worktrees', 'agent-1'));
    const ahead = tree('TutorLess-ahead', '-b', 'feature');
    commit(ahead, 'b');
    const busy = tree('TutorLess-busy', '--detach');
    const locked = tree('TutorLess-locked', '--detach');
    sh(main, 'worktree', 'lock', locked);
    sh(main, 'branch', 'old-merged');
    const scratch = tree('TutorLess-scratch', '-b', 'unmerged');
    commit(scratch, 'c');
    sh(main, 'worktree', 'remove', scratch);
    // Ветку двигали назад: коммит d остался только в её журнале — удалить её значит потерять d.
    const reset = tree('TutorLess-reset', '-b', 'was-reset');
    commit(reset, 'd');
    sh(reset, 'reset', '-q', '--hard', 'HEAD~1');
    sh(main, 'worktree', 'remove', reset);
    sh(main, 'push', '-q', 'origin', 'main:refs/heads/old-remote', 'main:refs/heads/with-pr', 'unmerged:refs/heads/remote-unmerged');
    // Кто-то влил в main после того, как основная папка в последний раз подтягивалась.
    const other = path.join(tmp, 'other');
    sh(tmp, 'clone', '-q', origin, other);
    const fresh = commit(other, 'e');
    sh(other, 'push', '-q', 'origin', 'main');

    const log = clean({ root: main, now: later(), cwds: [busy], docker: false, openPullHeads: ['with-pr'] });

    expect(fs.existsSync(done)).toBe(false);
    expect(fs.existsSync(review)).toBe(false);
    for (const kept of [dirty, notes, outer, ahead, busy, locked]) expect(fs.existsSync(kept)).toBe(true);
    expect(fs.readFileSync(path.join(notes, 'research_notes', 'находки.md'), 'utf8')).toContain('работа');
    expect(branches(main, 'refs/heads')).toEqual(['feature', 'main', 'unmerged', 'was-reset']);
    expect(branches(origin, 'refs/heads')).toEqual(['main', 'remote-unmerged', 'with-pr']);
    expect(sh(main, 'rev-parse', 'HEAD')).toBe(fresh);
    expect(log).toEqual(expect.arrayContaining([
      'убрала дерево TutorLess-done (влито, без правок, простаивало сутки)', 'убрала ветку done (влита)',
      'убрала дерево TutorLess-review (влито, без правок, простаивало сутки)', 'убрала ветку old-merged (влита)',
      'убрала ветки на GitHub (влиты): old-remote',
    ]));
  });

  it('после rebase перед пушем дерево и ветка уходят; незаконченный merge держит дерево', SLOW, () => {
    const rebased = tree('TutorLess-rebased', '-b', 'rebased');
    commit(rebased, 'g');
    const other = path.join(tmp, 'other');
    sh(other, 'pull', '-q', '--ff-only');
    commit(other, 'h');
    sh(other, 'push', '-q', 'origin', 'main');
    sh(rebased, 'fetch', '-q', 'origin');
    sh(rebased, 'rebase', '-q', 'origin/main'); // коммит g до rebase остаётся только в журналах
    sh(rebased, 'push', '-q', 'origin', 'HEAD:main');
    const merging = tree('TutorLess-merging', '--detach');
    fs.writeFileSync(path.resolve(merging, sh(merging, 'rev-parse', '--git-path', 'MERGE_HEAD')), `${sh(merging, 'rev-parse', 'HEAD')}\n`);
    clean({ root: main, now: later(), cwds: [], docker: false, openPullHeads: [] });
    expect(fs.existsSync(rebased)).toBe(false);
    expect(branches(main, 'refs/heads')).not.toContain('rebased');
    expect(fs.existsSync(merging)).toBe(true);
  });

  it('ветка, только что созданная на старом коммите, и свежее дерево остаются', SLOW, () => {
    const scratch = tree('TutorLess-old', '-b', 'old-commit');
    const threeDaysAgo = new Date(Date.now() - 3 * IDLE_MS).toISOString();
    commit(scratch, 'f', { GIT_COMMITTER_DATE: threeDaysAgo, GIT_AUTHOR_DATE: threeDaysAgo });
    sh(scratch, 'push', '-q', 'origin', 'HEAD:main');
    sh(main, 'worktree', 'remove', scratch);
    sh(main, 'branch', '-D', 'old-commit');
    sh(main, 'fetch', '-q', 'origin');
    sh(main, 'branch', 'just-branched', 'origin/main'); // коммиту три дня, ветке — секунда
    const freshTree = tree('TutorLess-fresh', '-b', 'just-started');
    const log = clean({ root: main, cwds: [], docker: false, openPullHeads: [] });
    expect(fs.existsSync(freshTree)).toBe(true);
    expect(branches(main, 'refs/heads')).toEqual(expect.arrayContaining(['just-branched', 'just-started']));
    expect(log.filter((l) => l.startsWith('убрала') && !l.includes('основной папки'))).toEqual([]);
  });

  it('пробный прогон ничего не трогает, а только перечисляет', SLOW, () => {
    const log = clean({ root: main, now: later(), cwds: [], docker: false, dryRun: true, openPullHeads: [] });
    expect(fs.existsSync(path.join(tmp, 'TutorLess-fresh'))).toBe(true);
    expect(log).toContain('убрала бы дерево TutorLess-fresh (влито, без правок, простаивало сутки)');
    expect(log).toContain('убрала бы ветку just-branched (влита)');
    expect(log).toContain('оставила дерево TutorLess-dirty: есть правки или новые файлы (или git status не ответил)');
    expect(log).toContain('оставила дерево TutorLess-merging: не закончен merge');
    expect(branches(main, 'refs/heads')).toEqual(expect.arrayContaining(['just-branched', 'just-started']));
  });

  it('без lsof деревья не трогаются, без gh — ветки на GitHub', SLOW, () => {
    sh(main, 'push', '-q', 'origin', 'main:refs/heads/no-gh');
    const log = clean({ root: main, now: later(), cwds: null, docker: false, dryRun: true, openPullHeads: null });
    expect(log).toContain('lsof не ответил — деревья не трогаю');
    expect(log).toContain('gh не ответил — ветки на GitHub сегодня не трогаю');
    expect(log.some((l) => l.includes('дерево') || l.includes('GitHub (влиты)'))).toBe(false);
  });

  it('держат дерево: коммит только в журнале HEAD, вложенное дерево в пересобираемой папке, новый файл, скрытый настройкой', SLOW, () => {
    // Отвязанное дерево: коммит, потом reset — коммит k остался только в журнале HEAD этого дерева.
    const lost = tree('TutorLess-lost', '--detach');
    commit(lost, 'k');
    sh(lost, 'reset', '-q', '--hard', 'HEAD~1');
    // node_modules пересобирается и дерево не держит — держит только вложенное в него дерево.
    const outer = tree('TutorLess-outer2', '--detach');
    fs.mkdirSync(path.join(outer, 'node_modules'));
    sh(main, 'worktree', 'add', '-q', '--detach', path.join(outer, 'node_modules', 'wt'));
    // status.showUntrackedFiles=no прячет новые файлы и от git status, и от git worktree remove.
    const hidden = tree('TutorLess-hidden', '--detach');
    fs.writeFileSync(path.join(hidden, 'notes.md'), 'черновик');
    sh(main, 'config', 'status.showUntrackedFiles', 'no');
    // Папку дерева перенесли: запись о нём и журнал HEAD с коммитом m должны дожить до `git worktree repair`.
    const moved = tree('TutorLess-moved', '--detach');
    commit(moved, 'm');
    fs.renameSync(moved, `${moved}-elsewhere`);
    try {
      const dry = clean({ root: main, now: later(), cwds: [], docker: false, dryRun: true, openPullHeads: [] });
      expect(dry).toEqual(expect.arrayContaining([
        'оставила дерево TutorLess-lost: в журнале HEAD есть коммиты, до которых больше не дойти',
        'оставила дерево TutorLess-outer2: внутри другое дерево',
        'оставила дерево TutorLess-hidden: есть правки или новые файлы (или git status не ответил)',
      ]));
      clean({ root: main, now: later(), cwds: [], docker: false, openPullHeads: [] });
      for (const kept of [lost, outer, hidden]) expect(fs.existsSync(kept)).toBe(true);
      expect(fs.readFileSync(path.join(hidden, 'notes.md'), 'utf8')).toBe('черновик');
      expect(fs.existsSync(path.join(main, '.git', 'worktrees', 'TutorLess-moved', 'logs', 'HEAD'))).toBe(true);
    } finally {
      sh(main, 'config', '--unset', 'status.showUntrackedFiles');
    }
  });

  it('ветка на GitHub, где force-push затёр коммит, остаётся; основная папка с процессом внутри не подтягивается', SLOW, () => {
    const other = path.join(tmp, 'other');
    sh(other, 'fetch', '-q', 'origin');
    sh(other, 'checkout', '-q', '-b', 'forced', 'origin/main');
    commit(other, 'x');
    sh(other, 'push', '-q', 'origin', 'forced');
    sh(main, 'fetch', '-q', 'origin');
    sh(other, 'push', '-q', '-f', 'origin', 'origin/main:refs/heads/forced');
    sh(main, 'fetch', '-q', 'origin'); // x остался только в журнале origin/forced
    sh(other, 'checkout', '-q', 'main');
    sh(other, 'merge', '-q', '--ff-only', 'origin/main');
    const tip = commit(other, 'y');
    sh(other, 'push', '-q', 'origin', 'main');
    const before = sh(main, 'rev-parse', 'HEAD');

    sh(main, 'fetch', '-q', 'origin'); // пробный прогон сам не тянет
    const dry = clean({ root: main, now: later(), cwds: [path.join(main, 'apps')], docker: false, dryRun: true, openPullHeads: [] });
    expect(dry).toContain('оставила основную папку позади origin/main: в ней работает процесс');
    const log = clean({ root: main, now: later(), cwds: [path.join(main, 'apps')], docker: false, openPullHeads: [] });

    expect(branches(origin, 'refs/heads')).toContain('forced');
    expect(log.some((l) => l.includes('GitHub') && l.includes('forced'))).toBe(false);
    expect(sh(main, 'rev-parse', 'HEAD')).toBe(before);
    expect(sh(main, 'rev-parse', 'origin/main')).toBe(tip);
  });
});
