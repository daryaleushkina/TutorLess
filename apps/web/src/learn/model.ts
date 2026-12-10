import { schemas, type WordSession } from '@greprep/api-client';
import { z } from 'zod';
import { attemptKey, ungraded } from './plan';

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
  // Пройденные шаги без ответа: знакомство (W10, «Дальше» или «Уже знаю») и «сказать вслух» (W15–W16: узнали,
  // «Пропустить», «Не могу говорить сейчас» или распознавания нет).
  seen: z.array(z.number().int().nonnegative()),
  // Переключатели старта W9, с которыми занятие начато: со звуком — кнопки «послушать» и звук сам на знакомстве и в
  // диктанте (решение Даши 09.12.2026); с микрофоном — шаги «сказать вслух». Старые записи без полей — без звука.
  sound: z.boolean().default(false),
  microphone: z.boolean().default(false),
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
    Object.entries(s.attempts).every(([key, a]) => key === attemptKey(a.position, a.attempt) && step(a.position) !== undefined && !ungraded(step(a.position)!.kind)) &&
    s.unsent.every((key) => s.attempts[key] !== undefined) &&
    Object.keys(s.known).every((id) => words.some((w) => w.id === id && w.isNew)) &&
    s.unsentKnown.every((id) => s.known[id] !== undefined) &&
    s.heldKnown.every((id) => s.known[id] !== undefined && !s.unsentKnown.includes(id)) &&
    Object.keys(s.lateKnown).every((id) => words.some((w) => w.id === id && w.isNew) && s.known[id] === undefined) &&
    s.seen.every((position) => { const kind = step(position)?.kind; return kind !== undefined && ungraded(kind); }) &&
    (s.showing === undefined || step(s.showing.position) !== undefined);
}, 'invalid stored word session');

export type StoredWordSession = z.infer<typeof storedWordSessionSchema>;

/**
 * Запись с ответа сервера: новое занятие (start) или чужое для устройства (load). Попытки и отметки, дошедшие до
 * сервера, — уже отправленные. Знакомство и «сказать вслух» считаются пройденными, если после них на что-то уже
 * ответили: на другом устройстве человек их прошёл, а сервер их не хранит (на них не отвечают). Законченное на сервере
 * занятие приходит без итога: конец повторяется (он идемпотентен и отдаёт тот же итог), поэтому finishSent пока false.
 * flags — переключатели старта; у занятия с другого устройства их нет, и они выводятся: звук — по диктанту или озвучке
 * карточек (без звука на старте устройство всё равно не прочь послушать), «сказать вслух» — по его шагам.
 */
export function storedWordSession(session: WordSession, startedAtMillis: number, touchedAtMillis = startedAtMillis,
  flags: { sound: boolean; microphone: boolean } = {
    // Звук — по озвучке в карточках или диктанту: занятие со звуком могло обойтись без диктанта (одно новое слово).
    sound: session.steps.some((s) => s.kind === 'dictation') || session.words.some((w) => w.audioKey !== undefined),
    microphone: session.steps.some((s) => s.kind === 'speak'),
  }): StoredWordSession {
  const attempts = Object.fromEntries(session.answers.map((a) => [attemptKey(a.position, a.attempt), a]));
  const answered = session.answers.map((a) => a.position);
  const seen = session.steps.filter((s) => ungraded(s.kind) && answered.some((position) => position > s.position)).map((s) => s.position);
  return storedWordSessionSchema.parse({
    session: { ...session, answers: [], known: [] }, startedAtMillis, attempts, unsent: [],
    known: Object.fromEntries(session.known.map((k) => [k.wordId, k.markedAt])), unsentKnown: [], heldKnown: [], lateKnown: {}, seen, touchedAtMillis, ...flags,
    ...(session.finishedAt && { finish: { finishedAt: session.finishedAt } }), finishSent: false,
  });
}
