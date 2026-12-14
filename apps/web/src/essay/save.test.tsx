import { beforeEach, describe, expect, test, vi } from 'vitest';
import { apiError, fakeServer, json, user, type Handler } from '../test/app';
import { essay, ESSAY_ID, essayServer, scored } from '../test/essay';
import { draftKey, essayDrafts, type Draft } from './drafts';
import { deliverDraft, deliverDrafts, ESSAY_EDITOR_LOCK_PREFIX, holdEditorLock, saveDraft } from './save';

const stored = () => JSON.parse(localStorage.getItem(draftKey(ESSAY_ID)) ?? '{}') as { sent?: boolean; base?: number; sending?: { body: string; base?: number } };

describe('saveDraft — одно сохранение по правилам версий (экран и черновики вне экрана)', () => {
  test('с версией — If-Match и новая версия в черновике; без версии — по-старому, 204', async () => {
    const server = essayServer(essay({ body: 'Start.', revision: 4 }));
    fakeServer(server.handlers);
    const owner = user().id;
    const text = { body: 'Start. More.', savedAt: new Date().toISOString() };
    essayDrafts.save(owner, ESSAY_ID, { ...text, sent: false, base: 4 });
    const first = await saveDraft(owner, ESSAY_ID, text, 4);
    expect(first.saved?.revision).toBe(5);
    expect(server.sent.saves.at(-1)?.ifMatch).toBe('"4"');
    // Дошедший текст на устройстве не хранится (#107): только отметка «принято» с версией.
    expect(JSON.parse(localStorage.getItem(draftKey(ESSAY_ID)) ?? 'null')).toEqual({ owner: owner, accepted: { savedAt: expect.any(String), digest: expect.any(String), revision: 5 } });
    const later = { body: 'Start. More. Again.', savedAt: new Date(Date.now() + 1000).toISOString() };
    const second = await saveDraft(owner, ESSAY_ID, later, undefined);
    expect(second.saved).toEqual({});
    expect(server.sent.saves.at(-1)?.ifMatch).toBeNull();
  });

  test('412 — черновик как был: при открытии эссе будет выбор версии', async () => {
    const server = essayServer(essay({ body: 'Start.', revision: 4 }));
    fakeServer(server.handlers);
    server.elsewhere('Other device.');
    const owner = user().id;
    const text = { body: 'Mine.', savedAt: new Date().toISOString() };
    essayDrafts.save(owner, ESSAY_ID, { ...text, sent: false, base: 4 });
    const result = await saveDraft(owner, ESSAY_ID, text, 4);
    expect(result.failure).toMatchObject({ code: 'essay_revision_conflict' });
    expect(stored()).toMatchObject({ sent: false, base: 4, sending: { body: 'Mine.', base: 4 } });
  });
});

describe('deliverDraft — черновик вне экрана эссе («Выйти», вход того же человека)', () => {
  const owner = user().id;
  // Хранилище черновиков — одно на страницу: выход в одном тесте не должен закрывать запись в следующих.
  beforeEach(() => essayDrafts.signedIn(owner));
  const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
  /** Неотправленный черновик на устройстве поверх версии base. */
  const keepDraft = (body: string, base: number | undefined, savedAt = at(0)): Draft => {
    const draft: Draft = { body, savedAt, sent: false, base };
    expect(essayDrafts.save(owner, ESSAY_ID, draft)).toBe(true);
    return draft;
  };
  const puts = (requests: Request[]) => requests.filter((request) => request.method === 'PUT');

  test('черновик поверх нынешней версии сервера уходит с If-Match и стирается с устройства', async () => {
    const server = essayServer(essay({ body: 'Start.', revision: 4 }));
    fakeServer(server.handlers);
    const draft = keepDraft('Start. Kept at sign-out.', 4);
    expect(await deliverDraft(owner, ESSAY_ID, draft, true)).toBe('sent');
    expect(server.sent.saves).toEqual([{ body: draft.body, savedAt: draft.savedAt, keepalive: true, ifMatch: '"4"' }]);
    expect(server.current()).toMatchObject({ body: draft.body, revision: 5 });
    expect(essayDrafts.unsent(owner)).toEqual([]);
    expect(JSON.parse(localStorage.getItem(draftKey(ESSAY_ID)) ?? 'null')).toEqual({ owner: owner, accepted: { savedAt: expect.any(String), digest: expect.any(String), revision: 5 } });
  });

  test('черновик до версий новее сервера уходит поверх нынешней версии сервера, а не без условия', async () => {
    const server = essayServer(essay({ body: 'Old.', revision: 2 }));
    fakeServer(server.handlers);
    const draft = keepDraft('Typed before versions.', undefined);
    expect(await deliverDraft(owner, ESSAY_ID, draft)).toBe('sent');
    expect(server.sent.saves.map((save) => [save.ifMatch, save.keepalive])).toEqual([['"2"', false]]);
  });

  test.each<[string, Record<string, Handler>, () => ReturnType<typeof essay>, number | undefined]>([
    ['эссе удалено (404)', { [`GET /api/essays/${ESSAY_ID}`]: () => apiError(404, 'not_found') }, () => essay(), 1],
    ['эссе уже оценено с другого устройства', {}, () => scored({ revision: 3 }), 3],
    ['на сервере тот же текст (ответ на сохранение потерялся)', {}, () => essay({ body: 'Same.', revision: 3 }), 2],
    ['на сервере текст новее черновика до версий', {}, () => essay({ body: 'Newer elsewhere.', savedAt: at(60_000) }), undefined],
  ])('безнадёжный черновик стирается без записи: %s', async (_name, handlers, current, base) => {
    const server = essayServer(current());
    const { requests } = fakeServer({ ...server.handlers, ...handlers });
    const draft = keepDraft('Same.', base);
    expect(await deliverDraft(owner, ESSAY_ID, draft)).toBe('dropped');
    expect(puts(requests)).toEqual([]);
    expect(essayDrafts.get(owner, ESSAY_ID)).toBeUndefined();
  });

  test('другое устройство записало свою версию — черновик ждёт выбора версии на экране эссе, на сервер ничего', async () => {
    const server = essayServer(essay({ body: 'Start.', revision: 4 }));
    const { requests } = fakeServer(server.handlers);
    server.elsewhere('Other device.');
    const draft = keepDraft('Mine.', 4);
    expect(await deliverDraft(owner, ESSAY_ID, draft)).toBe('kept');
    expect(puts(requests)).toEqual([]);
    expect(essayDrafts.unsent(owner)).toEqual([{ id: ESSAY_ID, draft }]);
  });

  test('412 между чтением и записью — черновик как был, без отчёта: это не сбой, а выбор версии', async () => {
    const server = essayServer(essay({ body: 'Start.', revision: 4 }));
    const report = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(report);
    fakeServer({ ...server.handlers, [`GET /api/essays/${ESSAY_ID}`]: () => { const sent = json(server.current()); server.elsewhere('Raced.'); return sent; } });
    const draft = keepDraft('Mine.', 4);
    expect(await deliverDraft(owner, ESSAY_ID, draft)).toBe('kept');
    expect(server.sent.saves).toHaveLength(1);
    expect(essayDrafts.unsent(owner)).toHaveLength(1);
    expect(report).not.toHaveBeenCalled();
  });

  test('сеть — черновик как был и без отчёта; отказ сервера — в отчёт статус и код, без текста эссе', async () => {
    const report = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(report);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const draft = keepDraft('Secret essay text.', 4);
    expect(await deliverDraft(owner, ESSAY_ID, draft)).toBe('kept');
    expect(report).not.toHaveBeenCalled();
    fakeServer({ [`GET /api/essays/${ESSAY_ID}`]: () => apiError(500, 'internal') });
    expect(await deliverDraft(owner, ESSAY_ID, draft)).toBe('kept');
    expect(report).toHaveBeenCalledExactlyOnceWith(new Error('essay draft delivery failed: 500 internal'));
    const server = essayServer(essay({ body: 'Start.', revision: 4 }));
    fakeServer({ ...server.handlers, [`PUT /api/essays/${ESSAY_ID}/body`]: () => apiError(422, 'invalid_request') });
    expect(await deliverDraft(owner, ESSAY_ID, draft)).toBe('kept');
    expect(report).toHaveBeenLastCalledWith(new Error('essay draft delivery failed: 422 invalid_request'));
    // Ушёл из этой же вкладки — с отметкой «в пути»: ответ мог потеряться после записи (saveDraft).
    expect(essayDrafts.unsent(owner)).toEqual([{ id: ESSAY_ID, draft: { ...draft, sending: { body: draft.body, base: 4 } } }]);
  });

  test('пока шёл запрос, соседняя вкладка набрала новее — прочитанный черновик не шлётся и не стирается', async () => {
    const draft = keepDraft('Old text.', 3, at(-60_000));
    const newer: Draft = { body: 'Typed in another tab meanwhile.', savedAt: at(0), sent: false, base: 3 };
    const { requests } = fakeServer({ [`GET /api/essays/${ESSAY_ID}`]: () => {
      localStorage.setItem(draftKey(ESSAY_ID), JSON.stringify({ owner, ...newer }));
      return json(essay({ body: 'Start.', revision: 3 }));
    } });
    expect(await deliverDraft(owner, ESSAY_ID, draft)).toBe('kept');
    expect(puts(requests)).toEqual([]);
    expect(essayDrafts.get(owner, ESSAY_ID)).toEqual(newer);
  });

  test('пока шёл запрос, черновик стёрли («Выйти и удалить», потом снова вошли) — удалённый текст на сервер не уходит', async () => {
    const draft = keepDraft('Deleted at sign-out.', 3);
    const server = essayServer(essay({ body: 'Start.', revision: 3 }));
    const get = server.handlers[`GET /api/essays/${ESSAY_ID}`]!;
    fakeServer({ ...server.handlers, [`GET /api/essays/${ESSAY_ID}`]: async (request) => {
      await essayDrafts.signOut();
      await essayDrafts.signedIn(owner);
      return get(request);
    } });
    expect(await deliverDraft(owner, ESSAY_ID, draft)).toBe('kept');
    expect(server.sent.saves).toEqual([]);
    expect(server.current().body).toBe('Start.');
  });

  test('эссе открыто на экране письма (здесь или в соседней вкладке) — досылка его пропускает, остальные шлёт', async () => {
    const second = '00000000-0000-4000-8000-0000000000e2';
    const open = essayServer(essay({ body: 'A.', revision: 1 }));
    const other = essayServer(essay({ id: second, body: 'B.', revision: 1 }));
    fakeServer({ ...open.handlers, ...other.handlers });
    expect(essayDrafts.save(owner, ESSAY_ID, { body: 'A. Typing.', savedAt: at(0), sent: false, base: 1 })).toBe(true);
    expect(essayDrafts.save(owner, second, { body: 'B. Kept.', savedAt: at(0), sent: false, base: 1 })).toBe(true);
    const release = holdEditorLock(ESSAY_ID);
    await expect.poll(async () => (await navigator.locks.query()).held?.map((lock) => [lock.name, lock.mode])).toContainEqual([`${ESSAY_EDITOR_LOCK_PREFIX}${ESSAY_ID}`, 'shared']);
    expect((await deliverDrafts(owner)).sort()).toEqual(['kept', 'sent']);
    expect(open.sent.saves).toEqual([]);
    expect(other.sent.saves.map((save) => save.body)).toEqual(['B. Kept.']);
    release();
    await expect.poll(async () => (await navigator.locks.query()).held?.map((lock) => lock.name)).not.toContain(`${ESSAY_EDITOR_LOCK_PREFIX}${ESSAY_ID}`);
    expect(await deliverDrafts(owner)).toEqual(['sent']);
    expect(open.sent.saves.map((save) => save.body)).toEqual(['A. Typing.']);
  });

  test('deliverDrafts шлёт черновики по одному: следующий — после ответа на предыдущий (keepalive — 64 КБ на все в пути)', async () => {
    const second = '00000000-0000-4000-8000-0000000000e2';
    const one = essayServer(essay({ body: 'A.', revision: 1 }));
    const two = essayServer(essay({ id: second, body: 'B.', revision: 1 }));
    let inFlight = 0, most = 0;
    const counted = (handler: Handler): Handler => async (request) => {
      most = Math.max(most, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight--;
      return handler(request);
    };
    fakeServer({ ...one.handlers, ...two.handlers, [`PUT /api/essays/${ESSAY_ID}/body`]: counted(one.handlers[`PUT /api/essays/${ESSAY_ID}/body`]!),
      [`PUT /api/essays/${second}/body`]: counted(two.handlers[`PUT /api/essays/${second}/body`]!) });
    expect(essayDrafts.save(owner, ESSAY_ID, { body: 'A. More.', savedAt: at(0), sent: false, base: 1 })).toBe(true);
    expect(essayDrafts.save(owner, second, { body: 'B. More.', savedAt: at(0), sent: false, base: 1 })).toBe(true);
    expect((await deliverDrafts(owner, true)).sort()).toEqual(['sent', 'sent']);
    expect(most).toBe(1);
    expect([...one.sent.saves, ...two.sent.saves].map((save) => save.keepalive)).toEqual([true, true]);
    expect(essayDrafts.unsent(owner)).toEqual([]);
  });
});
