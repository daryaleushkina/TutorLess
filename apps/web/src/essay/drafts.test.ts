import { describe, expect, it, vi } from 'vitest';
import { DRAFTS_KEY, EssayDrafts, type Draft } from './drafts';

/** Хранилище в памяти: localStorage в node нет, а поведение то же. */
function memory(fail = false): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => { data.delete(key); },
    setItem: (key, value) => { if (fail) throw new DOMException('quota', 'QuotaExceededError'); data.set(key, value); },
  };
}
const draft = (body: string, minute = 0, sent = false): Draft => ({ body, savedAt: new Date(Date.UTC(2026, 11, 10, 10, minute)).toISOString(), sent });

describe('черновики эссе на устройстве', () => {
  it('свой черновик читается, чужой — нет; запись другого владельца начинает с чистого листа', () => {
    const storage = memory();
    const drafts = new EssayDrafts(() => storage);
    expect(drafts.save('u1', 'e1', draft('First.'))).toBe(true);
    expect(drafts.get('u1', 'e1')).toEqual(draft('First.'));
    expect(drafts.get('u2', 'e1')).toBeUndefined();
    drafts.save('u2', 'e2', draft('Other.'));
    expect(drafts.get('u1', 'e1')).toBeUndefined();
    expect(drafts.get('u2', 'e2')?.body).toBe('Other.');
  });
  it('«дошло» — только для того же времени правки: новее набранное остаётся неотправленным', () => {
    const drafts = new EssayDrafts(memory);
    const storage = memory();
    const local = new EssayDrafts(() => storage);
    local.save('u1', 'e1', draft('Newer.', 2));
    local.sent('u1', 'e1', draft('Older.', 1).savedAt);
    expect(local.get('u1', 'e1')?.sent).toBe(false);
    local.sent('u1', 'e1', draft('Newer.', 2).savedAt);
    expect(local.get('u1', 'e1')?.sent).toBe(true);
    drafts.sent('u1', 'missing', draft('', 0).savedAt);
  });
  it('удаление; чужое и несуществующее не трогает', () => {
    const storage = memory();
    const drafts = new EssayDrafts(() => storage);
    drafts.save('u1', 'e1', draft('A.'));
    drafts.save('u1', 'e2', draft('B.', 1));
    drafts.remove('u2', 'e1');
    drafts.remove('u1', 'missing');
    expect(drafts.get('u1', 'e1')).toBeDefined();
    drafts.remove('u1', 'e1');
    expect(drafts.get('u1', 'e1')).toBeUndefined();
    expect(drafts.get('u1', 'e2')?.body).toBe('B.');
  });
  it('хранит десять самых свежих черновиков', () => {
    const storage = memory();
    const drafts = new EssayDrafts(() => storage);
    for (let minute = 0; minute < 12; minute++) drafts.save('u1', `e${minute}`, draft(`Text ${minute}.`, minute));
    expect(drafts.get('u1', 'e0')).toBeUndefined();
    expect(drafts.get('u1', 'e1')).toBeUndefined();
    expect(drafts.get('u1', 'e2')).toBeDefined();
    expect(drafts.get('u1', 'e11')).toBeDefined();
  });
  it('при переполнении уходят отправленные черновики, а не неотправленные', () => {
    const storage = memory();
    const drafts = new EssayDrafts(() => storage);
    drafts.save('u1', 'unsent-old', draft('Not on the server yet.', 0));
    for (let minute = 1; minute <= 10; minute++) drafts.save('u1', `sent${minute}`, draft(`Sent ${minute}.`, minute, true));
    expect(drafts.get('u1', 'unsent-old')?.body).toBe('Not on the server yet.');
    expect(drafts.get('u1', 'sent1')).toBeUndefined();
    expect(drafts.get('u1', 'sent10')).toBeDefined();
  });
  it('вход другого человека и выход стирают черновики; тот же человек — нет', async () => {
    const storage = memory();
    const drafts = new EssayDrafts(() => storage);
    drafts.setUnauthorizedHandler();
    drafts.pause();
    await drafts.signedIn('u1');
    drafts.save('u1', 'e1', draft('Mine.'));
    await drafts.signedIn('u1');
    expect(drafts.get('u1', 'e1')).toBeDefined();
    await drafts.signedIn('u2');
    expect(drafts.get('u1', 'e1')).toBeUndefined();
    drafts.save('u2', 'e2', draft('Theirs.'));
    await drafts.signOut();
    expect(drafts.get('u2', 'e2')).toBeUndefined();
    expect(JSON.parse(storage.getItem(DRAFTS_KEY)!)).toEqual({ owner: null, drafts: {} });
  });
  it('нечитаемые данные и отказ хранилища — отчёт и пустой список, запись честно говорит «не записалось»', () => {
    const report = vi.fn();
    const storage = memory();
    storage.setItem(DRAFTS_KEY, JSON.stringify({ owner: 'u1', drafts: { e1: { body: 1 } } }));
    expect(new EssayDrafts(() => storage, report).get('u1', 'e1')).toBeUndefined();
    expect(report).toHaveBeenCalledTimes(1);
    storage.setItem(DRAFTS_KEY, '{');
    expect(new EssayDrafts(() => storage, report).get('u1', 'e1')).toBeUndefined();
    expect(report).toHaveBeenCalledTimes(2);
    const failing = new EssayDrafts(() => memory(true), report);
    expect(failing.save('u1', 'e1', draft('Lost.'))).toBe(false);
    expect(report).toHaveBeenCalledTimes(3);
  });
});
