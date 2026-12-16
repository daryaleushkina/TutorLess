import { expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { useState } from 'react';
import { schemas, type Question } from '@greprep/api-client';
import { z } from 'zod';
import conformance from '../../../../api/conformance/question-types.json';
import { fakeServer, openStoredTraining } from '../test/app';
import { givenAnswer, questionFixture, trainingSession } from '../test/training';
import { storedTraining, type StoredTraining } from './model';
import { trainingRepository } from './repository';
import { NumericInput } from './NumericAnswer';
import { ShellProvider } from '../shellContext';
import { answerFormat, draftAnswer } from './QuestionContent';
import { dictionaries } from '../i18n/dict';

const numeric = (fraction = false): Question => ({ ...questionFixture('numeric_entry'), groups: [], selectCount: 0, answer: [], prompt: 'Synthetic numeric fixture.',
  numericEntry: { format: fraction ? 'fraction' : 'number' }, numericAnswer: fraction ? { numerator: '3', denominator: '5' } : { number: '22.5' } });
const passage = { id: 'synthetic-passage', paragraphs: Array.from({ length: 5 }, (_, p) => ({ sentences: Array.from({ length: 3 }, (_, s) => ({
  id: `P${p}S${s}`, text: `Synthetic paragraph ${p + 1}, sentence ${s + 1}. A repeated sentence gives the reading panel enough content to scroll independently of the question.`,
})) })) };
const rc = (): Question => ({ ...questionFixture('multiple_choice'), section: 'verbal', passage, prompt: 'Synthetic reading question.' });
const sentence = (): Question => ({ ...rc(), questionType: 'select_in_passage', groups: [], selectCount: 0, answer: ['P0S1'] });
const multi = (): Question => ({ ...questionFixture('multiple_choice_multi'), selectCount: 0, answer: ['A', 'C'] });

function paste(field: Element, value: string) {
  if (!(field instanceof HTMLInputElement)) throw new Error('fixture input missing');
  const before = new InputEvent('beforeinput', { data: value, inputType: 'insertFromPaste', bubbles: true, cancelable: true });
  if (!field.dispatchEvent(before)) throw new Error('paste unexpectedly cancelled');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new InputEvent('input', { data: value, inputType: 'insertFromPaste', bubbles: true }));
}

async function boot(questions: Question[], over: Partial<StoredTraining> = {}, check = false) {
  const training = { ...storedTraining(trainingSession({ mode: check ? 'check' : 'practice', section: questions[0]!.section,
    questionTypes: [...new Set(questions.map((q) => q.questionType))], items: questions.map((question, position) => ({ position, question })) }), Date.now()), ...over };
  const app = await openStoredTraining(training);
  await expect.element(app.screen.getByRole('heading', { level: 1 })).toBeVisible();
  return { ...app, training };
}

test('число: вставка с ошибкой блокирует проверку, запятая нормализуется; Enter проверяет и итог учитывает число', async () => {
  const { screen, training } = await boot([numeric()]);
  const input = screen.getByRole('textbox', { name: 'Ответ', exact: true });
  await expect.element(input).toHaveAttribute('inputmode', 'decimal');
  paste(input.element(), '22,5,0');
  await expect.element(input).toHaveAttribute('aria-invalid', 'true');
  await expect.element(screen.getByRole('alert')).toMatchTextContent('Так число не записать');
  await expect.element(screen.getByRole('button', { name: 'Проверить', exact: true })).toBeDisabled();
  await input.fill('22,5');
  await userEvent.keyboard('{Enter}');
  await expect.element(screen.getByText('Верно.', { exact: true })).toBeVisible();
  await expect.poll(async () => (await trainingRepository.get(training.session.id))?.answers['0']?.numericAnswer).toEqual({ number: '22.5' });
  await screen.getByRole('button', { name: 'К итогу', exact: true }).click();
  await expect.element(screen.getByRole('heading', { name: '1 из 1 верно' })).toBeVisible();
  await screen.getByRole('link', { name: 'Все ответы и разборы' }).click();
  await screen.getByRole('button', { name: 'Ошибки · 0' }).click();
  await expect.element(screen.getByText('Ошибок нет.')).toBeVisible();
  await screen.getByRole('button', { name: 'Все · 1' }).click();
  await screen.getByRole('link', { name: /^Вопрос 1,/ }).click();
  await expect.element(screen.getByText('Верно.', { exact: true })).toBeVisible();
  await screen.getByRole('link', { name: 'Сообщить об ошибке' }).click();
  await expect.element(screen.getByRole('dialog')).toBeVisible();
});

test('дробь: целые поля, нулевой знаменатель и неверная вставка; Enter переносит фокус, 9/15 засчитывается', async () => {
  const { screen } = await boot([numeric(true)]);
  const top = screen.getByRole('textbox', { name: 'Числитель' }), bottom = screen.getByRole('textbox', { name: 'Знаменатель' });
  await expect.element(top).toHaveAttribute('inputmode', 'numeric');
  paste(top.element(), '9x');
  await expect.element(screen.getByRole('alert')).toMatchTextContent('Введите целое число');
  await top.fill('9'); await userEvent.keyboard('{Enter}');
  await expect.element(bottom).toHaveFocus();
  await bottom.fill('0');
  await expect.element(screen.getByRole('alert')).toMatchTextContent('Знаменатель не может быть нулём');
  await expect.element(screen.getByRole('button', { name: 'Проверить', exact: true })).toBeDisabled();
  await bottom.fill('15'); await userEvent.keyboard('{Enter}');
  await expect.element(screen.getByText('Верно.', { exact: true })).toBeVisible();
});

// Ввод на тех же примерах, что общая проверка ответа (api/conformance/question-types.json): число — с запятой, дробь —
// с минусом в любом поле. Сравнение само по себе держит new-types.test.ts; здесь — что поле пропускает каждый пример,
// а экран выносит тот же вердикт (бывший сквозной numericConformanceUi).
const numericExamples = z.object({ answers: z.array(z.object({
  name: z.string(), question: schemas.Question, answer: schemas.GivenAnswer, correct: z.boolean(), badAnswer: z.boolean(),
})) }).parse(conformance).answers.filter((c) => c.question.questionType === 'numeric_entry' && !c.badAnswer);

test('число и дробь: каждый пример общего договора вводится в поля и получает тот же вердикт', async () => {
  const { screen } = await boot(numericExamples.map((c) => c.question));
  for (const [index, c] of numericExamples.entries()) {
    const value = c.answer.numericAnswer;
    if (value?.number !== undefined) {
      const field = screen.getByRole('textbox', { name: 'Ответ', exact: true });
      await field.fill(value.number.replace('.', ','));
      await expect.element(field, { message: c.name }).toHaveValue(value.number.replace('.', ','));
    } else if (value) {
      const top = screen.getByRole('textbox', { name: 'Числитель', exact: true }), bottom = screen.getByRole('textbox', { name: 'Знаменатель', exact: true });
      await top.fill(value.numerator!); await bottom.fill(value.denominator!);
      await expect.element(top, { message: c.name }).toHaveValue(value.numerator!);
      await expect.element(bottom, { message: c.name }).toHaveValue(value.denominator!);
    }
    await screen.getByRole('button', { name: value ? 'Проверить' : 'Не знаю', exact: true }).click();
    await expect.element(screen.getByText(value ? c.correct ? 'Верно.' : 'Неверно.' : 'Разберём', { exact: true }), { message: c.name }).toBeVisible();
    await screen.getByRole('button', { name: index === numericExamples.length - 1 ? 'К итогу' : 'Дальше', exact: true }).click();
  }
});

test('несколько ответов: хотя бы один разрешает проверку, частичный неверен, верные пропущенные отмечены', async () => {
  const { screen } = await boot([multi()]);
  const check = screen.getByRole('button', { name: 'Проверить', exact: true });
  await expect.element(check).toBeDisabled();
  await screen.getByRole('checkbox', { name: 'A word 0', exact: true }).click();
  await expect.element(check).toBeEnabled();
  await screen.getByRole('checkbox', { name: 'B word 0', exact: true }).click();
  await screen.getByRole('checkbox', { name: 'B word 0', exact: true }).click();
  await check.click();
  await expect.element(screen.getByText('Неверно.', { exact: true })).toBeVisible();
  await expect.element(screen.getByRole('checkbox', { name: /C word 0/ })).toHaveAttribute('data-result', 'missed');
});

test('выбор предложения: одна кнопка сменяет другую, неверное и пропущенное верное видны в разборе', async () => {
  const { screen } = await boot([sentence()]);
  await expect.element(screen.getByRole('tablist')).not.toBeInTheDocument();
  const first = screen.getByRole('button', { name: /^Synthetic paragraph 1, sentence 1/ });
  const second = screen.getByRole('button', { name: /^Synthetic paragraph 1, sentence 2/ });
  await second.click(); await first.click();
  await expect.element(second).toHaveAttribute('aria-pressed', 'false');
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect.element(screen.getByText('Неверно.', { exact: true })).toBeVisible();
  await expect.element(first).toHaveAttribute('data-result', 'wrong');
  await expect.element(second).toHaveAttribute('data-result', 'missed');
});

test('RC: первый вопрос открывает текст, второй — вопрос; вкладки и независимые прокрутки', async () => {
  const second = { ...rc(), id: '00000000-0000-4000-8000-000000000002' };
  const { screen } = await boot([rc(), second]);
  const text = screen.getByRole('tab', { name: 'Текст', exact: true }), question = screen.getByRole('tab', { name: 'Вопрос', exact: true });
  await expect.element(text).toHaveAttribute('aria-selected', 'true');
  // Обзор 10.12.2026 (axe aria-allowed-attr): у вкладки — только aria-selected, «нажата» к ней не относится.
  expect(text.element().hasAttribute('aria-pressed')).toBe(false);
  expect(question.element().hasAttribute('aria-pressed')).toBe(false);
  const panel = screen.getByRole('tabpanel', { name: 'Текст', exact: true }).element();
  panel.scrollTop = 190;
  await question.click(); await text.click();
  await expect.poll(() => panel.scrollTop).toBe(190);
  await text.click(); await userEvent.keyboard('{ArrowRight}');
  await expect.element(question).toHaveFocus();
  await userEvent.keyboard('{Home}'); await expect.element(text).toHaveFocus();
  await userEvent.keyboard('{End}'); await expect.element(question).toHaveFocus();
  await userEvent.keyboard('{ArrowLeft}'); await expect.element(text).toHaveFocus();
  await question.click(); await screen.getByRole('radio', { name: 'A word 0', exact: true }).click();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect.element(screen.getByTestId('explanation')).toBeVisible();
  await screen.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect.element(question).toHaveAttribute('aria-selected', 'true');
  await page.viewport(1280, 800);
  try { await expect.element(screen.getByRole('tabpanel', { name: 'Текст', exact: true })).toBeVisible(); }
  finally { await page.viewport(390, 844); }
});

test('RC на узком: «Проверить» с вкладки «Текст» открывает «Вопрос» с вердиктом, проверенный первый вопрос — тоже с «Вопроса» (#124)', async () => {
  // Длинное условие: панель вопроса листается, и прокрутка к вариантам осталась бы после «Проверить».
  const long = { ...rc(), prompt: 'Synthetic reading question with a long stem that wraps. '.repeat(30) };
  const second = { ...rc(), id: '00000000-0000-4000-8000-000000000002' };
  const { screen } = await boot([long, second]);
  const text = screen.getByRole('tab', { name: 'Текст', exact: true }), question = screen.getByRole('tab', { name: 'Вопрос', exact: true });
  await question.click(); await screen.getByRole('radio', { name: 'A word 0', exact: true }).click();
  const panel = screen.getByRole('tabpanel', { name: 'Вопрос', exact: true }).element();
  panel.scrollTop = panel.scrollHeight;
  await expect.poll(() => panel.scrollTop).toBeGreaterThan(0);
  await text.click();
  // Enter с панели «Текст» — главное действие: проверить. Панель скрывается, фокус переходит в панель вопроса.
  screen.getByRole('tabpanel', { name: 'Текст', exact: true }).element().focus();
  await userEvent.keyboard('{Enter}');
  await expect.element(question).toHaveAttribute('aria-selected', 'true');
  await expect.element(screen.getByText('Верно.', { exact: true })).toBeVisible();
  expect(document.activeElement).toBe(panel);
  // Панель — сверху, вердикт в её видимой части.
  await expect.poll(() => panel.scrollTop).toBe(0);
  const verdict = screen.getByText('Верно.', { exact: true }).element().getBoundingClientRect(), view = panel.getBoundingClientRect();
  expect(verdict.top).toBeGreaterThanOrEqual(view.top); expect(verdict.bottom).toBeLessThanOrEqual(view.bottom);
  await screen.getByRole('button', { name: 'Дальше', exact: true }).click();
  await screen.getByRole('button', { name: 'Предыдущий вопрос', exact: true }).click();
  await expect.element(screen.getByText('Верно.', { exact: true })).toBeVisible();
  await expect.element(question).toHaveAttribute('aria-selected', 'true');
});

test('числа в проверке: неполная дробь не отвечена, полная — отвечена; итог и разбор не читают optionIds', async () => {
  const { screen, training } = await boot([numeric(true)], {}, true);
  await screen.getByRole('textbox', { name: 'Числитель' }).fill('9');
  await screen.getByRole('button', { name: 'Вопросы', exact: true }).click();
  await expect.element(screen.getByRole('button', { name: 'Вопрос 1, без ответа', exact: true })).toBeVisible();
  await screen.getByRole('button', { name: 'Вопрос 1, без ответа', exact: true }).click();
  await screen.getByRole('textbox', { name: 'Знаменатель' }).fill('15');
  await screen.getByRole('button', { name: 'Отметить, чтобы вернуться' }).click();
  await screen.getByRole('button', { name: 'Вопросы', exact: true }).click();
  await expect.element(screen.getByRole('button', { name: 'Вопрос 1, отвечен, отмечен', exact: true })).toBeVisible();
  await screen.getByRole('button', { name: 'Завершить проверку', exact: true }).click();
  await expect.element(screen.getByRole('heading', { name: '1 из 1 верно' })).toBeVisible();
  await expect.poll(async () => (await trainingRepository.get(training.session.id))?.answers['0']?.numericAnswer).toEqual({ numerator: '9', denominator: '15' });
});

test('неверный и неизвестный числовой ответ показывают верное значение, RC остаётся доступен в разборе', async () => {
  const questions = [numeric(), numeric(true), rc(), sentence()];
  const { screen } = await boot(questions, { answers: {
    0: givenAnswer({ optionIds: [], numericAnswer: { number: '21' } }),
    1: givenAnswer({ position: 1, optionIds: [], dontKnow: true }),
    2: givenAnswer({ position: 2 }), 3: givenAnswer({ position: 3, optionIds: [], sentenceId: 'P0S1' }),
  }, finish: { finishedAt: new Date().toISOString(), timedOut: false } });
  await screen.getByRole('link', { name: 'Все ответы и разборы' }).click();
  await screen.getByRole('link', { name: /^Вопрос 1,/ }).click();
  await expect.element(screen.getByText('22,5', { exact: true })).toBeVisible();
  await screen.getByRole('button', { name: 'Следующий вопрос', exact: true }).click();
  await expect.element(screen.getByText('3 / 5', { exact: true })).toBeVisible();
  await screen.getByRole('button', { name: 'Следующий вопрос', exact: true }).click();
  await screen.getByRole('tab', { name: 'Текст', exact: true }).click();
  await expect.element(screen.getByText('Абзац 1', { exact: true })).toBeVisible();
  await screen.getByRole('button', { name: 'Следующий вопрос', exact: true }).click();
  await expect.element(screen.getByText('Верно.', { exact: true })).toBeVisible();
});

test('управляемое поле принимает значение снаружи и сохраняет нативное редактирование', async () => {
  function Input({ external }: { external?: string }) { const [value, setValue] = useState(''); return <NumericInput label="Fixture" value={value} onChange={setValue} externalValue={external} />; }
  const app = await render(<Input />);
  const input = page.getByRole('textbox', { name: 'Fixture' });
  await input.fill('1');
  const field = input.element();
  field.dispatchEvent(new InputEvent('beforeinput', { data: 'x', inputType: 'insertText', bubbles: true, cancelable: true }));
  await userEvent.keyboard('{Enter}');
  await app.rerender(<Input external="22.5" />);
  await expect.element(input).toHaveValue('22.5');
  await userEvent.keyboard('x');
  await expect.element(input).toHaveValue('22.5');
});

test('поле принимает необязательные единицы до и после числа, связывает их с полем и убирает при отсутствии', async () => {
  const changed = vi.fn();
  const app = await render(<NumericInput label="Fixture units" value="22.5" onChange={changed} unitBefore="$" unitAfter="USD" describedBy="fixture-error" />);
  const input = page.getByRole('textbox', { name: 'Fixture units', exact: true });
  await expect.element(page.getByText('$', { exact: true })).toBeVisible();
  await expect.element(page.getByText('USD', { exact: true })).toBeVisible();
  const descriptions = input.element().getAttribute('aria-describedby')!.split(' ');
  expect(descriptions[0]).toBe('fixture-error');
  expect(descriptions.slice(1).map((id) => document.getElementById(id)?.textContent)).toEqual(['$', 'USD']);
  await app.rerender(<NumericInput label="Fixture units" value="22.5" onChange={changed} unitAfter="%" />);
  await expect.element(page.getByText('$', { exact: true })).not.toBeInTheDocument();
  await expect.element(page.getByText('%', { exact: true })).toBeVisible();
  await app.rerender(<NumericInput label="Fixture units" value="22.5" onChange={changed} />);
  await expect.element(page.getByText('%', { exact: true })).not.toBeInTheDocument();
  await expect.element(input).not.toHaveAttribute('aria-describedby');
  await expect.element(input).toHaveValue('22.5');
  await input.click(); await userEvent.keyboard('x');
  expect(changed).not.toHaveBeenCalled();
});

test('у нескольких ответов с заданным количеством проверка ждёт все варианты и клавиши остаются в реестре', async () => {
  const q = { ...multi(), selectCount: 2 };
  const { screen } = await boot([q]);
  await expect.element(screen.getByText('Выберите 2 ответа.', { exact: true })).toBeVisible();
  await userEvent.keyboard('a');
  await expect.element(screen.getByText('Выберите ещё 1 ответ', { exact: true })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Проверить', exact: true })).toBeDisabled();
  await userEvent.keyboard('c');
  await expect.element(screen.getByRole('button', { name: 'Проверить', exact: true })).toBeEnabled();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect.element(screen.getByText('Верно.', { exact: true })).toBeVisible();
});

test('черновики кодеков: неполные значения и неизвестный выбор не становятся полными ответами', () => {
  const n = numeric(true), format = answerFormat(n)!;
  expect(format.decode(givenAnswer({ optionIds: [], numericAnswer: { numerator: '9' } }))).toEqual(['9', '']);
  expect(format.decode(givenAnswer({ optionIds: [], numericAnswer: { denominator: '15' } }))).toEqual(['', '15']);
  expect(format.select(n, [], 'a')).toEqual({ value: [], limit: false });
  expect(format.isComplete(n, undefined)).toBe(false);
  const s = sentence(), sentenceFormat = answerFormat(s)!;
  expect(sentenceFormat.decode(givenAnswer({ optionIds: [] }))).toEqual([]);
  expect(sentenceFormat.isComplete(s, draftAnswer(s, ['missing']))).toBe(false);
  expect(answerFormat(multi())!.isComplete(multi(), draftAnswer(multi(), []))).toBe(false);
});

test('«Несколько ответов» с числом: слово «ответ» с падежами в подсказке и в «Выберите ещё…» (#125)', () => {
  const instruction = (n: number, locale: 'ru' | 'en') => answerFormat(multi())!.instruction({ ...multi(), selectCount: n }, dictionaries[locale].training).replace(/\u00a0/g, ' ');
  const more = (n: number, locale: 'ru' | 'en') => dictionaries[locale].training.question_pick_more(n).replace(/\u00a0/g, ' ');
  expect([1, 2, 5, 21].map((n) => instruction(n, 'ru'))).toEqual(['Выберите 1 ответ.', 'Выберите 2 ответа.', 'Выберите 5 ответов.', 'Выберите 21 ответ.']);
  expect([1, 3].map((n) => instruction(n, 'en'))).toEqual(['Choose 1 answer.', 'Choose 3 answers.']);
  expect([1, 2, 5, 21].map((n) => more(n, 'ru'))).toEqual(['Выберите ещё 1 ответ', 'Выберите ещё 2 ответа', 'Выберите ещё 5 ответов', 'Выберите ещё 21 ответ']);
  expect([1, 4].map((n) => more(n, 'en'))).toEqual(['Pick 1 more answer', 'Pick 4 more answers']);
});


for (const shell of ['site', 'telegram'] as const) for (const device of [
  { name: 'iPhone', platform: 'ios', agent: 'iPhone', touch: 5, mode: 'text' },
  { name: 'iPad', platform: 'ios', agent: 'iPad', touch: 5, mode: 'text' },
  { name: 'iPadOS desktop UA', platform: 'ios', agent: 'Macintosh', touch: 5, mode: 'text' },
  { name: 'Android', platform: 'android', agent: 'Android', touch: 5, mode: 'decimal' },
  { name: 'computer', platform: 'tdesktop', agent: 'Macintosh', touch: 0, mode: 'decimal' },
]) test(`клавиатура ${shell}: ${device.name}`, async () => {
  // Платформа Telegram приоритетнее UA: iOS проверяется также с агентом компьютера.
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(device.agent);
  vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(device.touch);
  const wrap = (integer = false) => <ShellProvider value={{ shell, launch: shell === 'telegram' ? { initDataRaw: '', languageCode: 'ru', platform: device.platform } : null }}>
    <NumericInput value="" onChange={() => {}} label="Keyboard fixture" integer={integer} />
  </ShellProvider>;
  const app = await render(wrap());
  await expect.element(page.getByRole('textbox')).toHaveAttribute('inputmode', device.mode);
  await app.rerender(wrap(true));
  await expect.element(page.getByRole('textbox')).toHaveAttribute('inputmode', device.mode === 'text' ? 'text' : 'numeric');
});

test('дробь: Enter у числителя — next, у знаменателя — done', async () => {
  const { screen } = await boot([numeric(true)]);
  await expect.element(screen.getByRole('textbox', { name: 'Числитель' })).toHaveAttribute('enterkeyhint', 'next');
  await expect.element(screen.getByRole('textbox', { name: 'Знаменатель' })).toHaveAttribute('enterkeyhint', 'done');
});

for (const fraction of [false, true]) test(`число ${fraction ? 'дробью' : 'десятичное'}: начало записи не вызывает ошибку, длина имеет свою ошибку`, async () => {
  const { screen } = await boot([numeric(fraction)]);
  const input = screen.getByRole('textbox', { name: fraction ? 'Числитель' : 'Ответ', exact: true });
  for (const value of fraction ? ['-', ''] : ['-', '.', ',', '-0.']) {
    await input.fill(value);
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
  }
  if (fraction) {
    await input.fill('9');
    await screen.getByRole('textbox', { name: 'Знаменатель' }).fill('-');
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Проверить', exact: true })).toBeDisabled();
  }
  await input.fill('1'.repeat(129));
  await expect.element(screen.getByRole('alert')).toHaveTextContent('Не больше 128 символов в поле. Сократите запись числа.');
});

for (const check of [true, false]) test(`RC: стрелки вкладки и панели на позиции 2 ${check ? 'в проверке' : 'после проверки'} не листают вопросы`, async () => {
  const questions = [rc(), { ...rc(), id: '00000000-0000-4000-8000-000000000002' }, { ...rc(), id: '00000000-0000-4000-8000-000000000003' }];
  const { screen, training } = await boot(questions, { position: 1, ...(check ? {} : { answers: { 1: givenAnswer({ position: 1 }) } }) }, check);
  const tab = screen.getByRole('tab', { name: 'Вопрос', exact: true });
  await tab.click(); await userEvent.keyboard('{ArrowLeft}');
  await expect.element(screen.getByRole('tab', { name: 'Текст', exact: true })).toHaveFocus();
  await expect.element(screen.getByLabelText('Вопрос 2 из 3')).toBeVisible();
  const panel = screen.getByRole('tabpanel', { name: 'Текст', exact: true });
  (panel.element() as HTMLElement).focus(); await userEvent.keyboard('{ArrowLeft}');
  await expect.element(screen.getByLabelText('Вопрос 2 из 3')).toBeVisible();
  const queued = vi.spyOn(trainingRepository, 'holdSync');
  const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
  event.preventDefault(); window.dispatchEvent(event);
  expect(queued).not.toHaveBeenCalled();
  await expect.poll(async () => (await trainingRepository.get(training.session.id))?.position).toBe(1);
});

test('стрелки в поле числа на позиции 2 не листают вопросы', async () => {
  const { screen, training } = await boot([numeric(), { ...numeric(), id: '00000000-0000-4000-8000-000000000002' }], { position: 1 }, true);
  await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('22');
  await userEvent.keyboard('{ArrowLeft}{ArrowRight}');
  await expect.poll(async () => (await trainingRepository.get(training.session.id))?.position).toBe(1);
});

test('несколько ответов: доступность различает выбранный верный, пропущенный верный, выбранный неверный и невыбранный', async () => {
  const q = multi(); q.groups[0]!.options.push({ id: 'D', text: 'D word 0' });
  const { screen } = await boot([q]);
  await screen.getByRole('checkbox', { name: 'A word 0', exact: true }).click();
  await screen.getByRole('checkbox', { name: 'B word 0', exact: true }).click();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  for (const [letter, state] of [['A', 'выбран, верный'], ['C', 'не выбран, верный'], ['B', 'выбран, неверный'], ['D', 'не выбран']]) {
    await expect.element(screen.getByRole('checkbox', { name: `${letter} word 0 ${state}`, exact: true })).toBeVisible();
  }
});

for (const [q, label] of [[rc(), 'Reading Comprehension'], [numeric(true), 'Ввод дробью']] as const) test(`название типа в h1 и разборе: ${label}`, async () => {
  const { screen } = await boot([q], { answers: { 0: givenAnswer({ dontKnow: true, optionIds: [] }) }, finish: { finishedAt: new Date().toISOString(), timedOut: false } });
  await screen.getByRole('link', { name: 'Все ответы и разборы' }).click();
  await expect.element(screen.getByRole('link', { name: new RegExp(`Вопрос 1,.*${label}`) })).toBeVisible();
});

test('скрытый h1 числового задания совпадает с шапкой', async () => {
  const { screen } = await boot([numeric(true)]);
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Ввод дробью', exact: true })).toBeVisible();
  await expect.element(screen.getByRole('heading', { level: 1 })).toHaveAttribute('lang', 'ru');
});

test('длинные единицы на узком экране переносятся, поле остаётся пригодным (#45)', async () => {
  await render(<div style={{ width: 288 }} data-testid="narrow"><NumericInput label="Fixture long units" value="" onChange={() => {}} unitBefore="USD" unitAfter="per square meter" /></div>);
  const box = page.getByTestId('narrow').element().getBoundingClientRect();
  const field = page.getByRole('textbox', { name: 'Fixture long units', exact: true }).element().getBoundingClientRect();
  const units = [...document.querySelectorAll('[data-testid="narrow"] span')].map((unit) => unit.getBoundingClientRect());
  expect(field.width).toBeGreaterThanOrEqual(128);
  for (const unit of units) {
    expect(unit.left).toBeGreaterThanOrEqual(box.left);
    expect(unit.right).toBeLessThanOrEqual(box.right + 0.5);
    expect(unit.width).toBeGreaterThan(20);
  }
  expect(field.right).toBeLessThanOrEqual(box.right + 0.5);
});

for (const [size, after] of [['normal', 'per square meter'], ['large', 'per microsecond']] as const) test(`экран 320 px, текст ${size}: вопрос с длинными единицами не шире экрана (#45)`, async () => {
  await page.viewport(320, 700);
  document.documentElement.dataset.textSize = size;
  const q = { ...numeric(), numericEntry: { format: 'number', unitBefore: 'USD', unitAfter: after } } satisfies Question;
  const { screen } = await boot([q]);
  const field = screen.getByRole('textbox', { name: 'Ответ', exact: true });
  await expect.element(field).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
  expect(field.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(128);
  for (const text of ['USD', after]) {
    const unit = screen.getByText(text, { exact: true }).element().getBoundingClientRect();
    expect(unit.right).toBeLessThanOrEqual(320);
    expect(unit.width).toBeGreaterThan(20);
  }
});

test('формулы в величинах, вариантах и разборе: вид, озвучка и «Почему не …?» строкой (#23)', async () => {
  const q: Question = { ...questionFixture('quantitative_comparison'), condition: '\\(0 < x < 1\\)', quantityA: '\\(x^2\\)', quantityB: '\\(\\sqrt{x}\\)',
    groups: [{ options: [{ id: 'A', text: 'Quantity A is greater.' }, { id: 'B', text: '\\(\\frac{x}{2}\\)' }, { id: 'C', text: 'The two quantities are equal.' }] }],
    answer: ['A'], explanation: { solution: { ru: 'При \\(0 < x < 1\\) верно \\(x^2 < \\sqrt{x}\\), *но не при \\(x > 1\\)*.', en: 'For \\(0 < x < 1\\), \\(x^2 < \\sqrt{x}\\).' }, options: [{ optionId: 'B', text: { ru: 'Это не \\(x^2\\).', en: 'It is not \\(x^2\\).' } }] } };
  const { screen } = await boot([q]);
  await expect.element(screen.getByRole('math', { name: '0 is less than x is less than 1' })).toBeVisible();
  await expect.element(screen.getByRole('math', { name: 'x squared', exact: true })).toBeVisible();
  await expect.element(screen.getByRole('math', { name: 'square root of x' })).toBeVisible();
  await screen.getByRole('radio', { name: /x over 2/ }).click();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect.element(screen.getByRole('math', { name: '0 меньше x меньше 1' })).toBeVisible();
  // Выделение может обнимать формулу: она остаётся формулой внутри <mark>.
  await expect.element(screen.getByRole('math', { name: 'x больше 1' })).toBeVisible();
  expect(screen.getByRole('math', { name: 'x больше 1' }).element().closest('mark')).not.toBeNull();
  await screen.getByRole('button', { name: 'Почему не x/2?', exact: true }).click();
  await expect.element(screen.getByRole('math', { name: 'x в квадрате', exact: true })).toBeVisible();
});

test('пропуск Text Completion называет вариант с формулой строкой, а не записью (#23)', async () => {
  const q = questionFixture('text_completion');
  q.groups[0]!.options[1]!.text = '\\(x^2\\)';
  const { screen } = await boot([q]);
  await screen.getByRole('radio', { name: 'x squared' }).click();
  await expect.element(screen.getByRole('img', { name: /: x²$/ })).toBeVisible();
  expect(screen.getByRole('img', { name: /: x²$/ }).element().textContent).toContain('x²');
});

test('русский разбор выводит десятичный ответ с запятой', async () => {
  const { screen } = await boot([numeric()]);
  await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('22,5');
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect.element(screen.getByText('22,5', { exact: true })).toBeVisible();
});

for (const type of ['text_completion', 'sentence_equivalence'] as const) test(`проверка: сохранённый частичный ${type} ведёт «Дальше»`, async () => {
  const q = questionFixture(type, type === 'text_completion' ? 3 : 1);
  const partial = [q.groups[0]!.options[0]!.id];
  const { screen } = await boot([q, numeric()], { answers: { 0: givenAnswer({ optionIds: partial }) } }, true);
  await expect.element(screen.getByRole('button', { name: 'Дальше', exact: true })).toBeVisible();
});

test('проверка: полный черновик при старом неполном ответе сохраняет подпись «Дальше»', async () => {
  const { screen } = await boot([numeric(true), numeric()], { drafts: { 0: ['9', '15'] }, answers: { 0: givenAnswer({ optionIds: [] }) } }, true);
  await expect.element(screen.getByRole('button', { name: 'Дальше', exact: true })).toBeVisible();
});

for (const check of [false, true]) test(`серия нажатий: одна запись ${check ? 'ответа проверки' : 'черновика'} и кнопка свободна`, async () => {
  const { screen, training } = await boot([numeric()], {}, check);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const answer = trainingRepository.answer.bind(trainingRepository), draft = trainingRepository.draft.bind(trainingRepository);
  const write = check ? vi.spyOn(trainingRepository, 'answer').mockImplementation(async (...args) => { await held; await answer(...args); })
    : vi.spyOn(trainingRepository, 'draft').mockImplementation(async (...args) => { await held; await draft(...args); });
  const input = screen.getByRole('textbox', { name: 'Ответ', exact: true });
  for (const value of ['2', '22', '22,', '22,5']) paste(input.element(), value);
  try {
    await expect.poll(() => write.mock.calls.length).toBe(1);
    // Транзакция ещё не завершена: кнопка свободна и во время фоновой записи, а не только до и после неё.
    await expect.element(screen.getByRole('button', { name: check ? 'К списку вопросов' : 'Проверить', exact: true })).toBeEnabled();
  } finally { release(); }
  await expect.poll(async () => (await trainingRepository.get(training.session.id))?.drafts?.['0']).toEqual(['22,5']);
  expect(write).toHaveBeenCalledTimes(1);
});

for (const event of ['pagehide', 'visibilitychange'] as const) test(`уход ${event} сразу после ввода сохраняет последний черновик`, async () => {
  const { screen, training } = await boot([numeric()]);
  const write = vi.spyOn(trainingRepository, 'draft');
  const checkpoint = vi.spyOn(trainingRepository, 'checkpointDraft');
  paste(screen.getByRole('textbox', { name: 'Ответ', exact: true }).element(), '22,5');
  expect(write).not.toHaveBeenCalled();
  if (event === 'visibilitychange') {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden'); document.dispatchEvent(new Event(event));
  } else window.dispatchEvent(new Event(event));
  expect(write).toHaveBeenCalledTimes(1);
  expect(checkpoint).toHaveBeenCalledWith(training.session.id, expect.objectContaining({ ids: ['22,5'] }), trainingRepository.reportOwner(), expect.any(Function));
  await expect.poll(async () => (await trainingRepository.get(training.session.id))?.drafts?.['0']).toEqual(['22,5']);
});

for (const fraction of [false, true]) test(`длина ${fraction ? 'дроби' : 'числа'}: отдельная ошибка после 128 символов`, async () => {
  const { screen } = await boot([numeric(fraction)]);
  await screen.getByRole('textbox', { name: fraction ? 'Числитель' : 'Ответ', exact: true }).fill('1'.repeat(129));
  await expect.element(screen.getByRole('alert')).toHaveTextContent('Не больше 128 символов в поле. Сократите запись числа.');
});

test('выбор предложения: доступность сохраняет знаки «Ваш» и «Верный»', async () => {
  const q = sentence();
  const { screen } = await boot([q]);
  await screen.getByRole('button', { name: q.passage!.paragraphs[0]!.sentences[0]!.text, exact: true }).click();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect.element(screen.getByRole('button', { name: `${q.passage!.paragraphs[0]!.sentences[0]!.text}ваше`, exact: true })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: `${q.passage!.paragraphs[0]!.sentences[1]!.text}верное`, exact: true })).toBeVisible();
});


for (const fraction of [false, true]) for (const key of ['missing', 'broken'] as const) test(`число ${fraction ? 'дробью' : 'десятичное'} с ключом ${key} сохраняется и отправляется по форме`, async () => {
  const q = numeric(fraction);
  q.numericAnswer = key === 'missing' ? undefined : fraction ? { numerator: 'broken', denominator: '5' } : { number: 'broken' };
  const { screen, training } = await boot([q]);
  const sent: unknown[] = [];
  fakeServer({ [`POST /api/trainings/${training.session.id}/answers`]: async (req) => { sent.push(await req.json()); return new Response(null, { status: 204 }); } });
  if (fraction) {
    await screen.getByRole('textbox', { name: 'Числитель', exact: true }).fill('9');
    await screen.getByRole('textbox', { name: 'Знаменатель', exact: true }).fill('15');
  } else await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('22,5');
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect.poll(async () => (await trainingRepository.get(training.session.id))?.answers['0']?.numericAnswer).toEqual(fraction ? { numerator: '9', denominator: '15' } : { number: '22.5' });
  await trainingRepository.sync();
  expect(sent).toEqual([expect.objectContaining({ answers: [expect.objectContaining({ numericAnswer: fraction ? { numerator: '9', denominator: '15' } : { number: '22.5' } })] })]);
  // #47: без ключа разбор не выдумывает ни «Неверно», ни пустую дробь « / ».
  await expect.element(screen.getByText('Ответ сохранён — проверить не удалось', { exact: true })).toBeVisible();
  await expect.element(screen.getByText('Неверно.', { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByText('Верный ответ', { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByText('Ваш ответ', { exact: true })).toBeVisible();
  await expect.element(screen.getByText(fraction ? '9 / 15' : '22,5', { exact: true })).toBeVisible();
});

test('единицы: подпись у поля, в разборе — у ответа человека и у верного (#45)', async () => {
  const money = { ...numeric(), id: '00000000-0000-4000-8000-0000000000a1', numericEntry: { format: 'number', unitBefore: '$' } } satisfies Question;
  const share = { ...numeric(), id: '00000000-0000-4000-8000-0000000000a2', numericEntry: { format: 'number', unitAfter: '%' }, numericAnswer: { number: '40' } } satisfies Question;
  const { screen } = await boot([money, share]);
  await expect.element(screen.getByText('$', { exact: true })).toBeVisible();
  await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('21');
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect.element(screen.getByText('$21', { exact: true })).toBeVisible();
  await expect.element(screen.getByText('$22,5', { exact: true })).toBeVisible();
  await screen.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect.element(screen.getByText('%', { exact: true })).toBeVisible();
  await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('40');
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect.element(screen.getByText('40\u00a0%', { exact: true })).toBeVisible();
  await expect.element(screen.getByText('Верный ответ', { exact: true })).not.toBeInTheDocument();
});

test('«Почему не …?» с вариантом-предложением: без двойного знака и в кавычках (#46)', async () => {
  const q = rc();
  q.groups = [{ options: [{ id: 'A', text: 'Loans increased in September.' }, { id: 'B', text: 'Longer hours were the sole cause of the increase.' }] }];
  q.answer = ['A'];
  q.explanation = { ...q.explanation, options: [{ optionId: 'B', text: { ru: 'Текст не называет причину.', en: 'The text names no cause.' } }] };
  const { screen } = await boot([q]);
  if (await screen.getByRole('tab', { name: 'Вопрос', exact: true }).query()) await screen.getByRole('tab', { name: 'Вопрос', exact: true }).click();
  await screen.getByRole('radio', { name: /Longer hours/ }).click();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await screen.getByRole('button', { name: 'Почему не «Longer hours were the sole cause of the increase»?', exact: true }).click();
  await expect.element(screen.getByTestId('explanation-option')).toHaveTextContent('Текст не называет причину.');
  await screen.getByRole('button', { name: 'EN', exact: true }).click();
  await expect.element(screen.getByRole('button', { name: 'Why not “Longer hours were the sole cause of the increase”?', exact: true })).toBeVisible();
});

test('журнал ухода не подменяет нового владельца и переживает отказ необязательной очистки', async () => {
  const { screen } = await boot([numeric()]);
  const failed = vi.spyOn(trainingRepository.store.leavingDrafts, 'put').mockImplementationOnce(() => { throw new Error('storage unavailable'); });
  await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('2');
  window.dispatchEvent(new Event('pagehide'));
  await expect.poll(() => failed.mock.calls.length).toBe(1);
  await expect.poll(async () => (await trainingRepository.list())[0]?.drafts?.['0']).toEqual(['2']);
  await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
  await expect.element(screen.getByRole('textbox', { name: 'Ответ', exact: true })).toHaveValue('2');
  const owner = trainingRepository.reportOwner()!;
  const id = (await trainingRepository.list())[0]!.session.id;
  expect(() => trainingRepository.checkpointDraft(id, { savedAt: 1, position: 0, ids: ['wrong'] }, { ...owner, revision: owner.revision + 1 })).toThrow();
  vi.spyOn(trainingRepository.store.leavingDrafts, 'remove').mockImplementationOnce(() => { throw new Error('storage unavailable'); });
  await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('22');
  await expect.poll(async () => (await trainingRepository.list())[0]?.drafts?.['0']).toEqual(['22']);
  await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
  await expect.element(screen.getByRole('textbox', { name: 'Ответ', exact: true })).toHaveValue('22');
});

test('RC: Enter после нажатия варианта проверяет ответ', async () => {
  const { screen } = await boot([rc()]);
  await expect.element(screen.getByRole('heading', { level: 1 })).toHaveAttribute('lang', 'en');
  await screen.getByRole('tab', { name: 'Вопрос', exact: true }).click();
  await screen.getByRole('radio', { name: 'A word 0', exact: true }).click();
  await userEvent.keyboard('{Enter}');
  await expect.element(screen.getByTestId('explanation')).toBeVisible();
});

test('RC: A–F на самой панели текста выбирают варианты, Enter вкладки остаётся нативным', async () => {
  const q = rc();
  q.groups[0]!.options = 'ABCDEF'.split('').map((id) => ({ id, text: `${id} fixture` }));
  const { screen } = await boot([q]);
  const panel = screen.getByRole('tabpanel', { name: 'Текст', exact: true });
  for (const letter of 'abcdef') {
    (panel.element() as HTMLElement).focus();
    await userEvent.keyboard(letter);
    await screen.getByRole('tab', { name: 'Вопрос', exact: true }).click();
    await expect.element(screen.getByRole('radio', { name: `${letter.toUpperCase()} fixture`, exact: true })).toHaveAttribute('aria-checked', 'true');
    await screen.getByRole('tab', { name: 'Текст', exact: true }).click();
  }
  await userEvent.keyboard('{Enter}');
  await expect.element(screen.getByTestId('explanation')).not.toBeInTheDocument();
});

for (const type of ['text_completion', 'quantitative_comparison', 'multiple_choice', 'rc'] as const) test(`старые имена доступности после проверки: ${type}`, async () => {
  const q = type === 'rc' ? rc() : questionFixture(type);
  const { screen } = await boot([q, numeric()], { answers: { 0: givenAnswer({ optionIds: ['B'] }) }, practiceReturnPosition: 1 });
  if (type === 'rc') await screen.getByRole('tab', { name: 'Вопрос', exact: true }).click();
  await screen.getByRole('button', { name: 'Все варианты', exact: true }).click();
  for (const [letter, mark] of [['A', 'верный'], ['B', 'ваш ответ'], ['C', '']]) {
    await expect.element(screen.getByRole('radio', { name: `${letter} word 0${mark ? ` ${mark}` : ''}`, exact: true })).toBeVisible();
  }
});

for (const type of ['multiple_choice_multi', 'sentence_equivalence'] as const) test(`состояния ${type} внутри кнопки сохраняют языки текста`, async () => {
  const q = type === 'multiple_choice_multi' ? multi() : questionFixture(type);
  q.answer = ['A', 'C'];
  q.groups[0]!.options.push({ id: 'D', text: 'D word 0' });
  const { screen } = await boot([q], { answers: { 0: givenAnswer({ optionIds: ['A', 'B'] }) } });
  for (const [letter, state] of [['A', 'выбран, верный'], ['C', 'не выбран, верный'], ['B', 'выбран, неверный'], ['D', 'не выбран']]) {
    const button = screen.getByRole('checkbox', { name: `${letter} word 0 ${state}`, exact: true });
    await expect.element(button).not.toHaveAttribute('aria-label');
    expect(button.element().querySelector('[lang="en"]')?.textContent).toBe(`${letter} word 0`);
    expect(button.element().querySelector('.visually-hidden[lang="ru"]')?.textContent).toBe(state);
  }
});

for (const device of [
  { platform: 'ios', agent: 'Macintosh', touch: 0, mode: 'text' },
  { platform: 'android', agent: 'iPhone', touch: 5, mode: 'decimal' },
  ...['web', 'weba', 'webk'].flatMap((platform) => [
    { platform, agent: 'iPhone', touch: 5, mode: 'text' },
    { platform, agent: 'Macintosh', touch: 0, mode: 'decimal' },
  ]),
]) test(`клавиатура Telegram: ${device.platform} + ${device.agent} + ${device.touch} касаний`, async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(device.agent);
  vi.spyOn(navigator, 'maxTouchPoints', 'get').mockReturnValue(device.touch);
  await render(<ShellProvider value={{ shell: 'telegram', launch: { initDataRaw: '', languageCode: 'ru', platform: device.platform } }}>
    <NumericInput value="" onChange={() => {}} label="Keyboard fixture" />
  </ShellProvider>);
  await expect.element(page.getByRole('textbox')).toHaveAttribute('inputmode', device.mode);
});

for (const kind of ['choice', 'sentence'] as const) test(`нажатие ${kind} запускает запись сразу, кнопка свободна`, async () => {
  const { screen } = await boot([kind === 'choice' ? multi() : sentence()]);
  const write = vi.spyOn(trainingRepository, 'draft');
  const button = kind === 'choice' ? screen.getByRole('checkbox', { name: 'A word 0', exact: true }) : screen.getByRole('button', { name: /^Synthetic paragraph 1, sentence 1/ });
  (button.element() as HTMLElement).click();
  expect(write).toHaveBeenCalledTimes(1);
  await expect.element(screen.getByRole('button', { name: 'Проверить', exact: true })).toBeEnabled();
});

for (const action of ['check', 'dontKnow'] as const) test(`вопрос открыт больше суток: ${action} сохраняется`, async () => {
  const { screen, training } = await boot([numeric()]);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 86_400_000);
  if (action === 'check') {
    await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('22,5');
    await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  } else await screen.getByRole('button', { name: 'Не знаю', exact: true }).click();
  await expect.element(screen.getByTestId('explanation')).toBeVisible();
  expect((await trainingRepository.get(training.session.id))?.answers['0']?.elapsedMs).toBe(86_400_000);
});

test('крестик выходит после неудачной записи; отказ оставляет черновик для следующего входа', async () => {
  const { screen, router, training } = await boot([numeric()]);
  vi.spyOn(trainingRepository, 'draft').mockRejectedValue(new Error('fixture write failed'));
  await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('22,5');
  await expect.element(screen.getByRole('alert')).toBeVisible();
  await screen.getByRole('button', { name: 'Закрыть тренировку', exact: true }).click();
  await expect.poll(() => router.state.location.pathname).toBe('/training');
  expect(trainingRepository.store.leavingDrafts.take(trainingRepository.reportOwner()!)).toEqual([expect.objectContaining({ id: training.session.id, draft: expect.objectContaining({ ids: ['22,5'] }) })]);
});

test('зависшая запись: крестик ждёт не больше 1,5 с и выходит', async () => {
  const { screen, router } = await boot([numeric()]);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const draft = trainingRepository.draft.bind(trainingRepository);
  const write = vi.spyOn(trainingRepository, 'draft').mockImplementation(async (...args) => { await held; await draft(...args); });
  try {
    await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('22,5');
    await expect.poll(() => write.mock.calls.length).toBe(1);
    const started = performance.now();
    (screen.getByRole('button', { name: 'Закрыть тренировку', exact: true }).element() as HTMLElement).click();
    expect(router.state.location.pathname).toContain('/training/');
    await expect.poll(() => router.state.location.pathname).toBe('/training');
    expect(performance.now() - started).toBeGreaterThanOrEqual(1450);
    expect(performance.now() - started).toBeLessThan(2200);
  } finally { release(); }
});

test('отказ журнала ухода сообщается один раз за экран, без общей ошибки и потери поля', async () => {
  const { screen } = await boot([numeric()]);
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(trainingRepository.store.leavingDrafts, 'put').mockImplementation(() => { throw new Error('fixture journal failure'); });
  paste(screen.getByRole('textbox', { name: 'Ответ', exact: true }).element(), '22,5');
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(new Event('pagehide'));
  expect(report).toHaveBeenCalledTimes(1);
  await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
  await expect.element(screen.getByRole('textbox', { name: 'Ответ', exact: true })).toHaveValue('22,5');
});
