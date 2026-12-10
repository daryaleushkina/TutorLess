// Одно сохранение текста эссе по правилам условной записи (ревью s2b п. 4). Им пользуются экран эссе и отправка
// черновиков вне экрана (выход из аккаунта, вход того же человека), чтобы правила версий были в одном месте.
import { saveEssay, schemas, type EssaySaved } from '@greprep/api-client';
import { essayDrafts } from './drafts';

/** Итог: saved — дошло (версия есть только у записи с If-Match), failure — отказ или сеть; 412 essay_revision_conflict — на сервере уже другая версия. */
export type DraftSaveResult = { saved: EssaySaved; failure?: undefined } | { saved?: undefined; failure: unknown };

/**
 * base — версия сервера, поверх которой набран текст: с ней уходит If-Match; без неё (черновик до версий, откаченный
 * сервер) — по-старому, без условия, и сервер оставит самый поздний текст по savedAt. До ответа текст помечен «в пути»
 * (essayDrafts.sending): ответ потерялся — при открытии эссе это своё сохранение, а не другое устройство. Дошло —
 * черновик узнаёт версию (essayDrafts.sent). 412 черновик не трогает: при открытии эссе человек увидит выбор версии.
 * Одно эссе — не больше одного сохранения разом: экран шлёт свои по очереди, а пока он открыт, шлют через него.
 */
export async function saveDraft(owner: string, essayId: string, text: { body: string; savedAt: string }, base: number | undefined,
  keepalive = false): Promise<DraftSaveResult> {
  const match = base === undefined ? undefined : { 'If-Match': `"${base}"` };
  essayDrafts.sending(owner, essayId, text.body, base);
  let saved: EssaySaved | undefined;
  try {
    // У сохранения два ответа — 200 с версией (с If-Match) и 204 (без него или откаченный сервер): схему ответа
    // генератор тогда не подставляет, и без неё тело 200 не читалось бы. 204 — undefined (http.ts).
    saved = await saveEssay(essayId, text, { keepalive, headers: match, schema: schemas.EssaySaved }) as EssaySaved | undefined;
  } catch (failure) {
    return { failure };
  }
  essayDrafts.sent(owner, essayId, text, saved?.revision);
  return { saved: saved ?? {} };
}
