import { schemas, type WordSession } from '@greprep/api-client';
import { z } from 'zod';
import { attemptKey } from './plan';

const entrySchema = z.object({ position: z.number().int().nonnegative(), attempt: z.number().int().positive() }).strict();

/**
 * Занятие целиком на устройстве (как тренировка, training/model.ts): карточки и шаги с ключами, попытки, отметки
 * «Уже знаю», пройденные знакомства и очередь отправки. Начатому занятию сеть уже не нужна.
 */
export const storedWordSessionSchema = z.object({
  // Попытки и отметки сервера переносятся в attempts и known; в снимке сессии их не храним.
  session: schemas.WordSession,
  startedAtMillis: z.number().int(),
  attempts: z.record(z.string(), schemas.WordAnswerResult),
  unsent: z.array(z.string()),
  known: z.record(z.string(), z.string()),
  unsentKnown: z.array(z.string()),
  // «Уже знаю», которое ещё можно вернуть (плашка «Слово убрано · Вернуть», решение Даши 07.12.2026): в очередь серверу
  // отметка встаёт, когда окно отмены прошло, человек ушёл из занятия или начал новое. Старые записи без поля читаются.
  heldKnown: z.array(z.string()).default([]),
  // «Уже знаю», поставленное здесь, когда занятие уже закончили на другом устройстве: сервер его примет (решение о слове),
  // но итог занятия оно не меняет, поэтому в known законченной копии не входит. Слово → время отметки.
  lateKnown: z.record(z.string(), z.string()).default({}),
  seen: z.array(z.number().int().nonnegative()),
  showing: entrySchema.optional(),
  // Когда с занятием работали последний раз: уборка оставляет незаконченное, с которым работали последним.
  touchedAtMillis: z.number().int().nonnegative(),
  finish: schemas.WordSessionFinish.optional(),
  finishSent: z.boolean(),
  // Итог сервера после конца: он главнее посчитанного на устройстве (сервер мог принять ответы другого устройства). У
  // занятия, законченного на сервере до того, как копия пришла сюда (session.finishedAt), итог — только серверный.
  summary: schemas.WordSessionSummary.optional(),
}).strict().refine((s) => {
  const { steps, words } = s.session;
  const step = (position: number) => steps[position];
  return steps.every((item, index) => item.position === index) &&
    Object.entries(s.attempts).every(([key, a]) => key === attemptKey(a.position, a.attempt) && step(a.position) !== undefined && step(a.position)!.kind !== 'intro') &&
    s.unsent.every((key) => s.attempts[key] !== undefined) &&
    Object.keys(s.known).every((id) => words.some((w) => w.id === id && w.isNew)) &&
    s.unsentKnown.every((id) => s.known[id] !== undefined) &&
    s.heldKnown.every((id) => s.known[id] !== undefined && !s.unsentKnown.includes(id)) &&
    Object.keys(s.lateKnown).every((id) => words.some((w) => w.id === id && w.isNew) && s.known[id] === undefined) &&
    s.seen.every((position) => step(position)?.kind === 'intro') &&
    (s.showing === undefined || step(s.showing.position) !== undefined);
}, 'invalid stored word session');

export type StoredWordSession = z.infer<typeof storedWordSessionSchema>;

/**
 * Запись с ответа сервера: новое занятие (start) или чужое для устройства (load). Попытки и отметки, дошедшие до
 * сервера, — уже отправленные. Знакомство считается пройденным, если после него на что-то уже ответили: на другом
 * устройстве человек его прошёл, а сервер знакомства не хранит (на них не отвечают). Законченное на сервере занятие
 * приходит без итога: конец повторяется (он идемпотентен и отдаёт тот же итог), поэтому finishSent пока false.
 */
export function storedWordSession(session: WordSession, startedAtMillis: number, touchedAtMillis = startedAtMillis): StoredWordSession {
  const attempts = Object.fromEntries(session.answers.map((a) => [attemptKey(a.position, a.attempt), a]));
  const answered = session.answers.map((a) => a.position);
  const seen = session.steps.filter((s) => s.kind === 'intro' && answered.some((position) => position > s.position)).map((s) => s.position);
  return storedWordSessionSchema.parse({
    session: { ...session, answers: [], known: [] }, startedAtMillis, attempts, unsent: [],
    known: Object.fromEntries(session.known.map((k) => [k.wordId, k.markedAt])), unsentKnown: [], heldKnown: [], lateKnown: {}, seen, touchedAtMillis,
    ...(session.finishedAt && { finish: { finishedAt: session.finishedAt } }), finishSent: false,
  });
}
