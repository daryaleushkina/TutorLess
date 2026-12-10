import { describe, expect, test } from 'vitest';
import { fakeServer, user } from '../test/app';
import { essay, ESSAY_ID, essayServer } from '../test/essay';
import { draftKey, essayDrafts } from './drafts';
import { saveDraft } from './save';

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
    expect(stored()).toMatchObject({ sent: true, base: 5 });
    expect(stored().sending).toBeUndefined();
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
