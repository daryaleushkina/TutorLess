// Теория по темам (R18) против настоящего сервера: стенд e2e кладёт две свои статьи (server/internal/theory/testdata) —
// contrast-signals (таблица и проверка Text Completion) и geometry (схема, формулы, сравнение величин и ввод числа);
// у cause-effect статьи нет. Вход в теорию — через интерфейс: строка темы в разборе и «Что повторить» в итоге.
import type { Page } from '@playwright/test';
import { schemas, type TrainingSession } from '../packages/api-client/src';
import { checkScreen, expect } from './fixtures';
import { pick } from './training';

const telegram = (page: Page) => new URL(page.url()).pathname.startsWith('/tg/');
const prefix = (page: Page) => telegram(page) ? '/tg' : '';

/** «Назад»: в мини-аппе — родная кнопка Telegram, на сайте — ссылка вверху экрана теории. */
export async function theoryBack(page: Page) {
  if (telegram(page)) await page.locator('#tg-mock-back').click();
  else await page.getByRole('link', { name: 'Назад', exact: true }).click();
}

/** «Практика» по одной теме — тем же путём, что «Потренировать» у слабого места: конструктор с темой в адресе. */
export async function startTopic(page: Page, topic: string, type = 'text_completion', section = 'verbal'): Promise<TrainingSession> {
  await page.goto(`${prefix(page)}/training/new?section=${section}&type=${type}&topic=${topic}`);
  const response = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/trainings');
  await page.getByRole('button', { name: /^(Начать ·|Начинаем…)/ }).click();
  const session = schemas.TrainingSession.parse(await (await response).json());
  expect(new Set(session.items.map((item) => item.question.topicId))).toEqual(new Set([topic]));
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  return session;
}

/** Статья contrast-signals открыта и прочитана: заголовок, пометка, таблица, примеры, мини-проверка. */
async function contrastArticle(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Слова-сигналы контраста' })).toBeVisible();
  await expect(page.getByText('Теория · Verbal · 2 мин чтения')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Сигнал переворачивает подсказку' })).toBeVisible();
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(3);
  await expect(page.getByRole('group', { name: 'Пример' })).toHaveCount(2);
}

/**
 * Разбор в сессии → строка «Тема: … · теория 2 мин» → теория: мини-проверка верно, RU/EN, «Назад» — в тот же
 * разобранный вопрос. Вопрос другой темы (cause-effect, статьи нет) строки не показывает.
 */
export async function theoryFromExplanation(page: Page) {
  const session = await startTopic(page, 'contrast-signals');
  await pick(page, session.items[0]!.question, true);
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByText('Неверно.', { exact: true })).toBeVisible();
  const row = page.getByRole('link', { name: /^Тема: Слова-сигналы контраста/ });
  await expect(row).toHaveText('Тема: Слова-сигналы контраста · теория 2 мин');
  await row.click();
  await contrastArticle(page);
  await expect(page).toHaveURL(new RegExp(`/theory/contrast-signals\\?training=${session.id}`));

  const check = page.getByRole('group', { name: 'Проверьте себя' });
  await expect(check.getByRole('button', { name: 'Проверить' })).toBeDisabled();
  await check.getByRole('radio', { name: 'thorough', exact: true }).click();
  await check.getByRole('button', { name: 'Проверить' }).click();
  await expect(check.getByText('Верно.', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Contrast signal words' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: 'Traps' })).toBeVisible();
  await page.getByRole('button', { name: 'RU', exact: true }).click();

  await theoryBack(page);
  await expect(page.getByText('Неверно.', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Тема: Слова-сигналы контраста/ })).toBeVisible();

  const other = await startTopic(page, 'cause-effect');
  await pick(page, other.items[0]!.question, true);
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByTestId('explanation')).toBeVisible();
  await expect(page.getByRole('link', { name: /^Тема:/ })).toHaveCount(0);
}

/** Итог → «Что повторить» → теория темы → «Потренировать» — конструктор «Практики» с этой темой. */
export async function theoryFromSummary(page: Page) {
  const session = await startTopic(page, 'contrast-signals');
  for (const [index, item] of session.items.entries()) {
    await pick(page, item.question, true);
    await page.getByRole('button', { name: 'Проверить', exact: true }).click();
    await page.getByRole('button', { name: index === session.items.length - 1 ? 'К итогу' : 'Дальше', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: 'Что повторить' })).toBeVisible();
  await page.getByRole('link', { name: 'Теория: Слова-сигналы контраста' }).click();
  await contrastArticle(page);
  await theoryBack(page);
  await expect(page.getByRole('heading', { name: 'Что повторить' })).toBeVisible();
  await page.getByRole('link', { name: 'Теория: Слова-сигналы контраста' }).click();
  await page.getByRole('button', { name: 'Потренировать', exact: true }).click();
  await expect(page).toHaveURL(/\/training\/new\?.*topic=contrast-signals/);
  await expect(page.getByText('Text Completion', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^(Начать ·|Начинаем…)/ })).toBeEnabled();
}

/** Схема из разобранного дерева, формулы в подписи и проверки Quant: сравнение величин и ввод числа (на устройстве). */
export async function geometryArticle(page: Page) {
  await page.goto(`${prefix(page)}/theory/geometry`);
  await expect(page.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  const diagram = page.getByRole('img', { name: 'Треугольник с углами 50 и 60 градусов у основания и неизвестным углом x наверху.' });
  await expect(diagram).toBeVisible();
  await expect(diagram.locator('polygon')).toHaveCount(1);
  await expect(diagram.locator('text')).toHaveCount(3);
  // Во весь экран (решение Даши 07.12.2026): нажатие на схему, двойное нажатие — ×2,5 и обратно, «Закрыть» — фокус
  // обратно на схему.
  const opener = page.getByRole('button', { name: 'Схема во весь экран' });
  await opener.click();
  const viewer = page.getByRole('dialog', { name: 'Схема' });
  await expect(viewer.getByRole('img', { name: /^Треугольник/ })).toBeVisible();
  const art = viewer.locator('[style*="transform"]');
  await art.dblclick();
  await expect(art).toHaveAttribute('style', /scale\(2\.5\)/);
  await art.dblclick();
  await expect(art).toHaveAttribute('style', /scale\(1\)/);
  await viewer.getByRole('button', { name: 'Закрыть' }).click();
  await expect(viewer).toHaveCount(0);
  await expect(opener).toBeFocused();
  const checks = page.getByRole('group', { name: 'Проверьте себя' });
  await expect(checks).toHaveCount(2);
  await checks.nth(0).getByRole('radio', { name: 'Quantity B is greater.' }).click();
  await checks.nth(0).getByRole('button', { name: 'Проверить' }).click();
  await expect(checks.nth(0).getByText('Неверно.', { exact: true })).toBeVisible();
  await checks.nth(0).getByRole('button', { name: /^Почему не/ }).click();
  await expect(checks.nth(0).getByTestId('explanation-option')).toBeVisible();
  await checks.nth(1).getByRole('textbox', { name: 'Ответ' }).fill('45');
  await checks.nth(1).getByRole('button', { name: 'Проверить' }).click();
  await expect(checks.nth(1).getByText('Верно.', { exact: true })).toBeVisible();
}

/** Снимки R18: статья с таблицей, статья со схемой и решённая проверка; строка темы в разборе (R4). */
export async function theoryScreens(page: Page) {
  // Порядок заданий от выдачи не зависит: на снимке — разбор первого по id.
  await page.route('**/api/trainings', async (route) => {
    const response = await route.fetch();
    const session = schemas.TrainingSession.parse(await response.json());
    const items = session.items.toSorted((a, b) => a.question.id.localeCompare(b.question.id)).map((item, position) => ({ ...item, position }));
    await route.fulfill({ response, json: { ...session, items } });
  });
  const session = await startTopic(page, 'contrast-signals');
  await pick(page, session.items[0]!.question, true);
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  const row = page.getByRole('link', { name: /^Тема: Слова-сигналы контраста/ });
  await expect(row).toHaveText(/теория 2\sмин$/);
  await row.scrollIntoViewIfNeeded();
  await checkScreen(page, 'theory-row', { keepScroll: true });
  await row.click();
  await contrastArticle(page);
  await checkScreen(page, 'theory');
  await page.goto(`${prefix(page)}/theory/geometry`);
  await expect(page.getByRole('img', { name: /^Треугольник/ })).toBeVisible();
  await checkScreen(page, 'theory-geometry');
  await page.getByRole('button', { name: 'Схема во весь экран' }).click();
  await expect(page.getByRole('dialog', { name: 'Схема' }).getByRole('img', { name: /^Треугольник/ })).toBeVisible();
  await checkScreen(page, 'theory-diagram-viewer');
  await page.getByRole('dialog', { name: 'Схема' }).getByRole('button', { name: 'Закрыть' }).click();
  const check = page.getByRole('group', { name: 'Проверьте себя' }).last();
  await check.getByRole('textbox', { name: 'Ответ' }).fill('40');
  await check.getByRole('button', { name: 'Проверить' }).click();
  await expect(check.getByText('Неверно.', { exact: true })).toBeVisible();
  await check.scrollIntoViewIfNeeded();
  await checkScreen(page, 'theory-check', { keepScroll: true });
}
