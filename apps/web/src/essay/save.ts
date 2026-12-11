// Одно сохранение текста эссе по правилам условной записи (ревью s2b п. 4). Им пользуются экран эссе и отправка
// черновиков вне экрана (выход из аккаунта, вход того же человека), чтобы правила версий были в одном месте.
import { getEssay, isApiError, saveEssay, schemas, type Essay, type EssaySaved } from '@greprep/api-client';
import { reportError } from '../errors/report';
import { isNetworkError } from '../offline';
import { essayDrafts, openDraft, type Draft } from './drafts';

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

/** Что стало с черновиком вне экрана: дошёл, стёрт как безнадёжный или остался на устройстве. */
export type Delivery = 'sent' | 'dropped' | 'kept';

/**
 * Неотправленный черновик вне экрана эссе («Выйти», вход того же человека): сначала свежий текст сервера, потом те же
 * правила, что у экрана при открытии (openDraft). Эссе нет (404) или уже оценено, на сервере тот же текст или новее —
 * черновик не уйдёт никогда, и его место в уборке, а не в «не отправлено» при каждом выходе. Другое устройство записало
 * свою версию — черновик остаётся: версию человек выбирает на экране эссе (решение Даши 10.12.2026). Иначе — сохранение
 * поверх той версии сервера, с которой черновик сверился. Сеть или отказ сервера — черновик как был.
 */
export async function deliverDraft(owner: string, essayId: string, draft: Draft, keepalive = false): Promise<Delivery> {
  let server: Essay | undefined;
  let failure: unknown;
  try {
    server = await getEssay(essayId);
  } catch (error) {
    failure = error;
  }
  // Пока шёл запрос, черновик могли стереть («Выйти и удалить» — и даже войти снова) или набрать новее в соседней
  // вкладке: прочитанный уже не тот, и ни слать его, ни стирать нельзя (внешнее ревью).
  const now = essayDrafts.get(owner, essayId);
  if (now?.body !== draft.body || now.savedAt !== draft.savedAt) return 'kept';
  if (!server) {
    if (isApiError(failure) && failure.code === 'not_found') return drop(owner, essayId, draft);
    unexpected(failure);
    return 'kept';
  }
  if (server.evaluation) return drop(owner, essayId, draft);
  const { state, base } = openDraft(draft, server);
  if (state === 'server') return drop(owner, essayId, draft);
  if (state === 'conflict') return 'kept';
  const result = await saveDraft(owner, essayId, { body: draft.body, savedAt: draft.savedAt }, base, keepalive);
  if (result.saved) return 'sent';
  // 412 — другое устройство успело между чтением и записью: выбор версии — на экране эссе.
  if (!(isApiError(result.failure) && result.failure.code === 'essay_revision_conflict')) unexpected(result.failure);
  return 'kept';
}

/** Экран письма держит этот замок (shared), пока открыт: свой черновик он шлёт сам, а досылка такое эссе пропускает. */
export const ESSAY_EDITOR_LOCK_PREFIX = 'greprep-essay-editor-';

/**
 * Все неотправленные черновики человека — по одному: у эссе не больше одного сохранения разом (saveDraft), а keepalive
 * браузер ограничивает 64 КБ на все запросы в пути — эссе до 20 000 знаков по очереди в них укладываются, разом — нет.
 * Эссе, открытое на экране письма (здесь или в соседней вкладке), пропускается: черновик — его набор, и шлёт его экран
 * со своей версией. Фон поднял бы версию под ним, и следующее сохранение экрана получило бы 412 — ложную плашку
 * «изменено на другом устройстве» (внешнее ревью). Без Web Locks — как раньше, без этой проверки.
 */
export async function deliverDrafts(owner: string, keepalive = false, locks: LockManager | null | undefined = globalThis.navigator?.locks): Promise<Delivery[]> {
  const done: Delivery[] = [];
  for (const { id, draft } of essayDrafts.unsent(owner)) {
    const deliver = () => deliverDraft(owner, id, draft, keepalive);
    done.push(locks ? await locks.request(`${ESSAY_EDITOR_LOCK_PREFIX}${id}`, { ifAvailable: true }, (lock) => lock ? deliver() : 'kept' as const) : await deliver());
  }
  return done;
}

/** Держать замок экрана письма, пока он открыт; вернуть — отпустить. Без Web Locks — ничего (как в deliverDrafts). */
export function holdEditorLock(essayId: string, locks: LockManager | null | undefined = globalThis.navigator?.locks): () => void {
  if (!locks) return () => {};
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  // Фон: замок не взялся — досылка просто не узнает об открытом экране, как без Web Locks.
  locks.request(`${ESSAY_EDITOR_LOCK_PREFIX}${essayId}`, { mode: 'shared' }, () => held).catch(() => {});
  return release;
}

/** Безнадёжный черновик — в уборку, и только он сам: сверка с записью — ещё раз, в момент удаления (discard). */
function drop(owner: string, essayId: string, draft: Draft): Delivery {
  essayDrafts.discard(owner, essayId, draft);
  return 'dropped';
}

/**
 * Черновик, который сервер отвергает не из-за сети и не из-за версии, так и висел бы «не отправлено» молча — в отчёт,
 * только статус и код: текст эссе в отчёт не попадает. 401 — сессия кончилась, вход разберётся сам.
 */
function unexpected(failure: unknown): void {
  if (isNetworkError(failure) || isApiError(failure) && failure.status === 401) return;
  const what = isApiError(failure) ? `${failure.status} ${failure.code}` : failure instanceof Error ? failure.name : typeof failure;
  reportError(new Error(`essay draft delivery failed: ${what}`));
}
