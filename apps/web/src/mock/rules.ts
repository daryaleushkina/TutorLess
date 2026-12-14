import type { GivenAnswer, MockAttempt, MockGivenAnswer, MockItem, MockPart, MockPartName, MockScope, Question } from '@greprep/api-client';
import { answerFormat } from '../training/answerFormats';
import type { StoredMock } from './model';

/** Названия частей — как на экзамене, по-английски и в русском интерфейсе (экраны пробника — по-английски). */
export const PART_NAMES: Record<MockPartName, string> = { essay: 'Analytical Writing', verbal1: 'Verbal 1', verbal2: 'Verbal 2', quant1: 'Quant 1', quant2: 'Quant 2' };
export const SCOPE_PARTS: Record<MockScope, MockPartName[]> = { full: ['essay', 'verbal1', 'verbal2', 'quant1', 'quant2'], essay: ['essay'], verbal: ['verbal1', 'verbal2'], quant: ['quant1', 'quant2'] };
/** Время частей полного GRE — как mock.TimeLimit на сервере (ETS, Test Structure): эссе 30 мин, Verbal 18 и 23, Quant 21 и 26. */
export const PART_SECONDS: Record<MockPartName, number> = { essay: 1800, verbal1: 1080, verbal2: 1380, quant1: 1260, quant2: 1560 };
export const measureOf = (part: MockPartName) => part === 'essay' ? 'essay' as const : part.startsWith('verbal') ? 'verbal' as const : 'quant' as const;

/**
 * Остаток по часам сервера: дедлайн части минус «сейчас» устройства с поправкой из последнего ответа сервера. Не больше
 * лимита: поправка меньше настоящей на время в пути ответа, и в начале части иначе было бы «30:01».
 */
export function remainingSeconds(part: MockPart, offsetMs: number, nowMillis: number): number {
  return part.deadline ? Math.min(part.timeLimitSeconds, Math.max(0, Math.ceil((Date.parse(part.deadline) - nowMillis - offsetMs) / 1000))) : part.timeLimitSeconds;
}
export const serverTime = (nowMillis: number, offsetMs: number) => new Date(nowMillis + offsetMs).toISOString();
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Часть закрыта сервером или на этом устройстве (время вышло без сети, «End section»). */
export const partClosed = (stored: StoredMock, part: MockPart) => part.status === 'finished' || Boolean(stored.finishes[part.part]);

export type AttemptStage =
  | { kind: 'part'; part: MockPart }
  | { kind: 'expired'; part: MockPart }
  | { kind: 'between'; next: MockPart; previous?: MockPart }
  | { kind: 'done' };

/** Где человек: идущая часть, её время вышло, пауза перед следующей или пробник закончен. */
export function attemptStage(stored: StoredMock, nowMillis: number): AttemptStage {
  if (stored.attempt.finishedAt) return { kind: 'done' };
  const parts = stored.attempt.parts;
  const index = parts.findIndex((part) => !partClosed(stored, part));
  const part = parts[index];
  if (!part) return { kind: 'done' };
  if (part.status === 'active') return remainingSeconds(part, stored.offsetMs, nowMillis) > 0 ? { kind: 'part', part } : { kind: 'expired', part };
  const previous = parts[index - 1];
  return { kind: 'between', next: part, ...(previous && { previous }) };
}

/** Есть ли то, что сервер ещё не получил: ответы, текст эссе, конец части. */
export const hasPending = (stored: StoredMock) => stored.unsent.length > 0 || Boolean(stored.essay?.unsent) || Object.values(stored.finishes).some((finish) => !finish.sent);

/**
 * Ответы экрана секции после обновления копии на устройстве (сверка с сервером, другая вкладка); ключ — позиция.
 * Версия ответа — answeredAt: каждая правка получает новый. Экран показывал ответ прежней копии (before) — берётся ответ
 * новой (after): выбор с другого устройства, снятый сервером. Своя правка, которой в прежней копии не было, остаётся,
 * пока не ляжет в копию: число ещё набирается, запись в пути или не удалась — иначе она пропала бы с экрана.
 * replaced — позиции, где экран теперь показывает другой ответ (набор числа там больше не нужен).
 */
export function adoptAnswers(shown: Record<number, MockGivenAnswer>, before: Record<number, MockGivenAnswer>, after: Record<number, MockGivenAnswer>) {
  const answers = { ...shown };
  const replaced: number[] = [];
  for (const position of new Set([...Object.keys(before), ...Object.keys(after)].map(Number))) {
    const mine = shown[position]?.answeredAt;
    const next = after[position];
    if (mine !== before[position]?.answeredAt && mine !== next?.answeredAt) continue;
    if (next?.answeredAt !== mine) replaced.push(position);
    if (next) answers[position] = next; else delete answers[position];
  }
  return { answers, replaced };
}

/** Задание пробника в виде задания тренировки: рендереры общие, ключ и разбор — только у закрытой секции. */
export function examQuestion(item: MockItem): Question {
  const { review } = item;
  return { ...item.question, topicId: review?.topicId ?? '', topicTitle: review?.topicTitle ?? { ru: '', en: '' }, difficulty: review?.difficulty ?? 'medium',
    answer: review?.answer ?? [], ...(review?.numericAnswer && { numericAnswer: review.numericAnswer }),
    explanation: review?.explanation ?? { solution: { ru: '', en: '' }, options: [] } };
}
export const givenAnswer = (answer: MockGivenAnswer): GivenAnswer => ({ ...answer, dontKnow: false });

/** Отвечен — ответ полный по правилам формата: незаполненный пропуск TC ещё требует вернуться к вопросу. */
export function answered(item: MockItem, answer: MockGivenAnswer | undefined): boolean {
  const question = examQuestion(item);
  return Boolean(answer && answerFormat(question)?.isComplete(question, givenAnswer(answer)));
}

/** Ошибки для разбора — по проверке сервера: пропуск и «не успел» — неверно, как у ETS. */
export function mistakes(attempt: MockAttempt): { part: MockPartName; position: number }[] {
  return attempt.parts.flatMap((part) => (part.items ?? []).filter((item) => item.review && !item.review.correct).map((item) => ({ part: part.part, position: item.position })));
}

/** Слова — как у счётчика сервера: буквы и цифры, апостроф и дефис внутри слова. */
/** Слова как у сервера (countWords в mocks.go): буквы и цифры; дефис и апостроф — только внутри слова. */
export const countWords = (text: string) => text.split(/[^\p{L}\p{Nd}'’-]+/u)
  .map((token) => token.replace(/^['’-]+|['’-]+$/gu, '')).filter(Boolean).length;
