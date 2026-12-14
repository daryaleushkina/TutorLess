// Эссе с оценкой (X8–X10) через интерфейс на настоящем сервере стенда: темы — пять образцов (essaytopics.Sample),
// оценка — подмена без модели (server/internal/essay/fake.go: советы цитируют первый и последний абзацы, полоса — от
// длины текста). Текст эссе — свой образец, не текст человека.
import type { Page, Route } from '@playwright/test';
import { schemas, type Essay, type EssayList, type EssayQuota } from '../packages/api-client/src';
import { checkScreen, expect, navLink, type Me } from './fixtures';
import { startMock } from './mock';
import { e2eSlot } from '../tools/dev/e2e-slot';

/** Своё эссе-образец: пять абзацев, 231 слово — подмена ставит полосу около 3,5–4,5. */
export const ESSAY = [
  'Closing a city center to cars is usually presented as a simple gain: cleaner air, quieter streets and safer crossings. I agree that most residents benefit, but the claim that everyone does goes too far, and the exceptions matter for how such a policy should be designed.',
  'The strongest case for the claim is what happens to public space. A single traffic lane moves a few hundred cars an hour; the same strip, given to people, cafés and trees, becomes a place where neighbours stay. Shops on car-free streets often report more customers, not fewer, because a walking visitor passes every window.',
  'Yet everyone includes people for whom the car is not a convenience but a necessity. An elderly resident with limited mobility, a nurse finishing a night shift after the last bus, a plumber carrying heavy tools: for them, a closed center can mean a longer and more expensive day.',
  'This does not defeat the claim so much as qualify it. The cities where such plans work best pair the ban with exceptions: delivery windows in the early morning, permits for residents with disabilities and frequent night buses.',
  'In the end, closing a center to cars makes a city better for most of its residents, and it can make it better for almost all of them, but only if the plan is built around the people the car still serves.',
].join('\n\n');
/** Новый последний абзац — правка по совету «Пример общий, а не конкретный». */
export const REWRITTEN = 'In the end, Pontevedra in Spain shows the pattern: after it closed its center to through traffic in 1999, deliveries kept their morning hours and residents kept access to their garages.';

/** Лимит для снимков: дата сброса зависит от дня регистрации, а эталон — нет. */
const QUOTA: EssayQuota = { limit: 20, used: 1, remaining: 19, resetsAt: '2027-01-14T09:00:00Z' };

const essayId = (page: Page) => /\/exam\/essay\/([0-9a-f-]{36})/.exec(page.url())![1]!;
async function essay(me: Me, id: string): Promise<Essay> { return schemas.Essay.parse(await me.api('GET', `/essays/${id}`)); }

/**
 * Эссе начато раньше на столько же, на сколько тест перевёл часы страницы. Часы сервера e2e идут сами: без этого первый
 * же свежий ответ с эссе (serverNow) выровнял бы начало по часам устройства (#79) — как у человека, чьи часы вдруг ушли
 * вперёд, — и минуты письма обнулились бы. Своя база слота e2e, как reportCount в training.ts.
 */
async function startEarlier(id: string, seconds: number) {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const query = `UPDATE essays SET started_at = started_at - make_interval(secs => ${Math.trunc(seconds)}) WHERE id = '${schemas.Essay.shape.id.parse(id)}'`;
  await promisify(execFile)('docker', ['compose', '--env-file', '/dev/null', '-p', 'greprep', 'exec', '-T', 'postgres', 'psql', '-U', 'greprep', '-d', e2eSlot().database, '-v', 'ON_ERROR_STOP=1', '-Atc', query]);
}
const field = (page: Page) => page.getByRole('textbox', { name: 'Текст эссе' });

/**
 * Вкладка «Экзамен», когда она устоялась: форма пробника встаёт над карточкой эссе, а остаток оценок меняет её высоту.
 * Нажатие раньше попадало в место, откуда карточка уже уехала (WebKit, site-phone, 1 из 225 прогонов).
 */
async function examTab(page: Page) {
  await navLink(page, 'Экзамен').click();
  await expect(page.getByText('Загружаем пробники')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Эссе\s*Analyze an Issue.*оценок осталось$/ })).toBeVisible();
}

/** X1 → X8: карточка эссе на вкладке «Экзамен». */
export async function openTopics(page: Page) {
  await examTab(page);
  await page.getByRole('link', { name: /^Эссе\s*Analyze an Issue/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Эссе' })).toBeVisible();
}

/** Тема из списка → письмо (таймер включён) → автосохранение и перезагрузка → оценка → правка абзаца → «Мои эссе». */
export async function essayFlow(page: Page, me: Me) {
  await openTopics(page);
  await expect(page.getByText('Analyze an Issue · 30 минут', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Осталось 20\sиз\s20 оценок до\s\d+\s[а-я]+$/)).toBeVisible();
  await expect(page.getByRole('switch', { name: /^Таймер 30\sминут/ })).toBeChecked();
  const topic = page.getByRole('button', { name: /^“/ }).first();
  const claim = (await topic.innerText()).replace(/^“|”$/g, '');
  await topic.click();
  await expect(page.getByRole('heading', { level: 1, name: `“${claim}”` })).toBeVisible();
  await expect(page.getByRole('timer')).toHaveText(/^(30:00|29:\d\d)$/);
  const id = essayId(page);
  await field(page).fill(ESSAY);
  await expect(page.getByText('231 слово', { exact: true })).toBeVisible();
  await expect.poll(async () => (await essay(me, id)).body).toBe(ESSAY);
  await page.reload();
  await expect(field(page)).toHaveValue(ESSAY);
  await expect(page.getByText('Останется 19 из 20 оценок до', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Отправить на оценку' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
  await expect(page.getByText('Эссе · 231 слово', { exact: true })).toBeVisible();
  await expect(page.getByText('Пример общий, а не конкретный')).toBeVisible();
  await expect(page.getByText('Ещё 2 места — найдите сами')).toBeVisible();
  await expect(page.getByRole('img', { name: /^Оценка примерно от\s\d(,5)? до\s\d(,5)? из\s6, ближе к\s\d(,5)?$/ })).toBeVisible();
  await expect(page.getByText(/^Осталось 19\sиз\s20 оценок до/)).toBeVisible();
  expect((await essay(me, id)).evaluation?.tips).toHaveLength(3);
  // Правка: по умолчанию — абзац первого совета (последний абзац), остальные свёрнуты.
  await page.getByRole('button', { name: 'Переписать абзац' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Переписать абзац' })).toBeVisible();
  const paragraph = page.getByRole('textbox', { name: 'Абзац 5 · совет 1 · правите сейчас' });
  await expect(paragraph).toHaveValue(/^In the end, closing a center/);
  await expect(page.getByRole('button', { name: 'Проверить абзац' })).toBeDisabled();
  await expect(page.getByText('Проверка займёт 1 из 20 оценок — останется 18')).toBeVisible();
  await paragraph.fill(REWRITTEN);
  await page.getByRole('button', { name: 'Проверить абзац' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Абзац 5 · было и стало' })).toBeVisible();
  await expect(page.getByText('Совет учтён', { exact: true })).toBeVisible();
  await expect(page.getByText('Теперь пример конкретный. Проверьте ещё раз артикли.')).toBeVisible();
  await expect(page.getByRole('insertion').filter({ hasText: 'Pontevedra in Spain' })).toBeVisible();
  await expect(page.getByRole('deletion').filter({ hasText: 'closing a center to cars' })).toBeVisible();
  expect((await essay(me, id)).body.split('\n\n').at(-1)).toBe(REWRITTEN);
  await page.getByRole('button', { name: 'Готово', exact: true }).click();
  await expect(page.getByRole('button', { name: /Абзац 5 · было и стало/ })).toBeVisible();
  await expect(page.getByText(/^Осталось 18\sиз\s20 оценок до/)).toBeVisible();
  await page.getByRole('button', { name: 'Готово', exact: true }).click();
  // «Мои эссе»: тема, полоса; нажатие снова открывает оценку с проверенным абзацем.
  await expect(page.getByRole('heading', { name: 'Мои эссе' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Эссе\s*Analyze an Issue.*18\sиз\s20/ })).toBeVisible();
  await page.getByRole('link', { name: new RegExp(claim.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
  await page.getByRole('button', { name: /Абзац 5 · было и стало/ }).click();
  await expect(page.getByText('Совет учтён', { exact: true })).toBeVisible();
}

/** Меньше 50 слов: экран говорит сразу, оценка не тратится и на сервер не уходит. */
export async function essayTooShort(page: Page, me: Me) {
  await openTopics(page);
  await page.getByRole('button', { name: 'Случайная тема' }).click();
  await expect(field(page)).toBeVisible();
  await field(page).fill('A short answer is not an essay yet.');
  await page.getByRole('button', { name: 'Отправить на оценку' }).click();
  await expect(page.getByRole('alert')).toHaveText('Для оценки нужно хотя бы 50 слов');
  expect((await essay(me, essayId(page))).evaluation).toBeUndefined();
  expect(schemas.EssayList.parse(await me.api('GET', '/essays')).quota.remaining).toBe(20);
}

/** Своя тема без таймера: утверждение — своё, инструкция — общая с сервера; ссылка на пул ETS — наружу. */
export async function ownTopic(page: Page, me: Me) {
  await openTopics(page);
  await page.getByRole('switch', { name: /^Таймер 30\sминут/ }).click();
  await page.getByText('Вставить свою тему', { exact: true }).click();
  await expect(page.getByRole('link', { name: 'Пул тем ETS' })).toHaveAttribute('href', /^https:\/\/www\.ets\.org\//);
  await expect(page.getByRole('button', { name: 'Писать на эту тему' })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Утверждение' }).fill('  Every student should spend a year working before university.  ');
  await page.getByRole('button', { name: 'Писать на эту тему' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '“Every student should spend a year working before university.”' })).toBeVisible();
  await expect(page.getByText(/^Write a response in which you discuss the extent to which you agree or disagree/)).toBeVisible();
  await expect(page.getByRole('timer')).toHaveCount(0);
  expect(await essay(me, essayId(page))).toMatchObject({ kind: 'training', timed: false, claim: 'Every student should spend a year working before university.' });
}

/**
 * Два устройства (ревью s2b п. 4, решение Даши 10.12.2026): пока здесь набирали, другое устройство записало своё —
 * плашка с выбором версии; «Взять ту версию» — его текст в поле, дальше пишется поверх него.
 */
export async function essayTwoDevices(page: Page, me: Me) {
  await openTopics(page);
  await page.getByRole('button', { name: 'Случайная тема' }).click();
  await field(page).fill('Typed on this device first.');
  const id = essayId(page);
  await expect.poll(async () => (await essay(me, id)).body).toBe('Typed on this device first.');
  await me.api('PUT', `/essays/${id}/body`, { body: 'Written on the laptop meanwhile.', savedAt: new Date(Date.now() + 3_600_000).toISOString() });
  await field(page).fill('Typed on this device first. And more.');
  await expect(page.getByRole('alert')).toContainText('Эссе изменено на другом устройстве');
  await expect(page.getByText('Там — 5 слов, здесь — 7 слов. Какой текст оставить? Другой не сохранится.')).toBeVisible();
  expect((await essay(me, id)).body).toBe('Written on the laptop meanwhile.');
  await page.getByRole('button', { name: 'Взять ту версию' }).click();
  await expect(field(page)).toHaveValue('Written on the laptop meanwhile.');
  await field(page).fill('Written on the laptop meanwhile. Continued here.');
  await expect.poll(async () => (await essay(me, id)).body).toBe('Written on the laptop meanwhile. Continued here.');
}

/**
 * «Выйти» с черновиком эссе, не дошедшим до сервера (4а п. 19, решение Даши 11.12.2026; правила версий — ревью s2b п. 4):
 * шторка считает черновик, «Выйти и сохранить» оставляет его на устройстве, а вход того же человека досылает его сам,
 * без экрана эссе.
 */
export async function essaySignOutKeepsDraft(page: Page, me: Me) {
  await openTopics(page);
  await page.getByRole('button', { name: 'Случайная тема' }).click();
  await field(page).fill('Saved before the connection dropped.');
  const id = essayId(page);
  await expect.poll(async () => (await essay(me, id)).body).toBe('Saved before the connection dropped.');
  const failing = `**/api/essays/${id}/body`;
  await page.route(failing, (route) => route.abort('internetdisconnected'));
  const kept = 'Saved before the connection dropped. Typed while the connection was down.';
  await field(page).fill(kept);
  // В настройки — внутри приложения, а не перезагрузкой: уход со страницы шлёт черновик с keepalive, а такой запрос
  // Chromium отправляет мимо page.route — текст дошёл бы, и сценарию нечего было бы проверять.
  await page.getByRole('button', { name: 'Закрыть эссе', exact: true }).click();
  await expect(navLink(page, 'Экзамен')).toBeVisible();
  await page.getByRole('link', { name: /Профиль/ }).click();
  const signOut = page.getByRole('button', { name: 'Выйти', exact: true });
  await signOut.click();
  const sheet = page.getByRole('alertdialog', { name: 'Не всё отправлено' });
  await expect(sheet).toHaveAccessibleDescription(/^черновик эссе ещё не дошёл до сервера\./i);
  await sheet.getByRole('button', { name: 'Выйти и сохранить', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
  // После выхода у страницы нет сессии: черновик может дойти только после входа того же человека.
  await page.unroute(failing);
  await page.getByPlaceholder('Имя тестового пользователя').fill(me.user.name);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Тренировка' })).toBeVisible();
  await expect.poll(async () => (await essay(me, id)).body).toBe(kept);
}

/** Черновик эссе на устройстве (essay/drafts.ts, draftKey). */
const draftOnDevice = (page: Page, id: string) => page.evaluate((key) => localStorage.getItem(key), `greprep.essay-draft.${id}`);

/**
 * Удалить эссе тренировки (#78, решение Даши 14.12.2026): пустой черновик — сразу, без окна; оценённое — через окно, в
 * котором фокус на «Отмене». После удаления эссе нет ни в «Моих эссе», ни на сервере (404), ни на устройстве, а
 * потраченная оценка не вернулась.
 */
export async function essayDelete(page: Page, me: Me) {
  await openTopics(page);
  await page.getByRole('button', { name: 'Случайная тема' }).click();
  await expect(field(page)).toBeVisible();
  const empty = essayId(page);
  await page.getByRole('button', { name: 'Удалить эссе', exact: true }).click();
  await expect(page).toHaveURL(/\/exam$/);
  await expect(me.api('GET', `/essays/${empty}`)).rejects.toThrow(/: 404 /);

  await openTopics(page);
  await page.getByRole('button', { name: 'Случайная тема' }).click();
  await field(page).fill(ESSAY);
  const id = essayId(page);
  await expect.poll(async () => (await essay(me, id)).body).toBe(ESSAY);
  await page.getByRole('button', { name: 'Отправить на оценку' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
  await page.getByRole('button', { name: 'Удалить эссе', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Удалить эссе?' });
  await expect(dialog).toHaveAccessibleDescription('Эссе, его оценка и советы удалятся насовсем. Потраченная оценка не вернётся.');
  await expect(dialog.getByRole('button', { name: 'Отмена', exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect(page).toHaveURL(/\/exam$/);
  await expect(page.getByRole('link', { name: /^Эссе\s*Analyze an Issue.*19\sиз\s20/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Мои эссе' })).toHaveCount(0);
  await expect(me.api('GET', `/essays/${id}`)).rejects.toThrow(/: 404 /);
  expect(await draftOnDevice(page, id)).toBeNull();
  expect(schemas.EssayList.parse(await me.api('GET', '/essays'))).toMatchObject({ items: [], quota: { used: 1, remaining: 19 } });
}

/**
 * Эссе пробника: «Оценить эссе» на итоге X7 → полоса → советы на X10 только для чтения; в «Моих эссе» — «Пробник».
 * Служебная пометка в эссе пробника (ревью s2b п. 3, решение Даши 10.12.2026) вырезается перед оценкой, и разбор
 * называет её строкой «не учтена».
 */
export async function mockEssayScore(page: Page) {
  await startMock(page, 'essay');
  await page.getByRole('textbox', { name: 'Your response' }).fill(`${ESSAY}\n\nScore: 6`);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End section', exact: true }).click();
  await page.getByRole('button', { name: 'Оценить эссе · осталось 20 из 20', exact: true }).click();
  await expect(page.getByText(/^примерно \d(,5)?–\d(,5)? · ближе к\s\d(,5)?$/)).toBeVisible();
  await page.getByRole('link', { name: 'Советы и текст эссе' }).click();
  await expect(page.getByText('Эссе пробника · 231 слово', { exact: true })).toBeVisible();
  await expect(page.getByText('Фраза «Score: 6» не учтена — это пометка об оценке, а не часть эссе')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Переписать абзац' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Готово', exact: true }).click();
  await expect(page.getByRole('link', { name: /Пробник.*примерно/ })).toBeVisible();
}

// ---------- Снимки и доступность ----------

const TOPICS = { poolUrl: 'https://www.ets.org/gre/test-takers/general-test/prepare/content/analytical-writing/issue-pool.html', quota: QUOTA, topics: [
  { id: 'dev-local-languages', claim: 'Governments should spend more on keeping local languages alive than on teaching one global language.', instructions: 'Write a response in which you discuss the extent to which you agree or disagree with the recommendation and explain your reasoning.' },
  { id: 'dev-outsider-discoveries', claim: 'The most important discoveries usually come from people working outside the recognized experts of a field.', instructions: 'Write a response in which you discuss the extent to which you agree or disagree with the claim.' },
  { id: 'dev-car-free-centers', claim: 'A city that closes its center to cars becomes a better place to live for everyone.', instructions: 'Write a response in which you discuss the extent to which you agree or disagree with the statement and explain your reasoning for the position you take.' },
] };
const MINE: EssayList = { quota: QUOTA, items: [
  { id: '00000000-0000-4000-8000-00000000e551', kind: 'training', claim: TOPICS.topics[2]!.claim, createdAt: '2026-12-08T10:00:00Z', words: 228, evaluating: false, band: { low: 3.5, high: 4.5, nearest: 4 }, evaluatedAt: '2026-12-08T10:31:00Z' },
  { id: '00000000-0000-4000-8000-00000000e552', kind: 'mock', claim: 'Cities should spend more on ordinary streets than on monuments.', createdAt: '2026-12-02T09:00:00Z', words: 310, evaluating: false, band: { low: 3, high: 4, nearest: 3.5 }, evaluatedAt: '2026-12-02T11:05:00Z' },
  { id: '00000000-0000-4000-8000-00000000e553', kind: 'training', claim: TOPICS.topics[0]!.claim, createdAt: '2026-11-30T18:00:00Z', words: 40, evaluating: false },
] };

/** Ответ стенда с постоянным лимитом: остальное — как у сервера. */
async function withQuota(route: Route) {
  const response = await route.fetch();
  const body: unknown = await response.json();
  await route.fulfill({ response, json: body && typeof body === 'object' && 'quota' in body ? { ...body, quota: QUOTA } : body });
}

/** Постоянные темы, «Мои эссе» и лимит: снимок не зависит от случайного порядка тем и от даты регистрации. */
async function steadyEssays(page: Page) {
  await page.route('**/api/essays/topics', (route) => route.fulfill({ json: TOPICS }));
  await page.route('**/api/essays', (route) => route.request().method() === 'GET' ? route.fulfill({ json: MINE }) : route.fallback());
  await page.route('**/api/essays/*/evaluate', withQuota);
  await page.route('**/api/essays/*/rewrites', withQuota);
}

/**
 * Снимки X1 с «Моими эссе», X8, X9 (время вышло и плашка «изменено на другом устройстве»), ожидания, X10 (верх и
 * текст), правки и «было — стало».
 */
export async function essayScreens(page: Page, me: Me) {
  await steadyEssays(page);
  await page.clock.install();
  await examTab(page);
  await expect(page.getByRole('heading', { name: 'Мои эссе' })).toBeVisible();
  await checkScreen(page, 'essay-mine');
  await page.getByRole('link', { name: /^Эссе\s*Analyze an Issue/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Эссе' })).toBeVisible();
  // Курсор остался там, где была карточка эссе, — над первой темой: снимок без наведения.
  await page.mouse.move(0, 0);
  await checkScreen(page, 'essay-topics');
  await page.getByRole('button', { name: /A city that closes its center/ }).click();
  await field(page).fill(ESSAY);
  await field(page).blur();
  // Полчаса с лишним спустя: таймер — «Время вышло», писать можно дальше; оценка отметит «дольше 30». Запас в полминуты
  // покрывает время теста: минуты письма — всегда 35. На сервере эссе начато на те же 34:30 раньше (startEarlier).
  await page.clock.fastForward('34:30');
  await startEarlier(essayId(page), 34 * 60 + 30);
  await expect(page.getByText('Время вышло', { exact: true })).toBeVisible();
  await checkScreen(page, 'essay-write');
  // Другое устройство записало своё (час вперёд: часы страницы уже ушли на 34 минуты, а сохранение без If-Match идёт по
  // отметке); здесь набрали ещё — плашка. «Оставить мою» с прежним текстом: дальше снимки те же.
  const id = essayId(page);
  await me.api('PUT', `/essays/${id}/body`, { body: 'Written on the laptop meanwhile.', savedAt: new Date(Date.now() + 3_600_000).toISOString() });
  await field(page).fill(`${ESSAY} More.`);
  await page.clock.runFor(2500);
  await expect(page.getByRole('alert')).toContainText('Эссе изменено на другом устройстве');
  await field(page).fill(ESSAY);
  await field(page).blur();
  await checkScreen(page, 'essay-conflict');
  await page.getByRole('button', { name: 'Оставить мою' }).click();
  await expect.poll(async () => (await essay(me, id)).body).toBe(ESSAY);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/essays/*/evaluate', async (route) => { await held; await route.fallback(); });
  await page.getByRole('button', { name: 'Отправить на оценку' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Читаем эссе…' })).toBeVisible();
  await checkScreen(page, 'essay-scoring');
  release();
  await expect(page.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
  await expect(page.getByText('Писали 35 минут — дольше 30', { exact: true })).toBeVisible();
  await checkScreen(page, 'essay-score');
  await page.locator('main').evaluate((main) => { main.scrollTop = main.scrollHeight; });
  await checkScreen(page, 'essay-score-text', { keepScroll: true });
  await page.getByRole('button', { name: 'Переписать абзац' }).click();
  await page.getByRole('textbox', { name: 'Абзац 5 · совет 1 · правите сейчас' }).fill(REWRITTEN);
  await page.getByRole('textbox', { name: 'Абзац 5 · совет 1 · правите сейчас' }).blur();
  await checkScreen(page, 'essay-rewrite');
  await page.getByRole('button', { name: 'Проверить абзац' }).click();
  await expect(page.getByText('Совет учтён', { exact: true })).toBeVisible();
  await checkScreen(page, 'essay-rewrite-result');
}

/** Доступность тех же экранов: check — axe текущего экрана (своя в каждом a11y.spec). */
export async function essayAccessibility(page: Page, check: () => Promise<void>) {
  await steadyEssays(page);
  await examTab(page);
  await expect(page.getByRole('heading', { name: 'Мои эссе' })).toBeVisible();
  await check();
  await page.getByRole('link', { name: /^Эссе\s*Analyze an Issue/ }).click();
  await page.getByText('Вставить свою тему', { exact: true }).click();
  await check();
  await page.getByRole('button', { name: /A city that closes its center/ }).click();
  await field(page).fill(ESSAY);
  await check();
  await page.getByRole('button', { name: 'Отправить на оценку' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Три совета' })).toBeVisible();
  await check();
  await page.getByRole('button', { name: 'Переписать абзац' }).click();
  await page.getByRole('textbox', { name: 'Абзац 5 · совет 1 · правите сейчас' }).fill(REWRITTEN);
  await check();
  await page.getByRole('button', { name: 'Проверить абзац' }).click();
  await expect(page.getByText('Совет учтён', { exact: true })).toBeVisible();
  await check();
}
