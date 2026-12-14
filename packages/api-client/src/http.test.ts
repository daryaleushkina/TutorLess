import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { getGetEssayUrl, getGetWordSessionUrl } from './generated/api';
import { ApiError, configureHttp, http, isApiError, lastSeenRequestId, REQUEST_TIMEOUT_MS } from './http';

const Thing = z.object({ id: z.string() });

function respond(status: number, body: string, headers: Record<string, string> = {}) {
  return vi.fn(async (_url: string, _init?: RequestInit) => new Response(status === 204 ? null : body, { status, headers }));
}

async function failure(p: Promise<unknown>): Promise<ApiError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  if (!isApiError(e)) throw new Error(`expected ApiError, got ${String(e)}`);
  return e;
}

beforeEach(() => configureHttp({ getToken: () => null, getAuthTag: () => 0, baseUrl: '', credentials: 'same-origin', headers: {} }));
afterEach(() => vi.unstubAllGlobals());

describe('http', () => {
  it('ответ по договору — данные, id запроса запоминается', async () => {
    const fetch = respond(200, '{"id":"a","extra":1}', { 'X-Request-Id': 'req-1' });
    vi.stubGlobal('fetch', fetch);
    // Лишнее поле в ответе не роняет: новый сервер может прислать то, чего старый клиент не знает.
    expect(await http('/api/thing', { schema: Thing })).toEqual({ id: 'a' });
    expect(lastSeenRequestId()).toBe('req-1');
    const init = fetch.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('Accept')).toBe('application/json');
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    expect(init?.credentials).toBe('same-origin');
  });

  it('запрос с Bearer не несёт куку сайта: она не подменяет человека мини-аппа', async () => {
    configureHttp({ getToken: () => 'tok' });
    const fetch = respond(200, '{"id":"a"}');
    vi.stubGlobal('fetch', fetch);
    await http('/api/thing', { schema: Thing });
    expect(fetch.mock.calls[0]?.[1]?.credentials).toBe('omit');
  });

  it('мини-апп и без токена (вход заново, сбой входа) не несёт куку сайта', async () => {
    configureHttp({ credentials: 'omit' });
    const fetch = respond(200, '{"id":"a"}');
    vi.stubGlobal('fetch', fetch);
    await http('/api/thing', { schema: Thing });
    expect(fetch.mock.calls[0]?.[1]?.credentials).toBe('omit');
  });

  it('замершее соединение — «нет сети» по сроку, а не вечная загрузка', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })));
      const pending = failure(http('/api/thing', { schema: Thing }));
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      expect(await pending).toMatchObject({ kind: 'network' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('отмена запроса экраном — по-прежнему AbortError, а не «нет сети»', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    })));
    const controller = new AbortController();
    const pending = http('/api/thing', { schema: Thing, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('токен мини-аппа — в Authorization; свой заголовок не перебивается', async () => {
    configureHttp({ getToken: () => 'tok', baseUrl: 'https://api.example' });
    const fetch = respond(200, '{"id":"a"}');
    vi.stubGlobal('fetch', fetch);
    await http('/api/thing', { schema: Thing });
    expect(fetch.mock.calls[0]?.[0]).toBe('https://api.example/api/thing');
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer tok');
    await http('/api/thing', { schema: Thing, headers: { Authorization: 'Bearer other' } });
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe('Bearer other');
  });

  it('204 и ответ без схемы — undefined', async () => {
    vi.stubGlobal('fetch', respond(204, ''));
    expect(await http('/api/auth/logout', { method: 'POST' })).toBeUndefined();
    vi.stubGlobal('fetch', respond(200, 'ignored'));
    expect(await http('/api/client-errors', { method: 'POST' })).toBeUndefined();
  });

  it('ошибка из договора — код, id запроса и номер токена, под которым ушёл запрос', async () => {
    let tag = 7;
    configureHttp({ getAuthTag: () => tag });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        tag = 8; // пока запрос шёл, токен сменился
        return new Response('{"code":"unauthorized","message":"no session","requestId":"r9"}', { status: 401 });
      }),
    );
    const e = await failure(http('/api/me', { schema: Thing }));
    expect(e).toMatchObject({ kind: 'server', status: 401, code: 'unauthorized', requestId: 'r9', authTag: 7 });
  });

  it('ошибка без тела договора: 502 от прокси — server/internal, 4xx — contract', async () => {
    vi.stubGlobal('fetch', respond(502, '<html>Bad gateway</html>', { 'X-Request-Id': 'proxy' }));
    expect(await failure(http('/api/today', { schema: Thing }))).toMatchObject({ kind: 'server', status: 502, code: 'internal', requestId: 'proxy' });
    vi.stubGlobal('fetch', respond(404, 'not found'));
    expect(await failure(http('/api/today', { schema: Thing }))).toMatchObject({ kind: 'contract', status: 404, code: 'bad_response' });
  });

  it('Retry-After у отказа — retryAfterMs: секунды или дата HTTP; нет или не разобрать — undefined (очереди, #67)', async () => {
    const body = '{"code":"too_many_requests","message":"slow down","requestId":"r1"}';
    vi.stubGlobal('fetch', respond(429, body, { 'Retry-After': '17' }));
    expect(await failure(http('/api/thing', { schema: Thing }))).toMatchObject({ status: 429, retryAfterMs: 17_000 });
    vi.useFakeTimers({ now: Date.parse('2026-12-14T10:00:00Z'), toFake: ['Date'] });
    try {
      vi.stubGlobal('fetch', respond(503, '{"code":"unavailable","message":"down","requestId":"r2"}', { 'Retry-After': 'Mon, 14 Dec 2026 10:00:30 GMT' }));
      expect(await failure(http('/api/thing', { schema: Thing }))).toMatchObject({ status: 503, retryAfterMs: 30_000 });
      // Дата в прошлом — повторить сразу, а не «через минус минуту».
      vi.stubGlobal('fetch', respond(503, '<html>down</html>', { 'Retry-After': 'Mon, 14 Dec 2026 09:59:00 GMT' }));
      expect(await failure(http('/api/thing', { schema: Thing }))).toMatchObject({ status: 503, code: 'internal', retryAfterMs: 0 });
    } finally {
      vi.useRealTimers();
    }
    for (const header of [undefined, 'soon', '-5', '1.5', '']) {
      vi.stubGlobal('fetch', respond(503, body, header === undefined ? {} : { 'Retry-After': header }));
      expect((await failure(http('/api/thing', { schema: Thing }))).retryAfterMs).toBeUndefined();
    }
  });

  it('нет сети и оборванное тело — network', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    // Метод — в тексте ошибки: без него — GET, как у fetch.
    expect(await failure(http('/api/today', { schema: Thing }))).toMatchObject({ kind: 'network', code: 'network', message: 'GET /api/today: network error' });
    expect(await failure(http('/api/today', { method: 'POST', schema: Thing }))).toMatchObject({ message: 'POST /api/today: network error' });
    vi.stubGlobal('fetch', respond(200, '{"id":'));
    expect(await failure(http('/api/today', { schema: Thing }))).toMatchObject({ kind: 'network', status: 200 });
    // Соединение оборвалось посреди тела.
    const broken = new ReadableStream({ start: (c) => c.error(new TypeError('reset')) });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(broken, { status: 200 })),
    );
    expect(await failure(http('/api/today', { schema: Thing }))).toMatchObject({ kind: 'network', status: 200 });
  });

  it('ответ не по договору — contract', async () => {
    vi.stubGlobal('fetch', respond(200, '{"id":5}'));
    expect(await failure(http('/api/thing', { schema: Thing }))).toMatchObject({ kind: 'contract', status: 200 });
  });

  it('отмена посреди чтения ответа — тоже отмена, а не «нет сети»', async () => {
    const abort = new DOMException('aborted', 'AbortError');
    const body = new ReadableStream({ start: (c) => c.error(abort) });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { status: 200 })),
    );
    await expect(http('/api/today', { schema: Thing })).rejects.toBe(abort);
  });

  it('файл (binary) — Blob с тем же входом; ошибка — телом договора, обрыв — network', async () => {
    configureHttp({ getToken: () => 'tok' });
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new Uint8Array([0x49, 0x44, 0x33]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }));
    vi.stubGlobal('fetch', fetch);
    const blob = await http<Blob>('/api/words/audio/k', { binary: true });
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([0x49, 0x44, 0x33]));
    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer tok');
    expect(headers.get('Accept')).toBe('*/*');
    // Сгенерированная функция договора флага не передаёт: файл узнаётся по Content-Type.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([0xff, 0xfb]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })));
    expect(await http<Blob>('/api/words/audio/k')).toBeInstanceOf(Blob);
    vi.stubGlobal('fetch', respond(404, '{"code":"not_found","message":"word audio not found","requestId":"r"}'));
    expect(await failure(http('/api/words/audio/k', { binary: true }))).toMatchObject({ kind: 'server', status: 404, code: 'not_found' });
    const broken = new ReadableStream({ start: (c) => c.error(new TypeError('reset')) });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(broken, { status: 200 })));
    expect(await failure(http('/api/words/audio/k', { binary: true }))).toMatchObject({ kind: 'network', status: 200 });
    const abort = new DOMException('aborted', 'AbortError');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start: (c) => c.error(abort) }), { status: 200 })));
    await expect(http('/api/words/audio/k', { binary: true })).rejects.toBe(abort);
  });

});

// Обзор 10.12.2026 (порция 3): ветки, которых тесты не видели, и три правки.
describe('http: срок, тело и путь', () => {
  // Как настоящий fetch: уже отменённый сигнал отклоняет запрос сразу, иначе — по событию abort.
  const hanging = () => vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    if (init?.signal?.aborted) reject(init.signal.reason);
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  }));

  it('ответ-файл при схеме договора — не Blob: заглушка прокси с картинкой 200 не попадает в экран', async () => {
    vi.stubGlobal('fetch', respond(200, 'GIF89a', { 'Content-Type': 'image/gif' }));
    expect(await failure(http('/api/home', { schema: Thing }))).toMatchObject({ kind: 'network', status: 200 });
    vi.stubGlobal('fetch', respond(200, 'binary', { 'Content-Type': 'application/octet-stream' }));
    expect(await failure(http('/api/trainings', { schema: Thing, method: 'POST' }))).toMatchObject({ kind: 'network' });
  });

  it('у долгой операции свой срок: оценка эссе не обрывается на общих 15 с', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', hanging());
      let settled = false;
      const pending = failure(http('/api/essays/x/evaluate', { schema: Thing, method: 'POST', deadlineMs: 100_000 })).finally(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(100_000 - REQUEST_TIMEOUT_MS);
      expect(await pending).toMatchObject({ kind: 'network' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('путь с сегментом «.» или «..» не уходит в сеть: параметр из адреса не уводит запрос на чужой адрес API', async () => {
    const fetch = respond(200, '{"id":"a"}');
    vi.stubGlobal('fetch', fetch);
    for (const url of ['/api/essays/../me?', '/api/essays/./x', '/api/essays/%2e%2E/me', '/api/theory/..']) {
      expect(await failure(http(url, { schema: Thing })), url).toMatchObject({ kind: 'contract', code: 'bad_path' });
    }
    expect(fetch).not.toHaveBeenCalled();
    // Точки внутри сегмента и в строке запроса — обычные значения.
    await http('/api/words?q=a..b', { schema: Thing });
    await http('/api/words/v1.2', { schema: Thing });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  // Обзор 10.12.2026 (порция 3, п. 7): заголовок возможностей — один раз на все запросы, как у Android и Apple; забытый в
  // новом вызове молча отдал бы «четыре старых типа».
  it('общие заголовки configureHttp уходят в каждый запрос; заголовок самого вызова главнее', async () => {
    configureHttp({ headers: { 'X-Training-Capabilities': 'a,b' } });
    const fetch = respond(200, '{"id":"a"}');
    vi.stubGlobal('fetch', fetch);
    await http('/api/thing', { schema: Thing });
    await http('/api/thing', { schema: Thing, headers: { 'X-Training-Capabilities': 'c' } });
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('X-Training-Capabilities')).toBe('a,b');
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('X-Training-Capabilities')).toBe('c');
  });

  it('параметр пути кодируется: «/» и «?» из адреса страницы не меняют адрес запроса API', () => {
    expect(getGetEssayUrl('x/evaluate')).toBe('/api/essays/x%2Fevaluate');
    expect(getGetWordSessionUrl('a?b=1#c')).toBe('/api/words/sessions/a%3Fb%3D1%23c');
  });

  it('срок посреди чтения тела — тоже «нет сети»; таймер и слушатель снимаются после ответа', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => new Response(new ReadableStream({
        start: (c) => { init?.signal?.addEventListener('abort', () => c.error(init.signal?.reason)); },
      }), { status: 200 })));
      const pending = failure(http('/api/thing', { schema: Thing }));
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      expect(await pending).toMatchObject({ kind: 'network', status: 200 });
      vi.stubGlobal('fetch', respond(200, '{"id":"a"}'));
      const controller = new AbortController();
      const remove = vi.spyOn(controller.signal, 'removeEventListener');
      await http('/api/thing', { schema: Thing, signal: controller.signal });
      expect(vi.getTimerCount()).toBe(0);
      expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  it('отмена до запроса — AbortError без похода в сеть за ответом', async () => {
    vi.stubGlobal('fetch', hanging());
    const controller = new AbortController();
    controller.abort();
    await expect(http('/api/thing', { schema: Thing, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('200 с пустым телом при схеме — обрыв связи, а не пустой успех', async () => {
    vi.stubGlobal('fetch', respond(200, ''));
    expect(await failure(http('/api/thing', { schema: Thing }))).toMatchObject({ kind: 'network', status: 200 });
  });

  it('id запроса: пустой в теле ошибки — из заголовка; ответ без заголовка не стирает прежний', async () => {
    vi.stubGlobal('fetch', respond(500, '{"code":"internal","message":"x","requestId":""}', { 'X-Request-Id': 'req-h' }));
    expect(await failure(http('/api/thing', { schema: Thing }))).toMatchObject({ requestId: 'req-h' });
    vi.stubGlobal('fetch', respond(200, '{"id":"a"}'));
    await http('/api/thing', { schema: Thing });
    expect(lastSeenRequestId()).toBe('req-h');
  });
});

