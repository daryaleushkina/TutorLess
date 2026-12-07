import { schemas, type MockPartName } from '@greprep/api-client';
import { z } from 'zod';

/** Предел текста эссе — как у сервера (MockEssay.body, 20 000 знаков): длиннее поле не принимает. */
export const ESSAY_MAX_LENGTH = 20_000;

/** Ключ ответа в хранилище: часть и позиция — у каждой секции своя нумерация с нуля. */
export const answerKey = (part: MockPartName, position: number) => `${part}/${position}`;
const keyPattern = /^(essay|verbal1|verbal2|quant1|quant2)\/(0|[1-9]\d?)$/;

/**
 * Попытка на устройстве: последний ответ сервера и то, что человек сделал здесь и сервер ещё не подтвердил.
 * Секция приходит целиком при старте, поэтому без сети вопрос, таймер и ответы работают сами (решение Даши 07.12.2026).
 */
export const storedMockSchema = z.object({
  attempt: schemas.MockAttempt,
  // Поправка к часам устройства: serverNow − Date.now() в момент ответа. Таймер и время ответов — по часам сервера.
  offsetMs: z.number(),
  answers: z.record(z.string().regex(keyPattern), schemas.MockGivenAnswer),
  unsent: z.array(z.string().regex(keyPattern)),
  // Сколько человек уже провёл на вопросе до текущего показа: elapsedMs ответа — всё время на вопросе.
  elapsed: z.record(z.string().regex(keyPattern), z.number().int().nonnegative()),
  // Открытый вопрос каждой секции: при возврате — тот же вопрос (решение Даши 07.12.2026).
  positions: z.partialRecord(schemas.MockPartName, z.number().int().nonnegative()),
  essay: z.object({ body: z.string().max(ESSAY_MAX_LENGTH), savedAt: z.iso.datetime({ offset: true }), unsent: z.boolean() }).optional(),
  // Конец части на устройстве: время вышло без сети или «End section» — уходит очередью после ответов части.
  finishes: z.partialRecord(schemas.MockPartName, z.object({ finishedAt: z.iso.datetime({ offset: true }), timedOut: z.boolean(), sent: z.boolean() })),
  openedAt: z.number().int().nonnegative(),
}).refine((m) => m.unsent.every((key) => m.answers[key] !== undefined), 'unsent answer missing');

export type StoredMock = z.infer<typeof storedMockSchema>;

export function storedMock(attempt: StoredMock['attempt'], receivedAt: number): StoredMock {
  return storedMockSchema.parse({ attempt, offsetMs: Date.parse(attempt.serverNow) - receivedAt, answers: answersOf(attempt),
    unsent: [], elapsed: {}, positions: {}, finishes: {}, openedAt: receivedAt, ...essayOf(attempt) });
}

function answersOf(attempt: StoredMock['attempt']): StoredMock['answers'] {
  return Object.fromEntries(attempt.parts.flatMap((part) => (part.items ?? []).flatMap((item) => item.answer ? [[answerKey(part.part, item.position), item.answer]] : [])));
}

function essayOf(attempt: StoredMock['attempt']): Pick<StoredMock, 'essay'> {
  const essay = attempt.parts.find((part) => part.part === 'essay')?.essay;
  return essay?.savedAt ? { essay: { body: essay.body, savedAt: essay.savedAt, unsent: false } } : {};
}

/**
 * Новый ответ сервера поверх копии устройства. Неотправленное здесь остаётся: сервер хранит самый поздний ответ, и
 * очередь дойдёт. Остальное — как у сервера: ответ другого устройства или отброшенный после конца времени.
 * Конец части, который сервер уже знает, отправлять не нужно.
 */
export function absorb(local: StoredMock, attempt: StoredMock['attempt'], receivedAt: number): StoredMock {
  const server = answersOf(attempt);
  const answers = { ...server };
  for (const key of local.unsent) answers[key] = local.answers[key]!;
  const finishes = { ...local.finishes };
  for (const part of attempt.parts) {
    const finish = finishes[part.part];
    if (part.status === 'finished' && finish) finishes[part.part] = { ...finish, sent: true };
  }
  const essay = local.essay?.unsent ? { essay: local.essay } : essayOf(attempt);
  const next: StoredMock = { ...local, attempt, offsetMs: Date.parse(attempt.serverNow) - receivedAt, answers, finishes };
  delete next.essay;
  return { ...next, ...essay };
}
