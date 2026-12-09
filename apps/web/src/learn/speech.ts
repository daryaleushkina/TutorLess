// «Сказать вслух» (W15–W16; решения Даши 10.10.2026 и 09.12.2026): слово распознаёт браузер, голос на наш сервер не
// идёт, шаг не оценивается. Распознавание браузера есть в Chrome, Edge и Safari; в Telegram его нет: в WebView Android
// нет SpeechRecognition, а WKWebView (iPhone, Mac) показывает его, но он не работает (WebKit bug 239816) — поэтому в
// мини-аппе шаг не предлагается вовсе.
import { normalizeAnswer } from './answer';

/**
 * Сколько ждать начала записи. Первое нажатие спрашивает доступ к микрофону (Safari — ещё и к распознаванию), и
 * запись начинается только после ответа человека: срок щедрый, а истёкший срок — повод нажать ещё раз, а не отказ.
 */
export const SPEECH_START_MS = 15000;
/** Предел одной попытки: человек мог отвлечься, а микрофон не должен слушать дольше. */
export const SPEECH_LISTEN_MS = 10000;

interface RecognitionAlternative { transcript: string }
interface RecognitionResultList { length: number; [index: number]: { length: number; [index: number]: RecognitionAlternative } }
interface RecognitionEventLike { results: RecognitionResultList }
interface RecognitionErrorLike { error: string }
/** Нужное нам подмножество SpeechRecognition (в lib.dom его нет). */
export interface Recognition {
  lang: string; interimResults: boolean; maxAlternatives: number; continuous: boolean;
  onstart: (() => void) | null; onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: RecognitionErrorLike) => void) | null; onend: (() => void) | null;
  start(): void; abort(): void;
}
type RecognitionConstructor = new () => Recognition;

function recognitionClass(): RecognitionConstructor | undefined {
  const scope = globalThis as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

/** Можно ли предлагать «сказать вслух»: на сайте — если браузер умеет, в мини-аппе — нет (см. начало файла). */
export function speechSupported(shell: 'telegram' | 'site'): boolean {
  return shell === 'site' && recognitionClass() !== undefined;
}

/**
 * Узнали ли слово: хоть один вариант распознавания — это слово (без регистра и знаков по краям, как ответы занятия)
 * или содержит его отдельным словом («the equivocal»). Форма слова — уже не оно («equivocally», макет W16).
 */
export function spokenMatches(alternatives: readonly string[], lemma: string): boolean {
  const target = normalizeAnswer(lemma);
  if (!target) return false;
  return alternatives.some((alternative) => {
    const heard = normalizeAnswer(alternative);
    return heard === target || ` ${heard} `.includes(` ${target} `);
  });
}

export type SpeechOutcome =
  /** Что услышали — варианты от самого вероятного. */
  | { kind: 'heard'; alternatives: string[] }
  /** Сказали тишину или ничего не разобрали. */
  | { kind: 'silence' }
  /** Распознавания нет: не дали микрофон, нет сервиса, микрофона или языка. Шаги «сказать» пропускаются. */
  | { kind: 'unavailable' }
  /** Запись не началась в срок (не ответили на запрос доступа): можно нажать ещё раз. */
  | { kind: 'notStarted' }
  /** Распознаванию нужна сеть (Chrome), а её нет: можно нажать ещё раз, когда появится. */
  | { kind: 'offline' }
  /** Попытку прервали (ушли с шага). */
  | { kind: 'aborted' };

const UNAVAILABLE = new Set(['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported', 'bad-grammar']);

/**
 * Одна попытка: американский английский, до пяти вариантов. signal прерывает её (уход с шага); сторож времени — если
 * запись не началась или затянулась.
 */
export function listen(signal: AbortSignal, make: () => Recognition | undefined = () => { const R = recognitionClass(); return R && new R(); }): Promise<SpeechOutcome> {
  return new Promise((resolve) => {
    const recognition = make();
    if (!recognition) { resolve({ kind: 'unavailable' }); return; }
    let settled = false;
    let alternatives: string[] = [];
    let failure: SpeechOutcome | undefined;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const finish = (outcome: SpeechOutcome) => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const stop = (outcome: SpeechOutcome) => {
      failure = outcome;
      try { recognition.abort(); } catch { /* уже остановлено — итог тот же */ }
      finish(outcome);
    };
    const onAbort = () => stop({ kind: 'aborted' });
    signal.addEventListener('abort', onAbort);
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 5;
    recognition.continuous = false;
    let started = false;
    recognition.onresult = (event) => {
      alternatives = [];
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i]!;
        for (let j = 0; j < result.length; j++) alternatives.push(result[j]!.transcript);
      }
    };
    recognition.onerror = (event) => {
      failure = event.error === 'no-speech' ? { kind: 'silence' } : event.error === 'aborted' ? { kind: 'aborted' }
        : event.error === 'network' ? { kind: 'offline' } : UNAVAILABLE.has(event.error) ? { kind: 'unavailable' } : { kind: 'silence' };
    };
    recognition.onend = () => finish(failure ?? (alternatives.length ? { kind: 'heard', alternatives } : { kind: 'silence' }));
    if (signal.aborted) { finish({ kind: 'aborted' }); return; }
    try { recognition.start(); } catch { finish({ kind: 'unavailable' }); return; }
    timers.push(setTimeout(() => { if (!started) stop({ kind: 'notStarted' }); }, SPEECH_START_MS));
    // Срок записи — от её начала: время на запрос доступа в него не входит.
    recognition.onstart = () => {
      started = true;
      timers.push(setTimeout(() => stop(alternatives.length ? { kind: 'heard', alternatives } : { kind: 'silence' }), SPEECH_LISTEN_MS));
    };
  });
}
