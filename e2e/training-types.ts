import type { Page, Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { schemas, trainingNumericSolution, type Question } from '../packages/api-client/src';
import { checkScreen, expect } from './fixtures';
import { pick, startSession, finishCheck } from './training';
import { mathSpeech, segments } from '../apps/web/src/math/math';

/** Имя варианта для чтения экрана: формула \( … \) звучит словами (role="math" с озвучкой), остальное — как набрано. */
export function optionName(text: string) {
  return segments(text).map((part) => 'math' in part ? mathSpeech(part.math, 'en') : part.text).join('');
}

const raw: unknown = JSON.parse(readFileSync(new URL('../api/conformance/question-types.json', import.meta.url), 'utf8'));
if (!raw || typeof raw !== 'object' || !('answers' in raw) || !Array.isArray(raw.answers)) throw new Error('invalid conformance fixtures');
const conformance = { answers: raw.answers.map((value: unknown) => {
  if (!value || typeof value !== 'object' || !('question' in value) || !('answer' in value) || !('correct' in value) || typeof value.correct !== 'boolean' || !('badAnswer' in value) || typeof value.badAnswer !== 'boolean') throw new Error('invalid answer fixture');
  return { question: schemas.Question.parse(value.question), answer: schemas.GivenAnswer.parse(value.answer), correct: value.correct, badAnswer: value.badAnswer };
}) };

export const NEW_TYPES = [['multiple_choice_multi', 'Quant'], ['numeric_entry', 'Quant'], ['select_in_passage', 'Verbal'], ['multiple_choice', 'Verbal']] as const;

export async function chooseAnswer(page: Page, q: Question, partial = false) {
  if (q.passage && q.questionType !== 'select_in_passage' && page.viewportSize()!.width < 900) await page.getByRole('tab', { name: 'Вопрос', exact: true }).click();
  if (q.questionType === 'select_in_passage') {
    const correct = q.passage!.paragraphs.flatMap((p) => p.sentences).find((s) => q.answer.includes(s.id))!;
    await page.getByRole('button', { name: correct.text, exact: true }).click(); return;
  }
  if (q.questionType === 'numeric_entry') {
    const value = trainingNumericSolution(q)!;
    if (value.number !== undefined) await page.getByRole('textbox', { name: 'Ответ', exact: true }).fill(value.number.replace('.', ','));
    else {
      // Несокращённый ответ — значение, а не строковое совпадение с ключом.
      const numerator = page.getByRole('textbox', { name: 'Числитель', exact: true });
      const entered = String(BigInt(value.numerator!) * 3n);
      await numerator.fill(entered);
      await expect(numerator).toHaveAttribute('value', entered);
      const denominator = page.getByRole('textbox', { name: 'Знаменатель', exact: true });
      const enteredDenominator = String(BigInt(value.denominator!) * 3n);
      await denominator.fill(enteredDenominator);
      await expect(denominator).toHaveAttribute('value', enteredDenominator);
    }
    return;
  }
  if (partial) {
    const option = q.groups[0]!.options.find((o) => q.answer.includes(o.id))!;
    await page.getByRole('checkbox', { name: optionName(option.text), exact: true }).click();
  } else await pick(page, q);
}

export async function newTypesSession(page: Page, [type, section]: typeof NEW_TYPES[number], mode: 'practice' | 'check' = 'practice') {
  const announced = new Set<string>();
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/home' || request.method() === 'POST' && /^\/api\/trainings(?:$|\/[^/]+\/(?:answers|finish)$)/.test(path)) {
      expect(request.headers()['x-training-capabilities']?.split(',')).toEqual(['text_completion', 'sentence_equivalence', 'quantitative_comparison', 'multiple_choice', 'multiple_choice_multi', 'numeric_entry', 'select_in_passage', 'passage', 'figure']);
      announced.add(path === '/api/home' ? 'home' : path.endsWith('/answers') ? 'answers' : path.endsWith('/finish') ? 'finish' : 'start');
    }
  });
  const home = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/home');
  await page.reload(); await home;
  const session = await startSession(page, mode, 50, section, type);
  if (section === 'Quant') expect(session.items.some((i) => i.question.figure)).toBe(true);
  if (section === 'Verbal') expect(session.items.some((i) => i.question.passage)).toBe(true);
  const delivered = new Set<number>();
  let sync = false;
  await page.route('**/api/trainings/*/answers', async (route) => {
    const capabilities = route.request().headers()['x-training-capabilities']!.split(',');
    expect(capabilities).toEqual(expect.arrayContaining(['multiple_choice_multi', 'numeric_entry', 'select_in_passage', 'passage']));
    expect(capabilities).toContain('figure');
    if (!sync) { await route.abort('internetdisconnected'); return; }
    const response = await route.fetch();
    expect(response.status()).toBe(204);
    for (const answer of schemas.AnswerBatch.parse(route.request().postDataJSON()).answers) delivered.add(answer.position);
    await route.fulfill({ response });
  });
  await page.context().setOffline(true);
  let correct = 0;
  for (const item of session.items) {
    await expect(page.getByLabel(`Вопрос ${item.position + 1} из ${session.items.length}`, { exact: true })).toBeVisible();
    const partial = type === 'multiple_choice_multi' && item.position === 0 && item.question.answer.length > 1;
    await chooseAnswer(page, item.question, partial);
    if (mode === 'practice') {
      await page.getByRole('button', { name: 'Проверить', exact: true }).click();
      await expect(page.getByText(partial ? 'Неверно.' : 'Верно.', { exact: true })).toBeVisible();
    }
    if (!partial) correct++;
    if (item.position === 0) {
      await page.context().setOffline(false); await page.reload();
      if (item.question.passage && item.question.questionType !== 'select_in_passage' && page.viewportSize()!.width < 900) await page.getByRole('tab', { name: 'Вопрос', exact: true }).click();
      if (mode === 'practice') await expect(page.getByText(partial ? 'Неверно.' : 'Верно.', { exact: true })).toBeVisible();
      else {
        await expect(page.getByLabel(`Вопрос 1 из ${session.items.length}`, { exact: true })).toBeVisible();
        if (type === 'numeric_entry') await expect(page.getByRole('textbox').first()).not.toHaveValue('');
        else if (type === 'select_in_passage') await expect(page.getByRole('button', { name: item.question.passage!.paragraphs.flatMap((p) => p.sentences).find((s) => item.question.answer.includes(s.id))!.text, exact: true })).toHaveAttribute('aria-pressed', 'true');
        else await expect(page.getByRole(item.question.selectCount === 1 ? 'radio' : 'checkbox', { name: optionName(item.question.groups[0]!.options.find((o) => item.question.answer.includes(o.id))!.text), exact: true })).toHaveAttribute('aria-checked', 'true');
      }
      expect(delivered.size).toBe(0); await page.context().setOffline(true);
    }
    await page.getByRole('button', { name: item.position === session.items.length - 1 ? mode === 'check' ? 'К списку вопросов' : 'К итогу' : 'Дальше', exact: true }).click();
  }
  if (mode === 'check') await finishCheck(page);
  await expect(page.getByRole('heading', { name: `${correct} из ${session.items.length} верно`, exact: true })).toBeVisible();
  const result = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/api/trainings/${session.id}/finish`));
  sync = true; await page.context().setOffline(false);
  const summary = schemas.TrainingSummary.parse(await (await result).json());
  expect(summary.correct).toBe(correct);
  // Все ответы — на сервере: итог считает их сервер, а конец уходит только после очереди. Считать только запросы,
  // прошедшие через page.route, нельзя: keepalive-запрос при перезагрузке может пройти мимо перехвата, и тогда сверка
  // #50 при открытии видит ответ на сервере и не отправляет его снова.
  expect(summary.unanswered).toBe(0);
  expect([...announced].sort()).toEqual(['answers', 'finish', 'home', 'start']);
}

export async function numericConformanceUi(page: Page) {
  // UI проверяется на тех же примерах, что общая проверка: своих таблиц ожидаемых ответов здесь нет.
  const examples = conformance.answers.filter((c) => c.question.questionType === 'numeric_entry' && !c.badAnswer);
  await page.route('**/api/trainings', async (route) => {
    const response = await route.fetch(); const session = schemas.TrainingSession.parse(await response.json());
    await route.fulfill({ response, json: { ...session, items: examples.map((c, position) => ({ position, question: c.question })) } });
  });
  await page.route('**/api/trainings/*/answers', (route) => route.fulfill({ status: 204 }));
  await page.route('**/api/trainings/*/finish', (route) => route.fulfill({ status: 200, json: { correct: 0, total: examples.length, unanswered: 0, durationSeconds: 0, review: [] } }));
  await startSession(page, 'practice', 50, 'Quant', 'numeric_entry');
  for (let index = 0; index < examples.length; index++) {
    const c = examples[index]!, value = c.answer.numericAnswer;
    if (value?.number !== undefined) await page.getByRole('textbox', { name: 'Ответ', exact: true }).fill(value.number.replace('.', ','));
    else if (value) {
      await page.getByRole('textbox', { name: 'Числитель', exact: true }).fill(value.numerator!);
      await page.getByRole('textbox', { name: 'Знаменатель', exact: true }).fill(value.denominator!);
    }
    if (!value) await page.getByRole('button', { name: 'Не знаю', exact: true }).click();
    else await page.getByRole('button', { name: 'Проверить', exact: true }).click();
    await expect(page.getByText(value ? c.correct ? 'Верно.' : 'Неверно.' : 'Разберём', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: index === examples.length - 1 ? 'К итогу' : 'Дальше', exact: true }).click();
  }
}

// #45 и #47 (решения Даши 04.12.2026): единица у поля и у обоих ответов разбора; без ключа — нейтральный вердикт
// и нет строки «Верный ответ». Задания — из общих примеров, поменяны только единицы и ключ.
export async function numericUnitsAndMissingKey(page: Page) {
  const base = conformance.answers.find((c) => c.question.numericEntry?.format === 'number' && c.question.numericEntry.decimalPlaces === undefined && !c.badAnswer)!.question;
  const money: Question = { ...base, numericEntry: { format: 'number', unitBefore: '$' } };
  const keyless: Question = { ...base, id: '00000000-0000-4000-8000-0000000000e1', numericEntry: { format: 'number', unitAfter: '%' }, numericAnswer: undefined };
  await page.clock.setFixedTime(new Date('2026-10-12T09:00:00Z'));
  await page.route('**/api/trainings', async (route) => {
    const response = await route.fetch(); const session = schemas.TrainingSession.parse(await response.json());
    await route.fulfill({ response, json: { ...session, items: [money, keyless].map((question, position) => ({ position, question })) } });
  });
  await page.route('**/api/trainings/*/answers', (route) => route.fulfill({ status: 204 }));
  await page.route('**/api/trainings/*/finish', (route) => route.fulfill({ status: 200, json: { correct: 0, total: 2, unanswered: 0, durationSeconds: 0, review: [] } }));
  await startSession(page, 'practice', 50, 'Quant', 'numeric_entry');
  await expect(page.getByText('$', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Ответ', exact: true }).fill('21');
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByText('Неверно.', { exact: true })).toBeVisible();
  await expect(page.getByText('$21', { exact: true })).toBeVisible();
  await expect(page.getByText('$3,5', { exact: true })).toBeVisible();
  await checkScreen(page, 'training-b-number-units');
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect(page.getByText('%', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Ответ', exact: true }).fill('40');
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByText('Ответ сохранён — проверить не удалось', { exact: true })).toBeVisible();
  await expect(page.getByText('40\u00a0%', { exact: true })).toBeVisible();
  await expect(page.getByText('Верный ответ', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Неверно.', { exact: true })).toHaveCount(0);
  await checkScreen(page, 'training-b-number-unchecked');
}

// #23 (решения Даши 05.12.2026): формулы как на экзамене — в величинах QC, тексте задания, вариантах и разборе.
export async function formulaScreens(page: Page) {
  const base = conformance.answers.find((c) => c.question.questionType === 'numeric_entry' && !c.question.figure && !c.badAnswer)!.question;
  const qc = ['Quantity A is greater.', 'Quantity B is greater.', 'The two quantities are equal.', 'The relationship cannot be determined from the information given.'];
  const comparison: Question = { ...base, id: '00000000-0000-4000-8000-0000000000f1', questionType: 'quantitative_comparison', prompt: 'Compare Quantity A and Quantity B.',
    condition: '\\(0 < x < 1\\)', quantityA: '\\(x^2\\)', quantityB: '\\(\\sqrt{x}\\)', groups: [{ options: qc.map((text, i) => ({ id: 'ABCD'[i]!, text })) }], selectCount: 1,
    answer: ['B'], numericEntry: undefined, numericAnswer: undefined,
    explanation: { solution: { ru: 'При \\(0 < x < 1\\) степень уменьшает число: \\(x^2 < x < \\sqrt{x}\\).', en: 'For \\(0 < x < 1\\), powers shrink the number: \\(x^2 < x < \\sqrt{x}\\).' },
      options: [{ optionId: 'A', text: { ru: 'Так было бы при \\(x > 1\\).', en: 'That holds for \\(x > 1\\).' } }] } };
  const choice: Question = { ...base, id: '00000000-0000-4000-8000-0000000000f2', questionType: 'multiple_choice', prompt: 'If \\(\\frac{x+1}{2} = \\sqrt{x^2-4}\\) and \\(x > 0\\), which of the following is closest to \\(x\\)?',
    groups: [{ options: ['\\(\\frac{5}{3}\\)', '\\(2\\sqrt{2}\\)', '\\(3^{1.5}\\)', '\\(|{-2.5}|\\)', '\\(\\sqrt[3]{27}\\)'].map((text, i) => ({ id: 'ABCDE'[i]!, text })) }], selectCount: 1,
    answer: ['B'], numericEntry: undefined, numericAnswer: undefined,
    explanation: { solution: { ru: 'Возведём в квадрат: \\(\\frac{(x+1)^2}{4} = x^2 - 4\\).', en: 'Square both sides: \\(\\frac{(x+1)^2}{4} = x^2 - 4\\).' }, options: [] } };
  const number: Question = { ...base, id: '00000000-0000-4000-8000-0000000000f3', prompt: 'What is the value of \\(2^{3} \\times \\left(\\frac{1}{2}\\right)^2 + \\overline{AB}\\) if \\(AB = 1\\)?', numericEntry: { format: 'number' }, numericAnswer: { number: '3' } };
  await page.clock.setFixedTime(new Date('2026-10-12T09:00:00Z'));
  await page.route('**/api/trainings', async (route) => {
    const response = await route.fetch(); const session = schemas.TrainingSession.parse(await response.json());
    await route.fulfill({ response, json: { ...session, questionTypes: ['quantitative_comparison', 'multiple_choice', 'numeric_entry'], items: [comparison, choice, number].map((question, position) => ({ position, question })) } });
  });
  await page.route('**/api/trainings/*/answers', (route) => route.fulfill({ status: 204 }));
  await page.route('**/api/trainings/*/finish', (route) => route.fulfill({ status: 200, json: { correct: 0, total: 3, unanswered: 0, durationSeconds: 0, review: [] } }));
  await startSession(page, 'practice', 50, 'Quant', 'numeric_entry');
  await expect(page.getByRole('math', { name: 'x squared', exact: true })).toBeVisible();
  await expect(page.getByRole('math', { name: 'square root of x', exact: true })).toBeVisible();
  // Первый кадр этого вопроса совпадает с training-b-qc до пикселя: вопрос QC сида (d3f…17) с 07.12 — тот же. Снимок —
  // там (training.ts), и он сам проверяет, что формулы на месте.
  await page.getByRole('radio', { name: 'Quantity A is greater.' }).click();
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByRole('math', { name: 'x в квадрате меньше x меньше корень из x' })).toBeVisible();
  await checkScreen(page, 'training-formulas-qc-review');
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect(page.getByRole('math', { name: /^fraction, numerator x plus 1/ })).toBeVisible();
  await checkScreen(page, 'training-formulas-choice');
  await page.getByRole('radio', { name: /2 square root of 2/ }).click();
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await page.getByRole('textbox', { name: 'Ответ', exact: true }).fill('3');
  // Скобки вокруг дроби — во всю её высоту, степень — над ними (#54).
  await expect(page.locator('svg[data-bracket="("]')).toBeVisible();
  await checkScreen(page, 'training-formulas-number');
}

async function pasteText(page: Page, field: Locator, value: string) {
  await field.fill('');
  await page.evaluate((value) => { const source = document.createElement('textarea'); source.id = 'clipboard-fixture'; source.value = value; document.body.append(source); source.focus(); source.select(); }, value);
  await page.keyboard.press('ControlOrMeta+c'); await page.evaluate(() => document.getElementById('clipboard-fixture')?.remove());
  await field.focus(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('ControlOrMeta+v');
}

export async function numericInvalidPaste(page: Page) {
  await startSession(page, 'practice', 50, 'Quant', 'numeric_entry');
  const number = page.getByRole('textbox', { name: 'Ответ', exact: true });
  const numerator = page.getByRole('textbox', { name: 'Числитель', exact: true });
  const field = await number.count() ? number : numerator;
  await pasteText(page, field, '22,5,0');
  await expect(field).toHaveValue('22,5,0'); await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Проверить', exact: true })).toBeDisabled();
  await page.reload(); await expect(field).toHaveValue('22,5,0');
}

export async function readingScroll(page: Page) {
  await page.route('**/api/trainings', async (route) => {
    const response = await route.fetch(); const session = schemas.TrainingSession.parse(await response.json());
    const first = session.items.find((i) => i.question.passage)!;
    const passage = first.question.passage!;
    const paragraphs = Array.from({ length: 12 }, () => passage.paragraphs[0]!);
    const question = { ...first.question, passage: { ...passage, paragraphs } };
    await route.fulfill({ response, json: { ...session, items: [0, 1].map((position) => ({ position, question: { ...question, id: position === 0 ? question.id : '00000000-0000-4000-8000-000000000099' } })) } });
  });
  await page.route('**/api/trainings/*/answers', (route) => route.fulfill({ status: 204 }));
  const session = await startSession(page, 'practice', 50, 'Verbal', 'multiple_choice');
  if (page.viewportSize()!.width < 900) await expect(page.getByRole('tab', { name: 'Текст', exact: true })).toHaveAttribute('aria-selected', 'true');
  const text = page.getByRole('tabpanel', { name: 'Текст', exact: true });
  await text.evaluate((element) => { element.scrollTop = 370; });
  await expect.poll(() => text.evaluate((e) => e.scrollTop)).toBeGreaterThan(100);
  const top = await text.evaluate((e) => e.scrollTop);
  if (page.viewportSize()!.width < 900) {
    await page.getByRole('tab', { name: 'Вопрос', exact: true }).click();
    await page.getByRole('tab', { name: 'Текст', exact: true }).click();
    await expect.poll(() => text.evaluate((e) => e.scrollTop)).toBe(top);
  }
  await chooseAnswer(page, session.items[0]!.question);
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  if (page.viewportSize()!.width < 900) await expect(page.getByRole('tab', { name: 'Вопрос', exact: true })).toHaveAttribute('aria-selected', 'true');
}

type NewType = (typeof NEW_TYPES)[number][0];

/**
 * Сессия одного нового типа B на своей секунде поддельных часов: задания по id, ответы и итог не доходят до сервера.
 * Каждая сессия — свой тест: все семь одним тестом шли 15–51 с и под нагрузкой гейта не укладывались в 60 с.
 * Секунда сессии — та же, что в прежнем общем прогоне: сессии типов — 0–3, неверные ответы — 4–6.
 */
async function startNewTypeSession(page: Page, type: NewType, second: number) {
  const section = NEW_TYPES.find(([t]) => t === type)![1];
  await page.clock.setFixedTime(new Date('2026-10-12T09:00:00Z'));
  await page.route('**/api/trainings', async (route) => {
    const response = await route.fetch(); const session = schemas.TrainingSession.parse(await response.json());
    await route.fulfill({ response, json: { ...session, items: session.items.toSorted((a, b) => a.question.id.localeCompare(b.question.id)).map((item, position) => ({ ...item, position })) } });
  });
  await page.route('**/api/trainings/*/answers', (route) => route.fulfill({ status: 204 }));
  await page.route('**/api/trainings/*/finish', (route) => route.fulfill({ status: 200, json: { correct: 0, total: 3, unanswered: 0, durationSeconds: 0, review: [] } }));
  const home = new URL(page.url()).pathname;
  await page.clock.setFixedTime(new Date(Date.UTC(2026, 9, 12, 9) + second * 1000));
  await page.goto(home);
  return startSession(page, 'practice', 50, section, type);
}

/** Экраны нового типа B: вопрос, неверный ввод числа, «Проверить» — первым заданием каждого вида. */
export async function newTypeScreens(page: Page, type: NewType) {
  const session = await startNewTypeSession(page, type, NEW_TYPES.findIndex(([t]) => t === type));
  const names = new Set<string>();
  for (const item of session.items) {
    const q = item.question;
    const name = q.questionType === 'numeric_entry' ? q.numericEntry?.format === 'fraction' ? 'fraction' : 'number' : q.questionType === 'select_in_passage' ? 'sentence' : q.passage ? 'rc' : 'multi';
    if (!names.has(name)) {
      if (name === 'rc') {
        await checkScreen(page, 'training-b-rc-text');
        if (page.viewportSize()!.width < 900) await page.getByRole('tab', { name: 'Вопрос', exact: true }).click();
      }
      await chooseAnswer(page, q);
      await checkScreen(page, `training-b-${name}`);
      if (name === 'number' || name === 'fraction') {
        const field = page.getByRole('textbox', { name: name === 'number' ? 'Ответ' : 'Знаменатель', exact: true });
        await pasteText(page, field, name === 'number' ? '22,5,0' : '0');
        await expect(field).toHaveAttribute('aria-invalid', 'true');
        await checkScreen(page, `training-b-${name}-bad`);
        await chooseAnswer(page, q);
      }
      names.add(name);
      await page.getByRole('button', { name: 'Проверить', exact: true }).click();
      await checkScreen(page, `training-b-${name}-correct`);
    } else await page.getByRole('button', { name: 'Не знаю', exact: true }).click();
    await page.getByRole('button', { name: item.position === session.items.length - 1 ? 'К итогу' : 'Дальше', exact: true }).click();
  }
  await expect(page.getByRole('link', { name: 'Все ответы и разборы', exact: true })).toBeVisible();
}

export const WRONG_NEW_TYPES = NEW_TYPES.slice(0, 3).map(([type]) => type);

/** Неверный ответ на первое задание типа B (кроме Multiple Choice). */
export async function newTypeWrongScreen(page: Page, type: NewType) {
  const q = (await startNewTypeSession(page, type, NEW_TYPES.length + NEW_TYPES.findIndex(([t]) => t === type))).items[0]!.question;
  if (type === 'multiple_choice_multi') {
    const correct = q.groups[0]!.options.find((o) => q.answer.includes(o.id))!;
    const wrong = q.groups[0]!.options.find((o) => !q.answer.includes(o.id))!;
    await page.getByRole('checkbox', { name: optionName(correct.text), exact: true }).click();
    await page.getByRole('checkbox', { name: optionName(wrong.text), exact: true }).click();
  } else if (type === 'select_in_passage') {
    const wrong = q.passage!.paragraphs.flatMap((p) => p.sentences).find((s) => !q.answer.includes(s.id))!;
    await page.getByRole('button', { name: wrong.text, exact: true }).click();
  } else if (q.numericEntry?.format === 'number') await page.getByRole('textbox', { name: 'Ответ', exact: true }).fill('999');
  else {
    await page.getByRole('textbox', { name: 'Числитель', exact: true }).fill('999');
    await page.getByRole('textbox', { name: 'Знаменатель', exact: true }).fill('1');
  }
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByText('Неверно.', { exact: true })).toBeVisible();
  await checkScreen(page, `training-b-${type === 'multiple_choice_multi' ? 'multi' : type === 'select_in_passage' ? 'sentence' : 'number'}-wrong`);
}

export async function explicitNumericExamples(page: Page) {
  await page.route('**/api/trainings', async (route) => {
    const response = await route.fetch(); const session = schemas.TrainingSession.parse(await response.json());
    const base = session.items[0]!.question;
    await route.fulfill({ response, json: { ...session, items: [
      { position: 0, question: { ...base, prompt: 'Synthetic decimal entry fixture.', numericEntry: { format: 'number' }, numericAnswer: { number: '22.50' } } },
      { position: 1, question: { ...base, prompt: 'Synthetic fraction entry fixture.', numericEntry: { format: 'fraction' }, numericAnswer: { numerator: '3', denominator: '5' } } },
    ] } });
  });
  await page.route('**/api/trainings/*/answers', (route) => route.fulfill({ status: 204 }));
  await page.route('**/api/trainings/*/finish', (route) => route.fulfill({ status: 200, json: { correct: 2, total: 2, unanswered: 0, durationSeconds: 0, review: [] } }));
  await startSession(page, 'practice', 50, 'Quant', 'numeric_entry');
  const number = page.getByRole('textbox', { name: 'Ответ', exact: true });
  await number.fill('22,5');
  await expect(page.getByRole('button', { name: 'Проверить', exact: true })).toBeEnabled();
  await page.reload(); await expect(number).toHaveValue('22,5');
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByText('Верно.', { exact: true })).toBeVisible();
  await expect(page.getByText('22,5', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await page.getByRole('textbox', { name: 'Числитель', exact: true }).fill('9');
  await page.getByRole('textbox', { name: 'Знаменатель', exact: true }).fill('15');
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByText('Верно.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'К итогу', exact: true }).click();
  await expect(page.getByRole('heading', { name: '2 из 2 верно', exact: true })).toBeVisible();
}

export async function flaggedHover(page: Page) {
  await startSession(page, 'check');
  await page.getByRole('button', { name: 'Отметить, чтобы вернуться', exact: true }).click();
  const marked = page.getByRole('button', { name: 'Снять отметку', exact: true });
  await expect(marked).toBeEnabled();
  await expect(marked).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Вопросы', exact: true }).hover();
  const selectedBackground = await marked.evaluate((button) => getComputedStyle(button).backgroundColor);
  await marked.hover();
  await expect(marked).toHaveCSS('background-color', selectedBackground);
}


export async function readingKeyboard(page: Page, mode: 'practice' | 'check') {
  await page.route('**/api/trainings', async (route) => {
    const response = await route.fetch(); const session = schemas.TrainingSession.parse(await response.json());
    const q = session.items.find((i) => i.question.passage)!.question;
    await route.fulfill({ response, json: { ...session, items: Array.from({ length: 3 }, (_, position) => ({ position, question: { ...q, id: `00000000-0000-4000-8000-00000000009${position}` } })) } });
  });
  await page.route('**/api/trainings/*/answers', (route) => route.fulfill({ status: 204 }));
  const session = await startSession(page, mode, 50, 'Verbal', 'multiple_choice');
  await chooseAnswer(page, session.items[0]!.question);
  if (mode === 'practice') await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect(page.getByLabel('Вопрос 2 из 3', { exact: true })).toBeVisible();
  if (mode === 'practice') {
    await chooseAnswer(page, session.items[1]!.question);
    await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  }
  if (page.viewportSize()!.width < 900) {
    const tab = page.getByRole('tab', { name: 'Вопрос', exact: true });
    await tab.focus(); await page.keyboard.press('ArrowLeft');
    await expect(page.getByRole('tab', { name: 'Текст', exact: true })).toBeFocused();
    await expect(page.getByLabel('Вопрос 2 из 3', { exact: true })).toBeVisible();
    await page.keyboard.press('ArrowRight'); await expect(tab).toBeFocused();
  }
  const panel = page.getByRole('tabpanel', { name: page.viewportSize()!.width < 900 ? 'Вопрос' : 'Текст', exact: true });
  await panel.focus(); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowRight');
  await expect(page.getByLabel('Вопрос 2 из 3', { exact: true })).toBeVisible();
}

export async function readingShortcuts(page: Page) {
  await page.route('**/api/trainings', async (route) => {
    const response = await route.fetch(); const session = schemas.TrainingSession.parse(await response.json());
    const q = session.items.find((i) => i.question.passage)!.question;
    await route.fulfill({ response, json: { ...session, items: [0, 1].map((position) => ({ position, question: { ...q, id: `00000000-0000-4000-8000-00000000009${position}` } })) } });
  });
  await page.route('**/api/trainings/*/answers', (route) => route.fulfill({ status: 204 }));
  const session = await startSession(page, 'practice', 50, 'Verbal', 'multiple_choice');
  const q = session.items[0]!.question;
  const text = page.getByRole('tabpanel', { name: 'Текст', exact: true });
  const textTab = page.getByRole('tab', { name: 'Текст', exact: true });
  const questionTab = page.getByRole('tab', { name: 'Вопрос', exact: true });
  for (const [index, option] of q.groups[0]!.options.entries()) {
    if (page.viewportSize()!.width < 900) await textTab.click();
    await text.focus(); await page.keyboard.press(String.fromCharCode(65 + index));
    if (page.viewportSize()!.width < 900) await questionTab.click();
    await expect(page.getByRole('radio', { name: optionName(option.text), exact: true })).toHaveAttribute('aria-checked', 'true');
  }
  if (page.viewportSize()!.width < 900) {
    await questionTab.focus(); await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Проверить', exact: true })).toBeVisible();
  }
  await chooseAnswer(page, q);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Верно.', { exact: true })).toBeVisible();
}

export async function longOpenQuestion(page: Page) {
  await page.route('**/api/trainings/*/answers', (route) => {
    const answers = schemas.AnswerBatch.parse(route.request().postDataJSON()).answers;
    expect(answers[0]!.elapsedMs).toBe(86_400_000);
    return route.fulfill({ status: 204 });
  });
  const session = await startSession(page, 'practice', 50, 'Quant', 'numeric_entry');
  await page.clock.setFixedTime(new Date(Date.now() + 2 * 86_400_000));
  await chooseAnswer(page, session.items[0]!.question);
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByText('Верно.', { exact: true })).toBeVisible();
}

export async function suspendedWriteExit(page: Page, telegram = false) {
  const home = new URL(page.url()).pathname;
  const session = await startSession(page, 'practice', 50, 'Quant', 'numeric_entry');
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      const request = original.call(this, value, key);
      if (this.name === 'trainings') {
        // Транзакция не сообщает о завершении: экран обязан выйти, не дожидаясь её.
        request.addEventListener = () => {};
        document.documentElement.dataset.fixtureWrite = 'pending';
      }
      return request;
    };
  });
  await chooseAnswer(page, session.items[0]!.question);
  await expect(page.locator('html')).toHaveAttribute('data-fixture-write', 'pending');
  await page.locator(telegram ? '#tg-mock-back' : 'button[aria-label="Закрыть тренировку"]').click();
  await expect(page.getByRole('heading', { name: 'Тренировка', exact: true })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === home);
}

export async function partialBatch(page: Page) {
  const number = conformance.answers.find((c) => c.correct && c.question.questionType === 'numeric_entry' && c.question.numericEntry?.format === 'number')!.question;
  const fraction = conformance.answers.find((c) => c.correct && c.question.questionType === 'numeric_entry' && c.question.numericEntry?.format === 'fraction')!.question;
  const sentence = conformance.answers.find((c) => c.correct && c.question.questionType === 'select_in_passage')!.question;
  const questions = [number, fraction, sentence, number, sentence];
  await page.route('**/api/trainings', async (route) => {
    const response = await route.fetch(); const session = schemas.TrainingSession.parse(await response.json());
    await route.fulfill({ response, json: { ...session, items: questions.map((question, position) => ({ position, question })) } });
  });
  const sent = new Map<number, import('../packages/api-client/src').GivenAnswer>();
  await page.route('**/api/trainings/*/answers', async (route) => {
    for (const answer of schemas.AnswerBatch.parse(route.request().postDataJSON()).answers) sent.set(answer.position, answer);
    await route.fulfill({ status: 204 });
  });
  await page.route('**/api/trainings/*/finish', (route) => route.fulfill({ status: 200, json: { correct: 1, total: 5, unanswered: 4, durationSeconds: 0, review: [] } }));
  await startSession(page, 'check', 50, 'Quant', 'numeric_entry');
  const input = page.getByRole('textbox', { name: 'Ответ', exact: true });
  await input.fill('-');
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowRight');
  await expect(page.getByLabel('Вопрос 1 из 5', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Пропустить', exact: true }).click();
  await page.getByRole('textbox', { name: 'Числитель', exact: true }).fill('9');
  await page.getByRole('button', { name: 'Пропустить', exact: true }).click();
  await page.getByRole('button', { name: 'Отметить, чтобы вернуться', exact: true }).click();
  await page.getByRole('button', { name: 'Пропустить', exact: true }).click();
  await page.getByRole('textbox', { name: 'Ответ', exact: true }).fill('-');
  await page.getByRole('textbox', { name: 'Ответ', exact: true }).fill('');
  await page.getByRole('button', { name: 'Пропустить', exact: true }).click();
  await chooseAnswer(page, sentence);
  await page.getByRole('button', { name: 'К списку вопросов', exact: true }).click();
  await finishCheck(page);
  await expect.poll(() => sent.size).toBe(5);
  for (let position = 0; position < 4; position++) {
    expect(sent.get(position)).not.toHaveProperty('numericAnswer');
    expect(sent.get(position)).not.toHaveProperty('sentenceId');
  }
  expect(sent.get(4)?.sentenceId).toBe(sentence.answer[0]);
}
