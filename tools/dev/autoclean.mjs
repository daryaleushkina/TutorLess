#!/usr/bin/env node
// Автоуборка брошенного на Маке (решение Даши 11.12.2026: «логично, чтоб было что-то, что автоматически это делает»).
// Зачем: деревья задач, ветки и тома e2e копились. 11.12.2026 нашлись 3 брошенных дерева (2 ГБ), 11 томов и 13 сетей
// слотов e2e, 41 влитая ветка: сессии кончались раньше, чем доходили до уборки, у проверочных деревьев не было хозяина,
// а `pnpm e2e:browsers down` удалял контейнер, но не том и сеть слота.
//
// Убирает только то, что уже ничего не хранит. Любое сомнение — оставить: упавшая проверка, нет журнала, нет lsof.
//   • Дерево задачи — когда всё сразу: HEAD целиком в origin/main; нет правок и новых файлов; из игнорируемого в нём
//     только пересобираемое (node_modules, сборки, отчёты тестов — список REBUILDABLE), а не заметки, .env, находки
//     или вложенные деревья агентов; внутри нет другого дерева; ни один файл (кроме пересобираемого) не менялся сутки
//     и git в нём сутки не двигался; ни один процесс не стоит в этой папке; все коммиты из журнала его HEAD достижимы
//     из веток или тегов. `git worktree remove` без --force. Вместе с деревом — его влитая ветка.
//   • Влитая ветка без дерева — если её не двигали сутки (по журналу ветки; журнала нет — оставить) и в её журнале
//     нет коммитов, до которых больше ничем не дойти.
//   • Влитая ветка на GitHub — если сами мы видим её без изменений сутки (журнал origin/<ветка>), в этом журнале нет
//     коммитов, до которых больше не дойти (их мог затереть force-push), к ней нет открытого PR и на GitHub она та же,
//     что при fetch (--force-with-lease). Нет `gh` или он упал — GitHub не трогаем.
//   • Docker — только проекты compose `greprep-e2e-N` (слоты e2e), по метке проекта: остановленные контейнеры, а тома
//     и сети — только у проекта, где не осталось ни одного контейнера, и старше 10 минут (слот может подниматься).
//     Слот 0 (проект `greprep` с общим Postgres) и чужие проекты не трогаются никогда.
// И подтягивает основную папку до origin/main, если она на main без правок и без своих коммитов и в ней не стоит ни
// один процесс (сборка или тесты в ней не должны увидеть, как файлы меняются под ними).
//
// Запуск: хук SessionStart в настройках пользователя Claude Code (docs/HANDOFF.md, «Машина и аккаунты») —
// `node tools/dev/autoclean.mjs --detach` из основной папки: отцепляется и не держит старт сессии. Не чаще раза в час
// (метка в .git), два разом не идут (замок с pid в .git). Руками: `--dry-run` — что убрал бы, ничего не трогая (и без
// git fetch: сверяет с origin по последнему fetch); `--force` — без часового ограничения. Журнал — agent-tasks/autoclean.log рядом с основной папкой (нет такой
// папки — .git/autoclean.log), туда же — сбой самой уборки. Тест — autoclean.test.ts рядом.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const IDLE_MS = 24 * 3600_000;
export const DOCKER_MIN_AGE_MS = 10 * 60_000;
export const RUN_EVERY_MS = 3600_000;
const LOCK_STALE_MS = 30 * 60_000;
const LOCK_MAX_MS = 3 * 3600_000;
const SLOT_PROJECT = /^greprep-e2e-\d+$/;

// Игнорируемое, которое пересобирается само и потому не держит дерево. Остальное игнорируемое — держит. Чего нет в
// списке, держит дерево вечно — ошибка в безопасную сторону. Не сюда: `captures/` Android Studio — снятые руками
// профили, их заново не получить.
const REBUILDABLE_DIRS = new Set([
  'node_modules', 'build', '.build', '.gradle', '.kotlin', 'coverage', 'coverage-e2e', 'coverage-e2e-raw', '.vitest',
  '__pycache__', '.stryker', '.stryker-tmp', 'DerivedData', '.playwright-mcp', 'dist', 'GrePrep.xcodeproj',
]);
// Папки отчётов с номером слота и пакеты результатов xcodebuild (`*.xcresult` — тоже папка).
const REBUILDABLE_DIR_NAME = /^(dist-e2e|test-results|playwright-report)(-\d+)?$|\.xcresult$/;
const REBUILDABLE_FILE = /(^\.DS_Store$|\.tsbuildinfo$)/;
const rebuildableDir = (/** @type {string} */ name) => REBUILDABLE_DIRS.has(name) || REBUILDABLE_DIR_NAME.test(name);

/**
 * Запуск без оболочки. GIT_OPTIONAL_LOCKS=0 — git status не переписывает индекс: иначе сама уборка «оживляла» бы каждое
 * дерево. failed — команда не запустилась, оборвана сигналом или таймаутом: её вывод не доказывает ничего.
 * @param {string} cmd @param {string[]} args @param {{ cwd?: string, timeout?: number, input?: string }} [opts]
 */
export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd, encoding: 'utf8', timeout: opts.timeout ?? 60_000, input: opts.input, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  });
  const failed = Boolean(r.error || r.signal);
  return { ok: !failed && r.status === 0, failed, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() || (r.error?.message ?? '') };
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
 * Пересобираемое ли игнорируемое: путь из `git ls-files -o -i --directory` (папка — со слешем на конце). git называет
 * самую верхнюю игнорируемую папку, поэтому судим по последней части пути: `tools/build/.env` — это .env, а не сборка.
 * @param {string} p
 */
export function isRebuildable(p) {
  const name = p.replace(/\/$/, '').split('/').pop() ?? '';
  return p.endsWith('/') ? rebuildableDir(name) : REBUILDABLE_FILE.test(name);
}

/**
 * Почему дерево оставлено, или null — его можно убрать.
 * @param {{ locked: boolean, merged: boolean, dirty: boolean, inProgress: string | null, keptIgnored: string | null,
 *   nested: boolean, busy: boolean, lastActivity: number, lostCommits: boolean }} s
 * @param {number} now
 */
export function worktreeVerdict(s, now) {
  if (s.locked) return 'заперто (git worktree lock)';
  if (!s.merged) return 'есть коммиты не в origin/main';
  if (s.dirty) return 'есть правки или новые файлы (или git status не ответил)';
  if (s.inProgress) return `не закончен ${s.inProgress}`;
  if (s.keptIgnored) return `есть игнорируемое не из сборки: ${s.keptIgnored}`;
  if (s.nested) return 'внутри другое дерево';
  if (s.busy) return 'в папке работает процесс';
  if (s.lostCommits) return 'в журнале HEAD есть коммиты, до которых больше не дойти';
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
 * Что убрать в Docker. Только проекты слотов e2e по метке compose; тома и сети — только у проекта, где после уборки не
 * останется ни одного контейнера (иначе `compose up` между create и start остался бы без сети); всё — старше
 * DOCKER_MIN_AGE_MS. Неизвестный возраст — не трогаем.
 * @param {{
 *   containers: { id: string, name: string, project: string, state: string, idleSince: number | null }[],
 *   volumes: { name: string, project: string, createdAt: number | null }[],
 *   networks: { name: string, project: string, createdAt: number | null, attached: number }[],
 *   now: number,
 * }} d
 */
export function dockerPlan({ containers, volumes, networks, now }) {
  const old = (/** @type {number | null} */ t) => t !== null && now - t >= DOCKER_MIN_AGE_MS;
  const slot = (/** @type {string} */ project) => SLOT_PROJECT.test(project);
  const gone = containers.filter((c) => slot(c.project) && ['exited', 'dead', 'created'].includes(c.state) && old(c.idleSince));
  const goneIds = new Set(gone.map((c) => c.id));
  const alive = new Set(containers.filter((c) => !goneIds.has(c.id)).map((c) => c.project));
  const free = (/** @type {string} */ project) => slot(project) && !alive.has(project);
  return {
    containers: gone.map((c) => c.name),
    volumes: volumes.filter((v) => free(v.project) && old(v.createdAt)).map((v) => v.name),
    networks: networks.filter((n) => free(n.project) && n.attached === 0 && old(n.createdAt)).map((n) => n.name),
  };
}

/** Время последней записи журнала ссылки (когда её двигали), или null — журнала нет. @param {string} out вывод `git log -g -1 --date=unix --format=%gd` */
export function reflogTime(out) {
  const m = /@\{(\d+)\}$/.exec(out.trim());
  return m ? Number(m[1]) * 1000 : null;
}

/**
 * Рабочие папки всех процессов, кроме самой уборки (macOS и Linux — lsof). Не ответил — null: тогда деревья не трогаем
 * вовсе. Себя не считаем: отцепленная уборка стоит в основной папке и иначе всегда видела бы её занятой; сам lsof
 * запускаем из корня диска по той же причине.
 */
function processCwds() {
  const r = run('lsof', ['-a', '-d', 'cwd', '-F', 'pn'], { cwd: '/', timeout: 60_000 });
  return r.failed || !r.out ? null : parseLsofCwds(r.out, process.pid);
}

/** @param {string} out вывод `lsof -F pn`: строка p<pid>, за ней n<папка> @param {number} self pid, который не считаем */
export function parseLsofCwds(out, self) {
  /** @type {string[]} */
  const cwds = [];
  let pid = 0;
  for (const l of out.split('\n')) {
    if (l.startsWith('p')) pid = Number(l.slice(1));
    else if (l.startsWith('n/') && pid !== self) cwds.push(l.slice(1));
  }
  return cwds;
}

/**
 * Свежее ли что-то в дереве: файл или папка новее since. Пересобираемые папки не обходятся (там десятки тысяч файлов),
 * но их собственное время смотрим: сборка или тесты в них — тоже признак живой работы. Сессии работают в соседних
 * деревьях по абсолютным путям из ~/work/tutorless, и lsof их не видит — видно только по файлам.
 * @param {string} dir @param {number} since
 */
export function touchedSince(dir, since) {
  const stack = [dir];
  while (stack.length) {
    const d = /** @type {string} */ (stack.pop());
    let entries;
    try {
      if (fs.statSync(d).mtimeMs > since) return true;
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return true; // Не прочитали — не знаем, значит считаем живым.
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === '.git') continue;
        if (rebuildableDir(e.name)) {
          try {
            if (fs.statSync(p).mtimeMs > since) return true;
          } catch {
            return true;
          }
        } else stack.push(p);
      } else {
        try {
          if (fs.lstatSync(p).mtimeMs > since) return true;
        } catch {
          return true;
        }
      }
    }
  }
  return false;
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
 * @param {{ root: string, now?: number, dryRun?: boolean, cwds?: string[] | null, docker?: boolean, remote?: string,
 *   openPullHeads?: string[] | null }} o
 */
export function clean(o) {
  const now = o.now ?? Date.now();
  const git = (/** @type {string[]} */ args, cwd = o.root, timeout = 60_000) => run('git', args, { cwd, timeout });
  const remote = o.remote ?? 'origin';
  /** @type {string[]} */
  const log = [];
  const act = (/** @type {string} */ what, /** @type {() => { ok: boolean, err: string }} */ fn) => {
    if (o.dryRun) {
      log.push(`убрала бы ${what}`);
      return true;
    }
    const r = fn();
    log.push(r.ok ? `убрала ${what}` : `не вышло: ${what} — ${r.err.split('\n')[0]}`);
    return r.ok;
  };

  // Пробный прогон ничего не трогает и здесь: fetch --prune двигает и удаляет refs/remotes вместе с их журналами.
  const fetched = o.dryRun ? true : git(['fetch', '--prune', '--quiet', remote], o.root, 180_000).ok;
  if (o.dryRun) log.push(`пробный прогон без git fetch: сверяю с ${remote} по последнему fetch`);
  else if (!fetched) log.push(`git fetch ${remote} не прошёл — ветки на GitHub сегодня не трогаю`);
  const base = `refs/remotes/${remote}/main`;
  if (!git(['rev-parse', '--verify', '--quiet', base]).ok) return [...log, `нет ${remote}/main — уборка пропущена`];
  const merged = (/** @type {string} */ rev) => git(['merge-base', '--is-ancestor', rev, base]).ok;
  // Коммиты из журнала ссылки, до которых не дойти ни из одной ветки, удалённой ветки или тега, и чьих правок нет в
  // origin/main: удалить ссылку — потерять их (останется только git fsck до сборки мусора). Коммит до rebase перед
  // пушем недостижим, но его правка уже в main под другим хешем — это не потеря: сверяем по patch-id (--cherry-pick).
  // Конфликт при rebase разрешён иначе — patch-id другой, и ссылка остаётся: ошибка в безопасную сторону.
  // Не удалось проверить — считаем, что потеря есть.
  const losesCommits = (/** @type {string[]} */ logArgs, /** @type {string} */ cwd) => {
    const shas = git(['log', '-g', '--format=%H', ...logArgs], cwd);
    if (!shas.ok) return true;
    if (!shas.out) return false;
    const lost = run('git', ['rev-list', '--stdin', '--not', '--branches', '--remotes', '--tags'], { cwd: o.root, input: `${shas.out}\n` });
    if (!lost.ok) return true;
    return lost.out.split('\n').filter(Boolean).some((sha) => {
      const own = git(['rev-list', '--cherry-pick', '--right-only', '--no-merges', `${base}...${sha}`]);
      return !own.ok || own.out !== '';
    });
  };
  // Незаконченный rebase, merge, cherry-pick, revert или bisect: его состояние живёт в папке git дерева.
  const unfinished = (/** @type {string} */ cwd) => {
    for (const [file, what] of [['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'],
      ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'], ['BISECT_LOG', 'bisect']]) {
      const p = git(['rev-parse', '--git-path', file], cwd);
      if (!p.ok) return 'git rev-parse не ответил';
      if (fs.existsSync(path.resolve(cwd, p.out))) return what;
    }
    return null;
  };

  const cwds = o.cwds === undefined ? processCwds() : o.cwds;

  // Основная папка: на main, без правок в отслеживаемых файлах и без своих коммитов, и в ней не стоит ни один процесс
  // (сборка или тесты увидели бы, как файлы меняются под ними) — подтянуть до origin/main.
  const mainStatus = git(['status', '--porcelain', '--untracked-files=no']);
  if (git(['symbolic-ref', '--quiet', '--short', 'HEAD']).out === 'main' && mainStatus.ok && !mainStatus.out
    && merged('HEAD') && git(['rev-parse', 'HEAD']).out !== git(['rev-parse', base]).out) {
    if (cwds !== null && !isBusy(cwds, o.root)) {
      act(`отставание основной папки (подтянула до ${remote}/main)`, () => git(['merge', '--ff-only', '--quiet', base]));
    } else if (o.dryRun) {
      // Пробный прогон из основной папки видит в ней свою же оболочку — пусть скажет, почему не подтянул бы.
      log.push(`оставила основную папку позади ${remote}/main: ${cwds === null ? 'lsof не ответил' : 'в ней работает процесс'}`);
    }
  }

  const listed = git(['worktree', 'list', '--porcelain']);
  const trees = listed.ok ? parseWorktrees(listed.out) : [];
  const checkedOut = new Set(trees.map((t) => t.branch).filter(Boolean));
  if (cwds === null) log.push('lsof не ответил — деревья не трогаю');
  else if (!listed.ok) log.push('git worktree list не ответил — деревья не трогаю');
  else {
    for (const t of trees.slice(1)) {
      if (t.bare || t.prunable || !fs.existsSync(t.path)) continue;
      const gitDir = git(['rev-parse', '--absolute-git-dir'], t.path);
      // Явно: при status.showUntrackedFiles=no в настройках git новые файлы не видны ни нам, ни `git worktree remove`.
      const status = git(['status', '--porcelain', '--untracked-files=all'], t.path);
      const ignored = git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'], t.path);
      const keptIgnored = ignored.ok ? ignored.out.split('\n').filter(Boolean).find((p) => !isRebuildable(p)) ?? null : 'git ls-files не ответил';
      const name = path.basename(t.path);
      // Пробный прогон говорит и почему дерево оставлено: иначе не видно, что уборка о нём думала.
      const keep = (/** @type {string} */ why) => {
        if (o.dryRun) log.push(`оставила дерево ${name}: ${why}`);
      };
      const cheap = {
        locked: t.locked, merged: merged(t.head), dirty: !status.ok || status.out !== '', inProgress: unfinished(t.path), keptIgnored,
        nested: trees.some((other) => other !== t && other.path.startsWith(`${t.path}/`)),
        busy: isBusy(cwds, t.path), lostCommits: false, lastActivity: 0,
      };
      // Дорогое (обход файлов, журнал HEAD) — только для дерева, которое прошло дешёвые проверки.
      const early = worktreeVerdict(cheap, now);
      if (early) {
        keep(early);
        continue;
      }
      const verdict = worktreeVerdict({
        ...cheap,
        lostCommits: losesCommits(['HEAD'], t.path),
        lastActivity: gitDir.ok && !touchedSince(t.path, now - IDLE_MS) ? lastGitActivity(gitDir.out) : now,
      }, now);
      if (verdict) {
        keep(verdict);
        continue;
      }
      // Большое дерево удаляется минутами: таймаут посреди оставил бы его наполовину.
      if (act(`дерево ${name} (влито, без правок, простаивало сутки)`, () => git(['worktree', 'remove', t.path], o.root, 15 * 60_000)) && t.branch) {
        checkedOut.delete(t.branch);
      }
    }
    // `git worktree prune` здесь не зовём: `worktree remove` убирает свои служебные данные сам, а prune без срока
    // стёр бы и запись дерева, чью папку перенесли (`mv`) или чей диск отключён, — вместе с журналом его HEAD, где
    // могут быть единственные следы коммитов. git сам уберёт такие записи через 3 месяца (gc.worktreePruneExpire),
    // а до того связь возвращает `git worktree repair`.
  }

  // Влитые ветки без дерева. Возраст — по журналу ветки (когда её двигали): ветка, только что созданная на старом
  // коммите, — не брошенная. Журнала нет — возраста не знаем, оставляем.
  for (const name of git(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads']).out.split('\n').filter(Boolean)) {
    const ref = `refs/heads/${name}`;
    if (name === 'main' || checkedOut.has(name) || !merged(ref)) continue;
    const moved = reflogTime(git(['log', '-g', '-1', '--date=unix', '--format=%gd', ref]).out);
    if (moved === null || now - moved < IDLE_MS || losesCommits([ref], o.root)) continue;
    act(`ветку ${name} (влита)`, () => git(['branch', '-D', '--', name]));
  }

  const pulls = o.openPullHeads === undefined ? openPullHeads(o.root) : o.openPullHeads;
  if (fetched && pulls === null) log.push('gh не ответил — ветки на GitHub сегодня не трогаю');
  if (fetched && pulls !== null) {
    const lease = [];
    const prefix = `refs/remotes/${remote}/`;
    for (const row of git(['for-each-ref', '--format=%(refname)%09%(objectname)', prefix]).out.split('\n').filter(Boolean)) {
      const [ref = '', sha = ''] = row.split('\t');
      const name = ref.slice(prefix.length);
      if (!name || name === 'HEAD' || name === 'main' || checkedOut.has(name) || pulls.includes(name)) continue;
      // Сколько ветка стоит на GitHub без изменений, видно только по нашему журналу origin/<ветка>: дата коммита
      // ничего не говорит — ветку могли запушить сегодня на старый коммит.
      const seen = reflogTime(git(['log', '-g', '-1', '--date=unix', '--format=%gd', ref]).out);
      // Удаление ветки на GitHub стирает и origin/<ветка> с её журналом: там могут быть единственные следы коммитов,
      // которые затёр force-push.
      if (seen === null || now - seen < IDLE_MS || !merged(sha) || losesCommits([ref], o.root)) continue;
      lease.push({ name, sha });
    }
    if (lease.length) {
      act(`ветки на GitHub (влиты): ${lease.map((b) => b.name).join(', ')}`, () => git([
        'push', '--quiet', '--atomic', ...lease.map((b) => `--force-with-lease=refs/heads/${b.name}:${b.sha}`), remote,
        ...lease.map((b) => `:refs/heads/${b.name}`),
      ], o.root, 180_000));
    }
  }

  if (o.docker !== false) cleanDocker(now, act);
  return log;
}

/** Ветки открытых PR — и откуда, и куда (удалить базу — закрыть PR): их не трогаем. gh не ответил — null. @param {string} root */
function openPullHeads(root) {
  const r = run('gh', ['pr', 'list', '--state', 'open', '--limit', '500', '--json', 'headRefName,baseRefName', '--jq', '.[] | .headRefName, .baseRefName'], { cwd: root, timeout: 60_000 });
  return r.ok ? r.out.split('\n').filter(Boolean) : null;
}

/** @param {number} now @param {(what: string, fn: () => { ok: boolean, err: string }) => unknown} act */
function cleanDocker(now, act) {
  if (!run('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 15_000 }).ok) return;
  const docker = (/** @type {string[]} */ args) => run('docker', args, { timeout: 120_000 });
  const lines = (/** @type {string} */ s) => s.split('\n').filter(Boolean);
  const json = (/** @type {string} */ s) => parseTime(JSON.parse(s || '""'));
  const label = 'com.docker.compose.project';
  const ps = docker(['ps', '-a', '-q', '--filter', `label=${label}`]);
  const vols = docker(['volume', 'ls', '-q', '--filter', `label=${label}`]);
  const nets = docker(['network', 'ls', '-q', '--filter', `label=${label}`]);
  // Не прочитали состояние целиком — не знаем, что живо, и ничего не трогаем.
  if (!ps.ok || !vols.ok || !nets.ok) return;
  const inspect = (/** @type {string[]} */ args, /** @type {string[]} */ ids) => (ids.length ? docker([...args, ...ids]) : { ok: true, out: '', failed: false, err: '' });
  const c = inspect(['inspect', '--format', `{{.Id}}\t{{.Name}}\t{{index .Config.Labels "${label}"}}\t{{.State.Status}}\t{{json .Created}}\t{{json .State.FinishedAt}}`], lines(ps.out));
  const v = inspect(['volume', 'inspect', '--format', `{{.Name}}\t{{index .Labels "${label}"}}\t{{json .CreatedAt}}`], lines(vols.out));
  const n = inspect(['network', 'inspect', '--format', `{{.Name}}\t{{index .Labels "${label}"}}\t{{json .Created}}\t{{len .Containers}}`], lines(nets.out));
  if (!c.ok || !v.ok || !n.ok) return;
  const plan = dockerPlan({
    now,
    containers: lines(c.out).map((l) => {
      const [id = '', name = '', project = '', state = '', created = '', finished = ''] = l.split('\t');
      // У ни разу не запущенного контейнера FinishedAt — 0001 год: возраст считаем и от создания.
      const at = [json(created), json(finished)].filter((t) => t !== null);
      return { id, name: name.replace(/^\//, ''), project, state, idleSince: at.length ? Math.max(...at) : null };
    }),
    volumes: lines(v.out).map((l) => { const [name = '', project = '', at = ''] = l.split('\t'); return { name, project, createdAt: json(at) }; }),
    networks: lines(n.out).map((l) => {
      const [name = '', project = '', at = '', count = '1'] = l.split('\t');
      return { name, project, createdAt: json(at), attached: Number(count) };
    }),
  });
  for (const name of plan.containers) act(`контейнер ${name}`, () => docker(['rm', name]));
  for (const name of plan.volumes) act(`том ${name}`, () => docker(['volume', 'rm', name]));
  for (const name of plan.networks) act(`сеть ${name}`, () => docker(['network', 'rm', name]));
}

/** Основная папка — та, чей .git общий для всех деревьев. @param {string} from */
export function mainRoot(from) {
  const common = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: from });
  return common.ok && common.out ? path.dirname(common.out) : null;
}

/** Взять замок: папка с pid владельца. Замок мёртвого процесса или старше получаса снимается атомарно. @param {string} lock */
export function takeLock(lock) {
  try {
    fs.mkdirSync(lock);
  } catch {
    let owner = 0;
    let age = 0;
    try {
      owner = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8'));
      age = Date.now() - fs.statSync(lock).mtimeMs;
    } catch {
      // pid ещё не записан: замок только что взяли — уважаем его, если он свежий.
      age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    }
    let alive = false;
    try {
      alive = owner > 0 && process.kill(owner, 0);
    } catch (e) {
      // EPERM — процесс есть, просто чужой: значит, жив.
      alive = /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
    }
    // pid известен — решает, жив ли владелец; pid ещё не записан — ждём полчаса. Уборка идёт минуты, так что замок
    // старше LOCK_MAX_MS брошен, даже если его pid жив: после перезагрузки номер мог достаться другому процессу.
    const stale = age >= LOCK_MAX_MS || (owner > 0 ? !alive : age >= LOCK_STALE_MS);
    if (!stale) return false;
    // Переименование атомарно: из двух сессий, решивших снять мёртвый замок, это получится только у одной.
    const grave = `${lock}.stale-${process.pid}`;
    try {
      fs.renameSync(lock, grave);
    } catch {
      return false;
    }
    // Между проверкой и переименованием замок могли снять и взять заново: тогда унесли чужой свежий — вернуть его.
    let moved = 0;
    try {
      moved = Number(fs.readFileSync(path.join(grave, 'pid'), 'utf8'));
    } catch {
      moved = 0;
    }
    if (moved !== owner) {
      try {
        fs.renameSync(grave, lock);
      } catch {
        // Место уже занято третьим — тот и уберёт; наша копия чужого замка не нужна.
        fs.rmSync(grave, { recursive: true, force: true });
      }
      return false;
    }
    fs.rmSync(grave, { recursive: true, force: true });
    try {
      fs.mkdirSync(lock);
    } catch {
      return false;
    }
  }
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  return true;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const self = fileURLToPath(import.meta.url);
  const root = mainRoot(path.dirname(self));
  if (!root) return;
  if (args.has('--detach')) {
    const rest = process.argv.slice(2).filter((a) => a !== '--detach');
    spawn(process.execPath, [self, ...rest], { cwd: root, detached: true, stdio: 'ignore' }).unref();
    return;
  }
  const gitDir = path.join(root, '.git');
  const tasks = path.join(path.dirname(root), 'agent-tasks');
  const logFile = fs.existsSync(tasks) ? path.join(tasks, 'autoclean.log') : path.join(gitDir, 'autoclean.log');
  const write = (/** @type {string[]} */ lines) => {
    const when = new Date().toISOString().slice(0, 19);
    if (lines.length) fs.appendFileSync(logFile, lines.map((l) => `${when} ${l}\n`).join(''));
  };
  const stamp = path.join(gitDir, 'autoclean.stamp');
  const lock = path.join(gitDir, 'autoclean.lock');
  const dryRun = args.has('--dry-run');
  if (!dryRun && !args.has('--force')) {
    const last = fs.statSync(stamp, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (Date.now() - last < RUN_EVERY_MS) return;
  }
  if (!takeLock(lock)) {
    if (dryRun) process.stdout.write('уборка уже идёт в другой сессии\n');
    return;
  }
  try {
    if (!dryRun) fs.writeFileSync(stamp, '');
    const lines = clean({ root, dryRun });
    if (dryRun) process.stdout.write(lines.length ? `${lines.join('\n')}\n` : 'убирать нечего\n');
    else write(lines);
  } catch (e) {
    const msg = `сбой уборки: ${e instanceof Error ? e.stack ?? e.message : String(e)}`;
    if (dryRun) process.stderr.write(`${msg}\n`);
    else write([msg]);
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
