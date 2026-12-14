// Свой fetch для сгенерированного клиента (orval.config.ts, mutator): один на все запросы веба и админки.
//
// Что он гарантирует экранам:
//   • ответ проверен по схеме договора (Zod) — в экран не попадёт то, чего договор не обещал;
//   • любая неудача — ApiError с понятным видом: нет сети, сервер ответил кодом из договора, ответ не по
//     договору. Экран показывает текст по виду и коду, а не message сервера (api/openapi.yaml, Error);
//   • id запроса (X-Request-Id) последнего ответа запоминается — его кладёт отчёт об ошибке клиента;
//   • токен мини-аппа добавляется сам (configureHttp), сайт ходит с кукой — она уходит сама.
import { Error as ErrorSchema } from './generated/model/index.zod';

/** Схема ответа, которую передаёт сгенерированный код (includeZodSchemaInArguments). */
interface ResponseSchema {
  safeParse(data: unknown): { success: true; data: unknown } | { success: false; error: { message: string } };
}

export type ApiErrorKind =
  /** До сервера не дошли или ответ оборвался: «Нет сети». */
  | 'network'
  /** Сервер ответил ошибкой из договора: code — машинный код (unauthorized, forbidden, …). */
  | 'server'
  /** Ответ не по договору: сломанный JSON при 4xx/5xx или тело не прошло схему. */
  | 'contract';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number;
  readonly code: string;
  readonly requestId: string | undefined;
  /** Под каким токеном ушёл запрос (configureHttp, getAuthTag): поздний 401 от старого токена — не повод входить заново. */
  readonly authTag: number | undefined;
  /** Только у essay_meta_text: найденная служебная пометка, как её написал человек (Error.fragment). */
  readonly fragment: string | undefined;
  /**
   * Через сколько повторить, по заголовку Retry-After (у 429 и 503 по договору): очередь ответов ждёт столько, а не свою
   * задержку (#67). Нет заголовка или его не разобрать — undefined.
   */
  readonly retryAfterMs: number | undefined;

  constructor(
    kind: ApiErrorKind,
    opts: { status?: number; code?: string; requestId?: string; message: string; cause?: unknown; authTag?: number; fragment?: string; retryAfterMs?: number },
  ) {
    super(opts.message, { cause: opts.cause });
    this.name = 'ApiError';
    this.kind = kind;
    this.status = opts.status ?? 0;
    this.code = opts.code ?? kind;
    this.requestId = opts.requestId;
    this.authTag = opts.authTag;
    this.fragment = opts.fragment;
    this.retryAfterMs = opts.retryAfterMs;
  }
}

/**
 * Retry-After по RFC 9110 §10.2.3: целые секунды или дата HTTP. Дата в прошлом — 0 (повторить сразу); иное — undefined.
 * Сервер шлёт секунды; дата — от прокси.
 */
function retryAfterMs(header: string | null, nowMillis = Date.now()): number | undefined {
  if (header === null) return undefined;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  // Дата HTTP начинается с дня недели (IMF-fixdate и устаревшие формы): «-5», «1.5» и пустое — не даты.
  if (!/^[A-Za-z]/.test(value)) return undefined;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - nowMillis);
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

interface HttpConfig {
  /** Токен сессии мини-аппа (в памяти). null — запрос без Authorization. */
  getToken: () => string | null;
  /** Номер текущего токена: меняется с каждым входом и сбросом, попадает в ApiError.authTag. */
  getAuthTag: () => number;
  /** Адрес API; пусто — тот же сайт (в разработке запросы проксирует Vite, в бою — Caddy). */
  baseUrl: string;
  /**
   * Кука сайта: same-origin на сайте; omit в мини-аппе — там вход только по Bearer, а кука из общего хранилища
   * WebView может принадлежать другому аккаунту сайта (и в окне, пока токена нет: вход заново, сбой входа).
   */
  credentials: RequestCredentials;
  /**
   * Заголовки каждого запроса (веб — X-Training-Capabilities, как у Android и Apple): забытый в новом вызове заголовок
   * сервер молча понял бы как «четыре старых типа». Заголовок самого вызова главнее.
   */
  headers: Record<string, string>;
}

const config: HttpConfig = { getToken: () => null, getAuthTag: () => 0, baseUrl: '', credentials: 'same-origin', headers: {} };

/**
 * Срок одного запроса вместе с телом ответа. На мобильной сети соединение часто не рвётся, а замирает (в том
 * числе при блокировках): без срока экран висел бы в загрузке, а повтор «нет сети» не срабатывал бы.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Сигнал запроса со сроком. Свой, а не AbortSignal.any и AbortSignal.timeout: первого нет в WebView iOS до 17.4.
 * Срок обрывает запрос с TimeoutError, отмена экраном — с её собственной причиной (AbortError).
 */
function withDeadline(signal: AbortSignal | null | undefined, ms: number): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('request timed out', 'TimeoutError')), ms);
  const forward = () => controller.abort(signal?.reason);
  if (signal?.aborted) forward();
  else signal?.addEventListener('abort', forward, { once: true });
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    },
  };
}
let lastRequestId: string | undefined;

export function configureHttp(next: Partial<HttpConfig>): void {
  Object.assign(config, next);
}

/** X-Request-Id последнего ответа сервера — для отчёта об ошибке клиента. */
export function lastSeenRequestId(): string | undefined {
  return lastRequestId;
}

/**
 * binary — ответ не JSON, а файл (озвучка слов, GET /api/words/audio): тело приходит Blob, ошибки — как у остальных
 * запросов, телом договора. Ответ-файл узнаётся и сам, по Content-Type (audio/*, image/*, octet-stream): сгенерированная
 * функция договора флага не передаёт; binary нужен, только чтобы заранее попросить файл (Accept).
 */
type HttpInit = RequestInit & {
  schema?: ResponseSchema;
  binary?: boolean;
  /**
   * Свой срок операции вместо REQUEST_TIMEOUT_MS — для тех, что по договору отвечают дольше: оценка эссе моделью идёт
   * 10–30 с, сервер ждёт модель до 75 с (обзор 10.12.2026; приложения Android и Apple ждут 90–100 с).
   */
  deadlineMs?: number;
};

/** Сегмент «.» или «..» (в том числе закодированный): браузер схлопнул бы его в соседний адрес API. */
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;

export async function http<T>(url: string, init: HttpInit = {}): Promise<T> {
  const { schema, binary = false, deadlineMs = REQUEST_TIMEOUT_MS, ...request } = init;
  // Параметр пути, пришедший из адреса страницы (`/exam/essay/..%2Fme`), не должен увести запрос с куки или токеном
  // человека на другой адрес API (client-side path traversal, обзор 10.12.2026). Маршруты и так проверяют id.
  if ((url.split('?')[0] ?? '').split('/').some((segment) => DOT_SEGMENT.test(segment))) {
    throw new ApiError('contract', { code: 'bad_path', message: `${url}: dot segment in the request path` });
  }
  const headers = new Headers(config.headers);
  new Headers(request.headers).forEach((value, name) => headers.set(name, value));
  headers.set('Accept', binary ? '*/*' : 'application/json');
  const token = config.getToken();
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);

  const deadline = withDeadline(request.signal, deadlineMs);
  try {
    // С Bearer кука сайта не нужна и вредна: в общем хранилище WebView она может принадлежать другому аккаунту.
    const fetchInit: RequestInit = { ...request, headers, signal: deadline.signal, credentials: token ? 'omit' : config.credentials };
    return await send<T>(url, fetchInit, { schema, binary, authTag: config.getAuthTag() });
  } finally {
    deadline.done();
  }
}

/**
 * Шаг запроса, который может оборваться (сам fetch, чтение тела): отмена экраном пробрасывается как есть — TanStack
 * Query её проглотит, всё остальное (нет сети, срок, обрыв) — «нет сети» с понятным сообщением.
 */
async function orNetwork<T>(step: Promise<T>, message: string, status?: number, requestId?: string): Promise<T> {
  try {
    return await step;
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiError('network', { status, requestId, message, cause });
  }
}

async function send<T>(url: string, init: RequestInit, opts: { schema: ResponseSchema | undefined; binary: boolean; authTag: number }): Promise<T> {
  const { schema, binary, authTag } = opts;
  const res = await orNetwork(fetch(config.baseUrl + url, init), `${init.method ?? 'GET'} ${url}: network error`);
  const requestId = res.headers.get('X-Request-Id') ?? undefined;
  if (requestId) lastRequestId = requestId;

  // Файл — только там, где договор не обещал JSON (озвучка: схемы у ответа нет) или его попросили явно: заглушка прокси
  // или портала Wi-Fi с картинкой 200 на запрос данных не должна попасть в экран в обход схемы (обзор 10.12.2026).
  const type = res.headers.get('Content-Type') ?? '';
  if (res.ok && (binary || !schema && /^(audio|image)\/|^application\/octet-stream/.test(type))) {
    return await orNetwork(res.blob(), `${url}: body interrupted`, res.status, requestId) as T;
  }

  const text = await orNetwork(res.text(), `${url}: body interrupted`, res.status, requestId);
  if (!res.ok) throw serverError(res.status, text, requestId, url, authTag, retryAfterMs(res.headers.get('Retry-After')));

  // 204 — успех без тела (выход, отчёт об ошибке). Тело у ответа, который договор описал без тела, не читаем.
  if (res.status === 204 || !schema) return undefined as T;

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (cause) {
    // 200 с оборванным или пустым телом — это обрыв связи, а не пустой успех (docs/HANDOFF.md, «Клиент»).
    throw new ApiError('network', { status: res.status, requestId, message: `${url}: truncated JSON`, cause });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError('contract', { status: res.status, requestId, message: `${url}: response does not match the contract: ${parsed.error.message}` });
  }
  // Тип T сгенерирован из той же схемы, по которой ответ только что проверен.
  return parsed.data as T;
}

function serverError(status: number, text: string, requestId: string | undefined, url: string, authTag: number, retryAfter: number | undefined): ApiError {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const parsed = ErrorSchema.safeParse(body);
  if (!parsed.success) {
    // 502 от Caddy при выкладке, HTML-страница прокси и т. п.: кода из договора нет.
    return new ApiError(status >= 500 ? 'server' : 'contract', {
      status,
      requestId,
      code: status >= 500 ? 'internal' : 'bad_response',
      message: `${url}: ${status} without a contract error body`,
      authTag,
      ...(retryAfter !== undefined && { retryAfterMs: retryAfter }),
    });
  }
  return new ApiError('server', {
    status,
    code: parsed.data.code,
    requestId: parsed.data.requestId || requestId,
    message: `${url}: ${status} ${parsed.data.code}: ${parsed.data.message}`,
    authTag,
    ...(parsed.data.fragment !== undefined && { fragment: parsed.data.fragment }),
    ...(retryAfter !== undefined && { retryAfterMs: retryAfter }),
  });
}

/**
 * Тип ошибки для сгенерированных хуков (Orval берёт его из mutator): любой отказ запроса — ApiError, тело
 * ошибки договора уже разобрано в его code и requestId.
 */
export type ErrorType<_Body> = ApiError;
