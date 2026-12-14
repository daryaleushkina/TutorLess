// Экраны (dom) в замедленном Chromium: так на Маке ловятся гонки, которые всплывают только на медленном раннере Actions
// (#105). Тот же проект dom из vitest.config.ts, только процессор страницы в CPU_THROTTLE раз медленнее (по умолчанию 8).
//   pnpm test:slow apps/web/src/mock -t 'имя теста' --sequence.shuffle
// Перемешанный порядок (--sequence.shuffle) ловит ещё и зависимость от соседних тестов. Падение от одной медлительности
// (тест не уложился в 15 с) — не гонка: гонка падает на проверке, а не на сроке.
import { defineConfig, type TestProjectInlineConfiguration } from 'vitest/config';
import base from './vitest.config.ts';

const rate = Number(process.env.CPU_THROTTLE ?? '8');
if (!Number.isFinite(rate) || rate < 1) throw new Error(`CPU_THROTTLE: ждём число от 1, а не «${process.env.CPU_THROTTLE}»`);
const dom = base.test?.projects?.find((project): project is TestProjectInlineConfiguration =>
  typeof project === 'object' && !(project instanceof Promise) && project.test?.name === 'dom');
if (!dom?.test) throw new Error('vitest.config.ts: нет проекта dom');

export default defineConfig({
  test: {
    projects: [{
      ...dom,
      define: { ...dom.define, __CPU_THROTTLE__: String(rate) },
      test: { ...dom.test, setupFiles: [dom.test.setupFiles ?? []].flat().concat('apps/web/src/test/throttle.ts') },
    }],
  },
});
