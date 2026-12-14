// Диспетчер охраны TutorLess из настроек пользователя (tutorless-guard.mjs) и его установщик (install.sh).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { matcherCovers } from './tutorless-guard.mjs';

const GUARD = fileURLToPath(new URL('./tutorless-guard.mjs', import.meta.url));
const INSTALL = fileURLToPath(new URL('./install.sh', import.meta.url));
const REPO_HOOKS = fileURLToPath(new URL('../../../.claude/hooks', import.meta.url));
const ORIGIN = 'https://github.com/daryaleushkina/TutorLess.git';
// Каждый случай — несколько процессов (node, git): под нагрузкой гейта 5 с по умолчанию мало (s6/correctness.md, находка 5).
const SLOW = { timeout: 20_000 };

// Подменный хук: показывает, что ему передали, и выходит с кодом из входа (tool_input.exit).
const FAKE_HOOK = (name: string) => `let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  const input = JSON.parse(raw);
  process.stdout.write(JSON.stringify({ hook: '${name}', dir: process.env.CLAUDE_PROJECT_DIR, input }));
  process.stderr.write('${name}: stderr');
  process.exit(Number(input.tool_input?.exit ?? 0));
});
`;

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}
interface FakeOut {
  hook: string;
  dir: string;
  input: { cwd?: string; tool_input?: Record<string, unknown> };
}

let tmp = '';
let parent = '';
const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8' });
function checkout(dir: string, origin: string | null, hooks: 'fake' | 'real' | 'none' = 'fake'): string {
  fs.mkdirSync(path.join(dir, '.claude/hooks'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# правила\n');
  if (hooks === 'fake') {
    for (const name of ['block-no-verify', 'protect-gates']) fs.writeFileSync(path.join(dir, `.claude/hooks/${name}.mjs`), FAKE_HOOK(name));
  }
  if (hooks === 'real') fs.cpSync(REPO_HOOKS, path.join(dir, '.claude/hooks'), { recursive: true });
  git('init', '-q', dir);
  if (origin) git('-C', dir, 'remote', 'add', 'origin', origin);
  return fs.realpathSync.native(dir);
}
function guard(hook: string, input: object | string, env: Record<string, string> = {}): Ran {
  const r = spawnSync(process.execPath, [GUARD, hook], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: tmp, ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const fake = (r: Ran): FakeOut => JSON.parse(r.stdout) as FakeOut;
const bash = (cwd: string, command: string, exit = 0) => ({ cwd, tool_name: 'Bash', tool_input: { command, exit } });
const edit = (cwd: string, file_path: string) => ({ cwd, tool_name: 'Edit', tool_input: { file_path, old_string: 'a', new_string: 'b' } });

let main = '';
let sibling = '';
let other = '';
let content = '';
beforeAll(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tutorless-guard-')));
  // Как ~/work/tutorless: сама не репозиторий, внутри основная папка TutorLess и деревья задач рядом.
  parent = path.join(tmp, 'tutorless');
  main = checkout(path.join(parent, 'TutorLess'), ORIGIN);
  sibling = checkout(path.join(parent, 'TutorLess-fix-x'), 'git@github.com:daryaleushkina/TutorLess.git');
  content = checkout(path.join(parent, 'TutorLess-content'), 'https://github.com/daryaleushkina/TutorLess-content.git');
  other = checkout(path.join(tmp, 'other-project'), 'https://github.com/daryaleushkina/other.git');
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('tutorless-guard: находит checkout TutorLess и запускает его хук', SLOW, () => {
  it('сессия из папки-родителя деревьев: берётся дочерний TutorLess, вход и код выхода — как у хука', () => {
    const r = guard('block-no-verify', bash(parent, 'git push --no-verify', 2), { CLAUDE_PROJECT_DIR: parent });
    expect(r.status).toBe(2);
    expect(r.stderr).toBe('block-no-verify: stderr');
    const out = fake(r);
    expect(out).toMatchObject({ hook: 'block-no-verify', dir: main });
    expect(out.input).toMatchObject({ cwd: parent, tool_input: { command: 'git push --no-verify' } });
  });

  it('Edit: корень — по пути файла (соседнее дерево), даже если файла ещё нет', () => {
    const r = guard('protect-gates', edit(main, path.join(sibling, 'scripts/hooks/new-hook')));
    expect([r.status, fake(r).hook, fake(r).dir]).toEqual([0, 'protect-gates', sibling]);
  });

  it('Bash: cd <путь> в начале команды, абсолютный путь в команде, путь относительно cwd', () => {
    expect(fake(guard('protect-gates', bash(other, `cd ${sibling} && sed -i '' s/a/b/ scripts/hooks/gate`))).dir).toBe(sibling);
    expect(fake(guard('protect-gates', bash(tmp, `cp /tmp/x ${sibling}/scripts/hooks/gate`))).dir).toBe(sibling);
    expect(fake(guard('protect-gates', bash(parent, 'chmod -x TutorLess-fix-x/scripts/hooks/pre-push'))).dir).toBe(sibling);
    expect(fake(guard('block-no-verify', bash(sibling, 'git push'))).dir).toBe(sibling);
  });

  it('cd в чужой репозиторий в начале команды — не TutorLess, хоть cwd и в нём', () => {
    expect(guard('block-no-verify', bash(main, `cd ${other} && git push --no-verify`, 2))).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  it('чужие проекты не трогает: другой origin, TutorLess-content, папка вне git', () => {
    for (const cwd of [other, content, os.tmpdir()]) {
      expect(guard('block-no-verify', bash(cwd, 'git push --no-verify', 2))).toEqual({ status: 0, stdout: '', stderr: '' });
    }
    expect(guard('protect-gates', edit(other, path.join(other, 'scripts/hooks/gate')))).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  it('checkout без хуков в .claude/hooks — не тот TutorLess', () => {
    const bare = checkout(path.join(tmp, 'bare', 'TutorLess'), ORIGIN, 'none');
    expect(guard('block-no-verify', bash(bare, 'git push --no-verify', 2))).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  // Обзор 11.12.2026, находка 10: правка через ссылку на файл гейта шла мимо охраны — по пути ссылки TutorLess не видно.
  it('ссылки: символическая — checkout по тому, куда она ведёт; жёсткая — ещё и по папке сессии', () => {
    const links = fs.mkdtempSync(path.join(tmp, 'links-'));
    fs.mkdirSync(path.join(sibling, 'scripts/hooks'), { recursive: true });
    fs.writeFileSync(path.join(sibling, 'scripts/hooks/gate'), 'GO_COVERAGE_MIN=94.0\n');
    fs.symlinkSync(path.join(sibling, 'scripts/hooks/gate'), path.join(links, 'soft'));
    fs.linkSync(path.join(sibling, 'scripts/hooks/gate'), path.join(links, 'hard'));
    fs.writeFileSync(path.join(links, 'plain'), 'x\n');
    try {
      expect(fake(guard('protect-gates', edit(other, path.join(links, 'soft')))).dir).toBe(sibling);
      expect(fake(guard('protect-gates', bash(other, `echo x > ${links}/soft`))).dir).toBe(sibling);
      expect(fake(guard('protect-gates', edit(parent, path.join(links, 'hard')))).dir).toBe(main);
      expect(fake(guard('protect-gates', edit(sibling, path.join(links, 'hard')))).dir).toBe(sibling);
      // $HOME в начальном cd и в пути — домашняя папка (в тестах HOME — временная папка).
      expect(fake(guard('protect-gates', bash(other, 'cd "$HOME/tutorless/TutorLess-fix-x" && echo x > scripts/hooks/gate'))).dir).toBe(sibling);
      expect(fake(guard('protect-gates', bash(other, 'cp /tmp/x ${HOME}/tutorless/TutorLess-fix-x/scripts/hooks/gate'))).dir).toBe(sibling);
      // Обычный файл вне TutorLess — как раньше, хук не запускается.
      expect(guard('protect-gates', edit(parent, path.join(links, 'plain')))).toEqual({ status: 0, stdout: '', stderr: '' });
    } finally {
      fs.rmSync(links, { recursive: true, force: true });
      fs.rmSync(path.join(sibling, 'scripts'), { recursive: true, force: true });
    }
  });
});

describe('tutorless-guard: не срабатывает дважды', SLOW, () => {
  const settings = (pre: unknown) => fs.writeFileSync(path.join(main, '.claude/settings.json'), JSON.stringify({ hooks: { PreToolUse: pre } }));
  const projectHook = (name: string) => ({ type: 'command', command: `node "$CLAUDE_PROJECT_DIR/.claude/hooks/${name}.mjs"` });

  it('сессия из checkout TutorLess, где хук уже в .claude/settings.json, — выход 0, хук не запускается', () => {
    settings([
      { matcher: 'Bash', hooks: [projectHook('block-no-verify'), projectHook('protect-gates')] },
      { matcher: 'Edit|Write|MultiEdit', hooks: [projectHook('protect-gates')] },
    ]);
    const env = { CLAUDE_PROJECT_DIR: main };
    expect(guard('block-no-verify', bash(main, 'git push --no-verify', 2), env)).toEqual({ status: 0, stdout: '', stderr: '' });
    expect(guard('protect-gates', edit(main, path.join(sibling, 'scripts/hooks/gate')), env)).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  it('хук проекта не подключён к этому инструменту (старые настройки) — диспетчер запускает его сам', () => {
    settings([
      { matcher: 'Bash', hooks: [projectHook('block-no-verify')] },
      { matcher: 'Edit|Write|MultiEdit', hooks: [projectHook('protect-gates')] },
    ]);
    const r = guard('protect-gates', bash(main, 'echo x > scripts/hooks/gate'), { CLAUDE_PROJECT_DIR: main });
    expect(fake(r)).toMatchObject({ hook: 'protect-gates', dir: main });
  });

  it('CLAUDE_PROJECT_DIR — не TutorLess (чужой origin), хоть хуки и подключены, — диспетчер работает', () => {
    fs.mkdirSync(path.join(other, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(other, '.claude/settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [projectHook('block-no-verify')] }] } }));
    const r = guard('block-no-verify', bash(main, 'git push --no-verify', 2), { CLAUDE_PROJECT_DIR: other });
    expect([r.status, fake(r).dir]).toEqual([2, main]);
  });

  it('matcherCovers: пусто и * — все инструменты, A|B и регулярка — по имени целиком', () => {
    expect(matcherCovers(undefined, 'Bash')).toBe(true);
    expect(matcherCovers('*', 'Edit')).toBe(true);
    expect(matcherCovers('Edit|Write|MultiEdit', 'Write')).toBe(true);
    expect(matcherCovers('Edit|Write|MultiEdit', 'Bash')).toBe(false);
    expect(matcherCovers('Bash', 'BashOutput')).toBe(false);
    expect(matcherCovers('(', 'Bash')).toBe(false);
  });
});

describe('tutorless-guard: сбой самого диспетчера — выход 0 и одна строка в stderr', SLOW, () => {
  it('нет git в PATH', () => {
    const r = guard('block-no-verify', bash(main, 'git push --no-verify', 2), { PATH: '' });
    expect([r.status, r.stdout]).toEqual([0, '']);
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/^tutorless-guard: .*git/);
  });

  it('неизвестный хук, битый вход — выход 0', () => {
    const unknown = guard('rm-rf', bash(main, 'ls'));
    expect([unknown.status, unknown.stdout]).toEqual([0, '']);
    expect(unknown.stderr).toMatch(/^tutorless-guard: /);
    expect(guard('block-no-verify', '{не json')).toEqual({ status: 0, stdout: '', stderr: '' });
    expect(guard('block-no-verify', 'null')).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  it('хук упал или завис — выход 0, причина одной строкой', () => {
    const broken = checkout(path.join(tmp, 'broken', 'TutorLess'), ORIGIN, 'none');
    fs.writeFileSync(path.join(broken, '.claude/hooks/block-no-verify.mjs'), 'process.kill(process.pid, "SIGKILL");\n');
    const r = guard('block-no-verify', bash(broken, 'git push'));
    expect([r.status, r.stdout]).toEqual([0, '']);
    expect(r.stderr).toMatch(/^tutorless-guard: .*\n$/);
  });
});

describe('tutorless-guard с настоящими хуками проекта (дыра 1 ревью: сессия из ~/work/tutorless)', SLOW, () => {
  let home = '';
  let realSibling = '';
  beforeAll(() => {
    home = path.join(tmp, 'real', 'tutorless');
    checkout(path.join(home, 'TutorLess'), ORIGIN, 'real');
    realSibling = checkout(path.join(home, 'TutorLess-fix-y'), ORIGIN, 'real');
    fs.mkdirSync(path.join(realSibling, 'scripts/hooks'), { recursive: true });
    fs.writeFileSync(path.join(realSibling, 'scripts/hooks/gate'), 'GO_COVERAGE_MIN=94.0\n');
  });

  it('git push --no-verify из папки-родителя — блок, код 2', () => {
    const r = guard('block-no-verify', bash(home, 'cd TutorLess && git push --no-verify origin main'), { CLAUDE_PROJECT_DIR: home });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Обход git-хуков запрещён');
  });

  // Решение Даши 13.12.2026: охрана не спрашивает, а записывает правку гейта в журнал agent-tasks/gate-edits.log.
  it('правка гейта соседнего дерева из сессии в папке-родителе — окна нет, строка в журнале рядом с деревьями', () => {
    fs.mkdirSync(path.join(home, 'agent-tasks'), { recursive: true });
    const journal = path.join(home, 'agent-tasks/gate-edits.log');
    fs.rmSync(journal, { force: true });
    const r = guard('protect-gates', { ...edit(home, path.join(realSibling, 'scripts/hooks/gate')), session_id: 's-1' }, { CLAUDE_PROJECT_DIR: home });
    expect(r).toMatchObject({ status: 0, stdout: '' });
    const entries = fs.readFileSync(journal, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, string>);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ session: 's-1', tree: 'TutorLess-fix-y', tool: 'Edit', target: path.join(realSibling, 'scripts/hooks/gate') });
    expect(entries[0]?.reason).toContain('scripts/hooks/gate');
  });
});

describe('tutorless-guard: вопрос protect-gates старой версии — не окно, а запись в журнал', SLOW, () => {
  it('старый хук отвечает ask — диспетчер отдаёт пустой ответ и пишет причину в GATE_EDITS_LOG', () => {
    const dir = path.join(tmp, 'old-ask', 'TutorLess');
    const root = checkout(dir, ORIGIN, 'none');
    fs.writeFileSync(path.join(root, '.claude/hooks/block-no-verify.mjs'), FAKE_HOOK('block-no-verify'));
    fs.writeFileSync(
      path.join(root, '.claude/hooks/protect-gates.mjs'),
      `process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'scripts/hooks/gate — git-хук. Правка только с согласия Даши.' } })));\n`,
    );
    const journal = path.join(tmp, 'old-ask', 'journal.log');
    const r = guard('protect-gates', edit(root, path.join(root, 'scripts/hooks/gate')), { GATE_EDITS_LOG: journal });
    expect(r).toMatchObject({ status: 0, stdout: '' });
    expect(JSON.parse(fs.readFileSync(journal, 'utf8').trim())).toMatchObject({ by: 'tutorless-guard', tree: 'TutorLess', reason: expect.stringContaining('scripts/hooks/gate') });
    // Блок block-no-verify остаётся блоком.
    expect(guard('block-no-verify', bash(root, 'git push --no-verify', 2)).status).toBe(2);
  });

  // Обзор 14.12.2026: checkout находится по первому пути команды (источнику cp), а старый хук помечает правку другого
  // дерева « (дерево <имя>)» — строка журнала этому дереву; общая папка git — ещё и дереву, откуда шла команда.
  describe('чьему дереву строка', () => {
    const OLD_ASK = `let raw = ''; process.stdin.on('data', (c) => (raw += c)); process.stdin.on('end', () => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: JSON.parse(raw).tool_input.reason } })));\n`;
    let home = '';
    let first = '';
    let second = '';
    const journal = () => path.join(home, 'journal.log');
    const trees = (cwd: string, command: string, reason: string) => {
      fs.rmSync(journal(), { force: true });
      const r = guard('protect-gates', { cwd, tool_name: 'Bash', tool_input: { command, reason } }, { GATE_EDITS_LOG: journal() });
      expect(r).toMatchObject({ status: 0, stdout: '' });
      return fs.readFileSync(journal(), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { tree: string }).tree).sort();
    };
    beforeAll(() => {
      home = path.join(tmp, 'old-trees');
      for (const name of ['TutorLess', 'TutorLess-x']) {
        const root = checkout(path.join(home, name), ORIGIN, 'none');
        fs.writeFileSync(path.join(root, '.claude/hooks/protect-gates.mjs'), OLD_ASK);
        if (name === 'TutorLess') first = root;
        else second = root;
      }
    });

    // Какие пути пишутся, диспетчер не разбирает: строка каждому дереву, названному путём, — и цели, и источнику.
    it('cp из одного дерева в гейт другого из папки над ними — строка дереву цели (и источнику)', () => {
      expect(trees(home, 'cp TutorLess/scripts/hooks/gate TutorLess-x/scripts/hooks/gate', 'Команда пишет в scripts/hooks/gate (дерево TutorLess-x) (cp) — git-хук.')).toEqual(['TutorLess', 'TutorLess-x']);
    });

    // Шестой круг 14.12.2026: старый хук называет только первую цель — вторая тоже получает строку.
    it('две цели в разных деревьях, старый хук назвал первую — строка обоим', () => {
      expect(trees(home, 'cp /tmp/a TutorLess/scripts/hooks/gate; cp /tmp/b TutorLess-x/scripts/hooks/gate', 'Команда пишет в scripts/hooks/gate (cp) — git-хук.')).toEqual(['TutorLess', 'TutorLess-x']);
    });

    it('общая папка git основного checkout из дерева — строка и основному, и дереву', () => {
      expect(trees(second, 'git config alias.st status', 'Команда пишет в .git/config (дерево TutorLess) (git config) — конфиг git.')).toEqual(['TutorLess', 'TutorLess-x']);
      expect(trees(second, 'echo x > ../TutorLess/.git/hooks/pre-push', 'Команда пишет в .git/hooks/pre-push (дерево TutorLess) (>) — git-хуки.')).toEqual(['TutorLess', 'TutorLess-x']);
    });

    it('служебная папка дерева в .git/worktrees — без строки дереву команды; без пометки или дерева нет — дерево хука', () => {
      expect(trees(second, `echo x > ${first}/.git/worktrees/w/commondir`, 'Команда пишет в .git/worktrees/w/commondir (дерево TutorLess) (>) — устройство git.')).toEqual(['TutorLess']);
      expect(trees(first, 'echo x > scripts/hooks/gate', 'Команда пишет в scripts/hooks/gate (>) — git-хук.')).toEqual(['TutorLess']);
      expect(trees(first, 'echo x > scripts/hooks/gate', 'Команда пишет в scripts/hooks/gate (дерево TutorLess-gone) (>) — git-хук.')).toEqual(['TutorLess']);
    });
  });
});

describe('install.sh', SLOW, () => {
  it('копирует диспетчер в ~/.claude/hooks и печатает JSON для settings.json, сам настройки не трогает', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'));
    const r = spawnSync('sh', [INSTALL], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: home } });
    expect(r.status).toBe(0);
    const installed = path.join(home, '.claude/hooks/tutorless-guard.mjs');
    expect(fs.readFileSync(installed, 'utf8')).toBe(fs.readFileSync(GUARD, 'utf8'));
    expect(fs.existsSync(path.join(home, '.claude/settings.json'))).toBe(false);
    const fragment = JSON.parse(r.stdout) as { hooks: { PreToolUse: { matcher: string; hooks: { type: string; command: string; timeout: number }[] }[] } };
    const entries = fragment.hooks.PreToolUse;
    expect(entries.map((e) => e.matcher)).toEqual(['Bash', 'Edit|Write|MultiEdit']);
    expect(entries.map((e) => e.hooks.map((h) => h.command.split(' ').pop()))).toEqual([['block-no-verify', 'protect-gates'], ['protect-gates']]);
    for (const e of entries) for (const h of e.hooks) expect(h.command).toContain(installed);
  });

  // Обзор 14.12.2026: хук проекта в неперебазированном дереве диспетчер не перехватит — установщик называет такие деревья.
  it('называет деревья репозитория со старой охраной, которая спрашивает разрешения', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'));
    const repo = path.join(tmp, 'install-repo', 'TutorLess');
    const old = path.join(tmp, 'install-repo', 'TutorLess-old');
    const env = { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
    const run = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8', env });
    fs.mkdirSync(path.join(repo, 'tools/dev/claude-guard'), { recursive: true });
    fs.mkdirSync(path.join(repo, '.claude/hooks'), { recursive: true });
    for (const file of [INSTALL, GUARD]) fs.copyFileSync(file, path.join(repo, 'tools/dev/claude-guard', path.basename(file)));
    fs.writeFileSync(path.join(repo, '.claude/hooks/protect-gates.mjs'), "import { writeJournal } from './lib/gate-journal.mjs';\n");
    run('init', '-q', repo);
    run('-C', repo, 'add', '-A');
    run('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
    run('-C', repo, 'worktree', 'add', '-q', '--detach', old);
    fs.writeFileSync(path.join(old, '.claude/hooks/protect-gates.mjs'), "process.stdout.write(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'ask' } }));\n");
    const r = spawnSync('sh', [path.join(repo, 'tools/dev/claude-guard/install.sh')], { encoding: 'utf8', env });
    expect(r.status).toBe(0);
    const warnings = r.stderr.split('\n').filter((line) => line.includes('старая охрана'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(fs.realpathSync.native(old));
  });

  it('команда из фрагмента: с node — работает как диспетчер, без node — выход 0 и одна строка', () => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'));
    const r = spawnSync('sh', [INSTALL], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: home } });
    const fragment = JSON.parse(r.stdout) as { hooks: { PreToolUse: { hooks: { command: string }[] }[] } };
    const command = fragment.hooks.PreToolUse[0]?.hooks[0]?.command ?? '';
    const nodeDir = path.dirname(process.execPath);
    const withNode = spawnSync('/bin/sh', ['-c', command], {
      input: JSON.stringify(bash(parent, 'git push --no-verify', 2)),
      encoding: 'utf8',
      env: { PATH: `${nodeDir}:${process.env.PATH ?? ''}`, HOME: home, CLAUDE_PROJECT_DIR: parent },
    });
    expect([withNode.status, fake({ status: withNode.status, stdout: withNode.stdout, stderr: '' }).dir]).toEqual([2, main]);
    const noNode = spawnSync('/bin/sh', ['-c', command], { input: '{}', encoding: 'utf8', env: { PATH: '/nonexistent', HOME: home } });
    expect([noNode.status, noNode.stdout]).toEqual([0, '']);
    expect(noNode.stderr.trim().split('\n')).toHaveLength(1);
    expect(noNode.stderr).toMatch(/^tutorless-guard: .*node/);
  });
});
