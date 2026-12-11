// «Учить слова», часть 2 (решения Даши 09.12.2026): переключатели старта W9, звук на знакомстве и в диктанте, кнопки
// «послушать», «сказать вслух» на распознавании браузера.
import { schemas, type WordSession, type WordStep } from '@greprep/api-client';
import { onlineManager } from '@tanstack/react-query';
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimTrainingStorage, fakeServer, json, renderApp, user, type Handler } from '../test/app';
import { AUDIO, EPHEMERAL, LACONIC, voicedSession, WORD_SESSION_ID, wordsToday } from '../test/learn';
import { trainingRepository } from '../training/repository';
import { storedWordSession } from './model';
import { SILENCE, wordPlayer } from './audio';
import { writePref } from './prefs';
import { wordRepository } from './repository';

const noContent = () => new Response(null, { status: 204 });
// Настоящий MP3 (тишина плеера): браузер его разбирает, и «играет» не снимается ошибкой декодирования.
const silence = Uint8Array.from(atob(SILENCE.split(',')[1]!), (c) => c.charCodeAt(0));
const mp3 = (_key: string) => () => new Response(silence, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
const audioRoutes = Object.fromEntries(Object.values(AUDIO).map((key) => [`GET /api/words/audio/${key}`, mp3(key)]));
const summary = { newCount: 0, reviewedCount: 0, durationSeconds: 60, words: [] };

let played: { src: string; rate: number }[] = [];
beforeEach(() => {
  document.documentElement.style.setProperty('--motion-duration-reveal', '0ms');
  played = [];
  // Плеер браузера без звука: что и с какой скоростью попросили сыграть.
  // Тихий кадр разблокировки плеера (audio.ts, unlock) — не слово: в счёт не идёт.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) { if (!this.src.startsWith('data:')) played.push({ src: this.src, rate: this.playbackRate }); });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  document.documentElement.style.removeProperty('--motion-duration-reveal');
  vi.unstubAllGlobals();
  // Выбор переключателей держится в памяти вкладки (prefs.ts): следующий тест начинает со звуком и микрофоном.
  writePref('noSound', false);
  writePref('noMicrophone', false);
});

function server(session: WordSession, over: Record<string, Handler> = {}) {
  return fakeServer({
    'GET /api/me': () => json(user()),
    'GET /api/words/today': () => json(wordsToday()),
    'GET /api/words': () => json({ words: [] }),
    'POST /api/words/sessions': () => json(session, 201),
    [`GET /api/words/sessions/${session.id}`]: () => json(session),
    [`POST /api/words/sessions/${session.id}/answers`]: noContent,
    [`POST /api/words/sessions/${session.id}/finish`]: () => json(summary),
    ...audioRoutes, ...over,
  });
}

/** Занятие на устройстве с первого шага position: всё раньше пройдено (знакомства — «Дальше», остальное — верно). */
async function openAt(session: WordSession, position: number, flags = { sound: true, microphone: true }) {
  await claimTrainingStorage();
  const owner = trainingRepository.reportOwner() ?? await trainingRepository.store.signIn(user().id);
  const before = session.steps.slice(0, position);
  const stored = storedWordSession(session, Date.now(), Date.now(), flags);
  const attempts = Object.fromEntries(before.filter((s) => s.kind !== 'intro' && s.kind !== 'speak').map((s) => [`${s.position}/1`,
    { position: s.position, attempt: 1, value: right(s), hinted: false, answeredAt: new Date().toISOString(), verdict: 'correct' as const }]));
  await wordRepository.store.put(owner, { ...stored, attempts, seen: before.filter((s) => s.kind === 'intro' || s.kind === 'speak').map((s) => s.position) });
  return renderApp({ path: `/learn/session/${session.id}` });
}
const right = (s: WordStep) => s.options ? s.options[s.answerIndex!]! : s.tileOrder ? s.tileOrder.map((i) => s.tiles![i]).join(' ') : s.accepted![0]!;

/** Распознавание-подмена: каждый start отдаёт следующий заготовленный итог. */
function stubRecognition(outcomes: ({ heard: string[] } | { error: string } | { pending: true })[]) {
  const starts: unknown[] = [];
  class Recognition {
    lang = ''; interimResults = true; maxAlternatives = 1; continuous = true;
    onstart: (() => void) | null = null; onresult: ((e: unknown) => void) | null = null; onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
    start() {
      starts.push(this);
      const outcome = outcomes.shift() ?? { error: 'no-speech' };
      // Запись идёт, пока тест её не остановит.
      if ('pending' in outcome) { setTimeout(() => this.onstart?.(), 0); return; }
      setTimeout(() => {
        this.onstart?.();
        if ('heard' in outcome) this.onresult?.({ results: { length: 1, 0: Object.assign(outcome.heard.map((transcript) => ({ transcript })), { length: outcome.heard.length }) } });
        else this.onerror?.({ error: outcome.error });
        this.onend?.();
      }, 0);
    }
    abort() { this.onend?.(); }
  }
  vi.stubGlobal('webkitSpeechRecognition', Recognition);
  vi.stubGlobal('SpeechRecognition', undefined);
  return starts;
}

describe('W9 — «Звук» и «Микрофон»', () => {
  it('переключатели — вся строка, включены по умолчанию, запоминаются на устройстве и уходят флагами старта', async () => {
    stubRecognition([]);
    const { requests } = server(voicedSession());
    await claimTrainingStorage();
    localStorage.setItem('greprep.learn.howSeen', '1');
    localStorage.removeItem('greprep.learn.noSound');
    localStorage.removeItem('greprep.learn.noMicrophone');
    const { screen, router } = await renderApp({ path: '/learn' });
    const sound = screen.getByRole('switch', { name: 'Звук' });
    await expect.element(sound).toHaveAttribute('aria-checked', 'true');
    await expect.element(screen.getByRole('switch', { name: 'Микрофон' })).toHaveAttribute('aria-checked', 'true');
    // Нажимается и подпись: переключатель — вся строка.
    await screen.getByText('Слово звучит само, в\u00a0занятии есть диктант').click();
    await expect.element(sound).toHaveAttribute('aria-checked', 'false');
    expect(localStorage.getItem('greprep.learn.noSound')).toBe('1');
    await screen.getByRole('button', { name: 'Начать', exact: true }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/learn/session/${WORD_SESSION_ID}`);
    const start = requests.find((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/words/sessions')!;
    expect(await start.json()).toEqual({ exam: 'gre', sound: false, microphone: true });
    localStorage.removeItem('greprep.learn.noSound');
  });
  it('браузер не распознаёт речь или это мини-апп — переключателя микрофона нет, микрофон не просим', async () => {
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    vi.stubGlobal('SpeechRecognition', undefined);
    const { requests } = server(voicedSession());
    await claimTrainingStorage();
    localStorage.setItem('greprep.learn.howSeen', '1');
    const { screen, router } = await renderApp({ path: '/learn' });
    await expect.element(screen.getByRole('switch', { name: 'Звук' })).toBeVisible();
    await expect.element(screen.getByRole('switch', { name: 'Микрофон' })).not.toBeInTheDocument();
    // Обещать шаг, которого не будет, нельзя: лид без «сказать вслух».
    await expect.element(screen.getByText(/написать и\u00a0перевести\.$/)).toBeVisible();
    await screen.getByRole('button', { name: 'Начать', exact: true }).click();
    await expect.poll(() => router.state.location.pathname).toBe(`/learn/session/${WORD_SESSION_ID}`);
    const start = requests.find((r) => r.method === 'POST' && new URL(r.url).pathname === '/api/words/sessions')!;
    expect(await start.json()).toMatchObject({ microphone: false });
  });
});

describe('звук в занятии', () => {
  it('знакомство: слово звучит само; «послушать» у слова, определения и примера, «0,5×» — вполовину медленнее', async () => {
    server(voicedSession());
    const { screen } = await openAt(voicedSession(), 0);
    await expect.element(screen.getByRole('heading', { level: 1, name: 'laconic' })).toBeVisible();
    await expect.poll(() => played.length).toBe(1);
    expect(played[0]!.rate).toBe(1);
    await screen.getByRole('button', { name: '0,5× — послушать медленно' }).click();
    await expect.poll(() => played.at(-1)?.rate).toBe(0.5);
    await screen.getByRole('button', { name: 'Послушать определение' }).click();
    await screen.getByRole('button', { name: 'Послушать пример' }).click();
    await expect.poll(() => played.length).toBe(4);
  });
  it('без звука на старте — кнопок нет и само не звучит', async () => {
    server(voicedSession());
    const { screen } = await openAt(voicedSession(), 0, { sound: false, microphone: false });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'laconic' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: /Послушать/ })).not.toBeInTheDocument();
    expect(played).toEqual([]);
  });
  it('диктант: слово звучит, его пишут; верно — «Верно.»; ответ уходит серверу', async () => {
    const session = voicedSession();
    const dictation = session.steps.find((s) => s.kind === 'dictation')!;
    const { requests } = server(session);
    const { screen } = await openAt(session, dictation.position);
    await expect.element(screen.getByText('Напишите, что услышали')).toBeVisible();
    await expect.element(screen.getByText('мимолётный')).not.toBeInTheDocument();
    await expect.poll(() => played.length).toBe(1);
    await expect.element(screen.getByRole('textbox', { name: 'Слово' })).toHaveAttribute('placeholder', 'Слово по-английски');
    await screen.getByRole('button', { name: 'Послушать слово', exact: true }).click();
    await expect.poll(() => played.length).toBe(2);
    await screen.getByRole('textbox', { name: 'Слово' }).fill('ephemeral');
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await expect.element(screen.getByText('Верно.')).toBeVisible();
    await expect.poll(async () => (await Promise.all(requests.filter((r) => new URL(r.url).pathname.endsWith('/answers')).map((r) => r.clone().json())))
      .flatMap((b: { answers: { position: number }[] }) => b.answers.map((a) => a.position))).toContain(dictation.position);
  });
  it('диктант без звука (нет файла и сети) — пишется по значению', async () => {
    const session = voicedSession();
    const dictation = session.steps.find((s) => s.kind === 'dictation')!;
    server(session, { [`GET /api/words/audio/${AUDIO.ephemeral}`]: () => Promise.reject(new TypeError('Failed to fetch')) });
    const { screen } = await openAt(session, dictation.position);
    await expect.element(screen.getByText('Звук не\u00a0загрузился\u00a0— напишите слово по\u00a0значению.')).toBeVisible();
    // Задание — как у письма по значению, а не «что услышали».
    await expect.element(screen.getByText('Напишите слово по-английски')).toBeVisible();
    await expect.element(screen.getByText('мимолётный')).toBeVisible();
    await expect.element(screen.getByText('lasting a very short time')).toBeVisible();
  });
});

describe('звук: отказы и докачка (обзор)', () => {
  it('файл скачался, но браузер не сыграл его — диктант пишется по значению', async () => {
    const session = voicedSession();
    const dictation = session.steps.find((s) => s.kind === 'dictation')!;
    server(session);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new DOMException('cannot decode', 'NotSupportedError'));
    const { screen } = await openAt(session, dictation.position);
    await expect.element(screen.getByText('Звук не\u00a0загрузился\u00a0— напишите слово по\u00a0значению.')).toBeVisible();
    await expect.element(screen.getByText('lasting a very short time')).toBeVisible();
  });
  it('сеть вернулась — звук занятия докачивается', async () => {
    const session = voicedSession();
    let offline = true;
    const audio = Object.fromEntries(Object.values(AUDIO).map((key) => [`GET /api/words/audio/${key}`, () => offline ? Promise.reject(new TypeError('Failed to fetch')) : mp3(key)()]));
    const { requests } = server(session, audio);
    const { screen } = await openAt(session, 2, { sound: true, microphone: false });
    await expect.poll(() => requests.some((r) => new URL(r.url).pathname.startsWith('/api/words/audio/'))).toBe(true);
    onlineManager.setOnline(false);
    await expect.element(screen.getByText('Нет сети\u00a0— ответы сохранятся и\u00a0уйдут сами.')).toBeVisible();
    const before = requests.length;
    offline = false;
    onlineManager.setOnline(true);
    await expect.poll(() => new Set(requests.slice(before).map((r) => new URL(r.url).pathname).filter((p) => p.startsWith('/api/words/audio/'))).size).toBe(Object.keys(AUDIO).length);
  });
  it('файл есть, а браузер его не сыграл по нажатию — у кнопки сказано, что звук не загрузился', async () => {
    server(voicedSession());
    const { screen } = await openAt(voicedSession(), 0, { sound: true, microphone: false });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'laconic' })).toBeVisible();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new DOMException('cannot decode', 'NotSupportedError'));
    await screen.getByRole('button', { name: 'Послушать определение' }).click();
    await expect.element(screen.getByText('Звук не\u00a0загрузился', { exact: true })).toBeVisible();
  });
  it('ушли с карточки, пока звучит её звук, — он замолкает, а не играет на следующем шаге', async () => {
    const session = voicedSession();
    server(session);
    const { screen } = await openAt(session, 1);
    await screen.getByRole('radio', { name: 'lasting a very short time' }).click();
    await screen.getByRole('button', { name: 'Проверить' }).click();
    await screen.getByRole('button', { name: 'Послушать ephemeral' }).click();
    await expect.poll(() => wordPlayer.current()).toBe(AUDIO.ephemeral);
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await expect.poll(() => wordPlayer.current()).toBeUndefined();
  });
  it('«Образец» не сыграл — над панелью сказано почему', async () => {
    const session = schemas.WordSession.parse({ ...voicedSession(), steps: [{ position: 0, wordId: LACONIC, kind: 'speak', prompt: 'laconic', accepted: ['laconic'] }] });
    stubRecognition([{ heard: ['lacrosse'] }]);
    server(session, { [`GET /api/words/audio/${AUDIO.laconic}`]: () => Promise.reject(new TypeError('Failed to fetch')) });
    const { screen } = await openAt(session, 0);
    await screen.getByRole('button', { name: 'Сказать слово' }).click();
    await screen.getByRole('button', { name: 'Образец' }).click();
    await expect.element(screen.getByText('Без сети звука нет', { exact: true })).toBeVisible();
  });
  it('занятие с другого устройства: после того как оно легло на устройство, звук занятия качается заранее', async () => {
    const session = voicedSession();
    const { requests } = server(session);
    await claimTrainingStorage();
    const { screen } = await renderApp({ path: `/learn/session/${session.id}` });
    await expect.element(screen.getByRole('heading', { level: 1, name: 'laconic' })).toBeVisible();
    const fetched = () => new Set(requests.map((r) => new URL(r.url).pathname).filter((p) => p.startsWith('/api/words/audio/'))).size;
    await expect.poll(fetched).toBe(Object.keys(AUDIO).length);
  });
});

describe('звук: гонки нажатий (обзор)', () => {
  /** Ответы на файл по очереди: тест сам решает, когда и чем ответить на каждый запрос. */
  /** Запросы файла шага до «послушать»: свой запрос шага и фоновая докачка занятия. */
  const BOTH_LOADING = 2;
  function queued() {
    const pending: { resolve: (r: Response) => void; reject: (e: unknown) => void }[] = [];
    const handler = () => new Promise<Response>((resolve, reject) => { pending.push({ resolve, reject }); });
    return { pending, handler, ok: (i: number) => pending[i]!.resolve(mp3('')()), fail: (i: number) => pending[i]!.reject(new TypeError('Failed to fetch')) };
  }
  it('диктант: свой запрос не удался, а «послушать» достало файл — остаётся на слух; не достало и оно — по значению', async () => {
    const session = voicedSession();
    const dictation = session.steps.find((s) => s.kind === 'dictation')!;
    const q = queued();
    server(session, { [`GET /api/words/audio/${AUDIO.ephemeral}`]: q.handler });
    const loads = vi.spyOn(wordRepository, 'audio');
    const { screen } = await openAt(session, dictation.position, { sound: true, microphone: false });
    // Свой запрос шага и фоновая докачка занятия ещё грузятся — оба (#105: на медленном раннере вторая приходила уже после
    // подсчёта, и «послушать» давал третий запрос вместо второго). Общей карты запросов в полёте пока нет (4а п. 20).
    await expect.poll(() => q.pending.length).toBe(BOTH_LOADING);
    const before = q.pending.length;
    await screen.getByRole('button', { name: 'Послушать слово', exact: true }).click();
    await expect.poll(() => q.pending.length).toBe(before + 1);
    q.ok(before);
    await expect.poll(() => played.length).toBe(1);
    for (let i = 0; i < before; i++) q.fail(i);
    // Отказ своего запроса дошёл до шага: все загрузки закончены, кадр отрисован.
    await Promise.allSettled(loads.mock.results.map((r) => r.value as Promise<unknown>));
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    await expect.element(screen.getByText('Напишите, что услышали')).toBeVisible();
    await expect.element(screen.getByText('lasting a very short time')).not.toBeInTheDocument();
  });
  it('диктант: и свой запрос, и «послушать» не достали файл — письмо по значению', async () => {
    const session = voicedSession();
    const dictation = session.steps.find((s) => s.kind === 'dictation')!;
    const q = queued();
    server(session, { [`GET /api/words/audio/${AUDIO.ephemeral}`]: q.handler });
    const { screen } = await openAt(session, dictation.position, { sound: true, microphone: false });
    await expect.poll(() => q.pending.length).toBe(BOTH_LOADING);
    const before = q.pending.length;
    await screen.getByRole('button', { name: 'Послушать слово', exact: true }).click();
    await expect.poll(() => q.pending.length).toBe(before + 1);
    for (let i = 0; i <= before; i++) q.fail(i);
    await expect.element(screen.getByText('Звук не\u00a0загрузился\u00a0— напишите слово по\u00a0значению.')).toBeVisible();
  });
  it('два быстрых нажатия на карточке словаря: последнее не удалось, раннее пришло позже — отказ последнего остаётся', async () => {
    const q = queued();
    const { isNew: _isNew, ...card } = voicedSession().words[0]!;
    server(voicedSession(), { [`GET /api/words/${LACONIC}`]: () => json({ ...card, inStudy: false, known: false }), [`GET /api/words/audio/${AUDIO.laconic}`]: q.handler });
    await claimTrainingStorage();
    const { screen } = await renderApp({ path: `/words/${LACONIC}` });
    await screen.getByRole('button', { name: 'Послушать laconic' }).click();
    await expect.poll(() => q.pending.length).toBe(1);
    await screen.getByRole('button', { name: '0,5× — послушать медленно' }).click();
    await expect.poll(() => q.pending.length).toBe(2);
    q.fail(1);
    await expect.element(screen.getByText('Без сети звука нет', { exact: true })).toBeVisible();
    q.ok(0);
    // Раннее нажатие вытеснено поздним: не играет и не стирает показанный отказ.
    await expect.element(screen.getByText('Без сети звука нет', { exact: true })).toBeVisible();
    expect(played).toEqual([]);
  });
});

describe('W15–W16 — сказать вслух', () => {
  const speakOnly = () => schemas.WordSession.parse({ ...voicedSession(), steps: [LACONIC, EPHEMERAL].map((wordId, position) => ({
    position, wordId, kind: 'speak', prompt: wordId === LACONIC ? 'laconic' : 'ephemeral', accepted: [wordId === LACONIC ? 'laconic' : 'ephemeral'] })) });
  it('узнали — «Узнали» и «Дальше»; услышали другое — что услышали, «это не ошибка», «Ещё раз», «Образец»; «Пропустить»', async () => {
    const starts = stubRecognition([{ heard: ['Laconic.'] }, { heard: ['ephemerally', 'a femoral'] }, { heard: [] }]);
    const session = speakOnly();
    server(session);
    const { screen } = await openAt(session, 0);
    await expect.element(screen.getByText('Скажите вслух')).toBeVisible();
    // Enter запись не включает — только кнопка микрофона.
    await userEvent.keyboard('{Enter}');
    expect(starts).toHaveLength(0);
    await screen.getByRole('button', { name: 'Сказать слово' }).click();
    await expect.element(screen.getByText('Узнали:')).toBeVisible();
    await expect.element(screen.getByText('«laconic»')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Сказать ещё раз' })).toBeDisabled();
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await expect.element(screen.getByText('ephemeral', { exact: true })).toBeVisible();
    await screen.getByRole('button', { name: 'Сказать слово' }).click();
    await expect.element(screen.getByText('«ephemerally»')).toBeVisible();
    await expect.element(screen.getByText('Микрофон иногда слышит не то, что сказано, — это не ошибка.')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Образец' })).toBeVisible();
    await screen.getByRole('button', { name: 'Сказать ещё раз' }).click();
    await expect.element(screen.getByText('Ничего не\u00a0расслышали\u00a0— скажите погромче и\u00a0ближе к\u00a0микрофону.')).toBeVisible();
    expect(starts).toHaveLength(3);
    await screen.getByRole('button', { name: 'Пропустить' }).click();
    // Шаги «сказать» не оцениваются: итог без слов «в копилке» и без ошибок.
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Занятие пройдено' })).toBeVisible();
  });
  it('нет сети — можно нажать снова; микрофон не дали — сказано на шаге, «Дальше» пропускает все «сказать»', async () => {
    stubRecognition([{ error: 'network' }, { error: 'not-allowed' }]);
    const session = schemas.WordSession.parse({ ...speakOnly(), steps: [...speakOnly().steps, { position: 2, wordId: LACONIC, kind: 'write_meaning', sense: 0, prompt: 'лаконичный', accepted: ['laconic'] }] });
    server(session);
    const { screen } = await openAt(session, 0);
    await screen.getByRole('button', { name: 'Сказать слово' }).click();
    await expect.element(screen.getByText('Без сети распознавание не\u00a0работает\u00a0— нажмите, когда сеть появится.')).toBeVisible();
    await screen.getByRole('button', { name: 'Сказать ещё раз' }).click();
    // Отказ — на этом же шаге, с причиной: экран сам никуда не уходит.
    await expect.element(screen.getByText('Микрофон недоступен\u00a0— шаги «Сказать» в\u00a0этом занятии пропустим.')).toBeVisible();
    await expect.element(screen.getByText('Скажите вслух')).toBeVisible();
    await screen.getByRole('button', { name: 'Дальше' }).click();
    await expect.element(screen.getByText('Напишите слово по-английски')).toBeVisible();
    expect((await wordRepository.get(WORD_SESSION_ID))?.microphone).toBe(false);
  });
  it('занятие с «сказать», открытое там, где распознавания нет, — шаги «сказать» пропускаются сами', async () => {
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    vi.stubGlobal('SpeechRecognition', undefined);
    const session = schemas.WordSession.parse({ ...speakOnly(), steps: [...speakOnly().steps, { position: 2, wordId: LACONIC, kind: 'write_meaning', sense: 0, prompt: 'лаконичный', accepted: ['laconic'] }] });
    server(session);
    const { screen } = await openAt(session, 0);
    await expect.element(screen.getByText('Напишите слово по-английски')).toBeVisible();
  });
  it('пока идёт запись, «послушать» выключено: звук из динамика микрофон принял бы за голос', async () => {
    stubRecognition([{ pending: true }]);
    const session = speakOnly();
    server(session);
    const { screen } = await openAt(session, 0);
    await expect.element(screen.getByRole('button', { name: 'Послушать laconic' })).toBeEnabled();
    await screen.getByRole('button', { name: 'Сказать слово' }).click();
    await expect.element(screen.getByRole('button', { name: 'Остановить запись' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Послушать laconic' })).toBeDisabled();
    await expect.element(screen.getByRole('button', { name: '0,5× — послушать медленно' })).toBeDisabled();
    await screen.getByRole('button', { name: 'Остановить запись' }).click();
    await expect.element(screen.getByRole('button', { name: 'Послушать laconic' })).toBeEnabled();
  });
  it('«Не могу говорить сейчас» — все шаги «сказать» этого занятия пройдены', async () => {
    stubRecognition([]);
    const session = speakOnly();
    server(session);
    const { screen } = await openAt(session, 0);
    await screen.getByRole('button', { name: /Не могу говорить сейчас/ }).click();
    await expect.element(screen.getByRole('heading', { level: 1, name: 'Занятие пройдено' })).toBeVisible();
    expect((await wordRepository.get(WORD_SESSION_ID))?.microphone).toBe(false);
  });
});
