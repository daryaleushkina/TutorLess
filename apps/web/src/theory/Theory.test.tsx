// Теория темы (R18): экран, его состояния и мини-проверки, строка темы в разборе и ссылка в «Что повторить».
import { schemas, type Question, type TheoryArticle } from '@greprep/api-client';
import { onlineManager } from '@tanstack/react-query';
import { expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { apiError, clickRecovering, fakeServer, json, OPTIONS, renderApp, user, type Handler } from '../test/app';
import { givenAnswer, questionFixture, trainingOptions, trainingSession } from '../test/training';
import { storedTraining, type StoredTraining } from '../training/model';
import { trainingRepository } from '../training/repository';

const text = (ru: string, en = ru) => ({ ru, en });
const qc: Question = schemas.Question.parse({ ...questionFixture('quantitative_comparison'), id: '7e000000-0000-4000-8000-000000000011',
  topicId: 'geometry', topicTitle: text('Геометрия', 'Geometry'), condition: 'In triangle ABC, \\(A = 40^\\circ\\), \\(B = 70^\\circ\\).',
  quantityA: 'The measure of angle C', quantityB: '\\(65^\\circ\\)', prompt: 'Compare Quantity A and Quantity B.',
  groups: [{ options: ['Quantity A is greater.', 'Quantity B is greater.', 'The two quantities are equal.', 'The relationship cannot be determined.'].map((option, index) => ({ id: 'ABCD'[index]!, text: option })) }],
  answer: ['A'], hasTheory: true,
  explanation: { solution: text('\\(C = 70\\), а \\(70 > 65\\).', '\\(C = 70\\), and \\(70 > 65\\).'), options: [{ optionId: 'B', text: text('Так выйдет из \\(175\\).', 'That comes from \\(175\\).') }] } });
const fraction: Question = schemas.Question.parse({ ...questionFixture('quantitative_comparison'), id: '7e000000-0000-4000-8000-000000000012', questionType: 'numeric_entry',
  topicId: 'geometry', topicTitle: text('Геометрия', 'Geometry'), prompt: 'What part of the circle is shaded?', groups: [], selectCount: 0, answer: [],
  numericEntry: { format: 'fraction' }, numericAnswer: { numerator: '25', denominator: '28' }, hasTheory: true,
  explanation: { solution: text('Доля — \\(\\frac{25}{28}\\).', 'The part is \\(\\frac{25}{28}\\).'), options: [] } });
const svg = '<svg viewBox="0 0 200 120" xmlns="http://www.w3.org/2000/svg"><polygon points="20,100 180,100 70,20" class="line area"/><text x="70" y="44" class="label-accent">x</text></svg>';

const article = (over: Partial<TheoryArticle> = {}): TheoryArticle => schemas.TheoryArticle.parse({
  topicId: 'geometry', title: text('Геометрия', 'Geometry'), section: 'quant', minutes: 3,
  sections: [
    { id: 'angles', title: text('Углы треугольника', 'Angles of a triangle'), blocks: [
      { kind: 'text', text: text('Сумма углов — *\\(180^\\circ\\)*.', 'The angles add up to *\\(180^\\circ\\)*.') },
      { kind: 'steps', items: [text('Сложите углы.', 'Add the angles.'), text('Вычтите из \\(180\\).', 'Subtract from \\(180\\).')] },
      { kind: 'traps', items: [text('Вычесть из \\(360\\).', 'Subtracting from \\(360\\).'), text('Доверять чертежу.', 'Trusting the figure.')] },
      { kind: 'table', head: [text('Фигура', 'Shape'), text('Сумма', 'Sum')], rows: [{ cells: [text('треугольник', 'triangle'), text('\\(180^\\circ\\)')] }, { cells: [text('четырёхугольник', 'quadrilateral'), text('\\(360^\\circ\\)')] }] },
      { kind: 'diagram', svg, alt: text('Треугольник с углом x наверху.', 'A triangle with angle x at the top.'), caption: text('\\(x = 70\\)') },
      { kind: 'example', prompt: 'Two angles measure 35° and 95°.\nWhat is the third?', solution: text('Третий — \\(50^\\circ\\).', 'The third is \\(50^\\circ\\).') },
      // Блок без полей своего вида не рисуется (договор: у каждого вида — только его поля).
      { kind: 'text' }, { kind: 'steps' }, { kind: 'traps' }, { kind: 'table', head: [text('x')] }, { kind: 'example', prompt: 'x' }, { kind: 'diagram', svg }, { kind: 'check' },
      { kind: 'check', question: qc },
    ] },
    { id: 'parts', title: text('Доли', 'Parts'), blocks: [{ kind: 'check', question: fraction }] },
  ], ...over,
});

const signedIn = { 'GET /api/me': () => json(user()), 'GET /api/trainings/options': () => json(OPTIONS) };

async function open(path: string, theory: Handler = () => json(article()), locale: 'ru' | 'en' = 'ru') {
  const server = fakeServer({ ...signedIn, 'GET /api/me': () => json(user({ locale })), 'GET /api/theory/geometry': theory, 'GET /api/trainings/options': () => json(trainingOptions()) });
  const app = await renderApp({ path });
  return { ...app, server };
}

test('статья: пометка раздела и время, разделы и блоки по порядку, таблица, схема и пример; запрос — с возможностями клиента', async () => {
  const { screen, server } = await open('/theory/geometry');
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  await expect.element(screen.getByText('Теория · Quant · 3\u00a0мин чтения')).toBeVisible();
  const request = server.requests.find((r) => new URL(r.url).pathname === '/api/theory/geometry')!;
  expect(request.headers.get('X-Training-Capabilities')).toContain('numeric_entry');
  await expect.element(screen.getByRole('heading', { level: 2, name: 'Углы треугольника' })).toBeVisible();
  await expect.element(screen.getByRole('heading', { level: 3, name: 'Ловушки' })).toBeVisible();
  expect(screen.getByRole('list').elements().map((list) => list.children.length)).toEqual([2, 2]);
  await expect.element(screen.getByRole('columnheader', { name: 'Фигура' })).toBeVisible();
  await expect.element(screen.getByRole('rowheader', { name: 'четырёхугольник' })).toBeVisible();
  await expect.element(screen.getByRole('img', { name: 'Треугольник с углом x наверху.' })).toBeVisible();
  const example = screen.getByRole('group', { name: 'Пример' });
  // Переносы строк условия сохраняются (white-space: pre-wrap).
  expect(example.getByText(/^Two angles measure/).element().closest('p')?.textContent).toBe('Two angles measure 35° and 95°.\nWhat is the third?');
  // Пустые блоки не рисуются: один пример, одна схема, две мини-проверки.
  expect(screen.getByRole('group', { name: 'Пример' }).elements()).toHaveLength(1);
  // Повторяющиеся блоки — группы, а не ориентиры: в списке ориентиров только разделы статьи.
  expect(screen.getByRole('region').elements().map((region) => region.getAttribute('aria-labelledby') && document.getElementById(region.getAttribute('aria-labelledby')!)?.textContent))
    .toEqual(['Углы треугольника', 'Доли']);
  await expect.element(screen.getByRole('group', { name: 'Ловушки' })).toBeVisible();
  expect(screen.getByRole('figure').elements()).toHaveLength(1);
  expect(screen.getByRole('heading', { name: 'Проверьте себя' }).elements()).toHaveLength(2);
  await expect.element(screen.getByRole('button', { name: 'Потренировать' })).toBeVisible();
});

test('таблица из трёх столбцов с длинными ячейками на телефоне — карточки строк с подписями столбцов, для диктора — та же таблица', async () => {
  const wide = article({ sections: [{ id: 'cheat', title: text('Шпаргалка', 'Cheat sheet'), blocks: [{ kind: 'table',
    head: [text('Фигура', 'Shape'), text('Сумма углов', 'Angle sum'), text('\\(x^2\\)')],
    rows: [{ cells: [text('треугольник'), text('сумма углов всегда сто восемьдесят', 'always one hundred eighty'), text('\\(9\\)')] }] }] }] });
  const { screen } = await open('/theory/geometry', () => json(wide));
  const cell = screen.getByRole('cell', { name: /сумма углов всегда/ });
  await expect.element(cell).toBeVisible();
  // Строка — карточка, шапка спрятана от глаз, подпись столбца — над значением; таблица не листается.
  expect(getComputedStyle(cell.element().closest('tr')!).display).toBe('grid');
  await expect.element(cell.getByText('Сумма углов')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Таблица листается по\u00a0горизонтали' }).elements()).toHaveLength(0);
  await expect.element(screen.getByRole('columnheader', { name: 'Сумма углов' })).toBeInTheDocument();
  await expect.element(screen.getByRole('rowheader', { name: 'треугольник' })).toBeVisible();
  // Подпись — только глазам: имя ячейки для диктора — само значение.
  expect(cell.element().querySelector('[aria-hidden="true"]')?.textContent).toBe('Сумма углов');
  // Короткие ячейки (числа, формулы) — сетка, как была.
  const grid = article({ sections: [{ id: 'cheat', title: text('Шпаргалка', 'Cheat sheet'), blocks: [{ kind: 'table',
    head: [text('n'), text('\\(n^2\\)'), text('\\(n^3\\)')], rows: [{ cells: [text('2'), text('4'), text('8')] }] }] }] });
  const narrow = await open('/theory/geometry', () => json(grid));
  await expect.element(narrow.screen.getByRole('cell', { name: '8' })).toBeVisible();
  expect(getComputedStyle(narrow.screen.getByRole('cell', { name: '8' }).element().closest('tr')!).display).toBe('table-row');
});

test('незнакомый вид блока (договор: открытая строка) пропускается вместе со своими полями, статья остаётся', async () => {
  const future = { ...article(), sections: [{ id: 'angles', title: text('Углы треугольника', 'Angles of a triangle'), blocks: [
    { kind: 'video', text: text('Видео из будущей версии.', 'A video from a future version.'), url: 'https://example.com/v.mp4' },
    { kind: 'text', text: text('Сумма углов — \\(180^\\circ\\).', 'The angles add up to \\(180^\\circ\\).') },
  ] }] };
  const { screen } = await open('/theory/geometry', () => json(future));
  await expect.element(screen.getByRole('heading', { level: 2, name: 'Углы треугольника' })).toBeVisible();
  await expect.element(screen.getByText(/^Сумма углов/)).toBeVisible();
  expect(screen.getByText('Видео из будущей версии.').elements()).toHaveLength(0);
  expect(screen.getByRole('heading', { name: 'Не получилось загрузить теорию' }).elements()).toHaveLength(0);
});

test('RU/EN меняет язык статьи и запоминается в адресе; подписи интерфейса остаются', async () => {
  const { screen, router } = await open('/theory/geometry');
  await screen.getByRole('button', { name: 'EN', exact: true }).click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Geometry' })).toBeVisible();
  await expect.element(screen.getByText('Theory · Quant · 3\u00a0min read')).toBeVisible();
  await expect.element(screen.getByRole('heading', { name: 'Traps' })).toBeVisible();
  await expect.element(screen.getByRole('group', { name: 'Язык теории' })).toBeVisible();
  expect(router.state.location.search).toMatchObject({ language: 'en' });
  await expect.element(screen.getByRole('button', { name: 'Потренировать' })).toBeVisible();
});

test('мини-проверка: ответ на устройстве — «Неверно» и «Почему не»; дробь — по значению; на сервер ничего не уходит', async () => {
  const { screen, server } = await open('/theory/geometry');
  const checks = screen.getByRole('group', { name: 'Проверьте себя' });
  const first = checks.first();
  await expect.element(first.getByRole('button', { name: 'Проверить' })).toBeDisabled();
  await first.getByRole('radio', { name: 'Quantity B is greater.' }).click();
  await first.getByRole('button', { name: 'Проверить' }).click();
  await expect.element(first.getByText('Неверно.', { exact: true })).toBeVisible();
  // Кнопка исчезла — фокус на вердикте, а не потерян.
  expect(document.activeElement?.textContent).toBe('Неверно.');
  await expect.element(first.getByRole('heading', { level: 4, name: 'Разбор' })).toBeVisible();
  // Сегмента языка у разбора проверки нет: язык общий для страницы.
  expect(first.getByRole('group', { name: 'Язык разбора' }).elements()).toHaveLength(0);
  await first.getByRole('button', { name: /^Почему не/ }).click();
  await expect.element(first.getByTestId('explanation-option')).toBeVisible();
  // Строки «Тема: …» внутри теории нет — мы уже на ней.
  expect(screen.getByRole('link', { name: /^Тема:/ }).elements()).toHaveLength(0);

  const second = checks.nth(1);
  await second.getByRole('textbox', { name: 'Числитель' }).fill('50');
  await second.getByRole('textbox', { name: 'Знаменатель' }).fill('56');
  await userEvent.keyboard('{Enter}');
  await expect.element(second.getByText('Верно.', { exact: true })).toBeVisible();
  await expect.element(second.getByText('50 / 56')).toBeVisible();
  expect(server.requests.filter((r) => r.method !== 'GET').map((r) => new URL(r.url).pathname)).toEqual([]);
});

test('мини-проверка — на языке статьи: подсказка, подписи поля, кнопка и вердикт, даже если интерфейс на другом', async () => {
  const { screen } = await open('/theory/geometry?language=en');
  const checks = screen.getByRole('group', { name: 'Check yourself' });
  await expect.element(checks.first().getByText('Doesn’t count toward your stats')).toBeVisible();
  const second = checks.nth(1);
  await expect.element(second.getByRole('textbox', { name: 'Numerator' })).toBeVisible();
  await second.getByRole('textbox', { name: 'Numerator' }).fill('1');
  await second.getByRole('textbox', { name: 'Denominator' }).fill('2');
  await second.getByRole('button', { name: 'Check answer' }).click();
  await expect.element(second.getByText('Incorrect.', { exact: true })).toBeVisible();
  await expect.element(second.getByRole('heading', { level: 4, name: 'Explanation' })).toBeVisible();
  // Кнопки и подписи самого экрана — на языке интерфейса.
  await expect.element(screen.getByRole('button', { name: 'Потренировать' })).toBeVisible();
});

test('мини-проверка без ключа: «Проверить не удалось», а не «Ответ сохранён» — в теории ничего не сохраняется (#131)', async () => {
  const noKey = { ...fraction, id: '7e000000-0000-4000-8000-000000000014', numericAnswer: undefined };
  const parts = (language?: string) => open(`/theory/geometry${language ? `?language=${language}` : ''}`,
    () => json(article({ sections: [{ id: 'parts', title: text('Доли', 'Parts'), blocks: [{ kind: 'check', question: noKey }] }] })));
  const { screen } = await parts();
  const check = screen.getByRole('group', { name: 'Проверьте себя' });
  await check.getByRole('textbox', { name: 'Числитель' }).fill('9');
  await check.getByRole('textbox', { name: 'Знаменатель' }).fill('15');
  await check.getByRole('button', { name: 'Проверить' }).click();
  await expect.element(check.getByText('Проверить не удалось: у задания нет ключа', { exact: true })).toBeVisible();
  await expect.element(check.getByText(/Ответ сохранён/)).not.toBeInTheDocument();
  await screen.unmount();
  const english = (await parts('en')).screen.getByRole('group', { name: 'Check yourself' });
  await english.getByRole('textbox', { name: 'Numerator' }).fill('9');
  await english.getByRole('textbox', { name: 'Denominator' }).fill('15');
  await english.getByRole('button', { name: 'Check answer' }).click();
  await expect.element(english.getByText('Couldn’t check: the question has no answer key', { exact: true })).toBeVisible();
});

test('мини-проверка Sentence Equivalence: третий ответ не выбирается, подсказка «два слова» объявляется', async () => {
  const se: Question = schemas.Question.parse({ ...questionFixture('sentence_equivalence'), id: '7e000000-0000-4000-8000-000000000013', topicId: 'geometry',
    explanation: { solution: text('Оба значат «ясный».', 'Both mean “clear”.'), options: [{ optionId: 'B', text: text('Не то.', 'Not that.') }] } });
  const { screen } = await open('/theory/geometry', () => json(article({ sections: [{ id: 'se', title: text('Пары', 'Pairs'), blocks: [{ kind: 'check', question: se }] }] })));
  const check = screen.getByRole('group', { name: 'Проверьте себя' });
  await check.getByRole('checkbox', { name: 'A word 0' }).click();
  await check.getByRole('checkbox', { name: 'B word 0' }).click();
  // Живая область есть заранее и пуста: диктор объявляет изменение текста, а не появление роли.
  const status = check.getByRole('status');
  expect(status.element().textContent).toBe('');
  await check.getByRole('checkbox', { name: 'C word 0' }).click();
  await expect.element(status).toHaveTextContent('Выберите два слова.');
  await expect.element(check.getByRole('checkbox', { name: 'C word 0' })).not.toBeChecked();
  // Повторный упор снова меняет текст — и снова объявляется.
  const first = status.element().textContent;
  await check.getByRole('checkbox', { name: 'C word 0' }).click();
  await expect.poll(() => status.element().textContent).not.toBe(first);
});

test('статья из памяти — только без сети: открытие ждёт сервер, 404 и 403 убирают и открытую статью, 403 — и статьи других тем', async () => {
  let reply: Handler = () => json(article());
  const { screen, router, queryClient } = await open('/theory/geometry', (request) => reply(request));
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  // Снова открыли при живой сети — пока сервер не ответил, статьи из памяти нет.
  let answer: (response: Response) => void = () => {};
  reply = () => new Promise<Response>((resolve) => { answer = resolve; });
  await router.navigate({ to: '/training' });
  await router.navigate({ to: '/theory/$topicId', params: { topicId: 'geometry' } });
  await expect.element(screen.getByText('Загружаем теорию…')).toBeVisible();
  expect(screen.getByRole('heading', { level: 1, name: 'Геометрия' }).elements()).toHaveLength(0);
  answer(await json(article()));
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  // Статью сняли — перезапрос убирает её и с открытой страницы.
  reply = () => apiError(404, 'not_found');
  await queryClient.invalidateQueries({ queryKey: ['theory'] });
  await expect.element(screen.getByRole('heading', { name: 'Теории по\u00a0этой теме пока нет' })).toBeVisible();
  // 403 — прав нет у аккаунта: статьи других тем уходят из памяти.
  reply = () => json(article());
  await queryClient.refetchQueries({ queryKey: ['theory'] });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  const owner = queryClient.getQueryCache().findAll({ queryKey: ['theory'] })[0]!.queryKey[1];
  queryClient.setQueryData(['theory', owner, 'algebra'], article({ topicId: 'algebra' }));
  reply = () => apiError(403, 'forbidden');
  await queryClient.invalidateQueries({ queryKey: ['theory', owner, 'geometry'] });
  await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить теорию' })).toBeVisible();
  expect(screen.getByRole('heading', { level: 1, name: 'Геометрия' }).elements()).toHaveLength(0);
  await expect.poll(() => queryClient.getQueryData(['theory', owner, 'algebra'])).toBeUndefined();
  // После 403 сеть пропала: закрытая статья не возвращается «копией без сети» — ни на этой странице, ни при новом открытии.
  reply = () => Promise.reject(new TypeError('Failed to fetch'));
  await screen.getByRole('button', { name: 'Попробовать снова' }).click();
  await expect.poll(() => queryClient.getQueryState(['theory', owner, 'geometry'])?.fetchStatus).toBe('idle');
  expect(screen.getByRole('heading', { level: 1, name: 'Геометрия' }).elements()).toHaveLength(0);
  await router.navigate({ to: '/training' });
  await router.navigate({ to: '/theory/$topicId', params: { topicId: 'geometry' } });
  await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить теорию' })).toBeVisible();
  expect(screen.getByRole('heading', { level: 1, name: 'Геометрия' }).elements()).toHaveLength(0);
});

test('«Потренировать» — конструктор «Практики» с этой темой и типом, где её заданий больше', async () => {
  const options = trainingOptions({ types: trainingOptions().types.map((type) => ({ ...type,
    topics: type.section === 'quant' ? [{ id: 'algebra', title: text('Алгебра', 'Algebra'), available: { easy: 9, medium: 0, hard: 0 } },
      { id: 'geometry', title: text('Геометрия', 'Geometry'), available: type.questionType === 'multiple_choice' ? { easy: 4, medium: 0, hard: 0 } : { easy: 1, medium: 0, hard: 0 } }] : type.topics })) });
  fakeServer({ ...signedIn, 'GET /api/theory/geometry': () => json(article()), 'GET /api/trainings/options': () => json(options) });
  const { screen, router } = await renderApp({ path: '/theory/geometry' });
  await screen.getByRole('button', { name: 'Потренировать' }).click();
  await expect.poll(() => router.state.location.pathname).toBe('/training/new');
  expect(router.state.location.search).toEqual({ section: 'quant', topic: 'geometry' });
  // Тема — у обоих типов Quant, но заданий по ней больше у Multiple Choice: его и выбираем; в фильтре — одна тема.
  await expect.element(screen.getByText('Multiple Choice', { exact: true })).toBeVisible();
  await expect.element(screen.getByText('1 из 2 · любая', { exact: true })).toBeVisible();
});

test('«Назад» из теории, открытой в разборе, — в тот же вопрос с фильтром, языком и историей', async () => {
  const id = trainingSession().id;
  const { screen, router } = await open(`/theory/geometry?training=${id}&position=2&filter=mistakes&language=en&history=progress`);
  await screen.getByRole('link', { name: 'Назад', exact: true }).click();
  await expect.poll(() => router.state.location.pathname).toBe(`/training/${id}/review/2`);
  expect(router.state.location.search).toEqual({ filter: 'mistakes', language: 'en', history: 'progress' });
});

test('«Назад» из теории, открытой в тренировке, — в неё; по прямой ссылке — на главную', async () => {
  const id = trainingSession().id;
  const fromTraining = await open(`/theory/geometry?training=${id}`);
  await fromTraining.screen.getByRole('link', { name: 'Назад', exact: true }).click();
  await expect.poll(() => fromTraining.router.state.location.pathname).toBe(`/training/${id}`);
  await fromTraining.router.navigate({ to: '/theory/$topicId', params: { topicId: 'geometry' } });
  await fromTraining.screen.getByRole('link', { name: 'Назад', exact: true }).click();
  await expect.poll(() => fromTraining.router.state.location.pathname).toBe('/training');
});

test('статьи нет — спокойный экран без повтора и без «Потренировать»', async () => {
  const { screen } = await open('/theory/geometry', () => apiError(404, 'not_found'));
  await expect.element(screen.getByRole('heading', { name: 'Теории по\u00a0этой теме пока нет' })).toBeVisible();
  // Кнопки «Потренировать» здесь нет — и текст её не обещает.
  await expect.element(screen.getByText('У\u00a0каждого задания этой темы есть подробный разбор.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Попробовать снова' }).elements()).toHaveLength(0);
  expect(screen.getByRole('button', { name: 'Потренировать' }).elements()).toHaveLength(0);
});

test('«..» вместо темы схлопнулся бы в соседний путь API: запрос не уходит, темы нет', async () => {
  const { screen, server } = await open('/theory/%2E%2E');
  await expect.element(screen.getByRole('heading', { name: 'Теории по\u00a0этой теме пока нет' })).toBeVisible();
  expect(server.requests.some((r) => new URL(r.url).pathname.startsWith('/api/theory'))).toBe(false);
});

// #110: 403 лежит в кэше ответом ({ gone: 'forbidden' }), а не ошибкой — повтор с него всё равно «Загружаем…» до ответа,
// и второе нажатие не шлёт ещё один запрос (внешнее ревью 14.12.2026).
test('403 — повтор: «Загружаем…» до ответа, второе нажатие запрос не повторяет', async () => {
  let reply: Handler = () => apiError(403, 'forbidden');
  let release = (_response: Response) => {};
  const { screen, server, queryClient } = await open('/theory/geometry', (req) => reply(req));
  await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить теорию' })).toBeVisible();
  await expect.poll(() => queryClient.isFetching()).toBe(0);
  const reads = () => server.requests.filter((r) => new URL(r.url).pathname === '/api/theory/geometry').length;
  reply = () => new Promise<Response>((resolve) => { release = resolve; });
  const button = screen.getByRole('button', { name: 'Попробовать снова', exact: true }).element() as HTMLButtonElement;
  button.click();
  await expect.element(screen.getByRole('button', { name: 'Загружаем…', exact: true })).toHaveAttribute('aria-disabled', 'true');
  const sent = reads();
  button.click();
  expect(reads()).toBe(sent);
  release(json(article()));
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
});

test('сбой сервера — «Не получилось» и повтор', async () => {
  let fail = true;
  const { screen, queryClient } = await open('/theory/geometry', () => fail ? apiError(500, 'internal') : json(article()));
  await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить теорию' })).toBeVisible();
  await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { fail = false; });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
});

test('тема из адреса уходит в путь закодированной', async () => {
  const server = fakeServer({ ...signedIn, 'GET /api/theory/a%2Fb': () => apiError(404, 'not_found') });
  const { screen } = await renderApp({ path: '/theory/a%2Fb' });
  await expect.element(screen.getByRole('heading', { name: 'Теории по\u00a0этой теме пока нет' })).toBeVisible();
  expect(server.requests.map((r) => new URL(r.url).pathname)).toContain('/api/theory/a%2Fb');
});

test('схема во весь экран: нажатие открывает окно, масштаб — колесом, клавишами и двойным нажатием, Esc закрывает', async () => {
  const { screen } = await open('/theory/geometry');
  const opener = screen.getByRole('button', { name: 'Схема во\u00a0весь экран' });
  await opener.click();
  const dialog = screen.getByRole('dialog', { name: 'Схема' });
  await expect.element(dialog).toBeVisible();
  // Та же картинка с тем же описанием для диктора и подпись под ней; статья под окном закрыта от клавиатуры.
  await expect.element(dialog.getByRole('img', { name: 'Треугольник с углом x наверху.' })).toBeVisible();
  expect(dialog.element().textContent).toContain('70');
  const art = () => dialog.element().querySelector<HTMLElement>('[style*="transform"]')!;
  const scale = () => Number(/scale\(([\d.]+)\)/.exec(art().style.transform)?.[1]);
  expect(art().style.transform).toBe('translate(0px, 0px) scale(1)');
  await userEvent.keyboard('+');
  await expect.poll(scale).toBe(1.25);
  await userEvent.keyboard('{ArrowLeft}');
  await userEvent.keyboard('0');
  await expect.poll(() => art().style.transform).toBe('translate(0px, 0px) scale(1)');
  // Колесо вверх над сценой — крупнее, и страница при этом не листается и не масштабируется.
  const stage = art().parentElement!;
  const box = stage.getBoundingClientRect();
  const wheel = new WheelEvent('wheel', { deltaY: -200, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true });
  stage.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(true);
  await expect.poll(scale).toBeGreaterThan(1);
  // Двойное нажатие: увеличенную — обратно целиком, целую — до ×2,5.
  await userEvent.dblClick(stage);
  await expect.poll(scale).toBe(1);
  await userEvent.dblClick(stage);
  await expect.poll(scale).toBe(2.5);
  await userEvent.keyboard('{Escape}');
  await expect.poll(() => dialog.elements().length).toBe(0);
  await expect.poll(() => document.activeElement?.getAttribute('aria-label')).toBe('Схема во\u00a0весь экран');
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
});

test('схема во весь экран: статья пропала (403) — окно уходит вместе с ней и не открывается само, когда статья вернулась', async () => {
  let forbidden = false;
  const { screen, queryClient } = await open('/theory/geometry', () => forbidden ? apiError(403, 'forbidden') : json(article()));
  await screen.getByRole('button', { name: 'Схема во\u00a0весь экран' }).click();
  await expect.element(screen.getByRole('dialog', { name: 'Схема' })).toBeVisible();
  forbidden = true;
  await queryClient.invalidateQueries({ queryKey: ['theory'] });
  await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить теорию' })).toBeVisible();
  expect(screen.getByRole('dialog').elements()).toHaveLength(0);
  await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { forbidden = false; });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  expect(screen.getByRole('dialog').elements()).toHaveLength(0);
});

test('схема во весь экран: окно стало меньше — увеличенная схема остаётся на экране', async () => {
  const { screen } = await open('/theory/geometry');
  await screen.getByRole('button', { name: 'Схема во\u00a0весь экран' }).click();
  const dialog = screen.getByRole('dialog', { name: 'Схема' });
  await expect.element(dialog).toBeVisible();
  const art = () => dialog.element().querySelector<HTMLElement>('[style*="transform"]')!;
  for (let i = 0; i < 8; i++) await userEvent.keyboard('+');
  for (let i = 0; i < 30; i++) await userEvent.keyboard('{ArrowDown}');
  const stage = art().parentElement!;
  await expect.poll(() => /translate\([^,]+, ([-\d.]+)px\)/.exec(art().style.transform)?.[1]).not.toBe('0');
  stage.style.flex = 'none';
  stage.style.height = '120px';
  await expect.poll(() => {
    const [, y, scale] = /translate\([^,]+, ([-\d.]+)px\) scale\(([\d.]+)\)/.exec(art().style.transform)!;
    return Number(y) >= stage.clientHeight - stage.clientHeight * Number(scale) - 0.5;
  }).toBe(true);
});

test('схема во весь экран закрывается кнопкой «Закрыть» и нажатием мимо окна; подпись кнопки — на языке статьи', async () => {
  const { screen } = await open('/theory/geometry?language=en');
  const opener = screen.getByRole('button', { name: 'Open the diagram full screen' });
  await opener.click();
  await screen.getByRole('dialog', { name: 'Diagram' }).getByRole('button', { name: 'Close' }).click();
  await expect.poll(() => screen.getByRole('dialog').elements().length).toBe(0);
  await opener.click();
  const dialog = screen.getByRole('dialog', { name: 'Diagram' }).element();
  dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await expect.poll(() => screen.getByRole('dialog').elements().length).toBe(0);
});

test('без сети: открытая статья читается из памяти, неоткрытая — «Нет сети» и повтор', async () => {
  let offline = true;
  const { screen, queryClient } = await open('/theory/geometry', () => offline ? Promise.reject(new TypeError('Failed to fetch')) : json(article()));
  await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).toBeVisible();
  await expect.element(screen.getByText('Теория загрузится, когда сеть вернётся.')).toBeVisible();
  await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { offline = false; });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  expect(screen.getByText(/сохранённая копия/).elements()).toHaveLength(0);
  onlineManager.setOnline(false);
  await queryClient.invalidateQueries({ queryKey: ['theory'] });
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Нет сети' }).elements()).toHaveLength(0);
  // Статья из памяти — с тихой строкой под заголовком, как у Android и Apple; сеть вернулась — строки нет.
  const status = screen.getByRole('status').filter({ hasText: 'Нет сети\u00a0— это сохранённая копия. Обновим, когда сеть вернётся.' });
  await expect.element(status).toBeVisible();
  onlineManager.setOnline(true);
  await expect.poll(() => status.elements().length).toBe(0);
});

async function boot(training: StoredTraining, theory: Handler = () => json(article())) {
  const server = fakeServer({ ...signedIn, 'GET /api/theory/geometry': theory });
  vi.spyOn(trainingRepository, 'requestSync').mockImplementation(() => {});
  const app = await renderApp({ path: '/training' });
  await expect.element(app.screen.getByRole('heading', { level: 1 })).toBeVisible();
  const owner = await trainingRepository.store.currentOwner();
  if (!owner) throw new Error('fixture owner missing');
  await trainingRepository.store.put(owner, training);
  return { ...app, server };
}
const withTheory = (over: Partial<StoredTraining> = {}): StoredTraining => {
  const base = storedTraining(trainingSession({ mode: 'practice', section: 'quant', questionTypes: ['quantitative_comparison'], items: [0, 1].map((position) => ({ position,
    question: { ...qc, id: `7e000000-0000-4000-8000-00000000002${position}`, hasTheory: position === 0, ...(position === 0 && { theoryMinutes: 4 }) } })) }), Date.now());
  return { ...base, ...over };
};

test('разбор: строка «Тема: … · теория N мин» только у задания с теорией и ведёт на неё с происхождением', async () => {
  const training = { ...withTheory(), answers: { 0: givenAnswer({ optionIds: ['B'] }), 1: givenAnswer({ position: 1, optionIds: ['B'] }) }, finish: { finishedAt: new Date().toISOString(), timedOut: false } };
  const { screen, router } = await boot(training);
  await router.navigate({ to: '/training/$trainingId/review/$position', params: { trainingId: training.session.id, position: 0 }, search: { filter: 'mistakes' } });
  const row = screen.getByRole('link', { name: /^Тема: Геометрия/ });
  await expect.poll(() => row.element().textContent).toBe('Тема: Геометрия · теория 4\u00a0мин');
  await screen.getByRole('button', { name: 'EN', exact: true }).click();
  await expect.poll(() => screen.getByRole('link', { name: /^Topic: Geometry/ }).element().textContent).toBe('Topic: Geometry · theory, 4\u00a0min');
  await screen.getByRole('link', { name: /^Topic: Geometry/ }).click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Geometry' })).toBeVisible();
  expect(router.state.location.search).toEqual({ training: training.session.id, position: 0, filter: 'mistakes', language: 'en' });
  await screen.getByRole('link', { name: 'Назад', exact: true }).click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Вопрос 1' })).toBeVisible();
  // Вернулись к строке темы, а не в начало вопроса.
  await expect.poll(() => document.activeElement?.textContent).toBe('Topic: Geometry · theory, 4\u00a0min');
  await screen.getByRole('button', { name: 'Следующий', exact: true }).click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Вопрос 2' })).toBeVisible();
  expect(screen.getByRole('link', { name: /^(Тема|Topic):/ }).elements()).toHaveLength(0);
});

test('разбор в сессии: минуты — из задания (theoryMinutes), статья заранее не запрашивается; без поля — строка без минут', async () => {
  const { screen, router, server } = await boot(withTheory(), () => Promise.reject(new TypeError('Failed to fetch')));
  await router.navigate({ to: '/training/$trainingId', params: { trainingId: withTheory().session.id } });
  await screen.getByRole('radio', { name: 'Quantity B is greater.' }).click();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  const row = screen.getByRole('link', { name: /^Тема: Геометрия/ });
  await expect.poll(() => row.element().textContent).toBe('Тема: Геометрия · теория 4\u00a0мин');
  expect(server.requests.some((r) => new URL(r.url).pathname.startsWith('/api/theory'))).toBe(false);
  await row.click();
  await expect.poll(() => router.state.location.pathname).toBe('/theory/geometry');
  expect(router.state.location.search).toEqual({ training: withTheory().session.id, language: 'ru' });
});

test('сессия, сохранённая до theoryMinutes: строка темы без минут, но ведёт на теорию', async () => {
  const old = withTheory();
  const { theoryMinutes: _minutes, ...question } = old.session.items[0]!.question;
  old.session.items[0]!.question = question;
  const { screen, router } = await boot(old);
  await router.navigate({ to: '/training/$trainingId', params: { trainingId: old.session.id } });
  await screen.getByRole('radio', { name: 'Quantity B is greater.' }).click();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  const row = screen.getByRole('link', { name: /^Тема: Геометрия/ });
  await expect.poll(() => JSON.stringify(row.element().textContent)).toBe('"Тема: Геометрия"');
  await row.click();
  await expect.poll(() => router.state.location.pathname).toBe('/theory/geometry');
});

test('«Что повторить»: тема с теорией — ссылка на неё, без теории — как раньше', async () => {
  const training = { ...withTheory(), answers: { 0: givenAnswer({ optionIds: ['B'] }), 1: givenAnswer({ position: 1, optionIds: ['B'] }) }, finish: { finishedAt: new Date().toISOString(), timedOut: false } };
  training.session.items[1]!.question = { ...training.session.items[1]!.question, topicId: 'angles', topicTitle: text('Углы', 'Angles') };
  const { screen, router } = await boot(training);
  await router.navigate({ to: '/training/$trainingId', params: { trainingId: training.session.id } });
  await expect.element(screen.getByRole('heading', { name: 'Что повторить' })).toBeVisible();
  const link = screen.getByRole('link', { name: 'Теория: Геометрия' });
  await expect.element(link).toHaveAccessibleDescription('1 ошибка · вопрос 1');
  // Теория — третьей строкой под заметкой, с минутами (решение Даши 09.12.2026): название темы она не сжимает.
  const theoryLine = link.element().querySelector('p[aria-hidden="true"]')!;
  expect(theoryLine.textContent).toBe('Теория · 4\u00a0мин');
  const note = link.element().querySelector('h3 + p')!;
  expect(theoryLine.getBoundingClientRect().top).toBeGreaterThanOrEqual(note.getBoundingClientRect().bottom);
  await expect.element(screen.getByRole('heading', { level: 3, name: 'Углы' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Теория: Углы' }).elements()).toHaveLength(0);
  await link.click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  expect(router.state.location.search).toEqual({ training: training.session.id });
  await screen.getByRole('link', { name: 'Назад', exact: true }).click();
  await expect.element(screen.getByRole('heading', { name: 'Что повторить' })).toBeVisible();
  await expect.poll(() => document.activeElement?.getAttribute('aria-label')).toBe('Теория: Геометрия');
});

// Длинный разбор — экран листается, и место возврата видно по прокрутке.
const longTheory = (over: Partial<StoredTraining> = {}) => {
  const training = withTheory(over);
  const solution = text('Длинное решение по шагам. '.repeat(60), 'A long step-by-step solution. '.repeat(60));
  training.session.items = training.session.items.map((item) => ({ ...item, question: { ...item.question, explanation: { ...item.question.explanation, solution } } }));
  return training;
};
const main = () => document.querySelector('main')!;

test('«Назад» из теории в сессию — тот же разбор, прокрутка и фокус на строке темы; следующий вопрос и новое открытие — сверху', async () => {
  const training = longTheory();
  const { screen, router } = await boot(training);
  await router.navigate({ to: '/training/$trainingId', params: { trainingId: training.session.id } });
  await screen.getByRole('radio', { name: 'Quantity B is greater.' }).click();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  const row = screen.getByRole('link', { name: /^Тема: Геометрия/ });
  await expect.element(row).toBeInTheDocument();
  row.element().scrollIntoView({ block: 'center' });
  const top = main().scrollTop;
  expect(top).toBeGreaterThan(100);
  await row.click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  await screen.getByRole('link', { name: 'Назад', exact: true }).click();
  await expect.poll(() => document.activeElement?.textContent).toMatch(/^Тема: Геометрия/);
  await expect.element(screen.getByText('Неверно.', { exact: true })).toBeVisible();
  expect(Math.abs(main().scrollTop - top)).toBeLessThan(2);
  await screen.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect.poll(() => document.activeElement?.tagName).toBe('H1');
  expect(main().scrollTop).toBe(0);
  // Точка возврата использована: новое открытие той же тренировки — сверху, с фокусом на заголовке.
  await router.navigate({ to: '/training' });
  await router.navigate({ to: '/training/$trainingId', params: { trainingId: training.session.id } });
  await expect.poll(() => document.activeElement?.tagName).toBe('H1');
});

test('разбор прошлого вопроса, раскрытый кнопкой, после теории остаётся раскрытым', async () => {
  const training = longTheory({ position: 0, practiceReturnPosition: 1, answers: { 0: givenAnswer({ optionIds: ['B'] }) } });
  const { screen, router } = await boot(training);
  await router.navigate({ to: '/training/$trainingId', params: { trainingId: training.session.id } });
  await screen.getByRole('button', { name: 'Показать разбор', exact: true }).click();
  await screen.getByRole('link', { name: /^Тема: Геометрия/ }).click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  await screen.getByRole('link', { name: 'Назад', exact: true }).click();
  await expect.poll(() => document.activeElement?.textContent).toMatch(/^Тема: Геометрия/);
  expect(screen.getByRole('button', { name: 'Показать разбор', exact: true }).elements()).toHaveLength(0);
});

test('вопрос с отрывком: возврат из теории — на вкладку «Вопрос», к строке темы в её панели', async () => {
  const passage = { id: 'theory-passage', paragraphs: Array.from({ length: 4 }, (_, p) => ({ sentences: Array.from({ length: 3 }, (_, n) => ({
    id: `P${p}S${n}`, text: `Paragraph ${p + 1}, sentence ${n + 1} is long enough to give the passage panel something to scroll through.` })) })) };
  const rc: Question = schemas.Question.parse({ ...questionFixture('multiple_choice'), id: '7e000000-0000-4000-8000-000000000031', section: 'verbal', passage,
    prompt: 'What does the passage suggest?', topicId: 'geometry', topicTitle: text('Геометрия', 'Geometry'), hasTheory: true, theoryMinutes: 3,
    explanation: { solution: text('Длинное решение по шагам. '.repeat(40), 'A long step-by-step solution. '.repeat(40)), options: [{ optionId: 'B', text: text('Не то.', 'Not that.') }] } });
  const training = storedTraining(trainingSession({ mode: 'practice', section: 'verbal', questionTypes: ['multiple_choice'], items: [{ position: 0, question: rc }] }), Date.now());
  const { screen, router } = await boot(training);
  await router.navigate({ to: '/training/$trainingId', params: { trainingId: training.session.id } });
  await expect.element(screen.getByRole('tab', { name: 'Текст' })).toHaveAttribute('aria-selected', 'true');
  await screen.getByRole('tab', { name: 'Вопрос' }).click();
  await screen.getByRole('radio', { name: 'B word 0' }).click();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  const row = screen.getByRole('link', { name: /^Тема: Геометрия/ });
  await expect.element(row).toBeInTheDocument();
  row.element().scrollIntoView({ block: 'center' });
  const panel = row.element().closest('[data-viewport-scroll]')!;
  const top = panel.scrollTop;
  expect(top).toBeGreaterThan(100);
  await row.click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  await screen.getByRole('link', { name: 'Назад', exact: true }).click();
  await expect.poll(() => document.activeElement?.textContent).toMatch(/^Тема: Геометрия/);
  await expect.element(screen.getByRole('tab', { name: 'Вопрос' })).toHaveAttribute('aria-selected', 'true');
  const back = document.activeElement!.closest('[data-viewport-scroll]')!;
  expect(Math.abs(back.scrollTop - top)).toBeLessThan(2);
});

test('из теории ушли не назад, а дальше — тренировка потом открывается сверху', async () => {
  const training = longTheory();
  const { screen, router } = await boot(training);
  await router.navigate({ to: '/training/$trainingId', params: { trainingId: training.session.id } });
  await screen.getByRole('radio', { name: 'Quantity B is greater.' }).click();
  await screen.getByRole('button', { name: 'Проверить', exact: true }).click();
  await screen.getByRole('link', { name: /^Тема: Геометрия/ }).click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Геометрия' })).toBeVisible();
  await router.navigate({ to: '/training' });
  await router.navigate({ to: '/training/$trainingId', params: { trainingId: training.session.id } });
  await expect.poll(() => document.activeElement?.tagName).toBe('H1');
  expect(main().scrollTop).toBe(0);
});
