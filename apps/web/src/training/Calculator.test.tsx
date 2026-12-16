import { beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { Question } from '@greprep/api-client';
import { fakeServer, json, renderApp, user } from '../test/app';
import { questionFixture, trainingOptions, trainingSession } from '../test/training';
import { storedTraining } from './model';
import { trainingRepository } from './repository';
import { clearSessionCalculator, sessionCalculator } from './calculator/store';

beforeEach(() => clearSessionCalculator(trainingSession().id));

/**
 * Движение шторки и клавиш на 10 с вместо 240 мс: проверка его начала и середины не зависит от того, сколько заняли
 * клик и обмен с браузером. Конец движения тесты доводят сами (finish), а не ждут.
 */
async function slowMotion(run: () => Promise<void>) {
  document.documentElement.style.setProperty('--motion-duration-reveal', '10s');
  try { await run(); } finally { document.documentElement.style.removeProperty('--motion-duration-reveal'); }
}
const finishAll = (element: Element) => element.getAnimations({ subtree: true }).forEach((animation) => animation.finish());
const number = (): Question => ({ ...questionFixture('numeric_entry'), groups: [], answer: [], selectCount: 0, numericEntry: { format: 'number' }, numericAnswer: { number: '0.3' } });
async function boot(questions: Question[] = [number(), number()], check = false, locale: 'ru' | 'en' = 'ru') {
  fakeServer({ 'GET /api/me': () => json(user({ locale })), 'GET /api/trainings/options': () => json(trainingOptions()) });
  vi.spyOn(trainingRepository, 'requestSync').mockImplementation(() => {});
  const app = await renderApp({ path: '/training' });
  await expect.element(app.screen.getByRole('heading', { level: 1 })).toBeVisible();
  const owner = await trainingRepository.store.currentOwner();
  if (!owner) throw new Error('fixture owner missing');
  const training = storedTraining(trainingSession({ section: questions[0]!.section, mode: check ? 'check' : 'practice', timeLimitSeconds: check ? 300 : undefined,
    questionTypes: [...new Set(questions.map((q) => q.questionType))], items: questions.map((question, position) => ({ position, question })) }), Date.now());
  await trainingRepository.store.put(owner, training);
  await app.router.navigate({ to: '/training/$trainingId', params: { trainingId: training.session.id } });
  return app;
}

test('Quant: калькулятор немодальный, переносит число и возвращает фокус', async () => {
  const question = number();
  const session = trainingSession({ section: 'quant', questionTypes: ['numeric_entry'], items: [{ position: 0, question }] });
  fakeServer({ 'GET /api/me': () => json(user()), 'GET /api/trainings/options': () => json(trainingOptions()), 'POST /api/trainings': () => json(session) });
  const { screen } = await renderApp({ path: '/training/new' });
  await screen.getByRole('button', { name: /Начать ·/ }).click();
  await screen.getByRole('button', { name: 'Калькулятор', exact: true }).click();
  const dialog = screen.getByRole('dialog', { name: 'Калькулятор', exact: true });
  await expect.element(dialog).toBeVisible();
  // Немодальный: открыт как <dialog open>, а не showModal() — вопрос под ним остаётся доступен.
  expect(dialog.element().matches(':modal')).toBe(false);
  await expect.element(screen.getByRole('button', { name: 'Перенести в ответ', exact: true })).toBeDisabled();
  for (const name of ['0', 'Десятичный разделитель', '1', 'Плюс', '0', 'Десятичный разделитель', '2', 'Равно']) await dialog.getByRole('button', { name, exact: true }).click();
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('0,3');
  await screen.getByRole('button', { name: 'Перенести в ответ', exact: true }).click();
  await expect.element(screen.getByRole('textbox', { name: 'Ответ', exact: true })).toHaveValue('0,3');
  await expect.element(screen.getByRole('textbox', { name: 'Ответ', exact: true })).toHaveFocus();
  await expect.element(dialog).not.toBeInTheDocument();
});

test('ошибка, пустой дисплей, live только для результата; состояние между вопросами и после возврата', async () => {
  const { screen, router } = await boot();
  const trigger = screen.getByRole('button', { name: 'Калькулятор', exact: true });
  await trigger.click();
  const dialog = screen.getByRole('dialog', { name: 'Калькулятор', exact: true });
  for (const name of ['1', 'Разделить', '0', 'Равно']) await dialog.getByRole('button', { name, exact: true }).click();
  // Как на экзамене: на дисплее ERROR, причина — строкой выше, снимает только C.
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('ERROR');
  expect(dialog.element().querySelector('bdi')?.textContent).toBe('На\u00a0ноль делить нельзя');
  const transfer = screen.getByRole('button', { name: 'Перенести в ответ', exact: true });
  await expect.element(transfer).toBeDisabled();
  await expect.element(transfer).toHaveAccessibleDescription('Ошибку сбрасывает клавиша C');
  expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('На\u00a0ноль делить нельзя');
  await dialog.getByRole('button', { name: '2', exact: true }).click();
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('ERROR');
  await dialog.getByRole('button', { name: 'Очистить всё' }).click();
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('0');
  await expect.element(transfer).toHaveAccessibleDescription('Сначала введите число');
  await dialog.getByRole('button', { name: '2', exact: true }).click();
  await dialog.getByRole('button', { name: 'Память: прибавить', exact: true }).click();
  await dialog.getByRole('button', { name: 'Закрыть калькулятор' }).click();
  await expect.element(trigger).toHaveFocus();
  await screen.getByRole('button', { name: 'Не знаю', exact: true }).click();
  await expect.element(trigger).not.toBeInTheDocument();
  await screen.getByRole('button', { name: 'Дальше', exact: true }).click();
  await trigger.click();
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('2');
  await dialog.getByRole('button', { name: 'Очистить всё' }).click();
  await dialog.getByRole('button', { name: 'Память: вызвать' }).click();
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('2');
  await dialog.getByRole('button', { name: 'Закрыть калькулятор' }).click();
  await screen.getByRole('button', { name: 'Закрыть тренировку' }).click();
  await screen.getByRole('link', { name: /Продолжить тренировку/ }).click();
  await trigger.click(); await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('2');
  await screen.getByRole('button', { name: 'Перенести в ответ', exact: true }).click();
  await screen.getByRole('textbox', { name: 'Ответ', exact: true }).fill('3');
  await trigger.click(); await screen.getByRole('button', { name: 'Перенести в ответ', exact: true }).click();
  await expect.element(screen.getByRole('textbox', { name: 'Ответ', exact: true })).toHaveValue('2');
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await screen.getByRole('button', { name: 'К итогу', exact: true }).click();
  await expect.element(screen.getByRole('heading', { level: 1 })).toBeVisible();
  await expect.poll(() => sessionCalculator(trainingSession().id).calculator.display).toBe('');
  expect(router.state.location.pathname).toContain('/training/');
});

const figure = { id: 'synthetic', kind: 'bar' as const, title: 'Synthetic data', xLabel: 'Day', yLabel: 'Orders', unit: 'orders',
  categories: ['Monday', 'Tuesday', 'Wednesday'], series: [{ id: 'east', label: 'East', values: [12, 18, 30] }], description: 'East: Monday 12, Tuesday 18, Wednesday 30 orders.' };
// У каждого вопроса свой id: эффект калькулятора по questionId иначе не срабатывает, и тест проверял бы не его.
const quant = (n: number, over: Partial<Question> = {}): Question => ({ ...questionFixture('multiple_choice'), section: 'quant', id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`, ...over });
const covers = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const footerTop = () => document.querySelector('footer[data-shell]')!.getBoundingClientRect().top;
/** Сайт заданной ширины с открытым окном калькулятора; место окна и поля ответа замеряется на каждом шаге заново. */
async function calculatorWindow(viewport: [number, number], questions: Question[], check: boolean,
  run: (view: { screen: Awaited<ReturnType<typeof boot>>['screen']; box: () => DOMRect; field: () => DOMRect }) => Promise<void>) {
  await page.viewport(...viewport);
  try {
    const { screen } = await boot(questions, check);
    await screen.getByRole('button', { name: 'Калькулятор', exact: true }).click();
    // Окно появляется увеличением: место замеряется, когда оно выросло целиком, а не на кадре, где оно ещё уменьшено.
    // Список анимаций сразу после нажатия может быть ещё пуст — ждём само состояние окна.
    const dialog = screen.getByRole('dialog', { name: 'Калькулятор' });
    await expect.element(dialog).toBeVisible();
    await expect.poll(() => [getComputedStyle(dialog.element()).transform, getComputedStyle(dialog.element()).opacity]).toEqual(['none', '1']);
    await run({ screen, box: () => screen.getByRole('dialog', { name: 'Калькулятор' }).element().getBoundingClientRect(),
      field: () => screen.getByRole('textbox', { name: 'Ответ', exact: true }).element().getBoundingClientRect() });
  } finally { await page.viewport(390, 844); }
}

// Высота окна у всех трёх вопросов одна (переноса в ответ нет): переставляет его именно смена вопроса.
test('окно калькулятора само не ложится на вопрос и рисунок: без места — в правый нижний угол над кнопками, перетащенное стоит на месте (#141)', () => calculatorWindow([1280, 800], [quant(1), quant(2, { figure }), quant(3)], true, async ({ screen, box }) => {
  const parts = () => [...document.querySelectorAll('main [data-calculator-avoid]')].map((part) => part.getBoundingClientRect());
  // Вопрос без рисунка — слева: окно в пустой правой половине ничего не закрывает.
  await expect.poll(() => parts().length > 0 && !parts().some((part) => covers(box(), part))).toBe(true);
  // Рисунок слева, вопрос справа — свободного места нет: окно уходит в правый нижний угол, рисунок и условие открыты.
  await screen.getByRole('button', { name: 'Пропустить', exact: true }).click();
  await expect.element(screen.getByRole('figure', { name: figure.description })).toBeVisible();
  await expect.poll(() => box().right).toBeCloseTo(1280 - 16, 0);
  await expect.poll(() => box().bottom - footerTop()).toBeCloseTo(-16, 0);
  expect(covers(box(), document.querySelector('main figure')!.getBoundingClientRect())).toBe(false);
  expect(covers(box(), screen.getByText(/Fixture/).first().element().getBoundingClientRect())).toBe(false);
  // Перетащенное человеком окно остаётся там, где его оставили, и на следующем вопросе.
  const heading = screen.getByRole('dialog', { name: 'Калькулятор' }).element().querySelector('h2')!.getBoundingClientRect();
  await userEvent.pointer([{ keys: '[MouseLeft>]', coords: { x: heading.left + 10, y: heading.top + 5 } },
    { coords: { x: heading.left - 690, y: heading.top + 5 } }, { keys: '[/MouseLeft]' }]);
  const placed = box();
  expect(placed.left).toBeLessThan(600);
  await screen.getByRole('button', { name: 'Пропустить', exact: true }).click();
  await expect.element(screen.getByLabelText('Вопрос 3 из 3', { exact: true })).toBeVisible();
  expect(box().left).toBeCloseTo(placed.left, 0); expect(box().top).toBeCloseTo(placed.top, 0);
}));

test('узкое окно сайта: угол закрыл бы поле ответа — окно уходит с поля, поле видно (#141)', () => calculatorWindow([1000, 800], [{ ...number(), section: 'quant', figure }], false, async ({ box, field }) => {
  await expect.poll(() => box().width > 0 && !covers(box(), field())).toBe(true);
  expect(box().left).toBeGreaterThanOrEqual(16); expect(box().right).toBeLessThanOrEqual(1000 - 16);
}));

test('«Переставить окно к другому краю» двигает окно с первого нажатия, даже когда одна сторона закрыла бы поле (#144)', () => calculatorWindow([1000, 800], [{ ...number(), section: 'quant', figure }], false, async ({ screen, box, field }) => {
  await expect.poll(() => box().width > 0 && !covers(box(), field())).toBe(true);
  const swap = screen.getByRole('button', { name: 'Переставить окно к другому краю', exact: true });
  // Каждое нажатие — заметный сдвиг (не меньше отступа окна, 16 px), и поле ответа открыто.
  for (let press = 0; press < 3; press++) {
    const before = box();
    await swap.click();
    await expect.poll(() => Math.hypot(box().left - before.left, box().top - before.top)).toBeGreaterThanOrEqual(16);
    expect(covers(box(), field())).toBe(false);
  }
}));

const table = { ...figure, kind: 'table' as const, categories: Array.from({ length: 30 }, (_, i) => `Day ${i + 1}`),
  series: [{ id: 'east', label: 'East', values: Array.from({ length: 30 }, (_, i) => i + 1) }] };
test('«Проверка»: на новом вопросе окно выбирает место уже после возврата экрана наверх и не ложится на поле (#141)', () => calculatorWindow([1000, 800],
  [111, 112].map((n) => ({ ...number(), section: 'quant', figure: table, id: `00000000-0000-4000-8000-000000000${n}` })), true, async ({ screen, box, field }) => {
    await expect.poll(() => box().width > 0 && !covers(box(), field())).toBe(true);
    const main = document.querySelector('main')!;
    main.scrollTo({ top: 400 });
    await expect.poll(() => main.scrollTop).toBeGreaterThan(100);
    await screen.getByRole('button', { name: 'Пропустить', exact: true }).click();
    await expect.element(screen.getByLabelText('Вопрос 2 из 2', { exact: true })).toBeVisible();
    await expect.poll(() => main.scrollTop).toBe(0);
    await expect.poll(() => covers(box(), field())).toBe(false);
  }));

test('окно в углу поднимается, когда растёт панель кнопок: подсказка «Выберите ещё…» не уходит под него (#141)', () => calculatorWindow([1280, 800],
  [quant(1, { ...questionFixture('multiple_choice_multi'), section: 'quant', id: '00000000-0000-4000-8000-000000000101', selectCount: 2, answer: ['A', 'C'], figure })], false, async ({ screen, box }) => {
    await expect.poll(() => box().bottom - footerTop()).toBeCloseTo(-16, 0);
    const before = footerTop();
    await screen.getByRole('checkbox', { name: 'A word 0' }).click();
    await expect.element(screen.getByText('Выберите ещё 1 ответ', { exact: true })).toBeVisible();
    expect(footerTop()).toBeLessThan(before - 16);
    await expect.poll(() => box().bottom - footerTop()).toBeCloseTo(-16, 0);
  }));

// Калькулятор немодальный: открытое окно справа не должно отключать клавиши вопроса слева.
test('открытый калькулятор глушит клавиши сессии только внутри себя', async () => {
  const { screen } = await boot([questionFixture('multiple_choice')]);
  const trigger = screen.getByRole('button', { name: 'Калькулятор', exact: true });
  await trigger.click();
  await expect.element(screen.getByRole('dialog', { name: 'Калькулятор', exact: true })).toHaveFocus();
  await userEvent.keyboard('b');
  await expect.element(screen.getByRole('button', { name: 'Проверить', exact: true })).toBeDisabled();
  (screen.getByRole('heading', { level: 1 }).element() as HTMLElement).focus();
  await userEvent.keyboard('b');
  await expect.element(screen.getByRole('button', { name: 'Проверить', exact: true })).toBeEnabled();
  await userEvent.keyboard('{Enter}');
  await expect.element(trigger).not.toBeInTheDocument();
});

test('Enter на кнопке нажимает её, а не «=»; результат озвучивается', async () => {
  const { screen } = await boot();
  await screen.getByRole('button', { name: 'Калькулятор', exact: true }).click();
  await userEvent.keyboard('2+3');
  const transfer = screen.getByRole('button', { name: 'Перенести в ответ', exact: true });
  (transfer.element() as HTMLElement).focus();
  await userEvent.keyboard('{Enter}');
  await expect.element(screen.getByRole('textbox', { name: 'Ответ', exact: true })).toHaveValue('3');
  await screen.getByRole('button', { name: 'Калькулятор', exact: true }).click();
  const dialog = screen.getByRole('dialog', { name: 'Калькулятор', exact: true });
  (dialog.getByRole('button', { name: '7', exact: true }).element() as HTMLElement).focus();
  await userEvent.keyboard('{Enter}');
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('37');
  (dialog.element() as HTMLElement).focus();
  await userEvent.keyboard('{Enter}');
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('39');
  expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Результат: 39');
  // Нажатия мышью не уводят фокус на клавишу: Enter после них — «=», а не повтор последней клавиши.
  for (const name of ['Очистить всё', '2', 'Плюс', '3']) await dialog.getByRole('button', { name, exact: true }).click();
  await expect.element(dialog).toHaveFocus();
  await userEvent.keyboard('{Enter}');
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('5');
});

// Обзор 10.12.2026: «=» с клавиатуры — как на кнопке «=», а не пустое нажатие.
test('клавиша «=» считает результат, как Enter', async () => {
  const { screen } = await boot();
  await screen.getByRole('button', { name: 'Калькулятор', exact: true }).click();
  await userEvent.keyboard('2+3=');
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('5');
});

test('окно выхода из «Проверки» закрывает калькулятор', async () => {
  const { screen } = await boot([number()], true);
  await screen.getByRole('button', { name: 'Калькулятор', exact: true }).click();
  await expect.element(screen.getByRole('dialog', { name: 'Калькулятор', exact: true })).toBeVisible();
  await screen.getByRole('button', { name: 'Закрыть тренировку' }).click();
  await expect.element(screen.getByRole('dialog', { name: 'Калькулятор', exact: true })).not.toBeInTheDocument();
});

test('английский: клавиатура только внутри диалога, Enter считает, Esc возвращает фокус', async () => {
  const { screen } = await boot([number()], true, 'en');
  await screen.getByRole('button', { name: 'Calculator', exact: true }).click();
  await userEvent.keyboard('(0.1+0,2)*10{Enter}');
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('3');
  await userEvent.keyboard('{Control>}1{/Control}a{ArrowRight}');
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('3');
  await userEvent.keyboard('{Delete}12+34{Backspace}5{Enter}');
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('17');
  await userEvent.keyboard('{Escape}');
  await expect.element(screen.getByRole('button', { name: 'Calculator', exact: true })).toHaveFocus();
  await screen.getByRole('button', { name: 'Calculator', exact: true }).click();
  const input = screen.getByRole('textbox', { name: 'Answer', exact: true });
  await input.click(); await userEvent.keyboard('0.3');
  await expect.element(input).toHaveValue('0.3');
  await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('17');
  await screen.getByRole('button', { name: 'Transfer to answer', exact: true }).click();
  await expect.element(input).toHaveValue('17');
});

for (const question of [questionFixture('quantitative_comparison'), { ...number(), numericEntry: { format: 'fraction' as const }, numericAnswer: { numerator: '3', denominator: '5' } }]) test(`нет переноса: ${question.questionType} ${question.numericEntry?.format ?? ''}`, async () => {
  const { screen } = await boot([question], true);
  await screen.getByRole('button', { name: 'Калькулятор', exact: true }).click();
  await expect.element(screen.getByRole('button', { name: 'Перенести в ответ', exact: true })).not.toBeInTheDocument();
  await screen.getByRole('button', { name: 'Вопросы', exact: true }).click();
  await expect.element(screen.getByRole('dialog', { name: 'Вопросы', exact: true })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Калькулятор', exact: true })).not.toBeInTheDocument();
});

// На коротком телефоне шторка закрывает вопрос; свёрнутая оставляет число и перенос (решение Даши 13.11.2026).
test('шторка сворачивается до дисплея и разворачивается; новое открытие — с клавишами', async () => {
  // Короткий телефон: развёрнутая шторка закрывает поле ответа.
  await page.viewport(390, 420);
  try {
    const { screen } = await boot();
    const trigger = screen.getByRole('button', { name: 'Калькулятор', exact: true });
    await trigger.click();
    const dialog = screen.getByRole('dialog', { name: 'Калькулятор', exact: true });
    await dialog.getByRole('button', { name: '7', exact: true }).click();
    // Запас прокрутки под шторкой равен тому, сколько она закрывает, и уходит вместе с ней.
    const main = document.querySelector('main')!;
    const sheet = dialog.element() as HTMLElement;
    const cover = () => main.style.getPropertyValue('--calculator-cover');
    await expect.poll(cover).toBe(`${Math.max(0, main.getBoundingClientRect().bottom - sheet.offsetTop)}px`);
    const expandedCover = parseFloat(cover());
    const field = () => screen.getByRole('textbox', { name: 'Ответ', exact: true }).element().getBoundingClientRect();
    expect(field().bottom).toBeGreaterThan(sheet.offsetTop);
    const collapse = dialog.getByRole('button', { name: 'Свернуть клавиши', exact: true });
    await expect.element(collapse).toHaveAttribute('aria-expanded', 'true');
    await collapse.click();
    await expect.element(dialog.getByRole('button', { name: '7', exact: true })).not.toBeInTheDocument();
    await expect.poll(() => parseFloat(cover())).toBeLessThan(expandedCover);
    // Свёрнутая шторка поднимает поле над собой (плавно, поэтому — ожиданием).
    await expect.poll(() => field().bottom).toBeLessThanOrEqual(sheet.offsetTop);
    // И не выше нужного: когда прокрутка встала, поле над шторкой с полем 16 px, а не у верха развёрнутой шторки.
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await expect.poll(async () => { const before = main.scrollTop; await frame(); await frame(); return main.scrollTop === before; }).toBe(true);
    expect(Math.round(sheet.offsetTop - field().bottom)).toBeGreaterThanOrEqual(15);
    expect(Math.round(sheet.offsetTop - field().bottom)).toBeLessThanOrEqual(17);
    await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('7');
    await expect.element(screen.getByRole('button', { name: 'Перенести в ответ', exact: true })).toBeEnabled();
    const expand = dialog.getByRole('button', { name: 'Показать клавиши', exact: true });
    await expect.element(expand).toHaveAttribute('aria-expanded', 'false');
    await expect.element(expand).toHaveFocus();
    await expand.click();
    await expect.element(dialog.getByRole('button', { name: '7', exact: true })).toBeVisible();
    await collapse.click();
    await dialog.getByRole('button', { name: 'Закрыть калькулятор' }).click();
    await expect.poll(cover).toBe('');
    await trigger.click();
    await expect.element(dialog.getByRole('button', { name: '7', exact: true })).toBeVisible();
    await expect.element(screen.getByTestId('calculator-display')).toHaveTextContent('7');
  } finally { await page.viewport(390, 844); }
});

// Шторка сворачивается движением, а не скачком (#49): клавиши складываются под дисплей, верх шторки сползает к нему;
// разворачивается обратно тем же путём. Клавиши уходят из чтения с экрана, когда движение кончилось.
test('шторка сворачивается и разворачивается движением, без скачка', () => slowMotion(async () => {
  const { screen } = await boot();
  await screen.getByRole('button', { name: 'Калькулятор', exact: true }).click();
  const dialog = screen.getByRole('dialog', { name: 'Калькулятор', exact: true });
  const sheet = dialog.element() as HTMLElement;
  const key = dialog.getByRole('button', { name: '7', exact: true });
  await expect.element(key).toBeVisible();
  const collapse = dialog.getByRole('button', { name: 'Свернуть клавиши', exact: true });
  const fold = document.getElementById(collapse.element().getAttribute('aria-controls')!)!.parentElement!;
  // Въезд шторки при открытии закончился.
  finishAll(sheet);
  await expect.poll(() => sheet.getAnimations({ subtree: true }).length).toBe(0);
  const top = () => sheet.getBoundingClientRect().top;
  const expandedTop = top();
  // Движение на паузе, чтобы проверить его начало и середину, а не то, что успело проехать до проверки.
  const motion = () => {
    const animations = fold.getAnimations();
    expect(animations.map((animation) => (animation as CSSTransition).transitionProperty)).toContain('grid-template-rows');
    animations.forEach((animation) => animation.pause());
    const duration = Number(animations[0]!.effect!.getComputedTiming().duration);
    expect(duration).toBeGreaterThan(0);
    return { at: (time: number) => animations.forEach((animation) => { animation.currentTime = time; }), duration, finish: () => animations.forEach((animation) => animation.finish()) };
  };

  await collapse.click();
  const folding = motion();
  folding.at(0);
  expect(top()).toBeCloseTo(expandedTop, 0);
  // Складывающиеся клавиши уже вне Tab: после «Закрыть» фокус не попадает на клавишу, которая гаснет и сжимается.
  await userEvent.keyboard('{Tab}{Tab}');
  expect(fold.contains(document.activeElement)).toBe(false);
  folding.at(folding.duration / 2);
  const halfway = top();
  expect(halfway).toBeGreaterThan(expandedTop + 1);
  folding.finish();
  await expect.element(key).not.toBeInTheDocument();
  await expect.poll(() => fold.getAnimations().length).toBe(0);
  const collapsedTop = top();
  expect(collapsedTop).toBeGreaterThan(halfway);
  // Над сложенными клавишами нет лишнего промежутка: дисплей и перенос стоят как без них.
  const display = screen.getByTestId('calculator-display').element().parentElement!.getBoundingClientRect();
  const transfer = screen.getByRole('button', { name: 'Перенести в ответ', exact: true }).element().getBoundingClientRect();
  expect(transfer.top - display.bottom).toBeCloseTo(parseFloat(getComputedStyle(sheet).rowGap), 0);

  await dialog.getByRole('button', { name: 'Показать клавиши', exact: true }).click();
  const unfolding = motion();
  unfolding.at(0);
  // Шторка начинает с того же верха: подъём — движением.
  expect(top()).toBeCloseTo(collapsedTop, 0);
  unfolding.finish();
  await expect.poll(() => fold.getAnimations().length).toBe(0);
  expect(top()).toBeCloseTo(expandedTop, 0);
  await expect.element(key).toBeVisible();
}));

// Закрытая свёрнутой шторка уезжает свёрнутой: клавиши не разворачиваются на ходу, а новое открытие — сразу с ними.
test('свёрнутая шторка уходит свёрнутой и открывается снова с клавишами, без движения клавиш', () => slowMotion(async () => {
  const { screen } = await boot();
  const trigger = screen.getByRole('button', { name: 'Калькулятор', exact: true });
  await trigger.click();
  const dialog = screen.getByRole('dialog', { name: 'Калькулятор', exact: true });
  const sheet = dialog.element() as HTMLElement;
  const key = dialog.getByRole('button', { name: '7', exact: true });
  await expect.element(key).toBeVisible();
  // Въезд шторки при открытии — до конца, иначе клик по кнопке на едущей шторке ждал бы его.
  finishAll(dialog.element());
  await expect.poll(() => dialog.element().getAnimations({ subtree: true }).length).toBe(0);
  const collapse = dialog.getByRole('button', { name: 'Свернуть клавиши', exact: true });
  const fold = document.getElementById(collapse.element().getAttribute('aria-controls')!)!.parentElement!;
  await collapse.click();
  finishAll(fold);
  await expect.element(key).not.toBeInTheDocument();
  await expect.poll(() => fold.getAnimations().length).toBe(0);
  await dialog.getByRole('button', { name: 'Закрыть калькулятор' }).click();
  // Два кадра: эффекты закрытия успели бы развернуть клавиши.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  // Шторка ещё уезжает и держит колонку: без open её содержимое выстроилось бы в строку.
  expect(getComputedStyle(sheet).display).toBe('flex');
  expect(getComputedStyle(sheet).flexDirection).toBe('column');
  expect(fold.hasAttribute('data-folded')).toBe(true);
  expect(fold.getAnimations()).toHaveLength(0);
  finishAll(sheet);
  await expect.poll(() => getComputedStyle(sheet).display).toBe('none');
  await trigger.click();
  await expect.element(key).toBeVisible();
  expect(fold.getAnimations()).toHaveLength(0);
}));

test('открытая снова, пока уезжала свёрнутой, шторка — сразу с клавишами, без их движения', () => slowMotion(async () => {
  const { screen } = await boot();
  const trigger = screen.getByRole('button', { name: 'Калькулятор', exact: true });
  await trigger.click();
  const dialog = screen.getByRole('dialog', { name: 'Калькулятор', exact: true });
  const key = dialog.getByRole('button', { name: '7', exact: true });
  await expect.element(key).toBeVisible();
  // Въезд шторки при открытии — до конца, иначе клик по кнопке на едущей шторке ждал бы его.
  finishAll(dialog.element());
  await expect.poll(() => dialog.element().getAnimations({ subtree: true }).length).toBe(0);
  const collapse = dialog.getByRole('button', { name: 'Свернуть клавиши', exact: true });
  const fold = document.getElementById(collapse.element().getAttribute('aria-controls')!)!.parentElement!;
  await collapse.click();
  finishAll(fold);
  await expect.element(key).not.toBeInTheDocument();
  await expect.poll(() => fold.getAnimations().length).toBe(0);
  await dialog.getByRole('button', { name: 'Закрыть калькулятор' }).click();
  // Шторка ещё уезжает: переоткрытие — именно на ходу.
  expect(getComputedStyle(dialog.element()).display).toBe('flex');
  await trigger.click();
  expect(fold.getAnimations({ subtree: true }).filter((animation) => (animation as CSSTransition).transitionProperty !== 'transform')).toHaveLength(0);
  await expect.element(key).toBeVisible();
}));

// Закрытый свёрнутым калькулятор не двигает вопрос: смена окна сайта и шторки (поворот iPad) поднимала бы поле ответа
// над шторкой, которой нет на экране.
test('закрытый свёрнутым калькулятор не прокручивает вопрос при смене окна и шторки', async () => {
  await page.viewport(760, 400);
  try {
    const { screen } = await boot([number()], true);
    await screen.getByRole('button', { name: 'Калькулятор', exact: true }).click();
    const dialog = document.querySelector<HTMLDialogElement>('[data-calculator]')!;
    await expect.poll(() => dialog.dataset.mode).toBe('sheet');
    await screen.getByRole('button', { name: 'Свернуть клавиши', exact: true }).click();
    await expect.poll(() => dialog.getAnimations({ subtree: true }).length).toBe(0);
    await screen.getByRole('button', { name: 'Закрыть калькулятор', exact: true }).click();
    await expect.poll(() => getComputedStyle(dialog).display).toBe('none');
    const main = document.querySelector('main')!;
    main.scrollTop = 0;
    expect(main.scrollHeight).toBeGreaterThan(main.clientHeight);
    await page.viewport(1280, 800);
    await expect.poll(() => dialog.dataset.mode).toBe('window');
    await page.viewport(760, 400);
    await expect.poll(() => dialog.dataset.mode).toBe('sheet');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(main.scrollTop).toBe(0);
  } finally { await page.viewport(390, 844); }
});

test('широкое окно: перетаскивание, границы, альтернатива жесту и переход к шторке', async () => {
  await page.viewport(1280, 800);
  try {
    const { screen } = await boot([number()], true);
    await screen.getByRole('button', { name: 'Калькулятор', exact: true }).click();
    const dialog = document.querySelector<HTMLDialogElement>('[data-calculator]')!;
    const heading = dialog.firstElementChild!;
    await expect.poll(() => dialog.dataset.mode).toBe('window');
    // Встаёт к правому краю колонки ровно, хотя замер пришёлся на уменьшенное начало входной анимации.
    await expect.poll(() => dialog.getBoundingClientRect().right).toBe(document.querySelector('main header')!.getBoundingClientRect().right);
    // Окно не закрывает вопрос и не сворачивается.
    await expect.element(screen.getByRole('button', { name: 'Свернуть клавиши', exact: true })).not.toBeInTheDocument();
    const rect = dialog.getBoundingClientRect();
    const pointer = (type: string, x: number, y: number, id = 1) => heading.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: id, isPrimary: true, clientX: x, clientY: y }));
    // Синтетический pointer не зарегистрирован браузером; захват проверяется настоящей мышью в e2e.
    vi.spyOn(heading, 'setPointerCapture').mockImplementation(() => {});
    vi.spyOn(heading, 'releasePointerCapture').mockImplementation(() => {});
    pointer('pointerdown', rect.x + 10, rect.y + 10);
    pointer('pointerdown', rect.x, rect.y, 2);
    pointer('pointermove', rect.x, rect.y, 2);
    pointer('pointermove', -100, -100); pointer('pointerup', -100, -100, 2); pointer('pointerup', -100, -100);
    // Перетаскивание ведёт окно ровно за указателем до края экрана — без обхода поля по пути.
    await expect.poll(() => dialog.getBoundingClientRect().left).toBe(16);
    pointer('pointerdown', 20, 20); pointer('pointermove', 3000, 3000); pointer('lostpointercapture', 0, 0);
    expect(dialog.getBoundingClientRect().right).toBeLessThanOrEqual(1280 - 16);
    // Окно не заходит на панель с «Проверить», пока над ней хватает места.
    expect(dialog.getBoundingClientRect().bottom).toBeLessThanOrEqual(document.querySelector('footer[data-shell]')!.getBoundingClientRect().top - 16);
    // Замена жесту одним нажатием: к другому краю колонки и обратно, поле ответа не закрывается.
    const swap = screen.getByRole('button', { name: 'Переставить окно к другому краю', exact: true });
    await swap.click();
    const header = document.querySelector('main header')!.getBoundingClientRect();
    const field = screen.getByRole('textbox', { name: 'Ответ', exact: true }).element().getBoundingClientRect();
    await expect.poll(() => dialog.getBoundingClientRect().left).toBeLessThan(500);
    const box = dialog.getBoundingClientRect();
    expect(box.left >= field.right || box.right <= field.left || box.top >= field.bottom || box.bottom <= field.top).toBe(true);
    await swap.click();
    await expect.poll(() => dialog.getBoundingClientRect().right).toBe(header.right);
    await page.viewport(760, 400);
    await expect.poll(() => dialog.dataset.mode).toBe('sheet');
    expect(dialog.style.left).toBe('');
    await page.viewport(1280, 800);
    await expect.poll(() => dialog.dataset.mode).toBe('window');
    await screen.getByRole('button', { name: 'Закрыть калькулятор' }).click();
    await expect.element(screen.getByRole('button', { name: 'Калькулятор', exact: true })).toHaveFocus();
  } finally { await page.viewport(390, 844); }
});
