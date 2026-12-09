import { afterEach, describe, expect, it, vi } from 'vitest';
import { listen, SPEECH_LISTEN_MS, SPEECH_START_MS, speechSupported, spokenMatches, type Recognition } from './speech';

/** Распознавание-подмена: тест сам вызывает события в нужном порядке. */
function fake() {
  const r: Recognition & { started: boolean; aborted: boolean } = {
    lang: '', interimResults: true, maxAlternatives: 1, continuous: true, started: false, aborted: false,
    onstart: null, onresult: null, onerror: null, onend: null,
    start() { this.started = true; }, abort() { this.aborted = true; this.onend?.(); },
  };
  return r;
}
const result = (...alternatives: string[]) => ({ results: { length: 1, 0: Object.assign(alternatives.map((transcript) => ({ transcript })), { length: alternatives.length }) } });

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('spokenMatches', () => {
  it('слово — в любом варианте, без регистра и знаков по краям, или отдельным словом во фразе', () => {
    expect(spokenMatches(['Equivocal.'], 'equivocal')).toBe(true);
    expect(spokenMatches(['equivocally', 'the equivocal answer'], 'equivocal')).toBe(true);
    expect(spokenMatches(['self-made'], 'self-made')).toBe(true);
  });
  it('другая форма, часть слова и пустое — не оно', () => {
    expect(spokenMatches(['equivocally'], 'equivocal')).toBe(false);
    expect(spokenMatches(['unequivocal'], 'equivocal')).toBe(false);
    expect(spokenMatches([], 'equivocal')).toBe(false);
    expect(spokenMatches(['...'], '...')).toBe(false);
  });
});

describe('speechSupported', () => {
  it('сайт — если браузер умеет; мини-апп — никогда (WebKit bug 239816)', () => {
    vi.stubGlobal('webkitSpeechRecognition', function Recognition() {});
    expect(speechSupported('site')).toBe(true);
    expect(speechSupported('telegram')).toBe(false);
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    vi.stubGlobal('SpeechRecognition', undefined);
    expect(speechSupported('site')).toBe(false);
  });
});

describe('listen', () => {
  it('американский английский, пять вариантов, одна фраза; услышанное — варианты', async () => {
    const r = fake();
    const outcome = listen(new AbortController().signal, () => r);
    expect(r).toMatchObject({ lang: 'en-US', interimResults: false, maxAlternatives: 5, continuous: false, started: true });
    r.onstart?.(); r.onresult?.(result('laconic', 'iconic')); r.onend?.();
    expect(await outcome).toEqual({ kind: 'heard', alternatives: ['laconic', 'iconic'] });
  });
  it('тишина, отказ микрофона или сервиса, нет распознавания', async () => {
    const silent = fake();
    const a = listen(new AbortController().signal, () => silent);
    silent.onstart?.(); silent.onerror?.({ error: 'no-speech' }); silent.onend?.();
    expect(await a).toEqual({ kind: 'silence' });
    for (const error of ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported']) {
      const r = fake();
      const b = listen(new AbortController().signal, () => r);
      r.onerror?.({ error }); r.onend?.();
      expect(await b).toEqual({ kind: 'unavailable' });
    }
    const offline = fake();
    const c = listen(new AbortController().signal, () => offline);
    offline.onerror?.({ error: 'network' }); offline.onend?.();
    expect(await c).toEqual({ kind: 'offline' });
    expect(await listen(new AbortController().signal, () => undefined)).toEqual({ kind: 'unavailable' });
    const throwing = fake(); throwing.start = () => { throw new Error('already started'); };
    expect(await listen(new AbortController().signal, () => throwing)).toEqual({ kind: 'unavailable' });
  });
  it('запись не началась в срок — «нажать ещё раз», а не отказ; срок записи — от её начала', async () => {
    vi.useFakeTimers();
    const stuck = fake();
    const a = listen(new AbortController().signal, () => stuck);
    await vi.advanceTimersByTimeAsync(SPEECH_START_MS);
    expect(await a).toEqual({ kind: 'notStarted' });
    expect(stuck.aborted).toBe(true);
    // Человек думал над запросом доступа почти весь срок — запись всё равно получает полный срок.
    const long = fake();
    const b = listen(new AbortController().signal, () => long);
    await vi.advanceTimersByTimeAsync(SPEECH_START_MS - 1);
    long.onstart?.(); long.onresult?.(result('laconic'));
    await vi.advanceTimersByTimeAsync(SPEECH_LISTEN_MS - 1);
    let settled = false; void b.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await b).toEqual({ kind: 'heard', alternatives: ['laconic'] });
  });
  it('уход с шага прерывает запись', async () => {
    const r = fake();
    const controller = new AbortController();
    const outcome = listen(controller.signal, () => r);
    r.onstart?.();
    controller.abort();
    expect(await outcome).toEqual({ kind: 'aborted' });
    expect(r.aborted).toBe(true);
    const early = new AbortController(); early.abort();
    expect(await listen(early.signal, fake)).toEqual({ kind: 'aborted' });
  });
});
