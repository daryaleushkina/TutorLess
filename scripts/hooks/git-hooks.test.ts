// git-хуки commit-msg (автор — Даша, без подписей ИИ) и pre-push (гейт на уходящем коммите; без каркаса — пропуск)
// — во временном репозитории.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HOOKS = path.dirname(fileURLToPath(import.meta.url));
// Гейт, внутри которого идут эти тесты, и Actions задают свои GATE_* и GITHUB_* (GITHUB_ACTIONS, GATE_MUTATIONS_JOB…):
// хуки в тестах их видеть не должны, иначе в задании gate они шли бы другим путём, чем на Маке.
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GATE_|GITHUB_)/.test(name))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

function repo(email = 't@example.com') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-git-hooks-'));
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', `user.email=${email}`, ...args], { cwd: dir, encoding: 'utf8', env: ENV });
  git('init', '-q', '-b', 'main');
  git('config', 'core.hooksPath', HOOKS);
  const write = (file: string, text = 'x') => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  return { dir, git, write };
}

// gh в тестах — заглушка, а выражения --jq считает настоящий jq: так проверяются и сами выражения ci-verified. Ответы
// GitHub — JSON-файлы в папке GP_GH: runs-<коммит>.json — прогоны коммита; очередь runs-<коммит>.json.1, .2… — по
// файлу на каждый опрос состояния (последний остаётся); after-start-<коммит>.json — прогоны после gh workflow run;
// jobs-<номер>.json — задания прогона; файл broken — gh не отвечает; broken-view-<n> — n следующих чтений заданий
// падают (502). Вызовы — в calls.
const GH_STUB = `#!/bin/sh
echo "gh $*" >>"$GP_GH/calls"
[ -f "$GP_GH/broken" ] && exit 1
sub="$1 $2"
if [ "$sub" = 'run view' ]; then
  for f in "$GP_GH"/broken-view-*; do
    [ -f "$f" ] || continue
    n="\${f##*-}"
    rm "$f"
    [ "$n" -gt 1 ] && : >"$GP_GH/broken-view-$((n - 1))"
    echo "HTTP 502" >&2
    exit 1
  done
fi
id="\${3:-}"
expr=""
sha=""
ref=""
fields=""
job=""
log=""
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) expr="$2"; shift ;;
    --commit) sha="$2"; shift ;;
    --ref) ref="$2"; shift ;;
    --json) fields="$2"; shift ;;
    --job) job="$2"; shift ;;
    --log) log=1 ;;
  esac
  shift
done
case "$sub" in
  'run list')
    file="$GP_GH/runs-$sha.json"
    case "$fields" in *databaseId*)
      next="$(ls "$file".* 2>/dev/null | sort | head -1)"
      if [ -n "$next" ]; then mv "$next" "$file"; fi ;;
    esac
    [ -f "$file" ] || echo '[]' >"$file"
    exec jq -r "$expr" "$file" ;;
  'run view')
    if [ -n "$log" ]; then
      [ -f "$GP_GH/log-$job.txt" ] && cat "$GP_GH/log-$job.txt"
      exit 0
    fi
    exec jq -r "$expr" "$GP_GH/jobs-$id.json" ;;
  'workflow run')
    echo "remote:$ref:$(git --git-dir="$GP_GH_REMOTE" rev-parse -q --verify "refs/heads/$ref" || echo none)" >>"$GP_GH/calls"
    for f in "$GP_GH"/after-start-*.json; do
      if [ -f "$f" ]; then mv "$f" "$GP_GH/runs-\${f##*after-start-}"; fi
    done ;;
  *) echo "Неожиданный gh: $sub" >&2; exit 2 ;;
esac`;

type Run = { databaseId: number; status: string; conclusion: string; headBranch: string; url: string; updatedAt: string; createdAt: string; displayTitle?: string };
// Время — как отдаёт GitHub: без долей секунды (fromdateiso8601 их не читает).
const githubTime = (ms = Date.now()) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const ghRun = (id: number, status: 'completed' | 'in_progress' | 'queued', conclusion = '', headBranch = 'ci/x', updatedAt = githubTime(), createdAt = updatedAt): Run => ({
  databaseId: id, status, conclusion, headBranch, url: `https://github.com/o/r/actions/runs/${id}`, updatedAt, createdAt,
});
const ghJobs = (gate = 'success', e2e = gate, mutations = gate) => ({
  jobs: [
    { name: 'gate', conclusion: gate, databaseId: 70 }, { name: 'mutations', conclusion: mutations, databaseId: 71 },
    { name: 'e2e 1/2', conclusion: e2e, databaseId: 72 }, { name: 'e2e 2/2', conclusion: e2e, databaseId: 73 }, { name: 'release', conclusion: 'skipped', databaseId: 74 },
  ],
});

/** Репозиторий с удалённым (голым) origin и заглушкой gh. */
function ciRepo(files: string[] = ['README.md']) {
  const r = repo();
  const remote = `${r.dir}.remote.git`;
  spawnSync('git', ['init', '-q', '--bare', remote], { env: ENV });
  r.git('remote', 'add', 'origin', remote);
  for (const file of files) r.write(file);
  r.git('add', '.');
  r.git('commit', '-q', '-m', 'Начало');
  const sha = r.git('rev-parse', 'HEAD').stdout.trim();
  const gh = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-gh-'));
  fs.mkdirSync(path.join(gh, 'bin'));
  fs.writeFileSync(path.join(gh, 'bin/gh'), GH_STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(gh, 'calls'), '');
  const json = (file: string, value: unknown) => fs.writeFileSync(path.join(gh, file), JSON.stringify(value));
  // Гейт, внутри которого идут эти тесты, может сам идти с GATE_CI=local, GATE_CI_RUN или GATE_APPLE_MODE: здесь они
  // не должны решать, по какому пути идёт pre-push (внешнее ревью).
  const { GATE_CI: _ci, GATE_CI_RUN: _run, GATE_APPLE_MODE: _apple, GATE_BASE: _base, GATE_E2E: _e2e, ...outer } = ENV;
  const env = { ...outer, GATE_CI: 'actions', PATH: `${path.join(gh, 'bin')}:${process.env.PATH ?? ''}`, GP_GH: gh, GP_GH_REMOTE: remote, CI_VERIFIED_POLL: '0' };
  const prePush = (extra: Record<string, string> = {}, base = '0000000000000000000000000000000000000000') =>
    spawnSync(path.join(HOOKS, 'pre-push'), ['origin', remote], {
      cwd: r.dir, encoding: 'utf8', env: { ...env, ...extra }, input: `refs/heads/main ${sha} refs/heads/main ${base}\n`,
    });
  const calls = () => fs.readFileSync(path.join(gh, 'calls'), 'utf8');
  const remoteRef = (ref: string) => spawnSync('git', ['--git-dir', remote, 'rev-parse', '-q', '--verify', `refs/heads/${ref}`], { encoding: 'utf8', env: ENV }).stdout.trim();
  return { ...r, remote, sha, gh, json, env, prePush, calls, remoteRef, ciBranch: `ci/${sha.slice(0, 12)}` };
}

describe('commit-msg', () => {
  // Автор передаётся так же, как его передаёт хуку git commit, — иначе хук возьмёт глобальный конфиг машины
  // (в облаке это «Claude») и тест будет зависеть от того, где его запустили.
  const check = (message: string, email = 't@example.com') => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-msg-')), 'MSG');
    fs.writeFileSync(file, message);
    return spawnSync(path.join(HOOKS, 'commit-msg'), [file], {
      encoding: 'utf8',
      env: { ...ENV, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: email },
    });
  };

  it.each([
    'Задания: разбор ответа\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>',
    'Fix\n\nco-authored-by: Someone <noreply@anthropic.com>',
    'Fix\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)',
    'Fix\n\nClaude-Session: https://claude.ai/code/session_1',
    'Fix\n\nсм. claude.ai/code',
    'Fix\n\nCo-authored-by: Codex <codex@openai.com>',
    'Fix\n\nGenerated with Codex',
  ])('отклоняет подпись: %s', (message) => {
    const r = check(message);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('подпись ИИ-ассистента');
    expect(r.stderr).toMatch(/^ {2}\d+: /m);
  });

  it.each([
    'Задания: разбор ответа по @username',
    'Fix\n\nCo-Authored-By: Darya <darya@example.com>',
    'Сгенерировано скриптом\n\nGenerated with pnpm bot:setup',
    // Комментарии git и всё ниже «ножниц» в коммит не попадают.
    'Fix\n# Co-Authored-By: Claude <noreply@anthropic.com>',
    'Fix\n# ------------------------ >8 ------------------------\n+Co-Authored-By: Claude <noreply@anthropic.com>',
  ])('пропускает: %s', (message) => {
    expect(check(message).status).toBe(0);
  });

  it('автор Claude — отклоняет даже чистое сообщение', () => {
    const r = check('Задания: разбор ответа', 'noreply@anthropic.com');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('автор коммита — Claude');
  });

  it('нет файла сообщения — не мешает', () => {
    expect(spawnSync(path.join(HOOKS, 'commit-msg'), ['/nonexistent/MSG']).status).toBe(0);
  });
});

describe('git commit с хуками проекта', () => {
  it('обычный коммит проходит', () => {
    const { git, write } = repo();
    write('src/a.ts');
    git('add', '.');
    const r = git('commit', '-q', '-m', 'Обычная правка');
    expect(r.status, r.stderr).toBe(0);
  });

  it('подпись ИИ в сообщении — коммит отклонён', () => {
    const { git, write } = repo();
    write('src/a.ts');
    git('add', '.');
    const r = git('commit', '-q', '-m', 'Правка\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('подпись ИИ-ассистента');
  });

  it('автор Claude — коммит отклонён с подсказкой, как поставить Дашу', () => {
    const { git, write } = repo('noreply@anthropic.com');
    write('src/a.ts');
    git('add', '.');
    const r = git('commit', '-q', '-m', 'Обычная правка');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('автор коммита — Claude');
    expect(r.stderr).toContain('git config user.email 15678175+daryaleushkina@users.noreply.github.com');
  });

  it('.claude/skills и .mcp.json коммитятся: скиллы правятся по просьбе Даши, запрета нет', () => {
    const { git, write } = repo();
    write('.claude/skills/x/SKILL.md');
    write('.mcp.json');
    git('add', '.');
    const r = git('commit', '-q', '-m', 'Скиллы');
    expect(r.status, r.stderr).toBe(0);
  });
});

describe('pre-push', () => {
  const push = (dir: string, sha: string) =>
    spawnSync(path.join(HOOKS, 'pre-push'), ['origin', 'x'], {
      cwd: dir,
      encoding: 'utf8',
      env: ENV,
      input: `refs/heads/main ${sha} refs/heads/main 0000000000000000000000000000000000000000\n`,
    });

  it('GATE_CI=local без каркаса (ни server/go.mod, ни package.json) — гейт проверять нечего, Actions не спрашивается', () => {
    const c = ciRepo();
    const r = c.prePush({ GATE_CI: 'local' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('каркаса нет');
    expect(c.calls()).toBe('');
  });

  // Бэкенд и веб в репозитории есть: пойди они на Маке — гейт упал бы (нет Go-модуля и зависимостей веба).
  it('Actions зелёный на этом коммите — бэкенд и веб на Маке не идут, пуск, ветки ci/* не появляется', () => {
    const c = ciRepo(['server/go.mod', 'package.json']);
    c.json(`runs-${c.sha}.json`, [ghRun(7, 'completed', 'success')]);
    c.json('jobs-7.json', ghJobs());
    const r = c.prePush();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('бэкенд, веб и e2e — в Actions на этом коммите (https://github.com/o/r/actions/runs/7)');
    expect(r.stderr).toContain('pre-push: Actions зелёный — https://github.com/o/r/actions/runs/7');
    expect(c.calls()).not.toContain('workflow run');
    expect(c.remoteRef(c.ciBranch)).toBe('');
  });

  // Выжившие мутанты до 25.12 и тесты-дубли пуш не останавливают — автор видит их на экране, а не только в журнале.
  it('зелёный прогон — строки мутаций и проверки изменений из журналов gate и mutations на экране', () => {
    const c = ciRepo(['server/go.mod', 'package.json']);
    c.json(`runs-${c.sha}.json`, [ghRun(7, 'completed', 'success')]);
    c.json('jobs-7.json', ghJobs());
    fs.writeFileSync(path.join(c.gh, 'log-71.txt'), [
      'mutations\tМутации\t2026-12-20T10:00:00.1Z gate: мутации — выжили 1 из 3 проверенных строк',
      'mutations\tМутации\t2026-12-20T10:00:00.2Z прочее из журнала',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(c.gh, 'log-70.txt'), 'gate\tГейт\t2026-12-20T10:00:00.3Z gate: изменения — покрыто 95.00% изменённых строк\n');
    const r = c.prePush();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('pre-push: из Actions —\n  gate: изменения — покрыто 95.00% изменённых строк\n  gate: мутации — выжили 1 из 3 проверенных строк\n');
    expect(r.stderr).not.toContain('прочее из журнала');
  });

  it('прогон без задания mutations — не зелёный: мутации обязаны пройти и в Actions', () => {
    const c = ciRepo();
    c.json(`runs-${c.sha}.json`, [ghRun(9, 'completed', 'success')]);
    c.json('jobs-9.json', { jobs: ghJobs().jobs.filter((j) => j.name !== 'mutations') });
    const r = c.prePush();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Actions на этом коммите красный');
  });

  // С перехода мутаций в блок прогон, проверивший их ещё предупреждением, коммит в main не пускает.
  it('прогон, начатый до перехода мутаций в блок, после перехода не в счёт — хук запускает новый', () => {
    const c = ciRepo(['server/go.mod', 'package.json']);
    const hour = 3600_000;
    c.json(`runs-${c.sha}.json`, [ghRun(5, 'completed', 'success', 'ci/x', githubTime(Date.now() - 2 * hour))]);
    c.json('jobs-5.json', ghJobs());
    c.json(`after-start-${c.sha}.json`, [ghRun(6, 'completed', 'success', c.ciBranch)]);
    c.json('jobs-6.json', ghJobs());
    const r = c.prePush({ CI_VERIFIED_MUTATIONS_BLOCK_FROM: githubTime(Date.now() - hour) });
    expect(r.status, r.stderr).toBe(0);
    expect(c.calls()).toContain(`gh workflow run deploy.yml --ref ${c.ciBranch}`);
    expect(r.stderr).toContain('Actions зелёный — https://github.com/o/r/actions/runs/6');
  });

  // Покрытие изменённых строк и мутации зависят от базы: прогон коммита против другой вершины main не в счёт.
  it('прогон коммита против другой базы не засчитывается — новый запуск Deploy с этой базой', () => {
    const c = ciRepo(['server/go.mod', 'package.json']);
    const base = c.sha;
    c.write('next.txt');
    c.git('add', '.');
    c.git('commit', '-q', '-m', 'Следом');
    const sha = c.git('rev-parse', 'HEAD').stdout.trim();
    const ciBranch = `ci/${sha.slice(0, 12)}`;
    c.json(`runs-${sha}.json`, [{ ...ghRun(11, 'completed', 'success'), displayTitle: `Проверка ${sha} против ${'a'.repeat(40)}` }]);
    c.json('jobs-11.json', ghJobs());
    c.json(`after-start-${sha}.json`, [{ ...ghRun(12, 'completed', 'success', ciBranch), displayTitle: `Проверка ${sha} против ${base}` }]);
    c.json('jobs-12.json', ghJobs());
    const r = spawnSync(path.join(HOOKS, 'pre-push'), ['origin', c.remote], {
      cwd: c.dir, encoding: 'utf8', env: c.env, input: `refs/heads/main ${sha} refs/heads/main ${base}\n`,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(c.calls()).toContain(`gh workflow run deploy.yml --ref ${ciBranch} -f base=${base}`);
    expect(r.stderr).toContain('Actions зелёный — https://github.com/o/r/actions/runs/12');
  });

  it('вершины main с GitHub здесь нет или пуш её не продолжает — отказ до Actions и гейта на Маке', () => {
    const c = ciRepo();
    const missing = c.prePush({}, 'f'.repeat(40));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('pre-push: вершины main на GitHub (ffffffffffff) здесь нет — git fetch origin');
    expect(c.calls()).toBe('');
    // Ветка в стороне от вершины main: GitHub отказал бы как non-fast-forward.
    c.git('checkout', '-q', '-b', 'side', 'HEAD');
    c.write('other.txt');
    c.git('add', '.');
    c.git('commit', '-q', '-m', 'Другая вершина');
    const tip = c.git('rev-parse', 'HEAD').stdout.trim();
    c.git('checkout', '-q', '-');
    const apart = c.prePush({}, tip);
    expect(apart.status).toBe(1);
    expect(apart.stderr).toContain('пуш не продолжает main на GitHub');
    expect(c.calls()).toBe('');
  });

  // Бэкенд и веб в репозитории есть, а модуля Go и зависимостей нет: пошли бы на Маке — гейт упал бы. Пришедший из
  // окружения GATE_CI_RUN их бы молча пропустил.
  it('GATE_CI=local и GATE_CI_RUN из окружения — гейт всё равно целиком на Маке', () => {
    const c = ciRepo(['server/go.mod', 'package.json']);
    const r = c.prePush({ GATE_CI: 'local', GATE_CI_RUN: 'https://github.com/o/r/actions/runs/1' });
    expect(r.stderr).not.toContain('в Actions на этом коммите');
    expect(r.status).toBe(1);
  });

  it('прогона нет — хук отправляет коммит веткой ci/<коммит>, запускает на ней Deploy, ждёт зелёного и убирает ветку', () => {
    const c = ciRepo(['server/go.mod', 'package.json']);
    c.json(`after-start-${c.sha}.json`, [ghRun(8, 'completed', 'success', c.ciBranch)]);
    c.json('jobs-8.json', ghJobs());
    const r = c.prePush();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain(`ветка ${c.ciBranch}`);
    // Ветка уже на GitHub, когда Deploy запускается: иначе ему нечего было бы проверять.
    expect(c.calls()).toContain(`gh workflow run deploy.yml --ref ${c.ciBranch}`);
    expect(c.calls()).toContain(`remote:${c.ciBranch}:${c.sha}`);
    expect(r.stderr).toContain('Actions зелёный — https://github.com/o/r/actions/runs/8');
    expect(c.remoteRef(c.ciBranch)).toBe('');
  });

  it('Actions на этом коммите красный — отказ сразу, гейт на Маке не идёт', () => {
    const c = ciRepo();
    c.json(`runs-${c.sha}.json`, [ghRun(9, 'completed', 'failure')]);
    const r = c.prePush();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Actions на этом коммите красный — https://github.com/o/r/actions/runs/9');
    expect(r.stderr).not.toContain('pre-push: гейт для');
  });

  it('Actions ещё идёт — гейт на Маке, потом ожидание; зелёный итог — пуск', () => {
    const c = ciRepo();
    c.json(`runs-${c.sha}.json.1`, [ghRun(10, 'in_progress')]);
    c.json(`runs-${c.sha}.json.2`, [ghRun(10, 'in_progress')]);
    c.json(`runs-${c.sha}.json.3`, [ghRun(10, 'completed', 'success')]);
    c.json('jobs-10.json', ghJobs());
    const r = c.prePush();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr.indexOf('pre-push: гейт для')).toBeLessThan(r.stderr.indexOf('ci-verified: жду Actions'));
    expect(r.stderr).toContain('Actions зелёный — https://github.com/o/r/actions/runs/10');
  });

  it('Actions краснеет, пока шёл гейт на Маке — отказ с адресом прогона, ветка ci/* остаётся для перезапуска', () => {
    const c = ciRepo();
    c.json(`after-start-${c.sha}.json`, [ghRun(11, 'completed', 'success', c.ciBranch)]);
    c.json('jobs-11.json', ghJobs('success', 'failure'));
    const r = c.prePush();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Actions не зелёный — https://github.com/o/r/actions/runs/11');
    expect(c.remoteRef(c.ciBranch)).toBe(c.sha);
  });

  it('Deploy так и не появился — отказ, а не вечное ожидание', () => {
    const c = ciRepo();
    const r = c.prePush();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`прогона Deploy на коммите ${c.sha} нет`);
  });

  it('gh не отвечает — отказ с подсказкой GATE_CI=local', () => {
    const c = ciRepo();
    fs.writeFileSync(path.join(c.gh, 'broken'), '');
    const r = c.prePush();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('gh не ответил');
    expect(r.stderr).toContain('GATE_CI=local git push');
  });

  it('нет gh — отказ с подсказкой GATE_CI=local', () => {
    const c = ciRepo();
    // Только то, что нужно самому хуку до вопроса к Actions: gh нет нигде, и в Actions (/usr/bin/gh) тоже.
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-no-gh-'));
    for (const tool of ['git', 'sh', 'dirname', 'grep']) {
      const real = ['/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin'].map((dir) => path.join(dir, tool)).find((file) => fs.existsSync(file));
      if (real) fs.symlinkSync(real, path.join(bin, tool));
    }
    const r = c.prePush({ PATH: bin });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('нет gh');
    expect(r.stderr).toContain('GATE_CI=local git push');
  });

  it('в main уходит не текущий HEAD — отказ: гейт проверил бы другой коммит', () => {
    const { dir, git, write } = repo();
    write('a.txt');
    git('add', '.');
    git('commit', '-q', '-m', 'Первый');
    const first = git('rev-parse', 'HEAD').stdout.trim();
    write('b.txt');
    git('add', '.');
    git('commit', '-q', '-m', 'Второй');
    const r = push(dir, first);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('не текущий HEAD');
  });

  it('незакоммиченные изменения — отказ: в гейт попало бы не то, что в коммите', () => {
    const { dir, git, write } = repo();
    write('a.txt');
    git('add', '.');
    git('commit', '-q', '-m', 'Первый');
    write('a.txt', 'changed');
    const r = push(dir, git('rev-parse', 'HEAD').stdout.trim());
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('незакоммиченные изменения');
  });

  it('пуш не в main — молча пропускает', () => {
    const { dir } = repo();
    const r = spawnSync(path.join(HOOKS, 'pre-push'), ['origin', 'x'], {
      cwd: dir,
      encoding: 'utf8',
      env: ENV,
      input: 'refs/heads/feature abc refs/heads/feature 0000000000000000000000000000000000000000\n',
    });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
  });
});

describe('apple-touched — нужна ли в гейте часть Apple', () => {
  const touched = (dir: string, ...base: string[]) =>
    spawnSync('sh', [path.join(HOOKS, 'apple-touched'), ...base], { cwd: dir, encoding: 'utf8', env: ENV }).status;

  // База — то, что уже лежит в main на GitHub; дальше — коммит, который уходит.
  // project.yml берёт к себе файл сервера ресурсом тестов — как настоящий (набор разработки для снимков).
  const PROJECT = 'targets:\n  GrePrepTests:\n    sources:\n      - path: ../../server/internal/devseed/questions.json\n        buildPhase: resources\n';
  const history = (file: string) => {
    const { dir, git, write } = repo();
    write('apps/apple/project.yml', PROJECT);
    write('docs/HANDOFF.md');
    git('add', '.');
    git('commit', '-q', '-m', 'База');
    const base = git('rev-parse', 'HEAD').stdout.trim();
    write(file, file === 'apps/apple/project.yml' ? `${PROJECT}# новое\n` : 'новое');
    git('add', '.');
    git('commit', '-q', '-m', 'Правка');
    return { dir, git, write, base };
  };

  // Код выхода и режим, который печатает apple-touched.
  const mode = (dir: string, ...base: string[]) => {
    const r = spawnSync('sh', [path.join(HOOKS, 'apple-touched'), ...base], { cwd: dir, encoding: 'utf8', env: ENV });
    return `${r.status}:${r.stdout.trim()}`;
  };

  it.each(['docs/HANDOFF.md', 'server/main.go', 'server/internal/devseed/seed.go', 'compose.yaml'])('задет только %s — часть Apple можно пропустить', (file) => {
    const { dir, base } = history(file);
    expect(touched(dir, base)).toBe(1);
    expect(mode(dir, base)).toBe('1:');
  });

  // Решение Даши 13.12.2026: сценарии UI — только при правке самого приложения.
  it.each(['apps/apple/GrePrep/App.swift', 'apps/apple/GrePrepUITests/AppFlowTests.swift', 'apps/apple/project.yml',
    'apps/apple/Packages/GPAPI/Sources/GPAPI/Support/GPAPIClient.swift', 'scripts/hooks/gate-apple', 'scripts/hooks/sim-devices'])(
    'задет %s — полный режим',
    (file) => {
      const { dir, base } = history(file);
      expect(mode(dir, base)).toBe('0:full');
    },
  );

  // Внешнее ревью: ресурс тестов Apple из server/ (набор разработки) меняет снимки — лёгкий режим, а не пропуск.
  it.each(['api/openapi.yaml', 'apps/apple/Packages/GPAPI/Sources/GPAPI/Generated/Client.swift', 'design/tokens/src/x.json',
    'scripts/hooks/gate', 'tools/dev/native-contract.py', 'server/internal/devseed/questions.json'])(
    'задет только %s — лёгкий режим',
    (file) => {
      const { dir, base } = history(file);
      expect(mode(dir, base)).toBe('0:light');
    },
  );

  it('договор вместе с приложением — полный режим', () => {
    const { dir, git, write, base } = history('api/openapi.yaml');
    write('apps/apple/GrePrep/App.swift', 'новое');
    git('add', '.');
    git('commit', '-q', '-m', 'Ещё правка');
    expect(mode(dir, base)).toBe('0:full');
  });

  it('нет базы, нулевая или незнакомая база — полный режим', () => {
    const { dir } = history('docs/HANDOFF.md');
    expect(mode(dir)).toBe('0:full');
    expect(mode(dir, '0000000000000000000000000000000000000000')).toBe('0:full');
    expect(mode(dir, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef')).toBe('0:full');
  });

  it('pre-push с одними документами — гейт пропускает часть Apple и говорит об этом', () => {
    const { dir, git, base } = history('docs/HANDOFF.md');
    const head = git('rev-parse', 'HEAD').stdout.trim();
    const r = spawnSync(path.join(HOOKS, 'pre-push'), ['origin', 'x'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...ENV, GATE_CI: 'local' },
      input: `refs/heads/main ${head} refs/heads/main ${base}\n`,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('Apple — пропущен');
  });
});

describe('android-touched — нужна ли в гейте часть Android', () => {
  const touched = (dir: string, ...base: string[]) =>
    spawnSync('sh', [path.join(HOOKS, 'android-touched'), ...base], { cwd: dir, encoding: 'utf8', env: ENV }).status;

  const history = (file: string) => {
    const { dir, git, write } = repo();
    write('apps/android/settings.gradle.kts');
    write('docs/HANDOFF.md');
    git('add', '.');
    git('commit', '-q', '-m', 'База');
    const base = git('rev-parse', 'HEAD').stdout.trim();
    write(file, 'новое');
    git('add', '.');
    git('commit', '-q', '-m', 'Правка');
    return { dir, git, base };
  };

  it.each(['docs/HANDOFF.md', 'server/main.go', 'apps/apple/GrePrep/App.swift'])(
    'задет только %s — часть Android можно пропустить',
    (file) => {
      const { dir, base } = history(file);
      expect(touched(dir, base)).toBe(1);
    },
  );

  it.each(['apps/android/app/build.gradle.kts', 'api/openapi.yaml', 'design/tokens/src/x.json', 'scripts/hooks/gate'])(
    'задет %s — проверять',
    (file) => {
      const { dir, base } = history(file);
      expect(touched(dir, base)).toBe(0);
    },
  );

  it('нет базы, нулевая или незнакомая база — проверять всё', () => {
    const { dir } = history('docs/HANDOFF.md');
    expect(touched(dir)).toBe(0);
    expect(touched(dir, '0000000000000000000000000000000000000000')).toBe(0);
    expect(touched(dir, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef')).toBe(0);
  });

  it('pre-push с одними документами — гейт пропускает часть Android и говорит об этом', () => {
    const { dir, git, base } = history('docs/HANDOFF.md');
    const head = git('rev-parse', 'HEAD').stdout.trim();
    const r = spawnSync(path.join(HOOKS, 'pre-push'), ['origin', 'x'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...ENV, GATE_CI: 'local' },
      input: `refs/heads/main ${head} refs/heads/main ${base}\n`,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('Android — пропущен');
  });
});

describe('ci-verified — прогон Deploy на коммите', () => {
  const state = (c: ReturnType<typeof ciRepo>) =>
    spawnSync('sh', [path.join(HOOKS, 'ci-verified'), 'state', c.sha], { cwd: c.dir, encoding: 'utf8', env: c.env }).stdout.trim();

  it('зелёный прогон main не в счёт: на main Deploy проверенного коммита сам ничего не проверяет', () => {
    const c = ciRepo();
    c.json(`runs-${c.sha}.json`, [ghRun(1, 'completed', 'success', 'main')]);
    c.json('jobs-1.json', ghJobs());
    expect(state(c)).toBe('none');
  });

  it.each([
    ['пропущены', ghJobs('skipped')],
    ['отменён шард', ghJobs('success', 'cancelled')],
    ['без e2e', { jobs: [{ name: 'gate', conclusion: 'success' }] }],
    ['без gate', { jobs: [{ name: 'e2e 1/1', conclusion: 'success' }] }],
  ])('прогон «success», но gate и e2e не все зелёные (%s) — не проверка', (_name, jobs) => {
    const c = ciRepo();
    c.json(`runs-${c.sha}.json`, [ghRun(2, 'completed', 'success')]);
    c.json('jobs-2.json', jobs);
    expect(state(c)).toBe('red https://github.com/o/r/actions/runs/2');
  });

  // Внешнее ревью: 502 при чтении заданий объявлял зелёный прогон красным, и пуш проверенного коммита отменялся.
  it('задания прогона не прочитались — «gh не ответил» (код 2), а не красный', () => {
    const c = ciRepo();
    c.json(`runs-${c.sha}.json`, [ghRun(6, 'completed', 'success')]);
    c.json('jobs-6.json', ghJobs());
    fs.writeFileSync(path.join(c.gh, 'broken-view-1'), '');
    const r = spawnSync('sh', [path.join(HOOKS, 'ci-verified'), 'state', c.sha], { cwd: c.dir, encoding: 'utf8', env: c.env });
    expect(r.status).toBe(2);
    expect(r.stdout.trim()).toBe('');
    expect(state(c)).toBe('green https://github.com/o/r/actions/runs/6');
  });

  it('pre-push: сбой чтения заданий во время ожидания — повторный опрос, пуск по зелёному', () => {
    const c = ciRepo();
    c.json(`runs-${c.sha}.json.1`, [ghRun(12, 'in_progress')]);
    c.json(`runs-${c.sha}.json.2`, [ghRun(12, 'completed', 'success')]);
    c.json('jobs-12.json', ghJobs());
    fs.writeFileSync(path.join(c.gh, 'broken-view-2'), '');
    const r = c.prePush();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('Actions зелёный — https://github.com/o/r/actions/runs/12');
  });

  it('зелёный главнее идущего, идущий — красного', () => {
    const c = ciRepo();
    c.json(`runs-${c.sha}.json`, [ghRun(3, 'completed', 'failure'), ghRun(4, 'in_progress'), ghRun(5, 'completed', 'success')]);
    c.json('jobs-5.json', ghJobs());
    expect(state(c)).toBe('green https://github.com/o/r/actions/runs/5');
    c.json(`runs-${c.sha}.json`, [ghRun(3, 'completed', 'failure'), ghRun(4, 'queued')]);
    expect(state(c)).toBe('pending https://github.com/o/r/actions/runs/4');
  });

  it('gc убирает ветки ci/* с законченными прогонами суточной давности — и только их', () => {
    const c = ciRepo();
    const day = githubTime(Date.now() - 25 * 3600 * 1000);
    const commits: Record<string, string> = {};
    for (const name of ['old', 'fresh', 'running', 'norun', 'current']) {
      c.write(`${name}.txt`);
      c.git('add', '.');
      c.git('commit', '-q', '-m', name);
      commits[name] = c.git('rev-parse', 'HEAD').stdout.trim();
      c.git('push', '-q', 'origin', `HEAD:refs/heads/ci/${name}`);
    }
    c.json(`runs-${commits.old}.json`, [ghRun(1, 'completed', 'failure', 'ci/old', day)]);
    c.json(`runs-${commits.fresh}.json`, [ghRun(2, 'completed', 'failure', 'ci/fresh')]);
    c.json(`runs-${commits.running}.json`, [ghRun(3, 'in_progress', '', 'ci/running', day)]);
    c.json(`runs-${commits.current}.json`, [ghRun(4, 'completed', 'failure', 'ci/current', day)]);
    const r = spawnSync('sh', [path.join(HOOKS, 'ci-verified'), 'gc', 'origin', commits.current!], { cwd: c.dir, encoding: 'utf8', env: c.env });
    expect(r.status, r.stderr).toBe(0);
    expect(c.remoteRef('ci/old')).toBe('');
    for (const name of ['fresh', 'running', 'norun', 'current']) expect(c.remoteRef(`ci/${name}`), name).toBe(commits[name]);
  });
});
