import { defineConfig, type TestProjectConfiguration, type TestProjectInlineConfiguration } from 'vitest/config';
import base from './vitest.config.ts';

// Мутации TypeScript (Stryker, stryker.config.mjs) — только на проекте unit из vitest.config.ts: компоненты (dom) в
// браузере под Stryker не стартуют (TypeError в преобразовании Vite, замер 10.12.2026,
// agent-tasks/2026-12-10-code-review/s6/tools-research.md, 9.2). Проект берётся из основного конфига, а не
// переписывается: список тестов один. Из него — только тесты кода, который мутируется (веб и клиент API): тесты
// гейта, хуков и инструментов этот код не проверяют, а песочнице Stryker пришлось бы копировать e2e и хуки.
const MUTATED = ['apps/web/src/', 'packages/api-client/src/'];

const isUnit = (project: TestProjectConfiguration): project is TestProjectInlineConfiguration =>
  typeof project === 'object' && 'test' in project && project.test?.name === 'unit';
const unit = (base.test?.projects ?? []).find(isUnit);
const include = (unit?.test?.include ?? []).filter((glob) => MUTATED.some((root) => glob.startsWith(root)));
if (!unit || include.length === 0) {
  throw new Error('vitest.config.ts: в проекте unit нет тестов веба и клиента API — мутациям TypeScript не на чем идти');
}

export default defineConfig({ test: { allowOnly: false, projects: [{ ...unit, test: { ...unit.test, include } }] } });
