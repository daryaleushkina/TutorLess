// «Прогресс» (G1) с данными: ответы засеваются через API от имени человека, экран проверяется настоящим сервером.
import type { Locator, Page } from '@playwright/test';
import { schemas, type GivenAnswer, type TrainingRequest, type TrainingSession } from '../packages/api-client/src';
import { expect, navLink, type Me } from './fixtures';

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
