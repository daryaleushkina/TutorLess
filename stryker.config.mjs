// Мутационное тестирование TypeScript (Stryker 10.1.1, версия закреплена в package.json). Гейт зовёт его только по
// изменённым строкам (scripts/hooks/gate-mutations, --mutate файл:строки, без --incremental — вердикты прошлых пушей
// устаревают от правок помощников тестов, конфигов и зависимостей, которых Stryker не видит), раз в неделю — целиком
// (.github/workflows/mutation-weekly.yml). Решения Даши 10.12.2026 и замеры —
// agent-tasks/2026-12-10-code-review/s6/TASK-mutations.md и tools-research.md, раздел 9.
// Руками: pnpm exec stryker run (весь код веба и клиента API, минут десять).

// Без JSDoc-типа из @stryker-mutator/api: это была бы зависимость ради одной подсказки редактора (knip).
export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  // Только проект unit: dom (браузер) под Stryker не стартует.
  vitest: { configFile: 'vitest.stryker.config.ts' },
  coverageAnalysis: 'perTest',
  // Все тесты, а не первый упавший: матрица «тест × убитые мутанты» нужна гейту, чтобы заметить новый тест-дубль
  // (он убивает только то, что убивают и другие). С обычным bail половина тестов выглядит «ничего не убившими».
  disableBail: true,
  // TypeScript 7 Stryker 10.1.1 не читает: ts.parseConfigFileTextToJson is not a function. Обход из
  // stryker-js#6110 — не трогать tsconfig вовсе.
  tsconfigFile: 'no-tsconfig-rewrite',
  // Мутанты в коде модуля, который выполняется один раз при загрузке: каждый требует перезапуска всех тестов,
  // а пользы почти не дают (так же настроен сам Stryker).
  ignoreStatic: true,
  mutate: [
    // Тот же код, что считает порог покрытия веба (vitest.config.ts, coverage.include и exclude); .tsx — компоненты,
    // их тесты идут в браузере (dom).
    'apps/web/src/**/*.ts',
    'packages/api-client/src/**/*.ts',
    '!**/*.test.ts',
    '!**/*.d.ts',
    '!apps/web/src/test/**',
    '!apps/web/src/telegram/mockEnv.ts',
    '!apps/web/src/leave.ts',
    '!packages/api-client/src/generated/**',
  ],
  mutator: {
    // Regex делает из /[\v…]/u неверное /[\V…]/u, и весь файл не загружается; StringLiteral, ArrayDeclaration
    // (new Array(n).fill(0) → new Array()) и ObjectLiteral на замере давали шум, а не находки (решение Даши 10.12.2026).
    excludedMutations: ['Regex', 'StringLiteral', 'ArrayDeclaration', 'ObjectLiteral'],
  },
  // Песочница — копия репозитория без того, что тестам unit не нужно: приложения Apple и Android со сборками
  // (сотни мегабайт), эталоны снимков e2e, сервер. Ссылки .agents/skills Stryker в копию не переносит вовсе.
  // Список запретов, а не разрешений: тесты читают файлы и вне apps/web (api/conformance, deploy/server/Caddyfile),
  // и новый такой файл не должен ронять прогон.
  ignorePatterns: [
    '/.agents',
    '/.claude',
    '/.github',
    '/.impeccable',
    '/.playwright-mcp',
    '/apps/apple',
    '/apps/android',
    '/apps/web/dist',
    '/design',
    '/docs',
    '/e2e',
    '/server',
    '/coverage',
    '/coverage-e2e*',
    '/dist-e2e*',
    '/playwright-report*',
    '/test-results*',
  ],
  // Всё своё — в .stryker (.gitignore): песочница и отчёты.
  tempDirName: '.stryker/tmp',
  reporters: ['json', 'html', 'progress-append-only'],
  jsonReporter: { fileName: process.env.GATE_STRYKER_REPORT || '.stryker/mutation.json' },
  htmlReporter: { fileName: '.stryker/mutation.html' },
  // Порог по счёту не ставится: на правке гейт разбирает каждый выживший мутант, а не процент (решение Даши 10.12.2026).
  thresholds: { high: 80, low: 60, break: null },
};
