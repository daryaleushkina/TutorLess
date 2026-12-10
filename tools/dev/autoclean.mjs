#!/usr/bin/env node
// Автоуборка брошенного на Маке (решение Даши 11.12.2026: «логично, чтоб было что-то, что автоматически это делает»).
// Зачем: деревья задач, ветки и тома e2e копились. 11.12.2026 нашлись 3 брошенных дерева (2 ГБ), 11 томов и 13 сетей
// слотов e2e, 41 влитая ветка: сессии кончались раньше, чем доходили до уборки, у проверочных деревьев не было хозяина,
// а `pnpm e2e:browsers down` удалял контейнер, но не том и сеть слота.
//
// Убирает только явно брошенное — то, что уже ничего не хранит:
//   • дерево задачи: HEAD целиком в origin/main, нет правок и новых файлов, git в нём не двигался сутки, ни один процесс
//     не стоит в этой папке; вместе с ним — его влитая ветка (`git worktree remove` без --force: грязное он не удалит);
//   • влитые ветки без дерева — у себя и на GitHub, если не менялись сутки; на GitHub — только если ветка там та же,
//     что видели при fetch (--force-with-lease);
//   • контейнеры, тома и сети слотов e2e (проект compose `greprep-e2e-N`): остановленные контейнеры, тома без
//     контейнеров, сети без подключённых; моложе 10 минут не трогаются — слот может как раз подниматься. Слот 0 (проект
//     `greprep` с общим Postgres) и чужие проекты не трогаются никогда.
// И подтягивает основную папку до origin/main, если она на main без правок: иначе она отстаёт на сотни коммитов.
//
// Запуск: хук SessionStart в настройках пользователя Claude Code (docs/HANDOFF.md, «Машина и аккаунты») —
// `node tools/dev/autoclean.mjs --detach` из основной папки: отцепляется и не держит старт сессии. Не чаще раза в час
// (метка в .git), два запуска разом не идут (замок в .git). Руками: `node tools/dev/autoclean.mjs --dry-run` — что убрал
// бы, ничего не трогая; `--force` — без часового ограничения. Что убрано — журнал agent-tasks/autoclean.log рядом с
// основной папкой (нет такой папки — .git/autoclean.log). Тест — autoclean.test.ts рядом.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const IDLE_MS = 24 * 3600_000;
export const DOCKER_MIN_AGE_MS = 10 * 60_000;
export const RUN_EVERY_MS = 3600_000;
const LOCK_STALE_MS = 30 * 60_000;
const SLOT_PROJECT = /^greprep-e2e-\d+$/;
const SLOT_VOLUME = /^greprep-e2e-\d+_[\w.-]+$/;
const SLOT_NETWORK = /^greprep-e2e-\d+_default$/;

/**
 * Запуск команды без оболочки. GIT_OPTIONAL_LOCKS=0 — git status не переписывает индекс: иначе сама уборка
 * «оживляла» бы каждое дерево, и ни одно не простаивало бы сутки.
 * @param {string} cmd @param {string[]} args @param {{ cwd?: string, timeout?: number }} [opts]
 */
export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd, encoding: 'utf8', timeout: opts.timeout ?? 60_000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() || (r.error?.message ?? '') };
}

/** @param {string} text вывод `git worktree list --porcelain` */
export function parseWorktrees(text) {
  /** @type {{ path: string, head: string, branch: string | null, locked: boolean, prunable: boolean, bare: boolean }[]} */
  const out = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice('worktree '.length), head: '', branch: null, locked: false, prunable: false, bare: false };
      out.push(cur);
    } else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.head = line.slice('HEAD '.length);
    else if (line.startsWith('branch ')) cur.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
    else if (line === 'locked' || line.startsWith('locked ')) cur.locked = true;
    else if (line === 'prunable' || line.startsWith('prunable ')) cur.prunable = true;
    else if (line === 'bare') cur.bare = true;
  }
  return out;
}

/**
 * Почему дерево оставлено, или null — его можно убрать.
 * @param {{ main: boolean, locked: boolean, merged: boolean, dirty: boolean, busy: boolean, lastActivity: number }} s
 * @param {number} now
 */
export function worktreeVerdict(s, now) {
  if (s.main) return 'основная папка';
  if (s.locked) return 'заперто (git worktree lock)';
  if (!s.merged) return 'есть коммиты не в origin/main';
  if (s.dirty) return 'есть правки или новые файлы';
  if (s.busy) return 'в папке работает процесс';
  if (now - s.lastActivity < IDLE_MS) return 'менялось меньше суток назад';
  return null;
}

/** @param {string[]} cwds рабочие папки процессов @param {string} dir */
export function isBusy(cwds, dir) {
  const d = dir.replace(/\/+$/, '');
  return cwds.some((c) => c === d || c.startsWith(`${d}/`));
}

/** Время из Docker и git: RFC 3339 с наносекундами, которые Date.parse не всегда берёт. @param {string} s */
export function parseTime(s) {
  const t = Date.parse(String(s).trim().replace(/(\.\d{3})\d+/, '$1'));
  return Number.isNaN(t) ? null : t;
}

/**
 * Что убрать в Docker: только объекты слотов e2e старше DOCKER_MIN_AGE_MS. Неизвестный возраст — не трогаем.
 * @param {{
 *   containers: { id: string, name: string, project: string, state: string, idleSince: number | null, volumes: string[] }[],
 *   volumes: { name: string, createdAt: number | null }[],
 *   networks: { name: string, createdAt: number | null, attached: number }[],
 *   now: number,
 * }} d
 */
export function dockerPlan({ containers, volumes, networks, now }) {
  const old = (/** @type {number | null} */ t) => t !== null && now - t >= DOCKER_MIN_AGE_MS;
  const goneContainers = containers.filter((c) => SLOT_PROJECT.test(c.project) && ['exited', 'dead', 'created'].includes(c.state) && old(c.idleSince));
  const gone = new Set(goneContainers.map((c) => c.id));
  const used = new Set(containers.filter((c) => !gone.has(c.id)).flatMap((c) => c.volumes));
  return {
    containers: goneContainers.map((c) => c.name),
    volumes: volumes.filter((v) => SLOT_VOLUME.test(v.name) && !used.has(v.name) && old(v.createdAt)).map((v) => v.name),
    networks: networks.filter((n) => SLOT_NETWORK.test(n.name) && n.attached === 0 && old(n.createdAt)).map((n) => n.name),
  };
}

/** Рабочие папки всех процессов (macOS и Linux — lsof). Нет lsof — null: тогда деревья не трогаем вовсе. */
function processCwds() {
  const r = run('lsof', ['-a', '-d', 'cwd', '-F', 'n'], { timeout: 30_000 });
  if (!r.out) return null;
  return r.out.split('\n').filter((l) => l.startsWith('n/')).map((l) => l.slice(1));
}

/** Последнее движение git в дереве: HEAD, индекс, журнал HEAD. @param {string} gitDir */
function lastGitActivity(gitDir) {
  let t = 0;
  for (const f of ['HEAD', 'index', 'logs/HEAD']) {
    try {
      t = Math.max(t, fs.statSync(path.join(gitDir, f)).mtimeMs);
    } catch {
      // Файла может не быть (у нового дерева нет журнала) — остальные решают.
    }
  }
  return t;
}

/**
 * Один проход уборки. Возвращает строки журнала: что убрано и что не вышло.
 * @param {{ root: string, now?: number, dryRun?: boolean, cwds?: string[] | null, docker?: boolean, remote?: string }} o
 */
export function clean(o) {
  const now = o.now ?? Date.now();
  const git = (/** @type {string[]} */ args, cwd = o.root) => run('git', args, { cwd });
  const remote = o.remote ?? 'origin';
  /** @type {string[]} */
  const log = [];
  const act = (/** @type {string} */ what, /** @type {() => { ok: boolean, err: string }} */ fn) => {
    if (o.dryRun) return log.push(`убрала бы ${what}`);
    const r = fn();
    log.push(r.ok ? `убрала ${what}` : `не вышло: ${what} — ${r.err.split('\n')[0]}`);
    return r.ok;
  };

  const fetched = git(['fetch', '--prune', '--quiet', remote], o.root).ok;
  if (!fetched) log.push(`git fetch ${remote} не прошёл — ветки на GitHub сегодня не трогаю`);
  const base = `refs/remotes/${remote}/main`;
  if (!git(['rev-parse', '--verify', '--quiet', base]).ok) return [...log, `нет ${remote}/main — уборка пропущена`];
  const merged = (/** @type {string} */ rev) => git(['merge-base', '--is-ancestor', rev, base]).ok;

  // Основная папка: на main, без правок в отслеживаемых файлах и без своих коммитов — подтянуть до origin/main.
  if (git(['symbolic-ref', '--quiet', '--short', 'HEAD']).out === 'main' && !git(['status', '--porcelain', '--untracked-files=no']).out
    && merged('HEAD') && git(['rev-parse', 'HEAD']).out !== git(['rev-parse', base]).out) {
    act(`отставание основной папки (подтянула до ${remote}/main)`, () => git(['merge', '--ff-only', '--quiet', base]));
  }

  const cwds = o.cwds === undefined ? processCwds() : o.cwds;
  const trees = parseWorktrees(git(['worktree', 'list', '--porcelain']).out);
  const checkedOut = new Set(trees.map((t) => t.branch).filter(Boolean));
  if (cwds === null) log.push('нет lsof — деревья не трогаю');
  else {
    for (const t of trees.slice(1)) {
      if (t.bare || t.prunable || !fs.existsSync(t.path)) continue;
      const gitDir = git(['rev-parse', '--absolute-git-dir'], t.path).out;
      const verdict = worktreeVerdict({
        main: false, locked: t.locked, merged: merged(t.head),
        dirty: git(['status', '--porcelain'], t.path).out !== '',
        busy: isBusy(cwds, t.path), lastActivity: gitDir ? lastGitActivity(gitDir) : now,
      }, now);
      if (verdict) continue;
      const name = path.basename(t.path);
      if (act(`дерево ${name} (влито, без правок, простаивало сутки)`, () => git(['worktree', 'remove', t.path])) && t.branch && !o.dryRun) {
        checkedOut.delete(t.branch);
        act(`ветку ${t.branch} (влита)`, () => git(['branch', '-D', '--', t.branch ?? '']));
      }
    }
    if (!o.dryRun) git(['worktree', 'prune']);
  }

  // Влитые ветки без дерева. Возраст — по журналу ветки (когда её двигали), а не по дате коммита: ветка, только что
  // созданная на старом main, — не брошенная.
  for (const line of git(['for-each-ref', '--format=%(refname:short)', 'refs/heads']).out.split('\n').filter(Boolean)) {
    if (line === 'main' || checkedOut.has(line) || !merged(`refs/heads/${line}`)) continue;
    const moved = Number(git(['log', '-g', '-1', '--format=%ct', `refs/heads/${line}`]).out) * 1000 || 0;
    const committed = Number(git(['log', '-1', '--format=%ct', `refs/heads/${line}`]).out) * 1000 || 0;
    if (now - Math.max(moved, committed) < IDLE_MS) continue;
    act(`ветку ${line} (влита)`, () => git(['branch', '-D', '--', line]));
  }

  if (fetched) {
    const lease = [];
    for (const row of git(['for-each-ref', '--format=%(refname:short)%09%(objectname)%09%(committerdate:unix)', `refs/remotes/${remote}`]).out.split('\n').filter(Boolean)) {
      const [ref = '', sha = '', when = '0'] = row.split('\t');
      const name = ref.slice(remote.length + 1);
      if (!name || name === 'HEAD' || name === 'main' || ref === remote || checkedOut.has(name)) continue;
      if (now - Number(when) * 1000 < IDLE_MS || !merged(sha)) continue;
      lease.push({ name, sha });
    }
    if (lease.length) {
      act(`ветки на GitHub (влиты): ${lease.map((b) => b.name).join(', ')}`, () => git([
        'push', '--quiet', '--atomic', ...lease.map((b) => `--force-with-lease=refs/heads/${b.name}:${b.sha}`), remote,
        ...lease.map((b) => `:refs/heads/${b.name}`),
      ]));
    }
  }

  if (o.docker !== false) log.push(...cleanDocker(now, act));
  return log;
}

/** @param {number} now @param {(what: string, fn: () => { ok: boolean, err: string }) => unknown} act */
function cleanDocker(now, act) {
  if (!run('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 15_000 }).ok) return [];
  const docker = (/** @type {string[]} */ args) => run('docker', args, { timeout: 60_000 });
  const lines = (/** @type {string} */ s) => s.split('\n').filter(Boolean);
  const ids = lines(docker(['ps', '-a', '-q']).out);
  const containers = ids.length
    ? lines(docker(['inspect', '--format', '{{.Id}}\t{{.Name}}\t{{index .Config.Labels "com.docker.compose.project"}}\t{{.State.Status}}\t{{json .Created}}\t{{json .State.FinishedAt}}\t{{range .Mounts}}{{.Name}},{{end}}', ...ids]).out)
      .map((l) => {
        const [id = '', name = '', project = '', state = '', created = '""', finished = '""', mounts = ''] = l.split('\t');
        // У ни разу не запущенного контейнера FinishedAt — 0001 год: возраст считаем от создания, иначе сняли бы
        // контейнер, который compose создал секунду назад и вот-вот запустит.
        const at = [parseTime(JSON.parse(created)), parseTime(JSON.parse(finished))].filter((t) => t !== null);
        return { id, name: name.replace(/^\//, ''), project, state, idleSince: at.length ? Math.max(...at) : null, volumes: mounts.split(',').filter(Boolean) };
      })
    : [];
  const volumeNames = lines(docker(['volume', 'ls', '-q']).out).filter((v) => SLOT_VOLUME.test(v));
  const volumes = volumeNames.length
    ? lines(docker(['volume', 'inspect', '--format', '{{.Name}}\t{{json .CreatedAt}}', ...volumeNames]).out)
      .map((l) => { const [name = '', at = '""'] = l.split('\t'); return { name, createdAt: parseTime(JSON.parse(at)) }; })
    : [];
  const networkNames = lines(docker(['network', 'ls', '--format', '{{.Name}}']).out).filter((n) => SLOT_NETWORK.test(n));
  const networks = networkNames.length
    ? lines(docker(['network', 'inspect', '--format', '{{.Name}}\t{{json .Created}}\t{{len .Containers}}', ...networkNames]).out)
      .map((l) => { const [name = '', at = '""', n = '1'] = l.split('\t'); return { name, createdAt: parseTime(JSON.parse(at)), attached: Number(n) }; })
    : [];
  const plan = dockerPlan({ containers, volumes, networks, now });
  for (const c of plan.containers) act(`контейнер ${c}`, () => docker(['rm', c]));
  for (const v of plan.volumes) act(`том ${v}`, () => docker(['volume', 'rm', v]));
  for (const n of plan.networks) act(`сеть ${n}`, () => docker(['network', 'rm', n]));
  return [];
}

/** Основная папка — та, чей .git общий для всех деревьев. @param {string} from */
export function mainRoot(from) {
  const common = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: from }).out;
  return common ? path.dirname(common) : null;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = mainRoot(here);
  if (!root) return;
  if (args.has('--detach')) {
    const rest = process.argv.slice(2).filter((a) => a !== '--detach');
    spawn(process.execPath, [fileURLToPath(import.meta.url), ...rest], { cwd: root, detached: true, stdio: 'ignore' }).unref();
    return;
  }
  const gitDir = path.join(root, '.git');
  const stamp = path.join(gitDir, 'autoclean.stamp');
  const lock = path.join(gitDir, 'autoclean.lock');
  const dryRun = args.has('--dry-run');
  if (!dryRun && !args.has('--force')) {
    try {
      if (Date.now() - fs.statSync(stamp).mtimeMs < RUN_EVERY_MS) return;
    } catch {
      // Метки нет — первый запуск.
    }
  }
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { recursive: true, force: true });
  } catch {
    // Замка нет — обычный случай.
  }
  try {
    fs.mkdirSync(lock);
  } catch {
    return; // Уборка уже идёт в другой сессии.
  }
  try {
    if (!dryRun) fs.writeFileSync(stamp, '');
    const lines = clean({ root, dryRun });
    const tasks = path.join(path.dirname(root), 'agent-tasks');
    const logFile = fs.existsSync(tasks) ? path.join(tasks, 'autoclean.log') : path.join(gitDir, 'autoclean.log');
    const when = new Date().toISOString().slice(0, 19);
    if (dryRun) process.stdout.write(lines.length ? `${lines.join('\n')}\n` : 'убирать нечего\n');
    else if (lines.length) fs.appendFileSync(logFile, lines.map((l) => `${when} ${l}\n`).join(''));
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
