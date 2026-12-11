import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { fakeServer, user } from '../test/app';
import { essay, ESSAY_ID, essayServer } from '../test/essay';
import { essayDrafts } from './drafts';
import { ESSAY_DELIVERY_LOCK, ESSAY_KEY, ESSAYS_KEY, essayDraftSession } from './hooks';

describe('вход досылает черновики эссе («отправим, когда вы снова войдёте»)', () => {
  const owner = user().id;
  /** Черновик, оставленный «Выйти и сохранить» поверх версии 4. */
  const kept = async () => {
    await essayDrafts.signedIn(owner);
    const draft = { body: 'Start. Kept.', savedAt: new Date().toISOString(), sent: false, base: 4 };
    expect(essayDrafts.save(owner, ESSAY_ID, draft)).toBe(true);
    await essayDrafts.signOut({ keepUnsent: true });
    return draft;
  };

  it('тот же человек вошёл — черновик уходит, открытые «Мои эссе» и эссе перечитываются', async () => {
    const draft = await kept();
    const server = essayServer(essay({ body: 'Start.', revision: 4 }));
    fakeServer(server.handlers);
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await essayDraftSession(client).signedIn(owner);
    expect(server.sent.saves).toEqual([{ body: draft.body, savedAt: draft.savedAt, keepalive: false, ifMatch: '"4"' }]);
    expect(essayDrafts.unsent(owner)).toEqual([]);
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(expect.arrayContaining([[ESSAYS_KEY, owner], [ESSAY_KEY, owner]]));
  });

  it('досылку уже ведёт соседняя вкладка — эта не шлёт то же самое', async () => {
    await kept();
    const { fetch } = fakeServer(essayServer(essay({ body: 'Start.', revision: 4 })).handlers);
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const other = navigator.locks.request(ESSAY_DELIVERY_LOCK, () => held);
    await essayDraftSession(new QueryClient()).signedIn(owner);
    release(); await other;
    expect(fetch).not.toHaveBeenCalled();
    expect(essayDrafts.unsent(owner)).toHaveLength(1);
  });

  it('нечего досылать — ни запросов, ни блокировки; вошёл другой человек — чужие черновики стираются, а не уходят', async () => {
    const { fetch } = fakeServer({});
    const locks = { request: vi.fn(), query: vi.fn() } satisfies LockManager;
    await essayDrafts.signedIn(owner);
    await essayDraftSession(new QueryClient(), locks).signedIn(owner);
    await kept();
    await essayDraftSession(new QueryClient(), locks).signedIn(user({ id: '00000000-0000-4000-8000-000000000002' }).id);
    expect(fetch).not.toHaveBeenCalled();
    expect(locks.request).not.toHaveBeenCalled();
    expect(essayDrafts.unsent(owner)).toEqual([]);
  });
});
