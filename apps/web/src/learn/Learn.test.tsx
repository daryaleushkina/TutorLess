import { schemas, type WordAnswerBatch, type WordSession, type WordSessionSummary } from '@greprep/api-client';
import { onlineManager } from '@tanstack/react-query';
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiError, claimTrainingStorage, clickRecovering, fakeServer, json, renderApp, user, type Handler } from '../test/app';
import { attemptResult, EPHEMERAL, LACONIC, OBDURATE, WORD_SESSION_ID, wordCard, wordSession, wordsToday } from '../test/learn';
import { trainingRepository } from '../training/repository';
import { TrainingStorageBlockedError } from '../training/store';
import { storedWordSession } from './model';
import { KNOWN_UNDO_MS, wordRepository } from './repository';

const SECOND = '00000000-0000-4000-8000-00000000b002';
const summary: WordSessionSummary = { newCount: 1, reviewedCount: 1, durationSeconds: 420, words: [
  { wordId: LACONIC, lemma: 'laconic', translation: 'лаконичный, немногословный', result: 'learned' },
  { wordId: EPHEMERAL, lemma: 'ephemeral', translation: 'мимолётный', result: 'again' },
  { wordId: OBDURATE, lemma: 'obdurate', translation: 'упрямый', result: 'known' }] };
const noContent = () => new Response(null, { status: 204 });
// «Дальше» не принимает нажатий, пока раскрывается вердикт (защита от двойного касания): в тестах хода занятия раскрытие
// мгновенное, а саму защиту проверяет свой тест со временем из токенов.
beforeEach(() => document.documentElement.style.setProperty('--motion-duration-reveal', '0ms'));
afterEach(() => document.documentElement.style.removeProperty('--motion-duration-reveal'));

function learnServer(over: Record<string, Handler> = {}, session: WordSession = wordSession()) {
  let started = 0;
  return fakeServer({
    'GET /api/me': () => json(user()),
    'GET /api/words/today': () => json(wordsToday()),
    'GET /api/words': () => json({ words: [] }),
    'POST /api/words/sessions': () => json(started++ === 0 ? session : { ...session, id: SECOND }, 201),
    [`GET /api/words/sessions/${session.id}`]: () => json(session),
    [`POST /api/words/sessions/${session.id}/answers`]: noContent,
    [`POST /api/words/sessions/${session.id}/finish`]: () => json(summary),
    [`GET /api/words/sessions/${SECOND}`]: () => json({ ...session, id: SECOND }),
    ...over,
  });
}
const bodies = async (requests: Request[], path: string) => Promise.all(requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === path).map(async (r) => schemas.WordAnswerBatch.parse(await r.clone().json()) as WordAnswerBatch));
const startSession = async (session = wordSession(), over: Record<string, Handler> = {}) => {
  const server = learnServer(over, session);
  await claimTrainingStorage();
  localStorage.setItem('greprep.learn.howSeen', '1');
  const app = await renderApp({ path: '/learn' });
  await app.screen.getByRole('button', { name: 'Начать', exact: true }).click();
  await expect.poll(() => app.router.state.location.pathname).toBe(`/learn/session/${session.id}`);
  return { ...app, ...server };
};

describe('W1 — «N слов на сегодня» на вкладке «Слова»', () => {
  it('слова со сроком: число и «Начать» на старт занятия; во время поиска блока нет', async () => {
    learnServer();
    const { screen, router } = await renderApp({ path: '/words' });
    await expect.element(screen.getByRole('heading', { name: '12 слов на\u00a0сегодня' })).toBeVisible();
    await screen.getByRole('searchbox').fill('lac');
    await expect.element(screen.getByRole('heading', { name: /на\u00a0сегодня/ })).not.toBeInTheDocument();
    await screen.getByRole('searchbox').fill('');
    await screen.getByRole('link', { name: 'Начать', exact: true }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/learn');
  });
  it('повторять нечего, а новые есть — зовёт учить новые; нет ни того, ни другого — режима не видно', async () => {
    let today = wordsToday({ due: 0, newAvailable: 3 });
    learnServer({ 'GET /api/words/today': () => json(today) });
    const { screen, queryClient } = await renderApp({ path: '/words' });
    await expect.element(screen.getByRole('heading', { name: 'Новые слова' })).toBeVisible();
    await expect.element(screen.getByText('Повторять сегодня нечего\u00a0— самое время выучить новые.')).toBeVisible();
    today = wordsToday({ due: 0, newAvailable: 0 });
    await queryClient.invalidateQueries({ queryKey: ['words-today'] });
    await expect.element(screen.getByRole('link', { name: 'Начать', exact: true })).not.toBeInTheDocument();
  });
  it('незаконченное занятие на устройстве — «Продолжить» с шагом', async () => {
    learnServer();
    await claimTrainingStorage();
    const owner = trainingRepository.reportOwner() ?? await trainingRepository.store.signIn(user().id);
    await wordRepository.store.put(owner, { ...storedWordSession(wordSession(), Date.now()), seen: [0] });
    const { screen, router } = await renderApp({ path: '/words' });
    await expect.element(screen.getByRole('heading', { name: 'Занятие не\u00a0закончено' })).toBeVisible();
    await expect.element(screen.getByText('Слово 2 из\u00a03')).toBeVisible();
    await screen.getByRole('link', { name: 'Продолжить' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/learn/session/${WORD_SESSION_ID}`);
    await expect.element(screen.getByText('Выберите определение')).toBeVisible();
  });
});

describe('W9 и W21 — старт и карта занятия', () => {
  it('состав занятия; первый раз «Начать» ведёт на карту, оттуда — в занятие; незаконченное — «Продолжить»', async () => {
    const { requests } = learnServer();
    await claimTrainingStorage();
    const { screen, router } = await renderApp({ path: '/learn' });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Учить слова' })).toBeVisible();
    // Число «на сегодня» из W1 (12) связано с составом: в занятие идут 5 из них и 5 новых.
    await expect.element(screen.getByText('5 из\u00a012 на\u00a0сегодня и\u00a05\u00a0новых')).toBeVisible();
    // Переключатели W9 (часть 2): по умолчанию звук и микрофон включены; в Chromium сайта распознавание речи есть.
    await expect.element(screen.getByRole('switch', { name: 'Звук' })).toHaveAttribute('aria-checked', 'true');
    await expect.element(screen.getByRole('switch', { name: 'Микрофон' })).toHaveAttribute('aria-checked', 'true');
    await screen.getByRole('button', { name: 'Начать', exact: true }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Как проходит занятие' })).toBeVisible();
    await expect.element(screen.getByText('Сказать', { exact: true })).toBeVisible();
    await screen.getByRole('button', { name: 'Начать · 10\u00a0слов' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/learn/session/${WORD_SESSION_ID}`);
    expect(requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/words/sessions')).toHaveLength(1);
    // Карта показана один раз; занятие не закончено — старт предлагает продолжить его, а не начать второе.
    expect(localStorage.getItem('greprep.learn.howSeen')).toBe('1');
    await router.navigate({ to: '/learn' });
    await screen.getByRole('button', { name: 'Продолжить' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/learn/session/${WORD_SESSION_ID}`);
    expect(requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/words/sessions')).toHaveLength(1);
  });
  it('карта открывается ссылкой со старта; «Назад» на сайте возвращает на старт, со старта — к словам', async () => {
    learnServer({ 'GET /api/words/today': () => json(wordsToday({ due: 2, newAvailable: 0 })) });
    const { screen, router } = await renderApp({ path: '/learn' });
    await expect.element(screen.getByText('2\u00a0знакомых')).toBeVisible();
    await screen.getByRole('link', { name: 'Как проходит занятие' }).click();
    await expect.element(screen.getByRole('button', { name: 'Начать · 2\u00a0слова' })).toBeVisible();
    await screen.getByRole('link', { name: 'Назад', exact: true }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/learn');
    await screen.getByRole('link', { name: 'Назад к\u00a0словам' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/words');
  });
  it('нет слов — кнопка выключена и сказано почему; отказ счётчиков не мешает начать; без сети — строка на карте', async () => {
    let today: Handler = () => json(wordsToday({ due: 0, newAvailable: 0 }));
    learnServer({ 'GET /api/words/today': (req) => today(req) });
    const { screen, queryClient, router } = await renderApp({ path: '/learn' });
    await expect.element(screen.getByRole('button', { name: 'Начать', exact: true })).toBeDisabled();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Слов для занятия пока нет.' })).toBeVisible();
    await expect.element(screen.getByText('0', { exact: true })).toBeVisible();
    await router.navigate({ to: '/learn/how' });
    await expect.element(screen.getByRole('button', { name: 'Начать', exact: true })).toBeDisabled();
    await expect.element(screen.getByText('Слов для занятия пока нет.')).toBeVisible();
    today = () => apiError(500, 'internal');
    await queryClient.resetQueries({ queryKey: ['words-today'] });
    await expect.element(screen.getByRole('button', { name: 'Начать', exact: true })).toBeEnabled();
    onlineManager.setOnline(false);
    await expect.element(screen.getByText('Нет сети\u00a0— начать получится, когда она появится.')).toBeVisible();
  });
  it('старт: 409 no_words, сбой сервера и сбой счётчиков — своя строка у кнопки', async () => {
    let start: Handler = () => apiError(409, 'no_words');
    learnServer({ 'POST /api/words/sessions': (req) => start(req), 'GET /api/words/today': () => apiError(500, 'internal') });
    localStorage.setItem('greprep.learn.howSeen', '1');
    const { screen } = await renderApp({ path: '/learn' });
    await expect.element(screen.getByText('Не получилось загрузить слова на\u00a0сегодня.')).toBeVisible();
    await screen.getByRole('button', { name: 'Начать', exact: true }).click();
    await expect.element(screen.getByText('Слов для занятия пока нет.')).toBeVisible();
    start = () => apiError(500, 'internal');
    await screen.getByRole('button', { name: 'Начать', exact: true }).click();
    await expect.element(screen.getByText('Не получилось начать занятие. Попробуйте ещё раз.')).toBeVisible();
    start = () => Promise.reject(new TypeError('Failed to fetch'));
    await screen.getByRole('button', { name: 'Начать', exact: true }).click();
    await expect.element(screen.getByText('Нет сети\u00a0— начать получится, когда она появится.')).toBeVisible();
  });
  it('без сети начать нельзя', async () => {
    learnServer();
    const { screen } = await renderApp({ path: '/learn' });
    await expect.element(screen.getByRole('button', { name: 'Начать', exact: true })).toBeEnabled();
    onlineManager.setOnline(false);
    await expect.element(screen.getByRole('button', { name: 'Начать', exact: true })).toBeDisabled();
    await expect.element(screen.getByText('Нет сети\u00a0— начать получится, когда она появится.')).toBeVisible();
  });
  it('закрытое хранилище браузера: карта показывается снова, занятие всё равно начинается', async () => {
    learnServer();
    const { getItem, setItem } = Storage.prototype;
    const blocked = (key: string) => { if (key === 'greprep.learn.howSeen') throw new DOMException('blocked', 'SecurityError'); };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) { blocked(key); return getItem.call(this, key); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) { blocked(key); setItem.call(this, key, value); });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await claimTrainingStorage();
    const { screen, router } = await renderApp({ path: '/learn' });
    await screen.getByRole('button', { name: 'Начать', exact: true }).click();
    await screen.getByRole('button', { name: /Начать ·/ }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/learn/session/${WORD_SESSION_ID}`);
  });
});

describe('занятие', () => {
  it('полное занятие: знакомство, «Уже знаю» и «Вернуть», ошибка и повтор, подсказка, «почти верно», итог и «Ещё занятие»', { timeout: 40_000 }, async () => {
    const { screen, router, requests } = await startSession();
    const check = () => screen.getByRole('button', { name: 'Проверить' }).click();
    const next = () => screen.getByRole('button', { name: 'Дальше' }).click();
    // 0: знакомство laconic.
    await expect.element(screen.getByRole('heading', { level: 1, name: 'laconic' })).toBeVisible();
    await expect.element(screen.getByText('Новое слово')).toBeVisible();
    await expect.element(screen.getByText('Слово 1 из\u00a03')).toBeVisible();
    await next();
    // 1: определение ephemeral — ошибка, шаг вернётся.
    await expect.element(screen.getByRole('heading', { name: 'Выберите определение' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Проверить' })).toBeDisabled();
    await screen.getByRole('radio', { name: 'easy to see' }).click();
    await check();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Неверно' })).toBeVisible();
    await expect.element(screen.getByText('Шаг вернётся в\u00a0конце занятия.')).toBeVisible();
    // Повтор после ошибки счёт слов не меняет.
    await expect.element(screen.getByText('Слово 2 из\u00a03')).toBeVisible();
    await next();
    // 2: знакомство obdurate — «Уже знаю»: три шага слова исчезают.
    await expect.element(screen.getByRole('heading', { level: 1, name: 'obdurate' })).toBeVisible();
    await screen.getByRole('button', { name: 'Уже знаю' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Слово убрано' })).toBeVisible();
    await expect.element(screen.getByText('Слово 2 из\u00a02')).toBeVisible();
    // «Вернуть» — слово и его шаги на месте; отметка ещё не ушла серверу.
    await screen.getByRole('button', { name: 'Вернуть' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'obdurate' })).toBeVisible();
    await expect.element(screen.getByText('Слово 3 из\u00a03')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Вернуть' })).not.toBeInTheDocument();
    await screen.getByRole('button', { name: 'Уже знаю' }).click();
    await expect.element(screen.getByText('Слово 2 из\u00a02')).toBeVisible();
    // 3: перевод laconic — верно, карточка слова.
    await screen.getByRole('radio', { name: 'лаконичный, немногословный' }).click();
    await check();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Верно' })).toBeVisible();
    await expect.element(screen.getByRole('heading', { level: 2, name: 'laconic' })).toBeVisible();
    await next();
    // 4: написать ephemeral с подсказкой — засчитан как повтор.
    await expect.element(screen.getByRole('heading', { name: 'Напишите слово по-английски' })).toBeVisible();
    await screen.getByRole('button', { name: 'Подсказать букву' }).click();
    await expect.element(screen.getByRole('textbox')).toHaveValue('e');
    await screen.getByRole('textbox').fill('ephemeral');
    await expect.element(screen.getByRole('button', { name: 'Подсказать букву' })).toBeDisabled();
    await check();
    await expect.element(screen.getByText('Шаг вернётся в\u00a0конце занятия.')).toBeVisible();
    await next();
    // 6: буквы laconic — набрать, убрать букву, собрать заново.
    await expect.element(screen.getByRole('heading', { name: 'Соберите слово' })).toBeVisible();
    const tiles = screen.getByRole('group', { name: 'Буквы' });
    for (const letter of ['l', 'a', 'c', 'o', 'n', 'i']) await tiles.getByRole('button', { name: letter, exact: true }).first().click();
    await screen.getByRole('button', { name: 'Стереть букву' }).click();
    for (const letter of ['i', 'c']) await tiles.getByRole('button', { name: letter, exact: true }).first().click();
    await check();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Верно' })).toBeVisible();
    await next();
    // 7: по-английски ephemeral — «почти верно», переписать.
    await expect.element(screen.getByRole('heading', { name: 'Напишите по-английски' })).toBeVisible();
    await screen.getByRole('textbox').fill('ephemerl');
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByText('Почти.')).toBeVisible();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Одной буквы не\u00a0хватает.' })).toBeVisible();
    await expect.element(screen.getByRole('img', { name: 'Верно: ephemeral. Пропущена буква a' })).toBeVisible();
    await screen.getByRole('textbox', { name: 'Перепишите слово' }).fill('ephemerl');
    await check();
    await expect.element(screen.getByText('Пока не\u00a0совпадает\u00a0— сверьтесь с\u00a0буквами выше.')).toBeVisible();
    await screen.getByRole('textbox', { name: 'Перепишите слово' }).fill('Ephemeral');
    await check();
    // 9: написать laconic.
    await expect.element(screen.getByRole('heading', { name: 'Напишите слово по-английски' })).toBeVisible();
    await screen.getByRole('textbox').fill('laconic');
    await check();
    await next();
    // 11: фраза — плашки по порядку, одна убрана и возвращена.
    await expect.element(screen.getByRole('heading', { name: 'Переведите фразу' })).toBeVisible();
    const bank = screen.getByRole('group', { name: 'Слова' });
    for (const tile of ['Её', 'лаконичный', 'судья']) await bank.getByRole('button', { name: tile, exact: true }).click();
    await screen.getByRole('button', { name: 'Убрать «судья»' }).click();
    for (const tile of ['ответ', 'закончил', 'разговор']) await bank.getByRole('button', { name: tile, exact: true }).click();
    await check();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Верно' })).toBeVisible();
    await next();
    // Повторы в конце: определение, написать (после подсказки), по-английски (после «почти»).
    await screen.getByRole('radio', { name: 'lasting a very short time' }).click();
    await check(); await next();
    await screen.getByRole('textbox').fill('ephemeral'); await check(); await next();
    await screen.getByRole('textbox').fill('ephemeral'); await check();
    await screen.getByRole('button', { name: 'К итогу' }).click();
    // Итог W17.
    await expect.element(screen.getByRole('heading', { level: 1, name: '+1 слово в\u00a0копилке' })).toBeVisible();
    await expect.element(screen.getByText('За\u00a07\u00a0минут, с\u00a0первого верного ответа')).toBeVisible();
    await expect.element(screen.getByRole('heading', { name: 'Вернутся в\u00a0следующих занятиях' })).toBeVisible();
    await expect.element(screen.getByRole('heading', { name: 'Уже знали' })).toBeVisible();
    // Список «в копилке» — со своим заголовком для диктора; на сайте итог закрывается крестиком «Закрыть».
    await expect.element(screen.getByRole('heading', { level: 2, name: 'Слова в\u00a0копилке' })).toBeInTheDocument();
    await expect.element(screen.getByRole('link', { name: 'Закрыть', exact: true })).toBeVisible();
    // Конец уходит серверу, когда закрылось окно отмены «Уже знаю», — после отметки.
    await expect.poll(() => requests.some((r) => new URL(r.url).pathname === `/api/words/sessions/${WORD_SESSION_ID}/finish`), { timeout: KNOWN_UNDO_MS + 4000 }).toBe(true);
    await expect.element(screen.getByText('Слово убрано')).not.toBeInTheDocument();
    const sent = await bodies(requests, `/api/words/sessions/${WORD_SESSION_ID}/answers`);
    expect(sent.flatMap((b) => b.known ?? []).map((k) => k.wordId)).toEqual([OBDURATE]);
    expect(sent.flatMap((b) => b.answers).map((a) => `${a.position}/${a.attempt}/${a.hinted ? 'h' : ''}`).sort())
      .toEqual(['1/1/', '1/2/', '11/1/', '3/1/', '4/1/h', '4/2/', '6/1/', '7/1/', '7/2/', '9/1/']);
    await screen.getByRole('button', { name: 'Ещё занятие' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/learn/session/${SECOND}`);
    await expect.element(screen.getByText('Новое слово')).toBeVisible();
    await screen.getByRole('button', { name: 'Закрыть занятие' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/words');
  });

  it('«Не знаю» на каждом виде шага — ответ показан спокойно, шаг вернётся', { timeout: 20_000 }, async () => {
    const steps = wordSession().steps;
    const session = wordSession({ steps: [steps[3]!, steps[6]!, steps[10]!, steps[11]!, steps[5]!].map((s, position) => ({ ...s, position })) });
    const { screen } = await startSession(session);
    const dontKnow = async (answer: string) => {
      await screen.getByRole('button', { name: 'Не знаю' }).click();
      await expect.element(screen.getByRole('status').filter({ hasText: 'Запомните' })).toBeVisible();
      await expect.element(screen.getByRole('status').filter({ hasText: answer })).toBeVisible();
      await screen.getByRole('button', { name: 'Дальше' }).click();
    };
    await dontKnow('лаконичный, немногословный');
    // После «Не знаю» в ячейках сборки — верное слово.
    await screen.getByRole('button', { name: 'Не знаю' }).click();
    await expect.element(screen.getByRole('img', { name: 'Собрано: laconic, осталось букв: 0' })).toBeVisible();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Запомните: laconic.' })).toBeVisible();
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await dontKnow('Запомните: упрямый, твёрдый');
    await dontKnow('«Её лаконичный ответ закончил разговор»');
    // Подпись пропуска читается на языке интерфейса: она не внутри английского текста.
    await expect.element(screen.getByRole('img', { name: 'пропуск' })).toBeVisible();
    expect(screen.getByRole('img', { name: 'пропуск' }).element().closest('[lang="en"]')).toBeNull();
    await dontKnow('упрямый');
    // Все шаги вернутся: первый повтор — снова первый шаг.
    await expect.element(screen.getByRole('heading', { name: 'Выберите перевод' })).toBeVisible();
  });

  it('неверные буквы, фраза и перевод — «Неверно» и правильный ответ', { timeout: 20_000 }, async () => {
    const steps = wordSession().steps;
    const session = wordSession({ steps: [steps[6]!, steps[11]!, steps[10]!].map((s, position) => ({ ...s, position })) });
    const { screen } = await startSession(session);
    const tiles = screen.getByRole('group', { name: 'Буквы' });
    for (const letter of ['c', 'l', 'a', 'o', 'n', 'i', 'c']) await tiles.getByRole('button', { name: letter, exact: true }).first().click();
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Неверно' })).toBeVisible();
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await screen.getByRole('group', { name: 'Слова' }).getByRole('button', { name: 'долгий' }).click();
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Правильно: «Её лаконичный ответ закончил разговор»' })).toBeVisible();
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await screen.getByRole('textbox').fill('добрый');
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Неверно. Принимаем: упрямый, твёрдый' })).toBeVisible();
    // После вердикта написанное — поле только для чтения, неверное помечено; Enter на сайте — «Дальше».
    await expect.element(screen.getByRole('textbox', { name: 'Перевод' })).toHaveAttribute('aria-invalid', 'true');
    await expect.element(screen.getByRole('textbox', { name: 'Перевод' })).toHaveAttribute('aria-readonly', 'true');
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByRole('heading', { name: 'Соберите слово' })).toBeVisible();
  });

  it('«почти верно»: замена, лишняя буква в переводе на русский; подсказка продолжает верное начало', { timeout: 20_000 }, async () => {
    const steps = wordSession().steps;
    const { screen } = await startSession(wordSession({ steps: [steps[9]!, steps[10]!].map((s, position) => ({ ...s, position })) }));
    await screen.getByRole('textbox').fill('lax');
    await screen.getByRole('button', { name: 'Подсказать букву' }).click();
    await expect.element(screen.getByRole('textbox')).toHaveValue('lac');
    await screen.getByRole('textbox').fill('lacomic');
    // Пустой Enter ничего не отправляет, а заполненный проверяет.
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Одна буква лишняя, одной не\u00a0хватает.' })).toBeVisible();
    await expect.element(screen.getByRole('img', { name: 'Верно: laconic. Лишняя буква m. Пропущена буква n' })).toBeVisible();
    // Пустой Enter в поле «Перепишите слово» ничего не делает.
    await screen.getByRole('textbox', { name: 'Перепишите слово' }).click();
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByText('Пока не\u00a0совпадает\u00a0— сверьтесь с\u00a0буквами выше.')).not.toBeInTheDocument();
    await screen.getByRole('textbox', { name: 'Перепишите слово' }).fill('laconic');
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByRole('heading', { name: 'Переведите на\u00a0русский' })).toBeVisible();
    await userEvent.keyboard('{Enter}');
    await screen.getByRole('textbox').fill('упрямыйй');
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Одна буква лишняя.' })).toBeVisible();
    await expect.element(screen.getByRole('img', { name: 'Верно: упрямый. Лишняя буква й' })).toBeVisible();
  });

  it('сайт: буквы набираются с клавиатуры, Backspace убирает последнюю, Enter проверяет', async () => {
    const steps = wordSession().steps;
    const { screen } = await startSession(wordSession({ steps: [{ ...steps[6]!, position: 0 }] }));
    await expect.element(screen.getByRole('heading', { name: 'Соберите слово' })).toBeVisible();
    await userEvent.keyboard('laconix');
    await userEvent.keyboard('{Backspace}');
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByRole('button', { name: 'Проверить' })).toBeDisabled();
    await userEvent.keyboard('ic');
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByRole('status').filter({ hasText: 'Верно' })).toBeVisible();
    // После проверки буквы с клавиатуры не набираются.
    await userEvent.keyboard('{Backspace}');
    await expect.element(screen.getByRole('img', { name: /Собрано: laconic/ })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'К итогу' })).toBeVisible();
  });

  it('занятие с другого устройства берётся с сервера и продолжается с первого непройденного шага', async () => {
    learnServer({ [`GET /api/words/sessions/${WORD_SESSION_ID}`]: () => json(wordSession({ answers: [attemptResult({ position: 1 })] })) });
    await claimTrainingStorage();
    const { screen } = await renderApp({ path: `/learn/session/${WORD_SESSION_ID}` });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'obdurate' })).toBeVisible();
    await expect.element(screen.getByText('Слово 3 из\u00a03')).toBeVisible();
  });

  it('всё пройдено на другом устройстве, а конца нет — занятие заканчивается здесь', async () => {
    const steps = wordSession().steps;
    const one = wordSession({ words: [wordCard()], steps: [{ ...steps[9]!, position: 0 }], answers: [attemptResult({ position: 0, value: 'laconic' })] });
    const { requests } = learnServer({ [`POST /api/words/sessions/${WORD_SESSION_ID}/finish`]: () => json({ ...summary, words: [summary.words[0]!] }) }, one);
    await claimTrainingStorage();
    const { screen } = await renderApp({ path: `/learn/session/${WORD_SESSION_ID}` });
    await expect.element(screen.getByRole('heading', { level: 1, name: '+1 слово в\u00a0копилке' })).toBeVisible();
    await expect.poll(() => requests.some((r) => new URL(r.url).pathname.endsWith('/finish'))).toBe(true);
  });

  it('без сети: занятие продолжается, ответы ждут сеть и уходят, когда она вернётся', async () => {
    let offline = false;
    const { screen } = await startSession(wordSession(), { [`POST /api/words/sessions/${WORD_SESSION_ID}/answers`]: () => offline ? Promise.reject(new TypeError('Failed to fetch')) : noContent() });
    offline = true; onlineManager.setOnline(false);
    await expect.element(screen.getByText('Нет сети\u00a0— ответы сохранятся и\u00a0уйдут сами.')).toBeVisible();
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await screen.getByRole('radio', { name: 'lasting a very short time' }).click();
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Верно' })).toBeVisible();
    await expect.poll(async () => (await wordRepository.get(WORD_SESSION_ID))?.unsent).toEqual(['1/1']);
    offline = false; onlineManager.setOnline(true); window.dispatchEvent(new Event('online'));
    await expect.poll(async () => (await wordRepository.get(WORD_SESSION_ID))?.unsent).toEqual([]);
  });

  it('запись не легла — предупреждение, экран остаётся', async () => {
    const { screen } = await startSession();
    vi.spyOn(wordRepository, 'see').mockRejectedValueOnce(new Error('fixture write failed'));
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await expect.element(screen.getByRole('alert').filter({ hasText: 'Не получилось сохранить занятие' })).toBeVisible();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'laconic' })).toBeVisible();
  });

  it('занятие закончили на другом устройстве, здесь была неотправленная «Уже знаю» — отметка уходит, итог серверный', async () => {
    const fixed: WordSessionSummary = { ...summary, words: [summary.words[0]!, summary.words[1]!, { ...summary.words[2]!, result: 'unfinished' }] };
    let finished = false;
    const { requests } = learnServer({
      [`GET /api/words/sessions/${WORD_SESSION_ID}`]: () => json(wordSession({ finishedAt: '2026-12-07T09:05:00Z', answers: [attemptResult({ position: 1 })] })),
      [`POST /api/words/sessions/${WORD_SESSION_ID}/finish`]: () => { finished = true; return json(fixed); },
    });
    await claimTrainingStorage();
    const owner = trainingRepository.reportOwner() ?? await trainingRepository.store.signIn(user().id);
    await wordRepository.store.put(owner, { ...storedWordSession(wordSession(), Date.now()), seen: [0], known: { [OBDURATE]: new Date().toISOString() }, unsentKnown: [OBDURATE] });
    const { screen } = await renderApp({ path: `/learn/session/${WORD_SESSION_ID}` });
    await expect.element(screen.getByRole('heading', { level: 1, name: '+1 слово в\u00a0копилке' })).toBeVisible();
    await expect.poll(() => finished).toBe(true);
    await expect.poll(async () => (await bodies(requests, `/api/words/sessions/${WORD_SESSION_ID}/answers`)).flatMap((b) => b.known ?? []).map((k) => k.wordId)).toEqual([OBDURATE]);
    // Итог сервера: obdurate не «Уже знали», а вернётся.
    const again = screen.getByRole('heading', { name: 'Вернутся в\u00a0следующих занятиях' }).element().parentElement!;
    expect(again.textContent).toContain('obdurate');
    await expect.element(screen.getByRole('heading', { name: 'Уже знали' })).not.toBeInTheDocument();
  });

  it('законченное на сервере занятие без итога: здесь не пересчитывается — «Загружаем итог…», без сети — когда появится', async () => {
    learnServer({
      [`GET /api/words/sessions/${WORD_SESSION_ID}`]: () => json(wordSession({ finishedAt: '2026-12-07T09:05:00Z' })),
      [`POST /api/words/sessions/${WORD_SESSION_ID}/finish`]: () => apiError(500, 'internal'),
    });
    await claimTrainingStorage();
    const { screen } = await renderApp({ path: `/learn/session/${WORD_SESSION_ID}` });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Занятие уже закончено' })).toBeVisible();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Загружаем итог…' })).toBeVisible();
    onlineManager.setOnline(false);
    await expect.element(screen.getByRole('status').filter({ hasText: 'Итог появится, когда будет сеть.' })).toBeVisible();
  });

  it('итог без «в копилке»: только «вернутся»; без ошибок и без копилки — время', async () => {
    const steps = wordSession().steps;
    const one = wordSession({ words: [wordCard()], steps: [{ ...steps[9]!, position: 0 }] });
    const { screen } = await startSession(one, { [`POST /api/words/sessions/${WORD_SESSION_ID}/finish`]: () => json({ ...summary, words: [{ ...summary.words[0]!, result: 'again' }] }) });
    await screen.getByRole('button', { name: 'Не знаю' }).click();
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await screen.getByRole('textbox').fill('laconic');
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await screen.getByRole('button', { name: 'К итогу' }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Занятие пройдено' })).toBeVisible();
    await expect.element(screen.getByText('Слова с\u00a0ошибками вернутся в\u00a0следующих занятиях.')).toBeVisible();
  });
});

describe('доработки по обзору', () => {
  const two = () => { const steps = wordSession().steps; return wordSession({ steps: [steps[1]!, steps[3]!].map((st, position) => ({ ...st, position })) }); };

  it('W1: пока счётчики грузятся, место блока держит скелет', async () => {
    let release = () => {};
    learnServer({ 'GET /api/words/today': () => new Promise<Response>((resolve) => { release = () => resolve(json(wordsToday())); }) });
    const { screen } = await renderApp({ path: '/words' });
    await expect.poll(() => document.querySelector('[data-skeleton]')).not.toBeNull();
    release();
    await expect.element(screen.getByRole('heading', { name: '12 слов на\u00a0сегодня' })).toBeVisible();
    expect(document.querySelector('[data-skeleton]')).toBeNull();
  });

  it('W9 и W21: незаконченное занятие продолжается, нового не создаём', async () => {
    const { requests } = learnServer();
    await claimTrainingStorage();
    const owner = trainingRepository.reportOwner() ?? await trainingRepository.store.signIn(user().id);
    await wordRepository.store.put(owner, storedWordSession(wordSession(), Date.now()));
    const { screen, router } = await renderApp({ path: '/learn/how' });
    await screen.getByRole('button', { name: 'Продолжить' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/learn/session/${WORD_SESSION_ID}`);
    await router.navigate({ to: '/learn' });
    await screen.getByRole('button', { name: 'Продолжить' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/learn/session/${WORD_SESSION_ID}`);
    expect(requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/words/sessions')).toHaveLength(0);
  });

  it('двойное касание: «Дальше» сразу после вердикта не срабатывает', async () => {
    // Окно защиты — время раскрытия вердикта из токенов; здесь оно растянуто, чтобы второе нажатие наверняка попало в него.
    document.documentElement.style.setProperty('--motion-duration-reveal', '1500ms');
    const { screen } = await startSession(two());
    await screen.getByRole('radio', { name: 'lasting a very short time' }).click();
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await expect.element(screen.getByRole('status').filter({ hasText: 'Верно' })).toBeVisible();
    await expect.element(screen.getByRole('heading', { name: 'Выберите определение' })).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Выберите перевод' })).toBeVisible();
  });

  it('сайт: вариант — буквой, цифрой и стрелками; Enter проверяет, вердикт в фокусе, Enter ведёт дальше', async () => {
    const { screen } = await startSession(two());
    await expect.element(screen.getByRole('heading', { name: 'Выберите определение' })).toBeVisible();
    await userEvent.keyboard('d');
    await expect.element(screen.getByRole('radio', { name: 'easy to see' })).toBeChecked();
    await screen.getByRole('radio', { name: 'easy to see' }).click();
    await userEvent.keyboard('{ArrowDown}');
    await expect.element(screen.getByRole('radio', { name: 'refusing to change an opinion' })).toBeChecked();
    await expect.element(screen.getByRole('radio', { name: 'refusing to change an opinion' })).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}');
    await expect.element(screen.getByRole('radio', { name: 'easy to see' })).toBeChecked();
    await userEvent.keyboard('2');
    await expect.element(screen.getByRole('radio', { name: 'lasting a very short time' })).toBeChecked();
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByRole('status').filter({ hasText: 'Верно' })).toHaveFocus();
    // После ответа — четыре варианта с пометками, как в разборе тренировки.
    await expect.element(screen.getByRole('radio', { name: /lasting a very short time/ })).toHaveAttribute('data-result', 'correct');
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByRole('heading', { name: 'Выберите перевод' })).toBeVisible();
    await screen.getByRole('radio', { name: 'мимолётный' }).click();
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByRole('radio', { name: /мимолётный/ })).toHaveAttribute('data-result', 'wrong');
    await expect.element(screen.getByRole('radio', { name: /лаконичный/ })).toHaveAttribute('data-result', 'missed');
  });

  it('«Ещё занятие»: сервер не принял конец прошлого — новое не начинается, после успеха — начинается', async () => {
    const steps = wordSession().steps;
    let finish: Handler = () => apiError(500, 'internal');
    const one = wordSession({ words: [wordCard()], steps: [{ ...steps[9]!, position: 0 }] });
    const { screen, router, requests } = await startSession(one, { [`POST /api/words/sessions/${WORD_SESSION_ID}/finish`]: (req) => finish(req) });
    await screen.getByRole('textbox').fill('laconic');
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await screen.getByRole('button', { name: 'К итогу' }).click();
    await screen.getByRole('button', { name: 'Ещё занятие' }).click();
    await expect.element(screen.getByText('Не получилось начать новое занятие. Попробуйте ещё раз.')).toBeVisible();
    const starts = () => requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/words/sessions').length;
    expect(starts()).toBe(1);
    expect(router.state.location.pathname).toBe(`/learn/session/${WORD_SESSION_ID}`);
    finish = () => json({ ...summary, words: [summary.words[0]!] });
    await screen.getByRole('button', { name: 'Ещё занятие' }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/learn/session/${SECOND}`);
    expect(starts()).toBe(2);
  });

  it('сайт: Enter на «Уже знаю» и «Не знаю» делает их действие, а не главное', async () => {
    const steps = wordSession().steps;
    const { screen } = await startSession(wordSession({ steps: [steps[2]!, steps[3]!].map((st, position) => ({ ...st, position })) }));
    await expect.element(screen.getByRole('heading', { level: 1, name: 'obdurate' })).toBeVisible();
    screen.getByRole('button', { name: 'Уже знаю' }).element().focus();
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByText('Слово убрано')).toBeVisible();
    await expect.element(screen.getByRole('heading', { name: 'Выберите перевод' })).toBeVisible();
    screen.getByRole('button', { name: 'Не знаю' }).element().focus();
    await userEvent.keyboard('{Enter}');
    await expect.element(screen.getByRole('status').filter({ hasText: 'Запомните' })).toBeVisible();
  });

  it('карточка словаря после старта и отправленной «Уже знаю» перечитывается, а не берётся из кэша', async () => {
    let known = false;
    const card = () => json({ id: LACONIC, lemma: 'laconic', senses: [{ definition: 'using very few words', translation: 'лаконичный' }], synonyms: [], antonyms: [], inStudy: false, known });
    learnServer({ [`GET /api/words/${LACONIC}`]: card,
      [`POST /api/words/sessions/${WORD_SESSION_ID}/answers`]: async (req) => {
        if (schemas.WordAnswerBatch.parse(await req.clone().json()).known?.some((k) => k.wordId === LACONIC)) known = true;
        return noContent();
      } });
    await claimTrainingStorage();
    localStorage.setItem('greprep.learn.howSeen', '1');
    const { screen, router } = await renderApp({ path: `/words/${LACONIC}` });
    await expect.element(screen.getByRole('button', { name: 'Учить' })).toBeVisible();
    await expect.element(screen.getByText('Вы отметили, что знаете это слово.')).not.toBeInTheDocument();
    await router.navigate({ to: '/learn' });
    await screen.getByRole('button', { name: 'Начать', exact: true }).click();
    await screen.getByRole('button', { name: 'Уже знаю' }).click();
    await screen.getByRole('button', { name: 'Закрыть занятие' }).click();
    await expect.poll(() => known).toBe(true);
    await router.navigate({ to: '/words/$wordId', params: { wordId: LACONIC } });
    await expect.element(screen.getByText('Вы отметили, что знаете это слово.')).toBeVisible();
  });

  it('«Уже знаю»: уход из занятия закрывает окно отмены — отметка уходит сразу', async () => {
    const steps = wordSession().steps;
    const { screen, requests, router } = await startSession(wordSession({ steps: [steps[2]!, steps[3]!].map((st, position) => ({ ...st, position })) }));
    await screen.getByRole('button', { name: 'Уже знаю' }).click();
    await expect.element(screen.getByText('Слово убрано')).toBeVisible();
    await screen.getByRole('button', { name: 'Закрыть занятие' }).click();
    await expect.poll(() => router.state.location.pathname).toBe('/words');
    await expect.poll(async () => (await bodies(requests, `/api/words/sessions/${WORD_SESSION_ID}/answers`)).flatMap((b) => b.known ?? []).map((k) => k.wordId)).toEqual([OBDURATE]);
  });
});

describe('обновления', () => {
  it('возвращение на вкладку отправляет очередь; чужие события хранилища занятия не трогают', async () => {
    learnServer();
    const sync = vi.spyOn(wordRepository, 'requestSync');
    const { screen } = await renderApp({ path: '/words' });
    await expect.element(screen.getByRole('heading', { name: '12 слов на\u00a0сегодня' })).toBeVisible();
    sync.mockClear();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sync).toHaveBeenCalled();
    trainingRepository.store.announce({ kind: 'reports' });
    await expect.element(screen.getByRole('heading', { name: '12 слов на\u00a0сегодня' })).toBeVisible();
  });
});

describe('состояния экрана занятия', () => {
  it('занятия нет ни здесь, ни на сервере', async () => {
    learnServer({ [`GET /api/words/sessions/${WORD_SESSION_ID}`]: () => apiError(404, 'not_found') });
    const { screen } = await renderApp({ path: `/learn/session/${WORD_SESSION_ID}` });
    await expect.element(screen.getByRole('heading', { name: 'Занятия нет на\u00a0этом устройстве' })).toBeVisible();
  });
  it('без сети и при сбое — повтор', async () => {
    let get: Handler = () => Promise.reject(new TypeError('Failed to fetch'));
    learnServer({ [`GET /api/words/sessions/${WORD_SESSION_ID}`]: (req) => get(req) });
    const { screen, queryClient } = await renderApp({ path: `/learn/session/${WORD_SESSION_ID}` });
    await expect.element(screen.getByRole('heading', { name: 'Нет сети' })).toBeVisible();
    get = () => apiError(500, 'internal');
    await screen.getByRole('button', { name: 'Попробовать снова' }).click();
    await expect.element(screen.getByRole('heading', { name: 'Не получилось загрузить занятие' })).toBeVisible();
    await clickRecovering(queryClient, screen.getByRole('button', { name: 'Попробовать снова' }), () => { get = () => json(wordSession()); });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'laconic' })).toBeVisible();
  });
  it('хранилище недоступно', async () => {
    learnServer();
    vi.spyOn(trainingRepository.store, 'signIn').mockRejectedValueOnce(new Error('fixture storage unavailable'));
    const { screen } = await renderApp({ path: `/learn/session/${WORD_SESSION_ID}` });
    await expect.element(screen.getByText('Не получилось сохранить занятие на\u00a0устройстве. Освободите место и\u00a0попробуйте снова.')).toBeVisible();
  });
  it('хранилище ждёт обновления в другой вкладке', async () => {
    learnServer();
    vi.spyOn(trainingRepository.store, 'signIn').mockRejectedValueOnce(new TrainingStorageBlockedError());
    const { screen } = await renderApp({ path: `/learn/session/${WORD_SESSION_ID}` });
    await expect.element(screen.getByText('Обновляем тренировки', { exact: true })).toBeVisible();
  });
});
