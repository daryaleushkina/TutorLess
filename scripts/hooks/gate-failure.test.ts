import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

const HOOKS = path.dirname(fileURLToPath(import.meta.url));
const temporaryDirs: string[] = [];
const PROCESS_TIMEOUT_MS = 30000;
const TEST_TIMEOUT_MS = PROCESS_TIMEOUT_MS + 5000;

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Заглушки команд — одни на файл. macOS проверяет каждый новый исполняемый файл при первом запуске (≈ 0,4 с), и
// двадцать свежих заглушек на тест растягивали файл до 95–130 с. Заглушки зависят только от переменных GP_TEST_*, а у
// теста своё лишь состояние (журнал вызовов, build, work) и жёсткие ссылки на общие исполняемые: ссылка — тот же файл,
// второй проверки нет.
let shared: { bin: string; tools: string } | undefined;

afterAll(() => {
  if (shared) fs.rmSync(path.dirname(shared.bin), { recursive: true, force: true });
});

function stubs() {
  if (shared) return shared;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-gate-failure-stubs-')));
  const bin = path.join(dir, 'bin');
  const tools = path.join(dir, 'tools');
  fs.mkdirSync(bin);
  fs.mkdirSync(tools);
  const executable = (file: string, body: string) => {
    fs.writeFileSync(path.join(dir, file), `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
  };
  // Только эти системные команды доступны: сборки и обращения к настоящим устройствам исключены.
  for (const command of ['awk', 'dirname', 'find', 'grep', 'head', 'tail', 'perl', 'python3', 'sh']) {
    const real = fs.existsSync(`/bin/${command}`) ? `/bin/${command}` : `/usr/bin/${command}`;
    fs.symlinkSync(real, path.join(bin, command));
  }
  executable('bin/git', `
case "$*" in
  'rev-parse --show-toplevel') echo "$GP_TEST_ROOT" ;;
  'status --porcelain -- core/api/src/main/generated'|'status --porcelain -- Packages/GPAPI') ;;
  'status --porcelain -- packages/api-client') printf '%s' "\${GP_TEST_CLIENT_STATUS:-}" ;;
  *) echo "Неожиданный git: $*" >&2; exit 2 ;;
esac`);
  executable('bin/mktemp', 'echo "$GP_TEST_ROOT/work"');
  executable('bin/rm', `
for file do
  case "$file" in
    *.app)
      echo "remove:$file" >>"$GP_TEST_ROOT/calls"
      if [ "$GP_TEST_APP_REMOVAL_STATUS" -ne 0 ]; then exit "$GP_TEST_APP_REMOVAL_STATUS"; fi ;;
  esac
done
/bin/rm "$@"
exit "$GP_TEST_CLEANUP_STATUS"`);
  executable('bin/lsregister', `
[ "$1" = -u ] && [ -d "$2" ]
echo "unregister:$2" >>"$GP_TEST_ROOT/calls"
exit "$GP_TEST_UNREGISTER_STATUS"`);
  const failure = `
echo "failed:$GP_TEST_FAIL_STEP" >>"$GP_TEST_ROOT/calls"
echo "Error: error: подменённый шаг $GP_TEST_FAIL_STEP упал с кодом $GP_TEST_STEP_STATUS" >&2
exit "$GP_TEST_STEP_STATUS"`;
  executable('bin/gradle-step', `
if [ "$2" = "$GP_TEST_FAIL_STEP" ]; then ${failure}; fi`);
  executable('tools/gradlew', 'exec gradle-step "$@"');
  executable('bin/unzip', `
echo 'unzip:release' >>"$GP_TEST_ROOT/calls"
mkdir -p "$7"
echo "$GP_TEST_FORBIDDEN" >"$7/classes.dex"
echo '' >"$7/resources.arsc"`);
  fs.symlinkSync('/bin/mkdir', path.join(bin, 'mkdir'));
  fs.copyFileSync(path.join(HOOKS, 'remove-app-copies'), path.join(tools, 'remove-app-copies'));
  fs.chmodSync(path.join(tools, 'remove-app-copies'), 0o755);
  executable('tools/generate-api.sh', ':');
  executable('tools/generate-project.sh', ':');
  executable('tools/simulator.sh', 'echo "$1"');
  executable('bin/swift', `if [ "$GP_TEST_FAIL_STEP" = swift ]; then ${failure}; fi`);
  executable('bin/xcodebuild', `
case " $* " in
  *' generic/platform=iOS '*) step=release-ios ;;
  *' generic/platform=macOS '*) step=release-mac ;;
  *' build-for-testing '*) step=build-for-testing ;;
  *' id=iphone '*' test-without-building '*) step=iphone-tests ;;
  *' id=ipad '*' test-without-building '*) step=ipad-tests ;;
  *' platform=macOS '*) step=mac-tests ;;
  *) echo "Неожиданный xcodebuild: $*" >&2; exit 2 ;;
esac
echo "xcodebuild:$step:$*" >>"$GP_TEST_ROOT/calls"
if [ "$step" = "$GP_TEST_SIGNAL_STEP" ]; then kill -TERM "$PPID"; exit 0; fi
if [ "$step" = "$GP_TEST_FAIL_STEP" ]; then ${failure}; fi`);
  executable('bin/xcodegen', ':');
  executable('bin/docker', ':');
  executable('bin/lsof', 'exit 1');
  executable('bin/curl', ':');
  // Подменённый сервер обслуживать запросы не должен: проверку health тоже выполняет заглушка. «Сборка» кладёт в work
  // ссылку на общий сервер, а не новый файл.
  executable('tools/server', 'exit 0');
  executable('bin/go', `echo "go:$*" >>"$GP_TEST_ROOT/calls"\n/bin/ln -f "${path.join(tools, 'server')}" "$3"`);
  for (const command of ['cat', 'chmod', 'cp']) fs.symlinkSync(`/bin/${command}`, path.join(bin, command));
  // Перевод покрытия Apple для gate-diff-cover — скрипт на Node; ссылка на тот же node, что гоняет тесты.
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  executable('bin/adb', 'echo "List of devices attached"');
  // Веб: каждый вызов pnpm — строкой в журнал вызовов, все зелёные.
  executable('bin/pnpm', 'echo "pnpm:$*" >>"$GP_TEST_ROOT/calls"');
  executable('bin/xcrun', `
echo "xcrun:$*" >>"$GP_TEST_ROOT/calls"
case "$*" in
  'xccov view --report --json '*) echo '{"targets":[{"name":"GrePrep.app","lineCoverage":1,"files":[{"path":"'"$GP_TEST_ROOT"'/apps/apple/GrePrep/Home.swift"}]}]}' ;;
  'xccov view --archive --json '*) echo '{"'"$GP_TEST_ROOT"'/apps/apple/GrePrep/Home.swift":[{"line":3,"isExecutable":true,"executionCount":2}]}' ;;
  'simctl list devices booted') echo '== Devices ==' ;;
  'simctl boot iphone'|'simctl bootstatus iphone -b'|'simctl boot ipad'|'simctl bootstatus ipad -b') ;;
  'simctl shutdown iphone'|'simctl shutdown ipad') exit "$GP_TEST_SHUTDOWN_STATUS" ;;
  *) echo "Неожиданный xcrun: $*" >&2; exit 2 ;;
esac`);
  shared = { bin, tools };
  return shared;
}

function fixture() {
  const { bin, tools } = stubs();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-gate-failure-')));
  temporaryDirs.push(dir);
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  fs.mkdirSync(path.join(dir, 'sdk/platforms'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'server'));
  const write = (file: string, body: string) => {
    const destination = path.join(dir, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, body);
  };
  const link = (tool: string, file: string) => {
    const destination = path.join(dir, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.linkSync(path.join(tools, tool), destination);
  };
  const appCopies = ['gate/Build/Products/Release/GrePrep.app', 'dd/Build/Products/Debug/GrePrep Copy.app'].map((file) =>
    path.join(dir, 'apps/apple/build', file),
  );
  for (const appCopy of appCopies) fs.mkdirSync(appCopy, { recursive: true });
  const intermediate = path.join(dir, 'apps/apple/build/gate/Build/Intermediates.noindex/cache.o');
  write('apps/apple/build/gate/Build/Intermediates.noindex/cache.o', 'cache');
  write('calls', '');
  link('gradlew', 'apps/android/gradlew');
  write('apps/android/app/build/reports/kover/reportDebug.xml', '<report><counter type="LINE" missed="0" covered="100"/></report>');
  write('scripts/hooks/sim-devices', fs.readFileSync(path.join(HOOKS, 'sim-devices'), 'utf8'));
  fs.symlinkSync(path.join(HOOKS, 'xccov-cobertura.ts'), path.join(dir, 'scripts/hooks/xccov-cobertura.ts'));
  link('remove-app-copies', 'scripts/hooks/remove-app-copies');
  for (const script of ['generate-api.sh', 'generate-project.sh', 'simulator.sh']) link(script, `apps/apple/scripts/${script}`);
  const run = (
    gate: string,
    step: string,
    status: number,
    {
      cleanupStatus = 0,
      shutdownStatus = 0,
      forbidden = '',
      unregisterStatus = 0,
      appRemovalStatus = 0,
      signalStep = '',
      // Режим задаётся всегда: гейт, внутри которого идут эти тесты, экспортирует свой GATE_APPLE_MODE.
      appleMode = 'full',
      reports = '',
    } = {},
  ) => {
    // Гейт, внутри которого идут эти тесты, сам задаёт GATE_REPORTS: части здесь не должны писать в его отчёты.
    const { GATE_REPORTS: _reports, ...outer } = process.env;
    const r = spawnSync('/bin/sh', [path.join(HOOKS, gate)], {
      cwd: dir,
      encoding: 'utf8',
      timeout: PROCESS_TIMEOUT_MS,
      env: {
        ...outer,
        ...(reports ? { GATE_REPORTS: reports } : {}),
        PATH: bin,
        ANDROID_HOME: path.join(dir, 'sdk'),
        GP_TEST_ROOT: dir,
        GP_TEST_FAIL_STEP: step,
        GP_TEST_STEP_STATUS: `${status}`,
        GP_TEST_CLEANUP_STATUS: `${cleanupStatus}`,
        GP_TEST_UNREGISTER_STATUS: `${unregisterStatus}`,
        GP_TEST_APP_REMOVAL_STATUS: `${appRemovalStatus}`,
        GP_TEST_SIGNAL_STEP: signalStep,
        LSREGISTER: path.join(bin, 'lsregister'),
        GP_TEST_SHUTDOWN_STATUS: `${shutdownStatus}`,
        GP_TEST_FORBIDDEN: forbidden,
        GATE_APPLE_MODE: appleMode,
      },
    });
    expect(r.error).toBeUndefined();
    expect(r.signal).toBeNull();
    const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n');
    if (step) expect(calls).toContain(forbidden ? 'unzip:release' : `failed:${step}`);
    expect(fs.existsSync(work)).toBe(false);
    return { ...r, calls };
  };
  // Часть веба — без проверок Apple и Android (уборки work у неё нет): свой запуск с аргументами.
  const web = (args: string[], extra: Record<string, string> = {}) => {
    const { GATE_REPORTS: _reports, GATE_WEB_PREPARED: _prepared, ...outer } = process.env;
    const r = spawnSync('/bin/sh', [path.join(HOOKS, 'gate-web'), ...args], {
      cwd: dir, encoding: 'utf8', timeout: PROCESS_TIMEOUT_MS,
      env: { ...outer, PATH: bin, GP_TEST_ROOT: dir, GATE_E2E: 'actions', ...extra },
    });
    return { ...r, calls: fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').filter((call) => call.startsWith('pnpm:')) };
  };
  return { run, web, appCopies, intermediate, build: path.join(dir, 'apps/apple/build') };
}

describe('Apple: уборка копий приложений в cleanup', { timeout: TEST_TIMEOUT_MS }, () => {
  it.each(['', 'release-mac'])('удаляет копии после шага «%s», сохраняя промежуточные файлы', (step) => {
    const { run, appCopies, intermediate } = fixture();
    const r = run('gate-apple', step, 7);
    expect(r.status, r.stderr).toBe(step ? 7 : 0);
    for (const appCopy of appCopies) {
      expect.soft(fs.existsSync(appCopy), appCopy).toBe(false);
      const unregister = r.calls.indexOf(`unregister:${appCopy}`);
      expect.soft(unregister, r.calls.join('\n')).toBeGreaterThanOrEqual(0);
      expect.soft(r.calls.indexOf(`remove:${appCopy}`)).toBeGreaterThan(unregister);
    }
    expect(fs.readFileSync(intermediate, 'utf8')).toBe('cache');
  });

  it('прерывание TERM — уборка копий и код выхода 130', () => {
    const { run, appCopies, intermediate } = fixture();
    const r = run('gate-apple', '', 0, { signalStep: 'release-mac' });
    expect(r.status, r.stderr).toBe(130);
    for (const appCopy of appCopies) {
      expect(fs.existsSync(appCopy)).toBe(false);
      expect(r.calls).toContain(`unregister:${appCopy}`);
    }
    expect(fs.readFileSync(intermediate, 'utf8')).toBe('cache');
  });

  // Гейт, упавший до первой сборки, не оставляет build: убирать нечего, и тревога была бы ложной.
  it.each(['', 'release-ios'])('без build после шага «%s» — ни предупреждения, ни новой папки', (step) => {
    const { run, build } = fixture();
    fs.rmSync(build, { recursive: true });
    const r = run('gate-apple', step, 7);
    expect(r.status, r.stderr).toBe(step ? 7 : 0);
    // Заголовок релизной сборки сам говорит «предупреждение — ошибка», поэтому ищем текст уборки.
    expect(r.stderr).not.toContain('копии');
    expect(r.stderr).not.toContain('remove-app-copies');
    expect(fs.existsSync(build)).toBe(false);
  });

  it.each([
    { unregisterStatus: 9, appRemovalStatus: 0 },
    { unregisterStatus: 0, appRemovalStatus: 9 },
  ])('ошибка уборки %j — предупреждение с путём, исходный код гейта сохраняется', (options) => {
    for (const step of ['', 'release-mac']) {
      const { run, appCopies } = fixture();
      const r = run('gate-apple', step, 42, options);
      expect.soft(r.status, r.stderr).toBe(step ? 42 : 0);
      expect.soft(r.stderr).toContain('предупреждение');
      for (const appCopy of appCopies) expect.soft(r.stderr).toContain(appCopy);
    }
  });
});

describe('покрытие по строкам для gate-diff-cover', { timeout: TEST_TIMEOUT_MS }, () => {
  const reportsDir = () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-gate-reports-')));
    temporaryDirs.push(dir);
    return dir;
  };

  it('Android кладёт в GATE_REPORTS отчёт Kover как есть', () => {
    const reports = reportsDir();
    const r = fixture().run('gate-android', '', 0, { reports });
    expect(r.status, r.stderr).toBe(0);
    expect(fs.readFileSync(path.join(reports, 'android.xml'), 'utf8')).toContain('<counter type="LINE" missed="0" covered="100"/>');
  });

  it('Apple кладёт в GATE_REPORTS Cobertura из xcresult: файлы приложения по пути от корня', () => {
    const reports = reportsDir();
    const r = fixture().run('gate-apple', '', 0, { reports });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.some((call) => call.startsWith('xcrun:xccov view --archive --json '))).toBe(true);
    const xml = fs.readFileSync(path.join(reports, 'apple.xml'), 'utf8');
    expect(xml).toContain('filename="apps/apple/GrePrep/Home.swift"');
    expect(xml).toContain('<line number="3" hits="2"/>');
  });

  it('без GATE_REPORTS (запуск части руками) — без отчёта и без лишнего вызова xccov', () => {
    const r = fixture().run('gate-apple', '', 0);
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.some((call) => call.includes('--archive'))).toBe(false);
  });
});

describe('гейты — код упавшего шага и cleanup под set -eu', { timeout: TEST_TIMEOUT_MS }, () => {
  it.each([':core:api:generateApi', 'ktlintCheck', 'lintDebug', ':core:api:test', ':app:verifyRoborazziDebug'])(
    'Android: %s — настоящая причина без unbound variable, код шага 7',
    (step) => {
      const r = fixture().run('gate-android', step, 7);
      expect(r.stderr).toContain(`подменённый шаг ${step} упал с кодом 7`);
      expect.soft(r.stderr).not.toContain('unbound variable');
      expect.soft(r.status, r.stderr).toBe(7);
    },
  );

  it('Android: ошибка компиляции тестов релиза — имя шага и его код 7', () => {
    const r = fixture().run('gate-android', 'compileReleaseUnitTestKotlin', 7);
    expect(r.stderr).toContain('подменённый шаг compileReleaseUnitTestKotlin упал с кодом 7');
    expect.soft(r.stderr).toContain('«компиляция тестов релизной сборки» не прошёл');
    expect.soft(r.stderr).not.toContain('unbound variable');
    expect.soft(r.status, r.stderr).toBe(7);
  });

  it.each(['swift', 'release-ios', 'release-mac', 'build-for-testing', 'iphone-tests'])(
    'Apple: %s — настоящая причина без unbound variable, код шага 7',
    (step) => {
      const r = fixture().run('gate-apple', step, 7);
      expect(r.stderr).toContain(`подменённый шаг ${step} упал с кодом 7`);
      expect.soft(r.stderr).not.toContain('unbound variable');
      expect.soft(r.status, r.stderr).toBe(7);
      if (step === 'iphone-tests') expect(r.calls).toContain('xcrun:simctl shutdown iphone');
    },
  );

  it.each([
    ['gate-android', 'ktlintCheck'],
    ['gate-apple', 'swift'],
  ])('%s: ошибка удаления временного не заменяет код упавшего шага 42', (gate, step) => {
    const r = fixture().run(gate, step, 42, { cleanupStatus: 9 });
    expect.soft(r.stderr).not.toContain('unbound variable');
    expect.soft(r.status, r.stderr).toBe(42);
  });

  it.each(['api/auth/dev', '10.0.2.2'])('Android: запрещённое содержимое APK %s — понятная причина без unbound variable', (forbidden) => {
    const r = fixture().run('gate-android', 'release-content', 1, { forbidden });
    expect.soft(r.stderr).not.toContain('unbound variable');
    expect.soft(r.stderr).toContain(`в релизной сборке есть «${forbidden}»`);
    expect.soft(r.status, r.stderr).toBe(1);
  });

  // iPad идёт раньше iPhone (короткие шаги — до долгого), поэтому первым гаснет iPad.
  it('Apple: неудачное выключение своего симулятора оставляет гейт красным', () => {
    const r = fixture().run('gate-apple', 'ipad-tests', 7, { shutdownStatus: 9 });
    expect(r.calls).toContain('xcrun:simctl shutdown ipad');
    expect(r.stderr).toContain('Погасить своё вручную: xcrun simctl shutdown ipad');
    expect(r.stderr).not.toContain('unbound variable');
    expect(r.status, r.stderr).toBe(1);
  });
});

// Режим печатает apple-touched (решение Даши 13.12.2026): полный — при правке приложения, лёгкий — договора, токенов
// или гейта.
describe('Apple: полный и лёгкий режим', { timeout: TEST_TIMEOUT_MS }, () => {
  const step = (calls: string[], name: string) => calls.filter((call) => call.startsWith(`xcodebuild:${name}:`));

  it('полный — свой сервер, на iPhone всё со сценариями UI, порог покрытия', () => {
    const r = fixture().run('gate-apple', '', 0);
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.some((call) => call.startsWith('go:build'))).toBe(true);
    const [iphone] = step(r.calls, 'iphone-tests');
    expect(iphone).toContain('-enableCodeCoverage YES');
    expect(iphone).not.toContain('-only-testing');
    expect(r.calls.some((call) => call.startsWith('xcrun:xccov'))).toBe(true);
    expect(r.stderr).toContain('покрытие приложения Apple 100.00%');
  });

  it('лёгкий — без своего сервера и порога покрытия, на iPhone только юнит-тесты и снимки, Mac и iPad как в полном', () => {
    const r = fixture().run('gate-apple', '', 0, { appleMode: 'light' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('лёгкий режим');
    expect(r.calls.filter((call) => call.startsWith('go:'))).toEqual([]);
    expect(r.stderr).not.toContain('сервер для сценариев UI');
    const [iphone] = step(r.calls, 'iphone-tests');
    expect(iphone).toContain('-only-testing:GrePrepTests ');
    expect(iphone).not.toContain('-enableCodeCoverage');
    expect(r.calls.some((call) => call.startsWith('xcrun:xccov'))).toBe(false);
    expect(r.stderr).not.toContain('покрытие приложения Apple');
    for (const name of ['release-ios', 'release-mac', 'build-for-testing', 'mac-tests', 'ipad-tests']) expect(step(r.calls, name)).toHaveLength(1);
    expect(r.calls).toContain('xcrun:simctl shutdown iphone');
  });

  it('лёгкий — упавший iPhone красный с кодом шага, свой симулятор гаснет', () => {
    const r = fixture().run('gate-apple', 'iphone-tests', 7, { appleMode: 'light' });
    expect(r.stderr).toContain('подменённый шаг iphone-tests упал с кодом 7');
    expect(r.calls).toContain('xcrun:simctl shutdown iphone');
    expect(r.status, r.stderr).toBe(7);
  });

  it('неизвестный режим — отказ до любых шагов, код 2', () => {
    const r = spawnSync('/bin/sh', [path.join(HOOKS, 'gate-apple')], {
      encoding: 'utf8',
      timeout: PROCESS_TIMEOUT_MS,
      env: { ...process.env, PATH: stubs().bin, GATE_APPLE_MODE: 'fast' },
    });
    expect(r.stderr).toContain('неизвестный режим GATE_APPLE_MODE=fast');
    expect(r.status).toBe(2);
  });
});

// Подготовка веба отдельно от части: рядом с мутациями её делает гейт до частей (scripts/hooks/gate), а часть веба
// пропускает — иначе pnpm install и orval (clean) переписывали бы node_modules и клиент API под ногами Stryker.
describe('веб: подготовка дерева до частей', { timeout: TEST_TIMEOUT_MS }, () => {
  it('gate-web prepare — только зависимости и клиент API, дальше часть не идёт', () => {
    const r = fixture().web(['prepare']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).toEqual(['pnpm:install --frozen-lockfile --silent', 'pnpm:--silent generate']);
  });

  it('после подготовки гейтом (GATE_WEB_PREPARED=1) часть веба не ставит зависимости и не пересобирает клиент', () => {
    const r = fixture().web([], { GATE_WEB_PREPARED: '1' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls).not.toContain('pnpm:install --frozen-lockfile --silent');
    expect(r.calls).not.toContain('pnpm:--silent generate');
    expect(r.calls).toContain('pnpm:--silent coverage');
    expect(r.calls).toContain('pnpm:--silent build');
  });

  it('клиент разошёлся с договором — подготовка красная с кодом 1 и подсказкой', () => {
    const r = fixture().web(['prepare'], { GP_TEST_CLIENT_STATUS: ' M packages/api-client/src/generated/api.ts' });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain('gate: клиент веба разошёлся с api/openapi.yaml — pnpm generate и закоммитить результат');
  });
});
