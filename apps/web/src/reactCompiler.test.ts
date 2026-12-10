import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { transformSync } from '@babel/core';
import reactCompiler, { type LoggerEvent } from 'babel-plugin-react-compiler';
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

// Отказов нет (fix/review-s3, 10.12.2026): компилятор берёт каждую функцию. Новый отказ роняет тест — конструкцию, которой
// компилятор не умеет (try…finally, throw и условные выражения внутри try, import(), литерал 0n, «??=»), выносят в функцию
// модуля или переписывают, а ref читают и пишут в эффектах и обработчиках, не при отрисовке. Строка здесь — только для
// отказа, который без смены поведения не убрать, и с причиной рядом.
const KNOWN: string[] = [];

it('React Compiler компилирует каждую функцию приложения', { timeout: 120_000 }, () => {
  const failures: string[] = [];
  for (const file of sources(SRC)) {
    transformSync(readFileSync(file, 'utf8'), {
      filename: file, babelrc: false, configFile: false, sourceType: 'module',
      parserOpts: { plugins: ['typescript', 'jsx'] },
      // Сам плагин, а не имя: имя Babel разрешал бы от текущей папки, а пакет стоит в apps/web (внешнее ревью).
      plugins: [[reactCompiler, { logger: { logEvent(_filename: string | null, event: LoggerEvent) {
        // Без номера строки: список не ломается от правок выше по файлу.
        if (event.kind === 'CompileError') failures.push(`${relative(SRC, file)} ${event.detail.reason}`);
        else if (event.kind === 'PipelineError') failures.push(`${relative(SRC, file)} ${event.data}`);
      } } }]],
    });
  }
  expect(failures.sort()).toEqual([...KNOWN].sort());
});
