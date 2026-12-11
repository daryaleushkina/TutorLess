// «Выйти» стирает устройство: тренировки, занятия словами, пробники и черновики эссе. Неотправленное сначала уходит на
// сервер, а не вышло — человек решает сам (4а п. 19, решение Даши 10.12.2026: «Отправить, иначе спросить»).
import { essayDrafts } from '../essay/drafts';
import { deliverDrafts } from '../essay/save';
import { reportError } from '../errors/report';
import { wordRepository } from '../learn/repository';
import { mockRepository } from '../mock/repository';
import { trainingRepository } from '../training/repository';
import { addUnsent, NOTHING_UNSENT, type Unsent } from '../unsent';

/** Сколько «Выйти» ждёт отправки: дольше человек решит, что кнопка не работает. Запросы дойдут и позже, если успеют. */
export const SEND_BEFORE_SIGN_OUT_MS = 5_000;

/**
 * Неотправленное этого человека на устройстве — во всех хранилищах. undefined — посчитать не удалось (IndexedDB не
 * читается): «ничего» тут сказать нельзя, решает экран.
 */
export async function unsentOnDevice(owner: string): Promise<Unsent | undefined> {
  let counts: Unsent[];
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Подсчёт — с тем же сроком, что и отправка: IndexedDB, которая не отвечает (WebKit), не должна навсегда занять «Выйти».
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DOMException('unsent count timed out', 'TimeoutError')), SEND_BEFORE_SIGN_OUT_MS); });
  try {
    counts = await Promise.race([Promise.all([trainingRepository.unsent(), wordRepository.unsent(), mockRepository.unsent()]), late]);
  } catch (error) {
    // Только имя ошибки: сообщение IndexedDB может процитировать запись (как у хранилищ тренировок и эссе).
    reportError(new Error(`unsent count failed: ${error instanceof Error ? error.name : typeof error}`));
    return undefined;
  } finally {
    clearTimeout(timer);
  }
  return counts.reduce(addUnsent, { ...NOTHING_UNSENT, essays: essayDrafts.unsent(owner).length });
}

/**
 * Отправить очереди тренировок, слов (отметки «Уже знаю» — без окна отмены: человек уходит), пробника и черновики эссе
 * этого человека. Черновик — по правилам версий экрана эссе (deliverDrafts): безнадёжный стирается, разошедшийся с другим
 * устройством остаётся до выбора версии, остальные уходят с keepalive — переживут и закрытие вкладки после выхода. Ждёт
 * не дольше срока; отказы не бросает — что осталось, покажет повторный подсчёт.
 */
export async function sendUnsent(owner: string, deadlineMs = SEND_BEFORE_SIGN_OUT_MS): Promise<void> {
  const all = Promise.allSettled([trainingRepository.sync(), wordRepository.releaseKnown().then(() => wordRepository.sync()), mockRepository.sync(),
    deliverDrafts(owner, true)]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([all, new Promise<void>((resolve) => { timer = setTimeout(resolve, deadlineMs); })]);
  clearTimeout(timer);
}
