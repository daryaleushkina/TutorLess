// Вид — на всех десяти проектах e2e, поведение — на пяти (e2e/look.ts, решение Даши 08.12.2026).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import config from '../playwright.config';
import { FULL_PROJECTS, LAYOUT, LOOK_FILES, LOOK_TAG, POINTER, SAFARI, SAFARI_PROJECT, THEME_TWINS, tagPattern } from '../e2e/look';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Строка, которую Playwright сверяет с grep проекта: проект, файл, describe, название, теги — через пробел. */
const grepTitle = (project: string, file: string, title: string, tags: string[] = []) => ['', project, file, title, ...tags].join(' ');
const list = (value: RegExp | RegExp[] | undefined) => value === undefined ? [] : Array.isArray(value) ? value : [value];
/** Возьмёт ли проект сценарий: подходит под grep (если он есть) и не подходит под grepInvert — как у Playwright. */
const selected = (project: string, title: string) => {
  const p = config.projects?.find((candidate) => candidate.name === project);
  const grep = list(p?.grep), grepInvert = list(p?.grepInvert);
  return (grep.length === 0 || grep.some((re) => re.test(title))) && !grepInvert.some((re) => re.test(title));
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
  for (const file of ['screens', 'a11y', 'layout', 'session-layout']) {
    expect(LOOK_FILES.test(`/repo/e2e/site/${file}.spec.ts`), file).toBe(true);
    expect(LOOK_FILES.test(grepTitle('site-medium', `site/${file}.spec.ts`, 'название')), file).toBe(true);
  }
  // Выбор темы — поведение: сценарий сам задаёт тему, на всех десяти проектах он повторялся бы.
  for (const file of ['/repo/e2e/site/learn.spec.ts', '/repo/e2e/site/sublayout.spec.ts', '/repo/e2e/site/a11y.spec.ts.bak', '/repo/e2e/site/theme.spec.ts']) {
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

test('вёрстка без цвета не идёт на тёмных двойниках, SAFARI — только в Safari, POINTER — только с мышью', () => {
  const projects = config.projects ?? [];
  for (const [twin, light] of Object.entries(THEME_TWINS)) {
    const [a, b] = [projects.find((p) => p.name === twin)?.use, projects.find((p) => p.name === light)?.use];
    // Двойник отличается от светлого проекта только темой: та же ширина, устройство и движок.
    expect({ ...a, colorScheme: undefined }, twin).toEqual({ ...b, colorScheme: undefined });
    expect([a?.colorScheme, b?.colorScheme], twin).toEqual(['dark', 'light']);
  }
  for (const p of projects) {
    const name = p.name ?? '';
    const layout = grepTitle(name, 'e2e/site/session-layout.spec.ts', 'короткий вопрос', [LAYOUT]);
    const colour = grepTitle(name, 'e2e/site/session-layout.spec.ts', 'наведение');
    const safari = grepTitle(name, 'e2e/site/training-b.spec.ts', 'клавиатура калькулятора', [SAFARI]);
    const pointer = grepTitle(name, 'e2e/site/training-types.spec.ts', 'под указателем', [POINTER]);
    expect(selected(name, layout), name).toBe(!(name in THEME_TWINS));
    expect(selected(name, colour), name).toBe(true);
    expect(selected(name, safari), name).toBe(name === SAFARI_PROJECT);
    expect(selected(name, pointer), name).toBe(FULL_PROJECTS.includes(name) && p.use?.hasTouch !== true);
  }
  expect(projects.find((p) => p.name === SAFARI_PROJECT)?.use?.defaultBrowserType).toBe('webkit');
  expect(tagPattern(SAFARI).test(grepTitle('x', 'f', 't', ['@safari-like']))).toBe(false);
});

test('стилей под тему в приложении нет: @layout на тёмных двойниках ничего бы не добавил', () => {
  // Тема меняет только значения токенов (цвета, тени, градиенты; design/tokens/build.mjs). Селектор по теме в CSS
  // приложения мог бы менять и геометрию — тогда @layout надо снова гонять на тёмных проектах. Лендинг — отдельная
  // страница без вёрстки оболочки, у него свои снимки на всех десяти.
  const css = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'landing' ? [] : css(path);
    return entry.name.endsWith('.css') ? [path] : [];
  });
  const themed = css(join(root, 'apps/web/src'))
    .filter((path) => /data-theme|prefers-color-scheme/.test(readFileSync(path, 'utf8')))
    .map((path) => relative(root, path).split('\\').join('/'));
  expect(themed).toEqual([]);
});
