// «Прогресс» (G1) с данными: ответы засеваются через API от имени человека, экран проверяется настоящим сервером.
import type { Locator, Page } from '@playwright/test';
import { schemas, type GivenAnswer, type TrainingRequest, type TrainingSession } from '../packages/api-client/src';
import { expect, navLink, type Me } from './fixtures';
import { finishedQuantMock } from './mock';

const base = { exam: 'gre', mode: 'practice' } as const;

/** Верный ответ — ключ; неверный — другой вариант в первой группе. */
function answerFor(item: TrainingSession['items'][number], correct: boolean, at: string): GivenAnswer {
  const key = item.question.answer;
  const wrong = item.question.groups[0]!.options.find((option) => !key.includes(option.id))!.id;
  return { position: item.position, optionIds: correct ? key : [wrong, ...key.slice(1)], dontKnow: false, flagged: false, answeredAt: at, elapsedMs: 20_000 };
}

async function train(me: Me, request: Omit<TrainingRequest, 'exam' | 'mode'>, correct: number, { answered, finish = true }: { answered?: number; finish?: boolean } = {}) {
  const session = schemas.TrainingSession.parse(await me.api('POST', '/trainings', { ...base, ...request }));
  const at = new Date().toISOString();
  const items = session.items.slice(0, answered ?? session.items.length);
  await me.api('POST', `/trainings/${session.id}/answers`, { answers: items.map((item, index) => answerFor(item, index < correct, at)) });
  if (finish) await me.api('POST', `/trainings/${session.id}/finish`, { finishedAt: new Date().toISOString(), timedOut: false });
  return session;
}

/**
 * Три тренировки Text Completion по теме «причина и следствие» с одним верным из четырёх — 3 из 12, слабая тема;
 * Sentence Equivalence 4 из 5 без этой темы (иначе её точность зависела бы от порядка вопросов); Quantitative
 * Comparison не закончена: 3 ответа из 5, все верные.
 */
export async function seedProgress(me: Me) {
  for (let i = 0; i < 3; i++) await train(me, { section: 'verbal', questionTypes: ['text_completion'], topicIds: ['cause-effect'], count: 4 }, 1);
  await train(me, { section: 'verbal', questionTypes: ['sentence_equivalence'], topicIds: ['close-synonyms', 'contrast-signals', 'similarity-signals', 'tone-attitude'], count: 5 }, 4);
  await train(me, { section: 'quant', questionTypes: ['quantitative_comparison'], count: 5 }, 3, { answered: 3, finish: false });
}

/** Меняется со временем прогона: месяц и сегодняшний день в календаре, дата и время в строках истории. */
export function progressMasks(page: Page): Locator[] {
  // Карточка календаря — регион с названием месяца; внешний <section> экрана без имени регионом не считается.
  return [page.getByRole('region').filter({ has: page.getByRole('table') }), page.getByRole('region', { name: 'История' }).locator('small')];
}

export async function openProgress(page: Page) {
  await navLink(page, 'Прогресс').click();
  await expect(page.getByRole('heading', { name: /^Слабее всего/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'История' }).getByRole('listitem')).toHaveCount(3);
  await expect(page.locator('table')).toHaveAttribute('aria-busy', 'false');
}

/** Числа экрана сходятся с засеянными ответами, «Потренировать» открывает конструктор на слабой теме. */
export async function progressNumbers(page: Page) {
  // Verbal: 3 из 12 и 4 из 5 — 7 из 17, 41 %; Quant: 3 из 3.
  await expect(page.locator('[data-section="verbal"] dd').first()).toHaveText('41 %');
  await expect(page.locator('[data-section="quant"] dd').first()).toHaveText('100 %');
  await expect(page.getByText('25 % верно за 30 дней')).toBeVisible();
  const history = page.getByRole('region', { name: 'История' });
  await expect(history.getByRole('listitem').first()).toContainText('не закончена · 3 из 5');
  await page.getByRole('link', { name: 'Потренировать' }).click();
  await expect(page).toHaveURL(/\/training\/new\?.*topic=cause-effect/);
}

/** «Вся история» (G7) из «Прогресса»: засеянные пять тренировок — все сегодня, новые сверху. */
export async function openHistory(page: Page) {
  await page.getByRole('region', { name: 'История' }).getByRole('link', { name: 'Вся история' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'История' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Сегодня' }).getByRole('listitem')).toHaveCount(5);
  await expect(page.getByRole('group', { name: 'Раздел' }).getByRole('button')).toHaveText(['Все', 'Verbal', 'Quant']);
}

/** Строка законченной меры Quant (finishedQuantMock): название формы, «Quant», примерный балл и «наша оценка». */
const MOCK_ROW = /^Пробный экзамен 1.*Quant.*Q.1[3-7]\d–1[3-7]\d.*наша оценка$/;

/**
 * Пробник в «Прогрессе» и «Всей истории» (#65): последняя попытка с баллом — карточка со строкой к итогу X7; во «Всей
 * истории» — блок над тренировками, с фильтром раздела его нет; строка открывает итог попытки.
 */
export async function mockInProgress(page: Page, me: Me) {
  await seedProgress(me);
  const id = await finishedQuantMock(me);
  await openProgress(page);
  const result = new RegExp(`/exam/mock/${id}/result$`);
  await expect(page.getByRole('region', { name: 'Пробный экзамен' }).getByRole('link', { name: MOCK_ROW })).toHaveAttribute('href', result);
  await openHistory(page);
  const block = page.getByRole('list', { name: 'Пробные экзамены' });
  await expect(block.getByRole('link', { name: MOCK_ROW })).toBeVisible();
  const filters = page.getByRole('group', { name: 'Раздел' });
  await filters.getByRole('button', { name: 'Verbal', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Сегодня' })).toBeVisible();
  await expect(block).toHaveCount(0);
  await filters.getByRole('button', { name: 'Все', exact: true }).click();
  await block.getByRole('link', { name: MOCK_ROW }).click();
  await expect(page).toHaveURL(result);
  await expect(page.getByText(/^1[3-7]\d–1[3-7]\d$/)).toBeVisible();
}

/** Время начала в строках меняется от прогона к прогону; «Сегодня» и длительность «1 мин» — нет. */
export function historyMasks(page: Page): Locator[] {
  return [page.getByRole('main').locator('li small')];
}

/**
 * Тренировка из истории (G8) — Text Completion по одной теме, «1 из 4»: вид не зависит от того, какие задания выдал
 * сервер и в каком порядке (у Sentence Equivalence от порядка зависели бы темы ошибок).
 */
export async function openHistoryTraining(page: Page) {
  await page.getByRole('list', { name: 'Сегодня' }).getByRole('link', { name: /^Text Completion/ }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Text Completion' })).toBeVisible();
  await expect(page.getByText(/^1\s*из 4 верно$/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Темы' }).getByRole('listitem')).toHaveText(['Причина и следствие1 из 4']);
  await expect(page.getByRole('button', { name: 'Повторить ошибки · 6 вопросов' })).toBeEnabled();
}

/** Строка «раздел · когда · режим · длительность» содержит время начала. */
export function historyTrainingMasks(page: Page): Locator[] {
  return [page.getByRole('main').locator('p').filter({ hasText: /· Практика ·/ })];
}

/**
 * Через интерфейс, как человек: «Прогресс» → «Вся история» → строка → тренировка из истории → вопрос → разбор, и
 * обратно по «Назад» — в мини-аппе это кнопка Telegram, на сайте — ссылка и крестик разбора.
 */
export async function historyFlow(page: Page) {
  const telegram = new URL(page.url()).pathname.startsWith('/tg/');
  const back = (site: Locator) => telegram ? page.locator('#tg-mock-back').click() : site.click();
  await openProgress(page);
  await openHistory(page);
  await openHistoryTraining(page);
  const questions = page.getByRole('region', { name: 'Вопросы' }).getByRole('link');
  await expect(questions).toHaveCount(4);
  await expect(questions.nth(0)).toHaveAccessibleName(/^Вопрос 1\s*, верно, Причина и следствие$/);
  await questions.nth(1).click();
  await expect(page.getByRole('heading', { name: 'Вопрос 2' })).toBeVisible();
  await expect(page).toHaveURL(/\/review\/1\?.*history=all/);
  await back(page.getByRole('button', { name: 'Закрыть тренировку' }));
  await expect(page.getByRole('heading', { level: 1, name: 'Text Completion' })).toBeVisible();
  // Разбор из истории — шаг «Прогресса» (#52): «Тренировка» ведёт на главную, а «Прогресс» — обратно в тренировку.
  await navLink(page, 'Тренировка').click();
  await expect(page.getByRole('heading', { name: 'Тренировка', exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/\/review\//);
  await navLink(page, 'Прогресс').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Text Completion' })).toBeVisible();
  await back(page.getByRole('link', { name: 'Назад', exact: true }));
  await expect(page.getByRole('heading', { level: 1, name: 'История' })).toBeVisible();
  await page.getByRole('group', { name: 'Раздел' }).getByRole('button', { name: 'Quant' }).click();
  await expect(page.getByRole('list', { name: 'Сегодня' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'Сегодня' })).toContainText('не закончена · 3 из 5');
  // Нажатие на выбранную вкладку возвращает к её началу (решение Даши 06.12.2026).
  await navLink(page, 'Прогресс').click();
  await expect(page.getByRole('heading', { name: /^Слабее всего/ })).toBeVisible();
}

/** «Показать ещё» на настоящем сервере: страница сужена до двух строк, курсор сервера ведёт к следующим. */
export async function historyPages(page: Page) {
  await page.route('**/api/history?**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('limit') === '20') url.searchParams.set('limit', '2');
    await route.fulfill({ response: await route.fetch({ url: url.toString() }) });
  });
  await openProgress(page);
  await page.getByRole('region', { name: 'История' }).getByRole('link', { name: 'Вся история' }).click();
  const rows = page.getByRole('list', { name: 'Сегодня' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await page.getByRole('button', { name: 'Показать ещё' }).click();
  await expect(rows).toHaveCount(4);
  await page.getByRole('button', { name: 'Показать ещё' }).click();
  await expect(rows).toHaveCount(5);
  await expect(page.getByRole('button', { name: 'Показать ещё' })).toHaveCount(0);
}
