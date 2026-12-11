import { schemas } from '@greprep/api-client';
import { z } from 'zod';

export const REPORT_TEXT_MAX = 2000;
// maxLength в договоре считает символы Unicode; обычный string.max считает единицы UTF-16.
export const questionReportSchema = schemas.QuestionReport.omit({ text: true }).extend({
  text: z.string().refine((text) => Array.from(text).length <= REPORT_TEXT_MAX).optional(),
});
export const reportDraftSchema = questionReportSchema.pick({ kind: true, text: true }).partial().strict();
export type ReportDraft = z.infer<typeof reportDraftSchema>;
export const pendingReportSchema = z.object({ id: z.uuid(), questionId: z.uuid(), report: questionReportSchema, order: z.number().int().nonnegative().default(0) });
export type PendingReport = z.infer<typeof pendingReportSchema>;

/** Ответы и весь разбор остаются на устройстве: начатой тренировке сеть уже не нужна. */
export const storedTrainingSchema = z.object({
  session: schemas.TrainingSession,
  startedAtMillis: z.number().int(),
  answers: z.record(z.string(), schemas.GivenAnswer),
  drafts: z.record(z.string(), z.array(z.string())).optional(),
  // Не меняет устройство IndexedDB: старые записи без отметок всё ещё читаются.
  editedAt: z.record(z.string(), z.number().nonnegative()).optional(),
  // Когда сессию взяли с сервера (история «Прогресса»): уборка не удаляет её, пока ответов здесь ещё нет.
  openedAtMillis: z.number().int().nonnegative().optional(),
  unsent: z.array(z.number().int().nonnegative()),
  position: z.number().int().nonnegative(),
  practiceReturnPosition: z.number().int().nonnegative().optional(),
  finish: schemas.TrainingFinish.optional(),
  finishSent: z.boolean(),
  timeoutSeen: z.boolean().optional(),
}).refine((t) => t.position < t.session.items.length &&
  t.session.items.every((item, index) => item.position === index) &&
  Object.entries(t.answers).every(([key, answer]) => key === String(answer.position) && answer.position < t.session.items.length) &&
  Object.keys(t.drafts ?? {}).every((key) => t.session.items.some((item) => String(item.position) === key)) &&
  Object.keys(t.editedAt ?? {}).every((key) => t.session.items.some((item) => String(item.position) === key)) &&
  (t.practiceReturnPosition === undefined || t.session.mode === 'practice' && t.practiceReturnPosition < t.session.items.length) &&
  t.unsent.every((position) => t.answers[String(position)] !== undefined), 'invalid stored positions');

export type StoredTraining = z.infer<typeof storedTrainingSchema>;

/**
 * Начало сессии по часам устройства: startedAt сервера с поправкой serverNow − время получения ответа (api/openapi.yaml,
 * TrainingSession.serverNow; так же у пробника, MockAttempt.serverNow). Таймер «Проверки» считает устройство, и часы,
 * которые спешат или отстают, иначе съели бы или добавили время. Без serverNow (ответ старого сервера) — startedAt как есть.
 */
export function deviceStartedAt(session: Pick<StoredTraining['session'], 'startedAt' | 'serverNow'>, receivedAtMillis: number): number {
  return Date.parse(session.startedAt) - (session.serverNow ? Date.parse(session.serverNow) - receivedAtMillis : 0);
}

export function storedTraining(session: StoredTraining['session'], startedAtMillis: number): StoredTraining {
  return storedTrainingSchema.parse({ session, startedAtMillis,
    answers: Object.fromEntries(session.items.flatMap((item) => item.answer ? [[String(item.position), item.answer]] : [])),
    unsent: [], position: 0, finishSent: Boolean(session.finishedAt),
    ...(session.finishedAt && { finish: { finishedAt: session.finishedAt, timedOut: session.timedOut ?? false } }),
  });
}
