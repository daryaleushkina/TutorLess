// Пробник GRE через интерфейс: попытка на настоящем сервере со стенда (форма разработки devseed), ключи — из той же
// формы (server/internal/devseed/mock-form.json), чтобы пройти секцию верно и проверить маршрут второй секции.
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { schemas, type MockAttempt, type MockGivenAnswer, type MockPartName } from '../packages/api-client/src';
import { TRAINING_HEADERS } from '../apps/web/src/training/capabilities';
import { checkScreen, expect, navLink, type Me } from './fixtures';

interface DevQuestion { id: string; type: string; answer: string[]; numericAnswer?: { number: string }; options: { id: string; text: string }[] }
/** Форма разработки — тот же файл, что грузит стенд; разбираем только нужное тесту и проверяем форму записи. */
function devQuestions(raw: unknown): DevQuestion[] {
  const list = raw && typeof raw === 'object' && 'questions' in raw && Array.isArray(raw.questions) ? raw.questions : [];
  const out = list.map((q: unknown): DevQuestion => {
    const record = q && typeof q === 'object' ? q as Record<string, unknown> : {};
    const body = record.body && typeof record.body === 'object' ? record.body as { groups?: unknown } : {};
    const options = Array.isArray(body.groups) ? body.groups.flatMap((g: { options?: unknown }) => Array.isArray(g.options) ? g.options.map((o: { id?: unknown; text?: unknown }) => ({ id: String(o.id), text: String(o.text) })) : []) : [];
    const numeric = record.numericAnswer && typeof record.numericAnswer === 'object' && 'number' in record.numericAnswer ? { number: String(record.numericAnswer.number) } : undefined;
    return { id: String(record.id), type: String(record.type), answer: Array.isArray(record.answer) ? record.answer.map(String) : [], options, ...(numeric && { numericAnswer: numeric }) };
  });
  if (out.length === 0) throw new Error('mock-form.json: no questions');
  return out;
}
const form = { questions: devQuestions(JSON.parse(readFileSync(new URL('../server/internal/devseed/mock-form.json', import.meta.url), 'utf8'))) };
const questions = new Map(form.questions.map((q) => [q.id, q]));
/** Время на вопрос больше 15 с: иначе медиана — признак небрежности, и балл спрячется за «всё равно показать». */
const THINK_MS = 16_000;

const miniApp = (page: Page) => new URL(page.url()).pathname.startsWith('/tg/');
const attemptId = (page: Page) => /\/exam\/mock\/([0-9a-f-]{36})/.exec(page.url())![1]!;
async function attempt(me: Me, id: string): Promise<MockAttempt> { return schemas.MockAttempt.parse(await me.api('GET', `/mocks/attempts/${id}`)); }

/** X1 → X2 → Start: весь пробник или одна мера целиком. */
export async function startMock(page: Page, scope: 'full' | 'essay' | 'verbal' | 'quant') {
  await navLink(page, 'Экзамен').click();
  await expect(page.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
  await page.getByRole('button', { name: scope === 'full' ? 'Начать весь' : 'Одна секция' }).click();
  await expect(page.getByRole('heading', { name: 'GRE General Test' })).toBeVisible();
  if (scope !== 'full') await page.getByRole('radio', { name: new RegExp({ essay: 'Analytical Writing', verbal: 'Verbal Reasoning', quant: 'Quantitative Reasoning' }[scope]) }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('timer')).toBeVisible();
  return attemptId(page);
}

/** Верный ответ на открытый вопрос — по ключу формы разработки. */
async function answerCorrectly(page: Page, id: string) {
  const question = questions.get(id)!;
  if (question.type === 'numeric_entry') { await page.getByRole('textbox', { name: 'Answer', exact: true }).fill(question.numericAnswer!.number); return; }
  const role = question.type === 'multiple_choice_multi' || question.type === 'sentence_equivalence' ? 'checkbox' : 'radio';
  for (const option of question.options.filter((option) => question.answer.includes(option.id))) {
    await page.getByRole(role, { name: option.text, exact: true }).click();
  }
}

/** Секция Quant по порядку: на вопросы из answered — верно, остальные пропускаются; в конце — Review. */
async function passSection(page: Page, me: Me, id: string, part: MockPartName, answered: (position: number) => boolean) {
  // Сначала экран вопроса: «Start» запускает часть на сервере, вопросы появляются после ответа.
  await expect(page.getByRole('heading', { name: /^Question 1 of \d+$/ })).toBeAttached();
  const items = (await attempt(me, id)).parts.find((p) => p.part === part)!.items!;
  for (const item of items) {
    await expect(page.getByRole('heading', { name: `Question ${item.position + 1} of ${items.length}` })).toBeAttached();
    await page.clock.fastForward(THINK_MS);
    if (answered(item.position)) await answerCorrectly(page, item.question.id);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: new RegExp(`of ${items.length} answered`) })).toBeVisible();
}

async function endSection(page: Page) {
  await page.getByRole('button', { name: 'End section', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End section', exact: true }).click();
}

/** Мера целиком с маршрутом: все 12 верно в Quant 1 → сервер выбирает сложную вторую секцию; итог с баллом и разбор. */
export async function quantWithRoute(page: Page, me: Me) {
  await page.clock.install();
  const id = await startMock(page, 'quant');
  await passSection(page, me, id, 'quant1', () => true);
  await expect(page.getByRole('heading', { name: '12 of 12 answered' })).toBeVisible();
  await endSection(page);
  await expect(page.getByRole('heading', { name: 'Quant 1 complete' })).toBeVisible();
  // Конец части уходит очередью: X6 показывается сразу, маршрут сервер выбирает, когда получит конец.
  await expect.poll(async () => (await attempt(me, id)).parts.find((p) => p.part === 'quant2')?.stage).toBe('hard');
  await page.getByRole('button', { name: 'Start Quant 2', exact: true }).click();
  // Два последних вопроса без ответа — две ошибки для разбора.
  await passSection(page, me, id, 'quant2', (position) => position < 13);
  await endSection(page);
  await expect(page.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
  await expect(page.getByText(/^1[3-7]\d–1[3-7]\d$/)).toBeVisible();
  await expect(page.getByText(/^скорее всего 1[3-7]\d$/)).toBeVisible();
  await expect(page.getByText('25 из 27 верно')).toBeVisible();
  await expect(page.getByText('GRE® is a registered trademark of ETS. This product is not endorsed or approved by ETS.')).toBeVisible();
  await page.getByRole('button', { name: 'Разобрать ошибки · 2', exact: true }).click();
  await expect(page.getByText('без ответа', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Следующая ошибка', exact: true }).click();
  await page.getByRole('button', { name: 'К итогу', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
}

/** Эссе: текст уходит на сервер сам, после перезагрузки на месте; конец части — пауза перед Verbal 1. */
export async function essayAutosave(page: Page, me: Me) {
  const id = await startMock(page, 'full');
  const text = 'Ordinary streets show how a city really lives, while monuments show what it wants to be seen as.';
  await page.getByRole('textbox', { name: 'Your response' }).fill(text);
  await expect(page.getByText('18 words')).toBeVisible();
  await expect.poll(async () => (await attempt(me, id)).parts[0]?.essay?.body).toBe(text);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Your response' })).toHaveValue(text);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End section', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Analytical Writing complete' })).toBeVisible();
  await expect.poll(async () => (await attempt(me, id)).parts[0]).toMatchObject({ status: 'finished', timedOut: false, essay: { body: text } });
  expect((await attempt(me, id)).parts[1]?.status).toBe('pending');
}

/** Время вышло на открытом вопросе: часть закрывается по таймеру, ответ до конца засчитан. */
export async function timeRunsOut(page: Page, me: Me) {
  await page.clock.install();
  const id = await startMock(page, 'quant');
  await page.getByRole('radio', { name: 'Quantity A is greater.', exact: true }).click();
  await expect.poll(async () => (await attempt(me, id)).parts[0]?.items?.[0]?.answer?.optionIds).toEqual(['A']);
  await page.clock.fastForward((21 * 60 + 1) * 1000);
  await expect(page.getByRole('heading', { name: 'Time’s up: Quant 1' })).toBeVisible();
  await expect.poll(async () => (await attempt(me, id)).parts[0]).toMatchObject({ status: 'finished', timedOut: true });
}

/** Одна секция меры и «End test» — без балла, с честной причиной; на вкладке — «без оценки». */
export async function resultWithoutScore(page: Page) {
  await startMock(page, 'quant');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await endSection(page);
  await page.getByRole('button', { name: 'End test', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End test', exact: true }).click();
  await expect(page.getByText('Для оценки нужны обе секции')).toBeVisible();
  await expect(page.getByText('0 из 12 верно')).toBeVisible();
  await page.getByRole('button', { name: 'Разобрать ошибки · 12', exact: true }).waitFor();
  if (miniApp(page)) await page.locator('#tg-mock-back').click();
  else await page.getByRole('button', { name: 'Закрыть итог', exact: true }).click();
  await expect(page.getByRole('link', { name: /Пробный экзамен 1.*Quant.*без оценки/ })).toBeVisible();
}

/**
 * Законченная мера Quant с примерным баллом — через API, без интерфейса (#65: «Прогресс» и «История» показывают уже
 * законченную попытку): обе секции верно по ключу формы разработки, на каждый вопрос — больше 15 с. Заголовок
 * возможностей — как у веба: без него сервер не выдал бы форму с новыми типами заданий.
 */
export async function finishedQuantMock(me: Me): Promise<string> {
  const call = async (method: string, path: string, body?: unknown) => schemas.MockAttempt.parse(await me.api(method, path, body, TRAINING_HEADERS));
  const { id } = await call('POST', '/mocks/attempts', { formId: 'dev-practice-1', scope: 'quant' });
  for (const part of ['quant1', 'quant2'] as const) {
    const items = (await call('POST', `/mocks/attempts/${id}/parts/${part}/start`)).parts.find((p) => p.part === part)!.items!;
    const at = new Date().toISOString();
    const answers = items.map(({ position, question }): MockGivenAnswer => {
      const key = questions.get(question.id)!;
      return { position, optionIds: key.numericAnswer ? [] : key.answer, ...(key.numericAnswer && { numericAnswer: key.numericAnswer }), flagged: false, answeredAt: at, elapsedMs: THINK_MS };
    });
    await me.api('POST', `/mocks/attempts/${id}/parts/${part}/answers`, { answers }, TRAINING_HEADERS);
    await call('POST', `/mocks/attempts/${id}/parts/${part}/finish`, { finishedAt: new Date().toISOString(), timedOut: false });
  }
  return id;
}

/**
 * Клавиши пробника на сайте (#66), как в тренировке: буква выбирает вариант и ответ уходит на сервер, Enter и стрелка
 * вправо — следующий вопрос, стрелка влево — прежний; в Review клавиши вопроса не работают.
 */
export async function mockKeys(page: Page, me: Me) {
  const id = await startMock(page, 'quant');
  const question = (n: number) => page.getByRole('heading', { name: new RegExp(`^Question ${n} of \\d+$`) });
  await expect(question(1)).toBeFocused();
  await page.keyboard.press('a');
  await expect(page.getByRole('radio', { name: 'Quantity A is greater.', exact: true })).toBeChecked();
  await expect.poll(async () => (await attempt(me, id)).parts[0]?.items?.[0]?.answer?.optionIds).toEqual(['A']);
  await page.keyboard.press('Enter');
  await expect(question(2)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(question(1)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(question(2)).toBeFocused();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  const review = page.getByRole('heading', { name: /^1 of \d+ answered$/ });
  await expect(review).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('b');
  await expect(review).toBeVisible();
  await page.getByRole('button', { name: 'Return to question 2', exact: true }).click();
  await expect(question(2)).toBeFocused();
  // «b» в Review не выбрала вариант: ответы уходят очередью, поэтому смотрим экран, а не сервер сразу после возврата.
  await expect(page.getByRole('radio', { checked: true }).or(page.getByRole('checkbox', { checked: true }))).toHaveCount(0);
  expect((await attempt(me, id)).parts[0]?.items?.[1]?.answer?.optionIds ?? []).toEqual([]);
}

/** Возврат посреди секции: тот же вопрос, время шло; «Продолжить» на вкладке — туда же. */
export async function resumeAfterReload(page: Page, me: Me) {
  const id = await startMock(page, 'verbal');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Question 3 of 12' })).toBeAttached();
  // Ответ записывается на устройство после перехода: дошёл до сервера — открытый вопрос уже сохранён.
  await page.getByRole('radio').first().click();
  await expect.poll(async () => (await attempt(me, id)).parts[0]?.items?.[2]?.answer).toBeDefined();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Question 3 of 12' })).toBeAttached();
  await expect(page.getByRole('timer')).toHaveText(/^1[0-7]:\d\d$/);
  if (miniApp(page)) await page.locator('#tg-mock-back').click();
  else await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Leave the test?' })).toContainText('The section timer keeps running');
  await page.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(page.getByText('Вы остановились на части Verbal 1.')).toBeVisible();
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Question 3 of 12' })).toBeAttached();
}

/** Без сети ответ остаётся на устройстве и уходит, когда сеть вернулась. */
export async function offlineAnswer(page: Page, me: Me) {
  const id = await startMock(page, 'quant');
  await page.context().setOffline(true);
  await page.getByRole('radio', { name: 'Quantity A is greater.', exact: true }).click();
  await expect(page.getByText('No connection. Your answers are saved on this device and will be sent later.')).toBeVisible();
  expect((await attempt(me, id)).parts[0]?.items?.[0]?.answer).toBeUndefined();
  await page.context().setOffline(false);
  await expect.poll(async () => (await attempt(me, id)).parts[0]?.items?.[0]?.answer?.optionIds).toEqual(['A']);
}

/** Итог для снимка — постоянный: дата, длительность и баллы не зависят от прогона; эссе длинное — видна кнопка оценки. */
const RESULT = { formId: 'dev-practice-1', title: 'Practice Test 1', scope: 'full', startedAt: '2026-10-02T09:00:00Z', finishedAt: '2026-10-02T11:00:00Z', durationSeconds: 7080, abandoned: false,
  percentiles: { id: 'ets-2026-27', windowStart: '2022-07-01', windowEnd: '2025-06-30' },
  measures: [{ measure: 'verbal', correct: 19, total: 27, careless: false, repeat: false, score: { point: 154, low: 146, high: 162, percentileLow: 27, percentileHigh: 90 } },
    { measure: 'quant', correct: 5, total: 12, careless: false, repeat: false, withheld: 'both_sections_needed' }], essay: { words: 312 } };

/** Снимки X1–X7 одним проходом: вкладка, старт, эссе, пауза, вопрос, Review, итог. */
export async function mockScreens(page: Page) {
  await navLink(page, 'Экзамен').click();
  await expect(page.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
  await checkScreen(page, 'mock-home');
  await page.getByRole('button', { name: 'Начать весь' }).click();
  await expect(page.getByRole('heading', { name: 'GRE General Test' })).toBeVisible();
  await checkScreen(page, 'mock-start');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('textbox', { name: 'Your response' }).fill('Ordinary streets show how a city really lives, while monuments show what it wants to be seen as.');
  await page.getByRole('textbox', { name: 'Your response' }).blur();
  const timer = [page.getByRole('timer')];
  await checkScreen(page, 'mock-essay', { mask: timer });
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End section', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Analytical Writing complete' })).toBeVisible();
  await checkScreen(page, 'mock-between');
  await page.getByRole('button', { name: 'Start Verbal 1', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Question 1 of 12' })).toBeAttached();
  await page.getByRole('radio', { name: 'meticulous', exact: true }).click();
  await page.getByRole('button', { name: 'Mark', exact: true }).click();
  await checkScreen(page, 'mock-question', { mask: timer });
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByRole('heading', { name: '1 of 12 answered' })).toBeVisible();
  await checkScreen(page, 'mock-review', { mask: timer });
  await endSection(page);
  await page.route('**/api/mocks/attempts/*/result', (route) => route.fulfill({ json: { ...RESULT, attemptId: attemptId(page) } }));
  await page.getByRole('button', { name: 'End test', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End test', exact: true }).click();
  await expect(page.getByText('146–162')).toBeVisible();
  await checkScreen(page, 'mock-result');
}

/** Доступность X1–X7 и разбора: check — проверка axe текущего экрана (своя в каждом a11y.spec). */
export async function mockAccessibility(page: Page, check: () => Promise<void>) {
  await navLink(page, 'Экзамен').click();
  await expect(page.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
  await check();
  await page.getByRole('button', { name: 'Начать весь' }).click();
  await expect(page.getByRole('heading', { name: 'GRE General Test' })).toBeVisible();
  await check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('textbox', { name: 'Your response' }).fill('Ordinary streets show how a city really lives.');
  await check();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End section', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Analytical Writing complete' })).toBeVisible();
  await check();
  await page.getByRole('button', { name: 'Start Verbal 1', exact: true }).click();
  await page.getByRole('radio', { name: 'meticulous', exact: true }).click();
  await check();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await check();
  await endSection(page);
  await page.getByRole('button', { name: 'End test', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End test', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Пробный экзамен 1' })).toBeVisible();
  await check();
  await page.getByRole('button', { name: /^Разобрать ошибки/ }).click();
  await expect(page.getByText('без ответа', { exact: true })).toBeVisible();
  await check();
}
