// Вид — на всех десяти проектах e2e, поведение — на пяти (e2e/look.ts, решение Даши 08.12.2026).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import config from '../playwright.config';
import { FULL_PROJECTS, LOOK_FILES, LOOK_TAG } from '../e2e/look';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Строка, которую Playwright сверяет с grep проекта: проект, файл, describe, название, теги — через пробел. */
const grepTitle = (project: string, file: string, title: string, tags: string[] = []) => ['', project, file, title, ...tags].join(' ');
const selected = (project: string, title: string) => {
  const grep = config.projects?.find((p) => p.name === project)?.grep;
  if (!grep) return true;
  return (Array.isArray(grep) ? grep : [grep]).some((re) => re.test(title));
};

test('пять основных проектов берут всё, остальные пять — только вид', () => {
  // Имя у Project необязательное; безымянный проект выпадет из списка, и длина 10 не сойдётся.
  const names = config.projects?.flatMap((p) => p.name ?? []) ?? [];
  expect(names).toHaveLength(10);
  expect(names).toEqual(expect.arrayContaining([...FULL_PROJECTS]));
  for (const name of names) {
    const behaviour = grepTitle(name, 'e2e/miniapp/training.spec.ts', 'офлайн: ответы уходят, когда вернётся сеть');
    const tagged = grepTitle(name, 'e2e/miniapp/actions.spec.ts', 'клавиатура Android', ['@look']);
    const lookFile = grepTitle(name, 'e2e/site/a11y.spec.ts', 'лендинг без нарушений');
    expect(selected(name, behaviour), name).toBe(FULL_PROJECTS.includes(name));
    expect(selected(name, tagged), name).toBe(true);
    expect(selected(name, lookFile), name).toBe(true);
  }
});

test('файлы про вид узнаются и по пути теста, и в строке отбора; похожие имена — нет', () => {
  for (const file of ['screens', 'a11y', 'theme', 'layout', 'session-layout']) {
    expect(LOOK_FILES.test(`/repo/e2e/site/${file}.spec.ts`), file).toBe(true);
    expect(LOOK_FILES.test(grepTitle('site-medium', `site/${file}.spec.ts`, 'название')), file).toBe(true);
  }
  for (const file of ['/repo/e2e/site/learn.spec.ts', '/repo/e2e/site/sublayout.spec.ts', '/repo/e2e/site/a11y.spec.ts.bak']) {
    expect(LOOK_FILES.test(file), file).toBe(false);
  }
  expect(LOOK_TAG.test(grepTitle('site-medium', 'site/learn.spec.ts', 'название', ['@look']))).toBe(true);
  expect(LOOK_TAG.test(grepTitle('site-medium', 'site/learn.spec.ts', 'название', ['@looks']))).toBe(false);
});

test('снимок и axe в e2e — только через помощники fixtures.ts: они требуют тег или файл про вид', () => {
  // Прямой вызов обошёл бы проверку тега: сценарий со снимком молча шёл бы на пяти проектах из десяти.
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__screens__' || entry.name === '_explore' ? [] : files(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
  const direct = files(join(root, 'e2e'))
    .map((path) => relative(root, path).split('\\').join('/'))
    .filter((path) => path !== 'e2e/fixtures.ts' && /toHaveScreenshot\s*\(|toMatchSnapshot\s*\(|AxeBuilder|axe-core|injectAxe/.test(readFileSync(join(root, path), 'utf8')));
  expect(direct).toEqual([]);
});
