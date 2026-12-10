import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { transformSync } from '@babel/core';
import type { LoggerEvent } from 'babel-plugin-react-compiler';
import { expect, it } from 'vitest';

// Код веба пишется в расчёте на React Compiler (vite.config.ts): ручной мемоизации почти нет. Отказ компилятора тихий —
// функция просто остаётся без мемоизации, и экран перерисовывается целиком. Обзор 10.12.2026 нашёл так 52 функции из
// 280, в том числе главную и сессию тренировки. Тест прогоняет тот же плагин по всему коду приложения и падает на каждом
// отказе: новый случай виден сразу, с файлом и причиной.
const SRC = import.meta.dirname;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'test' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

// Отказы, которые ещё предстоит убрать (fix/review-s3, список — только сокращается): try…finally и прочие конструкции,
// которых компилятор не умеет, и чтение ref при отрисовке. Новый отказ или убранный без правки списка роняет тест.
const KNOWN = [
  'essay/EssayScreen.tsx Support value blocks (conditional, logical, optional chaining, etc) within a try/catch statement',
  'essay/EssayScreen.tsx (BuildHIR::lowerAssignment) Handle computed properties in ObjectPattern',
  'essay/EssayScreen.tsx (BuildHIR::lowerAssignment) Handle computed properties in ObjectPattern',
  'layout/AppLayout.tsx Cannot access refs during render',
  'layout/AppLayout.tsx Cannot access refs during render',
  "learn/SessionScreen.tsx (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  'learn/hooks.ts Cannot access refs during render',
  "learn/useStart.ts (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  "mock/AttemptScreen.tsx (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  "mock/StartScreen.tsx (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  "screens/exams/ExamSelection.tsx (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  "screens/home/HomeScreen.tsx (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  "screens/progress/SettingsScreen.tsx (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  "screens/progress/SettingsScreen.tsx (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  "screens/progress/SettingsScreen.tsx (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  'screens/progress/SettingsScreen.tsx (BuildHIR::lowerExpression) Handle Import expressions',
  "training/BuilderScreen.tsx (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  'training/NumericAnswer.tsx Unexpected terminal kind `logical` for logical test block',
  "training/ReportScreen.tsx (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  'training/SessionScreen.tsx Cannot access refs during render',
  'training/calculator/Calculator.tsx (BuildHIR::lowerExpression) Handle BigIntLiteral expressions',
  "training/hooks.ts (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  "training/useTrainingSession.ts (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  'training/useTrainingSession.ts (BuildHIR::lowerExpression) Handle ??= operators in AssignmentExpression',
  "training/useTrainingSession.ts (BuildHIR::lowerStatement) Handle TryStatement with a finalizer ('finally') clause",
  'training/useTrainingSession.ts (BuildHIR::lowerStatement) Support ThrowStatement inside of try/catch',
  'training/useTrainingSession.ts (BuildHIR::node.lowerReorderableExpression) Expression type `LogicalExpression` cannot be safely reordered',
];

it('React Compiler компилирует каждую функцию приложения', { timeout: 120_000 }, () => {
  const failures: string[] = [];
  for (const file of sources(SRC)) {
    transformSync(readFileSync(file, 'utf8'), {
      filename: file, babelrc: false, configFile: false, sourceType: 'module',
      parserOpts: { plugins: ['typescript', 'jsx'] },
      plugins: [['babel-plugin-react-compiler', { logger: { logEvent(_filename: string | null, event: LoggerEvent) {
        // Без номера строки: список не ломается от правок выше по файлу.
        if (event.kind === 'CompileError') failures.push(`${relative(SRC, file)} ${event.detail.reason}`);
        else if (event.kind === 'PipelineError') failures.push(`${relative(SRC, file)} ${event.data}`);
      } } }]],
    });
  }
  expect(failures.sort()).toEqual([...KNOWN].sort());
});
