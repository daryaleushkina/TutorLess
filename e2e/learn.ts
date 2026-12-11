// «Учить слова» в сквозных тестах (решения Даши 07.12.2026). Сценарии — на настоящем сервере стенда: шесть выдуманных
// слов с карточками (server/cmd/e2estack/words.go), в занятии — пять новых. Ключ шага тест берёт из ответа сервера на
// старт (как человек — с экрана), шаг на экране — по data-step. Снимки экранов — на своём занятии с постоянными
// вариантами и порядком (page.route): сервер перемешивает варианты, буквы и плашки при каждом старте.
import { readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { schemas, type WordSession, type WordSessionSummary, type WordStep } from '../packages/api-client/src';
import { expect, navLink, type Me } from './fixtures';

const miniApp = (page: Page) => new URL(page.url()).pathname.startsWith('/tg/');
const sessionsPath = '/api/words/sessions';

/**
 * «Дальше» не принимает нажатий, пока раскрывается вердикт (защита от двойного касания, время — токен
 * --motion-duration-reveal). Робот жмёт быстрее человека: в сценариях раскрытие мгновенное, саму защиту проверяет
 * Learn.test.tsx. На вид экрана это не влияет — анимации в сквозных тестах и так выключены (reducedMotion).
 */
async function instantVerdicts(page: Page) {
  const apply = () => document.documentElement.style.setProperty('--motion-duration-reveal', '0ms');
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--motion-duration-reveal', '0ms')));
  await page.evaluate(apply);
}

/** «Назад»: в мини-аппе — кнопка Telegram, на сайте — своя (в занятии «Закрыть занятие»). */
async function closeSession(page: Page) {
  if (miniApp(page)) await page.locator('#tg-mock-back').click();
  else await page.getByRole('button', { name: 'Закрыть занятие' }).click();
  await expect(page.getByRole('searchbox', { name: 'Найти слово' })).toBeVisible();
}

/** Вкладка «Слова» → блок «на сегодня» → старт W9. */
export async function openStart(page: Page) {
  await navLink(page, 'Слова').click();
  await page.getByRole('link', { name: 'Начать', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Учить слова' })).toBeVisible();
}

/** «Начать» на W9 (перед первым занятием — через карту W21); возвращает занятие из ответа сервера. */
export async function startLearn(page: Page, first: boolean): Promise<WordSession> {
  const started = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === sessionsPath);
  await page.getByRole('button', { name: 'Начать', exact: true }).click();
  if (first) {
    await expect(page.getByRole('heading', { level: 1, name: 'Как проходит занятие' })).toBeVisible();
    await page.getByRole('button', { name: /^Начать · / }).click();
  }
  const session = schemas.WordSession.parse(await (await started).json());
  await expect(page.locator(`[data-step]`)).toBeVisible();
  return session;
}

async function currentStep(page: Page, session: WordSession): Promise<WordStep> {
  const position = Number(await page.locator('[data-step]').getAttribute('data-step'));
  return session.steps[position]!;
}

const right = (step: WordStep) => step.options ? step.options[step.answerIndex!]!
  : step.kind === 'assemble_phrase' ? step.tileOrder!.map((i) => step.tiles![i]).join(' ') : step.accepted![0]!;

/** Ответ на текущий шаг через интерфейс: верно, неверно или «Не знаю». */
export async function answerStep(page: Page, session: WordSession, mode: 'right' | 'wrong' | 'dontKnow') {
  const step = await currentStep(page, session);
  if (mode === 'dontKnow') { await page.getByRole('button', { name: 'Не знаю', exact: true }).click(); return step; }
  if (step.options) {
    const option = mode === 'right' ? right(step) : step.options.find((o) => o !== right(step))!;
    await page.getByRole('radio', { name: option, exact: true }).click();
  } else if (step.kind === 'assemble_letters') {
    const word = right(step);
    const letters = mode === 'right' ? Array.from(word) : Array.from(word).reverse();
    const bank = page.getByRole('group', { name: 'Буквы', exact: true });
    for (const letter of letters) await bank.getByRole('button', { name: letter, exact: true }).first().click();
  } else if (step.kind === 'assemble_phrase') {
    const bank = page.getByRole('group', { name: 'Слова', exact: true });
    const tiles = mode === 'right' ? step.tileOrder!.map((i) => step.tiles![i]!) : [step.tiles!.find((_, i) => !step.tileOrder!.includes(i))!];
    for (const tile of tiles) await bank.getByRole('button', { name: tile, exact: true }).first().click();
  } else {
    await page.getByRole('textbox').fill(mode === 'right' ? right(step) : 'qqqq');
  }
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  return step;
}

const summaryHeading = (page: Page) => page.getByRole('heading', { level: 1, name: /в\sкопилке|Занятие пройдено/ });
/**
 * Шаг на экране, «Слово N из M» и вердикт: после «Дальше» старый шаг виден, пока идёт запись, — ждём, что он сменился
 * (повтор того же шага отличается тем, что вердикта ещё нет).
 */
const marker = (page: Page) => page.evaluate(() => {
  const step = document.querySelector<HTMLElement>('[data-step]');
  return step ? `${step.dataset.step}:${step.querySelector('[aria-label^="Слово"]')?.textContent}:${Boolean(step.querySelector('[role="status"][data-result]'))}` : 'summary';
});
async function moveOn(page: Page, act: () => Promise<void>) {
  const before = await marker(page);
  await act();
  await expect.poll(() => marker(page)).not.toBe(before);
}
const next = (page: Page) => moveOn(page, () => page.getByRole('button', { name: /^(Дальше|К итогу)$/ }).click());
const skipSpeak = (page: Page) => moveOn(page, () => page.getByRole('button', { name: 'Пропустить', exact: true }).click());

/**
 * Распознавание речи браузера — подмена: настоящее в Chromium ходит на серверы Google, а в WebKit без микрофона
 * отказывает. Каждый start «слышит» window.__heard (пусто — тишина). Ставится до старта занятия: по нему сайт решает,
 * просить ли говорить (speech.ts).
 */
async function fakeRecognition(page: Page) {
  await page.evaluate(() => {
    type Handlers = { onstart: (() => void) | null; onresult: ((e: unknown) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null };
    class Recognition implements Handlers {
      lang = ''; interimResults = false; maxAlternatives = 1; continuous = false;
      onstart: Handlers['onstart'] = null; onresult: Handlers['onresult'] = null; onerror: Handlers['onerror'] = null; onend: Handlers['onend'] = null;
      start() {
        const heard = (window as unknown as { __heard?: string }).__heard ?? '';
        setTimeout(() => {
          this.onstart?.();
          if (heard) this.onresult?.({ results: { length: 1, 0: Object.assign([{ transcript: heard }], { length: 1 }) } });
          else this.onerror?.({ error: 'no-speech' });
          this.onend?.();
        }, 50);
      }
      abort() { this.onend?.(); }
    }
    Object.assign(window, { webkitSpeechRecognition: Recognition, SpeechRecognition: Recognition });
  });
}
const hear = (page: Page, text: string) => page.evaluate((heard) => { (window as unknown as { __heard?: string }).__heard = heard; }, text);

/**
 * Полное занятие: знакомство, «Уже знаю» у трёх слов (их шаги исчезают, «N из M» меньше), одна ошибка с повтором в конце,
 * итог «в копилке» / «вернутся» / «уже знали», затем «Ещё занятие» — сразу новое, с оставшимся шестым словом.
 */
export async function learnFlow(page: Page, me: Me) {
  await instantVerdicts(page);
  await openStart(page);
  await expect(page.getByText('5\u00a0новых', { exact: true })).toBeVisible();
  const session = await startLearn(page, true);
  expect(session.words.map((w) => w.lemma)).toEqual(['zorble', 'zorbling', 'flimble', 'glimlet', 'thrumple']);
  const known = new Set(session.words.slice(1, 4).map((w) => w.id));
  const missed = session.words[0]!.id;
  await expect(page.getByText(`Слово 1 из\u00a0${session.words.length}`, { exact: true })).toBeVisible();
  let mistake = false, knownSeen = 0;
  for (let guard = 0; guard < 60 && !await summaryHeading(page).isVisible(); guard++) {
    const step = await currentStep(page, session);
    // «Сказать вслух» (сайт, где браузер распознаёт речь) здесь не проверяется — его сценарий learnVoiceFlow.
    if (step.kind === 'speak') { await skipSpeak(page); continue; }
    if (step.kind === 'intro') {
      if (known.has(step.wordId)) {
        knownSeen++;
        await moveOn(page, () => page.getByRole('button', { name: 'Уже знаю', exact: true }).click());
        // Шаги слова исчезают сразу, слов в счёте меньше; пять секунд видна плашка «Слово убрано · Вернуть».
        await expect(page.getByText(new RegExp(`^Слово \\d+ из\u00a0${session.words.length - knownSeen}$`))).toBeVisible();
        await expect(page.getByRole('button', { name: 'Вернуть', exact: true })).toBeVisible();
      } else await next(page);
      continue;
    }
    const wrong = step.wordId === missed && !mistake;
    await answerStep(page, session, wrong ? 'wrong' : 'right');
    if (wrong) {
      mistake = true;
      await expect(page.getByRole('status').filter({ hasText: 'Неверно' })).toBeVisible();
      await expect(page.getByText('Шаг вернётся в\u00a0конце занятия.')).toBeVisible();
    } else await expect(page.getByRole('status').filter({ hasText: 'Верно' })).toBeVisible();
    await next(page);
  }
  await expect(page.getByRole('heading', { level: 1, name: /^\+1\s*слово\sв\sкопилке$/ })).toBeVisible();
  const again = page.getByRole('heading', { name: 'Вернутся в\u00a0следующих занятиях' }).locator('..');
  await expect(again.getByText('zorble', { exact: true })).toBeVisible();
  const knew = page.getByRole('heading', { name: 'Уже знали' }).locator('..');
  for (const lemma of ['zorbling', 'flimble', 'glimlet']) await expect(knew.getByText(lemma, { exact: true })).toBeVisible();
  // Конец ушёл (после того как закрылось окно отмены последнего «Уже знаю»): сервер оценил два слова, три убрал из
  // изучения; новым осталось одно — шестое.
  await expect.poll(async () => schemas.WordsToday.parse(await me.api('GET', '/words/today?exam=gre')).newAvailable, { timeout: 15_000 }).toBe(1);
  const started = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === sessionsPath);
  await page.getByRole('button', { name: 'Ещё занятие', exact: true }).click();
  const more = schemas.WordSession.parse(await (await started).json());
  expect(more.words.map((w) => w.lemma)).toEqual(['plindle']);
  await expect(page.getByRole('heading', { level: 1, name: 'plindle' })).toBeVisible();
  await closeSession(page);
  // Незаконченное занятие продолжается из блока на вкладке.
  await page.getByRole('link', { name: 'Продолжить', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'plindle' })).toBeVisible();
}

/**
 * «Учить» на карточке: слово, отмеченное «Уже знаю», карточка показывает с «Вы отметили, что знаете это слово»; «Учить»
 * возвращает его, и следующее занятие начинается с него. Уход из занятия закрывает окно отмены — отметка уходит сразу.
 */
export async function learnFromCard(page: Page, me: Me) {
  await instantVerdicts(page);
  await openStart(page);
  const session = await startLearn(page, true);
  const first = session.words[0]!;
  await page.getByRole('button', { name: 'Уже знаю', exact: true }).click();
  await expect(page.getByText('Слово убрано', { exact: true })).toBeVisible();
  await closeSession(page);
  await expect.poll(async () => schemas.Word.parse(await me.api('GET', `/words/${first.id}?exam=gre`)).known).toBe(true);
  await page.getByRole('searchbox', { name: 'Найти слово' }).fill(first.lemma);
  await page.getByRole('link', { name: new RegExp(`^${first.lemma}\\b`) }).first().click();
  await expect(page.getByText('Вы отметили, что знаете это слово.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Учить', exact: true }).click();
  await expect(page.getByText('Добавили\u00a0— слово придёт в\u00a0следующем занятии.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Учить', exact: true })).toHaveCount(0);
  const word = schemas.Word.parse(await me.api('GET', `/words/${first.id}?exam=gre`));
  expect([word.known, word.inStudy]).toEqual([false, true]);
  const next = schemas.WordSession.parse(await me.api('POST', '/words/sessions', { exam: 'gre' }));
  expect(next.words[0]!.lemma).toBe(first.lemma);
}

/** Без сети: начатое занятие идёт дальше, вердикт — на устройстве, ответы уходят, когда сеть вернётся. */
export async function learnOffline(page: Page, me: Me) {
  await instantVerdicts(page);
  await openStart(page);
  const session = await startLearn(page, true);
  await page.context().setOffline(true);
  await expect(page.getByText('Нет сети\u00a0— ответы сохранятся и\u00a0уйдут сами.')).toBeVisible();
  let answered = 0;
  for (let guard = 0; guard < 10 && answered < 2; guard++) {
    const step = await currentStep(page, session);
    if (step.kind === 'intro') { await next(page); continue; }
    if (step.kind === 'speak') { await skipSpeak(page); continue; }
    await answerStep(page, session, 'right');
    await expect(page.getByRole('status').filter({ hasText: 'Верно' })).toBeVisible();
    await next(page);
    answered++;
  }
  await page.context().setOffline(false);
  await expect.poll(async () => schemas.WordSession.parse(await me.api('GET', `/words/sessions/${session.id}`)).answers.length).toBe(2);
}

// Постоянное занятие для снимков: те же выдуманные слова, варианты, буквы и плашки — в одном порядке на каждом прогоне.
const ZORBLE = '0b5e0000-0000-4000-8000-00000000e001', FLIMBLE = '0b5e0000-0000-4000-8000-00000000e002', THRUMPLE = '0b5e0000-0000-4000-8000-00000000e003';
const ZORBLESCENCE = '0b5e0000-0000-4000-8000-00000000e004';
const SHOT_ID = '0b5e0000-0000-4000-8000-00000000e100';
const zorble = { id: ZORBLE, lemma: 'zorble', partOfSpeech: 'noun', ipa: '/ˈzɔːrbəl/', isNew: true, synonyms: ['flimble', 'glimlet'], antonyms: ['thrumple'],
  senses: [{ definition: 'An imaginary object used in a software test.', translation: 'Выдуманный предмет для теста.', example: 'The zorble glows in the test scene.', exampleTranslation: 'Зорбл светится в тестовой сцене.' },
    { definition: 'A name for a make-believe fixture.', translation: 'Название выдуманного объекта.' }] };
const flimble = { id: FLIMBLE, lemma: 'flimble', isNew: true, synonyms: [], antonyms: [],
  senses: [{ definition: 'To wobble gently in a test scene.', translation: 'тихо покачиваться', example: 'The lamps flimble when the scene starts.', exampleTranslation: 'Лампы тихо покачиваются, когда начинается сцена.' }] };
const thrumple = { id: THRUMPLE, lemma: 'thrumple', isNew: false, synonyms: [], antonyms: [],
  senses: [{ definition: 'To hum without stopping.', translation: 'гудеть без остановки', example: 'The old fan will thrumple all night.', exampleTranslation: 'Старый вентилятор будет гудеть всю ночь.' }] };
// Длинное слово (12 букв): ячейки сборки W11 должны уместиться в одну строку на телефоне 393 точки.
const zorblescence = { id: ZORBLESCENCE, lemma: 'zorblescence', isNew: true, synonyms: [], antonyms: [],
  senses: [{ definition: 'The soft glow of a zorble.', translation: 'мягкое свечение зорбла' }] };
const screenSession = (steps: Omit<WordStep, 'position'>[], words: unknown[] = [zorble, flimble, thrumple]): WordSession => schemas.WordSession.parse({
  id: SHOT_ID, exam: 'gre', startedAt: '2026-12-07T09:00:00Z', words, steps: steps.map((s, position) => ({ ...s, position })), answers: [], known: [] });
const stepsShot = screenSession([
  { wordId: ZORBLE, kind: 'intro' },
  { wordId: ZORBLE, kind: 'choose_translation', sense: 0, prompt: 'zorble', options: ['тихо покачиваться', 'Выдуманный предмет для теста.', 'гудеть без остановки', 'крошечный огонёк'], answerIndex: 1 },
  { wordId: FLIMBLE, kind: 'fill_sentence', sense: 0, gapSentence: 'The lamps ___ when the scene starts.', options: ['zorble', 'thrumple', 'flimble', 'plindle'], answerIndex: 2 },
  { wordId: ZORBLE, kind: 'assemble_letters', sense: 0, prompt: 'Выдуманный предмет для теста.', letters: ['r', 'z', 'e', 'o', 'b', 'l'], accepted: ['zorble'] },
  { wordId: ZORBLESCENCE, kind: 'assemble_letters', sense: 0, prompt: 'мягкое свечение зорбла', letters: ['c', 'z', 'e', 'n', 'o', 's', 'r', 'e', 'b', 'c', 'l', 'e'], accepted: ['zorblescence'] },
  { wordId: ZORBLE, kind: 'write_meaning', sense: 0, prompt: 'Выдуманный предмет для теста.', accepted: ['zorble'] },
  { wordId: ZORBLE, kind: 'translate_to_ru', prompt: 'zorble', accepted: ['Выдуманный предмет для теста.', 'Название выдуманного объекта.'] },
  { wordId: FLIMBLE, kind: 'assemble_phrase', sense: 0, prompt: 'The lamps flimble when the scene starts.',
    tiles: ['сцена', 'Лампы', 'гудеть', 'когда', 'тихо', 'начинается', 'стопку', 'покачиваются'], tileOrder: [1, 4, 7, 3, 5, 0] },
], [zorble, flimble, thrumple, zorblescence]);
const summaryShot = screenSession([
  { wordId: ZORBLE, kind: 'intro' }, { wordId: FLIMBLE, kind: 'intro' },
  { wordId: ZORBLE, kind: 'write_meaning', sense: 0, prompt: 'Выдуманный предмет для теста.', accepted: ['zorble'] },
  { wordId: THRUMPLE, kind: 'choose_translation', sense: 0, prompt: 'thrumple', options: ['тихо покачиваться', 'Выдуманный предмет для теста.', 'гудеть без остановки', 'крошечный огонёк'], answerIndex: 2 },
]);
const shotSummary: WordSessionSummary = { newCount: 1, reviewedCount: 1, durationSeconds: 420, words: [
  { wordId: ZORBLE, lemma: 'zorble', translation: 'Выдуманный предмет для теста.', result: 'learned' },
  { wordId: FLIMBLE, lemma: 'flimble', translation: 'тихо покачиваться', result: 'known' },
  { wordId: THRUMPLE, lemma: 'thrumple', translation: 'гудеть без остановки', result: 'again' }] };

async function routeSession(page: Page, session: WordSession, today = { due: 12, newAvailable: 30, queued: 0 }) {
  await page.route('**/api/words/today?**', (route) => route.fulfill({ json: today }));
  // По пути, а не по строке адреса: старт уходит с часовым поясом (?tz=…, местный день — ревью s2b), и шаблон без
  // запроса пропускал его к настоящему серверу — занятие было не то.
  await page.route((url) => url.pathname === sessionsPath, (route) => route.request().method() === 'POST' ? route.fulfill({ status: 201, json: session }) : route.continue());
  await page.route(`**${sessionsPath}/${session.id}**`, (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/answers')) return route.fulfill({ status: 204 });
    if (path.endsWith('/finish')) return route.fulfill({ json: shotSummary });
    return route.fulfill({ json: session });
  });
}

/** Экраны «Учить слова» по порядку — для снимков (checkScreen) и для axe: inspect зовётся на каждом. */
export async function learnScreens(page: Page, inspect: (name: string) => Promise<void>) {
  await instantVerdicts(page);
  await routeSession(page, stepsShot);
  await navLink(page, 'Слова').click();
  await expect(page.getByRole('heading', { name: '12 слов на\u00a0сегодня' })).toBeVisible();
  await inspect('learn-today');
  await page.getByRole('link', { name: 'Начать', exact: true }).click();
  await expect(page.getByText('5 из\u00a012 на\u00a0сегодня и\u00a05\u00a0новых')).toBeVisible();
  await inspect('learn-start');
  await page.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Как проходит занятие' })).toBeVisible();
  await inspect('learn-how');
  await page.getByRole('button', { name: 'Начать · 10\u00a0слов' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'zorble' })).toBeVisible();
  await inspect('learn-intro');
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await page.getByRole('radio', { name: 'Выдуманный предмет для теста.', exact: true }).click();
  await inspect('learn-choice');
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'zorble' })).toBeVisible();
  await inspect('learn-card');
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Какое слово подходит?' })).toBeVisible();
  await inspect('learn-sentence');
  await page.getByRole('radio', { name: 'flimble', exact: true }).click();
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  const bank = page.getByRole('group', { name: 'Буквы', exact: true });
  for (const letter of ['z', 'o', 'r']) await bank.getByRole('button', { name: letter, exact: true }).click();
  await inspect('learn-letters');
  await page.getByRole('button', { name: 'Не знаю', exact: true }).click();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Осталось букв: 12' })).toBeVisible();
  for (const letter of ['z', 'o', 'r', 'b']) await bank.getByRole('button', { name: letter, exact: true }).first().click();
  // Двенадцать ячеек — в одну строку.
  const cells = await page.locator('[role="img"][aria-label^="Собрано"] > span').evaluateAll((spans) => new Set(spans.map((span) => span.getBoundingClientRect().top)).size);
  expect(cells).toBe(1);
  await inspect('learn-letters-long');
  await page.getByRole('button', { name: 'Не знаю', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Собрано: zorblescence, осталось букв: 0' })).toBeVisible();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await page.getByRole('textbox').fill('zorbl');
  await inspect('learn-write');
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByText('Почти.')).toBeVisible();
  await inspect('learn-almost');
  await page.getByRole('textbox', { name: 'Перепишите слово' }).fill('zorble');
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Переведите на\u00a0русский' })).toBeVisible();
  await page.getByRole('textbox').fill('выдуманный предмет для теста');
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Верно. Принимаем:' })).toBeVisible();
  await inspect('learn-translate');
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  const tiles = page.getByRole('group', { name: 'Слова', exact: true });
  for (const tile of ['Лампы', 'тихо', 'покачиваются']) await tiles.getByRole('button', { name: tile, exact: true }).click();
  await inspect('learn-phrase');
}

/** Итог W17 на постоянном занятии: «в копилке», «вернутся», «уже знали» и время сервера. */
export async function learnSummaryScreen(page: Page, inspect: (name: string) => Promise<void>) {
  await instantVerdicts(page);
  await routeSession(page, summaryShot);
  await page.evaluate(() => localStorage.setItem('greprep.learn.howSeen', '1'));
  await openStart(page);
  await page.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'zorble' })).toBeVisible();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'flimble' })).toBeVisible();
  await page.getByRole('button', { name: 'Уже знаю', exact: true }).click();
  // W10 после «Уже знаю»: плашка «Слово убрано · Вернуть» поверх следующего шага.
  await expect(page.getByRole('button', { name: 'Вернуть', exact: true })).toBeVisible();
  await expect(page.getByText('Слово 1 из\u00a02', { exact: true })).toBeVisible();
  await inspect('learn-known');
  await page.getByRole('textbox').fill('zorble');
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await page.getByRole('radio', { name: 'тихо покачиваться', exact: true }).click();
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect(page.getByText('Слово 2 из\u00a02', { exact: true })).toBeVisible();
  await page.getByRole('radio', { name: 'гудеть без остановки', exact: true }).click();
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await page.getByRole('button', { name: 'К итогу', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^\+1\s*слово\sв\sкопилке$/ })).toBeVisible();
  // Итог сервера приходит, когда закрылось окно отмены «Уже знаю»; тогда же уходит и плашка.
  await expect(page.getByText('За\u00a07\u00a0минут, с\u00a0первого верного ответа')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Вернуть', exact: true })).toBeHidden({ timeout: 15_000 });
  await inspect('learn-summary');
}

/**
 * Звук и голос (часть 2, решения Даши 09.12.2026) на настоящем сервере стенда: переключатели W9, звук скачан до первого
 * шага, у озвученных zorbling и glimlet письменный шаг — диктант (второе и четвёртое новые слова), «сказать вслух» —
 * последний шаг каждого слова на сайте (распознавание подменено), в мини-аппе его нет. Ответы на диктант проверяет сервер.
 */
export async function learnVoiceFlow(page: Page, me: Me) {
  await instantVerdicts(page);
  const site = !miniApp(page);
  if (site) await fakeRecognition(page);
  await page.evaluate(() => localStorage.setItem('greprep.learn.howSeen', '1'));
  await openStart(page);
  await expect(page.getByRole('switch', { name: 'Звук' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('switch', { name: 'Микрофон' })).toHaveCount(site ? 1 : 0);
  const audio: string[] = [];
  page.on('response', (r) => { if (new URL(r.url()).pathname.startsWith('/api/words/audio/') && r.ok()) audio.push(new URL(r.url()).pathname); });
  const session = await startLearn(page, false);
  expect(session.steps.some((s) => s.kind === 'speak')).toBe(site);
  const dictations = session.steps.filter((s) => s.kind === 'dictation');
  expect(dictations.map((s) => session.words.find((w) => w.id === s.wordId)!.lemma).sort()).toEqual(['glimlet', 'zorbling']);
  // Звук занятия скачан заранее: слово, определение и пример glimlet и слово zorbling.
  await expect.poll(() => new Set(audio).size).toBe(4);
  for (let guard = 0; guard < 60 && !await summaryHeading(page).isVisible(); guard++) {
    const step = await currentStep(page, session);
    const lemma = session.words.find((w) => w.id === step.wordId)!.lemma;
    if (step.kind === 'intro') {
      // Озвученное слово — с кнопками «послушать» и «0,5×»; без озвучки — без них.
      await expect(page.getByRole('button', { name: `Послушать ${lemma}` })).toHaveCount(lemma === 'zorbling' || lemma === 'glimlet' ? 1 : 0);
      await next(page);
    } else if (step.kind === 'speak') {
      await hear(page, lemma === 'flimble' ? `${lemma}s` : lemma);
      await page.getByRole('button', { name: 'Сказать слово' }).click();
      if (lemma === 'flimble') {
        // Услышано другое — «это не ошибка»; «Пропустить» идёт дальше без оценки.
        await expect(page.getByText(`«${lemma}s»`)).toBeVisible();
        await skipSpeak(page);
      } else {
        await expect(page.getByText('Узнали:')).toBeVisible();
        await next(page);
      }
    } else {
      if (step.kind === 'dictation') {
        await expect(page.getByText('Напишите, что услышали')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Послушать слово', exact: true })).toBeVisible();
      }
      await answerStep(page, session, 'right');
      await expect(page.getByRole('status').filter({ hasText: 'Верно' })).toBeVisible();
      await next(page);
    }
  }
  await expect(page.getByRole('heading', { level: 1, name: /в\sкопилке/ })).toBeVisible();
  const saved = schemas.WordSession.parse(await me.api('GET', `/words/sessions/${session.id}`));
  for (const step of dictations) expect(saved.answers.find((a) => a.position === step.position)?.verdict).toBe('correct');
  expect(saved.answers.some((a) => session.steps[a.position]!.kind === 'speak')).toBe(false);
}

// Снимки звука и голоса — на своём занятии: шаги добавлены не в общее, чтобы не сдвинуть полосу прогресса на прежних
// эталонах. flimble озвучен; файл — та же тишина, что у стенда.
const VOICE_ID = '0b5e0000-0000-4000-8000-00000000e200';
const SILENCE = readFileSync(new URL('../server/cmd/e2estack/silence.mp3', import.meta.url));
const voicedFlimble = { ...flimble, ipa: '/ˈflɪmbəl/', audioKey: 'f'.repeat(64), senses: [{ ...flimble.senses[0], definitionAudioKey: 'e'.repeat(64), exampleAudioKey: 'd'.repeat(64) }] };
const voiceShot = (site: boolean) => schemas.WordSession.parse({ id: VOICE_ID, exam: 'gre', startedAt: '2026-12-07T09:00:00Z', words: [voicedFlimble], answers: [], known: [],
  steps: [{ wordId: FLIMBLE, kind: 'intro' }, { wordId: FLIMBLE, kind: 'dictation', sense: 0, accepted: ['flimble'] },
    ...site ? [{ wordId: FLIMBLE, kind: 'speak', prompt: 'flimble', accepted: ['flimble'] }] : []].map((s, position) => ({ ...s, position })) });

/**
 * Экраны звука и голоса — для снимков и axe: знакомство со звуком (W10), диктант (W14), на сайте — «сказать вслух»
 * до записи, «услышано другое» (W16) и «узнали» (W15). Плеер подменён: файл «доигрывает» сразу, и кольцо «играет»
 * на снимок не попадает.
 */
export async function learnVoiceScreens(page: Page, inspect: (name: string) => Promise<void>) {
  await instantVerdicts(page);
  const site = !miniApp(page);
  if (site) await fakeRecognition(page);
  await page.evaluate(() => {
    HTMLMediaElement.prototype.play = function () { setTimeout(() => this.dispatchEvent(new Event('ended')), 0); return Promise.resolve(); };
    localStorage.setItem('greprep.learn.howSeen', '1');
  });
  await routeSession(page, voiceShot(site));
  await page.route('**/api/words/audio/**', (route) => route.fulfill({ status: 200, contentType: 'audio/mpeg', body: SILENCE }));
  await openStart(page);
  if (site) {
    // Старт W9, где браузер распознаёт речь: оба переключателя; один выключен — видно оба состояния.
    await page.getByRole('switch', { name: 'Микрофон' }).click();
    await expect(page.getByRole('switch', { name: 'Микрофон' })).toHaveAttribute('aria-checked', 'false');
    // Курсор после нажатия остался бы над строкой — подсветка наведения попала бы в снимок.
    await page.mouse.move(0, 0);
    await inspect('learn-start-voice');
    await page.getByRole('switch', { name: 'Микрофон' }).click();
  }
  await page.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'flimble' })).toBeVisible();
  await expect(page.getByRole('button', { name: '0,5× — послушать медленно' })).toBeVisible();
  await expect(page.locator('[data-playing]')).toHaveCount(0);
  await inspect('learn-intro-sound');
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect(page.getByText('Напишите, что услышали')).toBeVisible();
  await expect(page.locator('[data-playing]')).toHaveCount(0);
  await inspect('learn-dictation');
  if (!site) return;
  await page.getByRole('textbox').fill('flimble');
  await page.getByRole('button', { name: 'Проверить', exact: true }).click();
  await page.getByRole('button', { name: 'Дальше', exact: true }).click();
  await expect(page.getByText('Скажите вслух')).toBeVisible();
  await inspect('learn-speak');
  await hear(page, 'flimbles');
  await page.getByRole('button', { name: 'Сказать слово' }).click();
  await expect(page.getByText('«flimbles»')).toBeVisible();
  await inspect('learn-speak-heard');
  await hear(page, 'flimble');
  await page.getByRole('button', { name: 'Сказать ещё раз' }).click();
  await expect(page.getByText('Узнали:')).toBeVisible();
  await inspect('learn-speak-recognized');
}
