// Повтор очереди после отказа сервера — общий у тренировок, слов и пробника (#67): после сбоя (5xx, ответ не по договору)
// круг повторяется сам — 2 с, 4 с, 8 с… не реже раза в минуту, иначе ответы ждали бы события online или возврата на
// вкладку. Без сети и после 401 таймера нет: круг запускают событие online, возврат на вкладку и вход. 403 — права
// кончились: повтор раз в минуту получал бы тот же отказ бесконечно, запись ждёт следующего действия, входа или online.
// 429 и 503 с Retry-After — столько, сколько просит сервер (не дольше минуты): своя задержка короче его — снова отказ.
import { ApiError } from '@greprep/api-client';

export const RETRY_FIRST_MS = 2_000;
export const RETRY_MAX_MS = 60_000;
/** Запланировать run через ms; возвращает отмену. */
export type Later = (run: () => void, ms: number) => () => void;
export const LATER: Later = (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); };
/** Итог круга отправки: всё дошло; что-то отложено отказом сервера; круг прерван (нет сети, 401, смена владельца). */
export type Round = 'done' | 'later' | 'stop';

/**
 * Через сколько повторить запись, отложенную отказом failure, после failures неудачных кругов подряд; undefined — не
 * по таймеру (403).
 */
/** Нижняя граница паузы по Retry-After: секунда, как самый короткий заголовок нашего сервера. */
export const RETRY_AFTER_MIN_MS = 1_000;

export function retryDelay(failure: unknown, failures: number): number | undefined {
  if (failure instanceof ApiError && failure.status === 403) return undefined;
  if (failure instanceof ApiError && (failure.status === 429 || failure.status === 503) && failure.retryAfterMs !== undefined) {
    // Не меньше секунды — самого короткого Retry-After нашего сервера: «0» или дата в прошлом от прокси иначе дали бы
    // запросы подряд без паузы.
    return Math.max(RETRY_AFTER_MIN_MS, Math.min(RETRY_MAX_MS, failure.retryAfterMs));
  }
  return Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** failures);
}

/**
 * Повтор очереди одного хранилища. Отправка отмечает каждый отказ, отложивший запись (defer), конец круга — plan: новый
 * круг отменяет прежний повтор; всё дошло, нет сети, 401 или выход — повтора нет, а задержка снова с начала. Отложенные
 * записи круга повторяются по самой поздней задержке из тех, что ставят таймер: одна запись после 500 не ждёт минуту,
 * но и 503 с Retry-After не дёргается раньше срока.
 */
export class QueueRetry {
  private cancel: (() => void) | undefined;
  private failures = 0;
  private deferred: unknown[] = [];

  constructor(private readonly run: () => void, private readonly later: Later = LATER) {}

  /** Отказ сервера отложил запись в этом круге. */
  defer(failure: unknown): void { this.deferred.push(failure); }

  plan(round: Round): void {
    this.cancel?.();
    this.cancel = undefined;
    const deferred = this.deferred;
    this.deferred = [];
    if (round !== 'later') { this.failures = 0; return; }
    // Круг отложил запись, не назвав отказа, — обычная задержка.
    const delays = (deferred.length ? deferred : [undefined]).map((failure) => retryDelay(failure, this.failures))
      .filter((delay) => delay !== undefined);
    if (delays.length === 0) return;
    this.failures++;
    this.cancel = this.later(() => { this.cancel = undefined; this.run(); }, Math.max(...delays));
  }

  /** Выход, 401: запланированный повтор отменяется. */
  stop(): void { this.plan('stop'); }
}
