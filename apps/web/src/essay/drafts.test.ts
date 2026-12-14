import { describe, expect, it, vi } from 'vitest';
import { draftKey, EssayDrafts, openDraft, type Draft } from './drafts';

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
/**
 * Вторая вкладка: хранилище, каким она его прочла раньше (снимок), а пишет — в общее. Так выглядит гонка двух вкладок,
 * которые одновременно сохраняют разные эссе.
 */
function staleView(shared: Storage): Storage {
  const frozen = new Map<string, string>();
  for (let index = 0; index < shared.length; index++) { const key = shared.key(index)!; frozen.set(key, shared.getItem(key)!); }
  return {
    get length() { return frozen.size; },
    clear: () => shared.clear(),
    getItem: (key) => frozen.get(key) ?? null,
    key: (index) => [...frozen.keys()][index] ?? null,
    removeItem: (key) => shared.removeItem(key),
    setItem: (key, value) => shared.setItem(key, value),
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
  it('неотправленные — только свои и только не дошедшие: их «Выйти» отправляет без экрана эссе', () => {
    const storage = memory();
    const drafts = new EssayDrafts(() => storage);
    drafts.save('u1', 'e1', draft('Waiting.', 1));
    drafts.save('u1', 'e2', draft('Already on the server.', 2, true));
    expect(drafts.unsent('u1')).toEqual([{ id: 'e1', draft: draft('Waiting.', 1) }]);
    expect(drafts.unsent('u2')).toEqual([]);
  });
  it('«Выйти и сохранить» оставляет только неотправленные черновики; вход того же человека их видит, другого — стирает', async () => {
    const storage = memory();
    const drafts = new EssayDrafts(() => storage);
    await drafts.signedIn('u1');
    drafts.save('u1', 'e1', draft('Waiting.', 1));
    drafts.save('u1', 'e2', draft('Already on the server.', 2, true));
    await drafts.signOut({ keepUnsent: true });
    expect(drafts.save('u1', 'e3', draft('After sign-out.', 3))).toBe(false);
    await drafts.signedIn('u1');
    expect(drafts.unsent('u1')).toEqual([{ id: 'e1', draft: draft('Waiting.', 1) }]);
    expect(drafts.get('u1', 'e2')).toBeUndefined();
    await drafts.signedIn('u2');
    expect(drafts.unsent('u1')).toEqual([]);
  });
  it('две вкладки разом сохраняют разные эссе — неотправленный черновик первой не пропадает (обзор)', () => {
    const shared = memory();
    const first = new EssayDrafts(() => shared);
    first.save('u1', 'e0', draft('Earlier essay.', 0, true));
    const before = staleView(shared);
    first.save('u1', 'e1', draft('Typed in the first tab.', 1));
    new EssayDrafts(() => before).save('u1', 'e2', draft('Typed in the second tab.', 2));
    expect(first.get('u1', 'e1')?.body).toBe('Typed in the first tab.');
    expect(first.get('u1', 'e2')?.body).toBe('Typed in the second tab.');
  });
  it('старая вкладка без сети закрылась позже — её старый текст не затирает новый черновик того же эссе (обзор)', () => {
    const shared = memory();
    new EssayDrafts(() => shared).save('u1', 'e1', draft('Newer text from the second tab.', 5));
    new EssayDrafts(() => shared).save('u1', 'e1', draft('Older text from the first tab.', 3));
    expect(new EssayDrafts(() => shared).get('u1', 'e1')?.body).toBe('Newer text from the second tab.');
  });
  it('две вкладки без сети с одной отметкой (целые секунды) и разным текстом — остаётся текст последней (обзор)', () => {
    const shared = memory();
    new EssayDrafts(() => shared).save('u1', 'e1', draft('Text from the first tab.', 5));
    expect(new EssayDrafts(() => shared).save('u1', 'e1', draft('Different text from the second tab.', 5))).toBe(true);
    expect(new EssayDrafts(() => shared).get('u1', 'e1')?.body).toBe('Different text from the second tab.');
  });
  it('ответ на отправку текста первой вкладки не помечает «дошло» другой текст с той же отметкой (обзор)', () => {
    const shared = memory();
    const first = draft('Text from the first tab.', 5);
    new EssayDrafts(() => shared).save('u1', 'e1', first);
    new EssayDrafts(() => shared).save('u1', 'e1', draft('Different text from the second tab.', 5));
    new EssayDrafts(() => shared).sent('u1', 'e1', first, 2);
    expect(new EssayDrafts(() => shared).get('u1', 'e1')).toMatchObject({ body: 'Different text from the second tab.', sent: false });
  });
  // #107 (решение Даши 14.12.2026): копии того, что уже на сервере, на устройстве нет — ни в хранилище, ни в его ключах.
  it('сервер принял тот же текст — вместо черновика отметка без текста: версия есть, текста на устройстве нет', () => {
    const shared = memory();
    const drafts = new EssayDrafts(() => shared);
    const typed = draft('Same text.', 5);
    drafts.save('u1', 'e1', typed);
    drafts.sent('u1', 'e1', typed, 2);
    expect(drafts.get('u1', 'e1')).toBeUndefined();
    expect(drafts.unsent('u1')).toEqual([]);
    expect(drafts.acceptedRevision('u1', 'e1')).toBe(2);
    expect(drafts.acceptedRevision('u2', 'e1')).toBeUndefined();
    expect(shared.getItem(draftKey('e1'))).not.toContain('Same text');
  });
  // Внешнее ревью #107: обе вкладки держали тот же неотправленный текст, у первой он дошёл, у второй отправка не удалась.
  it('принятый текст поздний набор соседней вкладки не возвращает на устройство; новый текст — пишется', () => {
    const shared = memory();
    const first = new EssayDrafts(() => shared);
    const second = new EssayDrafts(() => shared);
    const typed = draft('Typed in both tabs.', 5);
    first.save('u1', 'e1', typed);
    first.sent('u1', 'e1', typed, 3);
    expect(second.save('u1', 'e1', typed)).toBe(true);
    expect(second.get('u1', 'e1')).toBeUndefined();
    expect(second.unsent('u1')).toEqual([]);
    expect(second.save('u1', 'e1', draft('Typed in both tabs. More.', 6))).toBe(true);
    expect(second.get('u1', 'e1')).toMatchObject({ body: 'Typed in both tabs. More.', sent: false });
    expect(second.acceptedRevision('u1', 'e1')).toBeUndefined();
  });
  it('отметка «принято» — время, версия и отпечаток FNV-1a; тот же текст другого времени правки «принятым» не считается', () => {
    const shared = memory();
    const drafts = new EssayDrafts(() => shared);
    drafts.save('u1', 'e1', draft('a', 1));
    drafts.sent('u1', 'e1', draft('a', 1), 3);
    // Эталон FNV-1a: «a» → e40c292c.
    expect(JSON.parse(shared.getItem(draftKey('e1'))!)).toEqual({ owner: 'u1', accepted: { savedAt: draft('a', 1).savedAt, digest: 'e40c292c', revision: 3 } });
    drafts.save('u1', 'e2', draft('Retyped the same.', 2));
    drafts.sent('u1', 'e2', draft('Retyped the same.', 1), 4);
    expect(drafts.get('u1', 'e2')).toMatchObject({ body: 'Retyped the same.', sent: false });
    expect(drafts.acceptedRevision('u1', 'e2')).toBeUndefined();
  });
  it('отпечатки двух разных текстов совпали (32 бита) — новее набранный всё равно пишется: сверяется и время', () => {
    const shared = memory();
    const drafts = new EssayDrafts(() => shared);
    drafts.save('u1', 'e1', draft('XmBSkAwk', 1));
    drafts.sent('u1', 'e1', draft('XmBSkAwk', 1), 2);
    drafts.save('u1', 'e1', draft('dnMDOHDF', 2));
    expect(drafts.get('u1', 'e1')).toMatchObject({ body: 'dnMDOHDF', sent: false });
  });
  it('поверх отметки «принято» не ложится текст старше принятого; другой текст той же секунды — ложится', () => {
    const shared = memory();
    const drafts = new EssayDrafts(() => shared);
    drafts.save('u1', 'e1', draft('Newest.', 10));
    drafts.sent('u1', 'e1', draft('Newest.', 10), 7);
    expect(drafts.save('u1', 'e1', draft('Older, from a closed tab.', 5))).toBe(true);
    expect(drafts.get('u1', 'e1')).toBeUndefined();
    expect(drafts.acceptedRevision('u1', 'e1')).toBe(7);
    drafts.save('u1', 'e1', draft('Another text, same second.', 10));
    expect(drafts.get('u1', 'e1')).toMatchObject({ body: 'Another text, same second.', sent: false });
  });
  it('стереть отметку «принято» — только той версии и только отметку, не черновик под тем же ключом', () => {
    const shared = memory();
    const drafts = new EssayDrafts(() => shared);
    drafts.save('u1', 'e1', draft('Accepted.', 1));
    drafts.sent('u1', 'e1', draft('Accepted.', 1), 5);
    drafts.forgetAccepted('u1', 'e1', 4);
    expect(drafts.acceptedRevision('u1', 'e1')).toBe(5);
    drafts.save('u1', 'e1', draft('Typed in another tab.', 2));
    drafts.forgetAccepted('u1', 'e1', 5);
    expect(drafts.get('u1', 'e1')).toMatchObject({ body: 'Typed in another tab.' });
    drafts.sent('u1', 'e1', draft('Typed in another tab.', 2), 6);
    drafts.forgetAccepted('u1', 'e1', 6);
    expect(drafts.acceptedRevision('u1', 'e1')).toBeUndefined();
  });
  it('при переполнении отметка «принято» уходит раньше черновиков, даже самая свежая; нечитаемая запись — тоже', () => {
    const shared = memory();
    const report = vi.fn();
    const drafts = new EssayDrafts(() => shared, report);
    shared.setItem(draftKey('broken'), '{');
    for (let minute = 0; minute < 10; minute++) drafts.save('u1', `e${minute}`, draft(`Text ${minute}.`, minute));
    expect(shared.getItem(draftKey('broken'))).toBeNull();
    expect(report).toHaveBeenCalled();
    drafts.save('u1', 'accepted', draft('Accepted.', 20));
    drafts.sent('u1', 'accepted', draft('Accepted.', 20), 1);
    drafts.save('u1', 'e10', draft('Text 10.', 21));
    expect(drafts.acceptedRevision('u1', 'accepted')).toBeUndefined();
    expect(drafts.get('u1', 'e1')).toBeDefined();
  });
  it('отметку «принято» стирают удаление эссе и выход; при переполнении она уходит первой', async () => {
    const shared = memory();
    const drafts = new EssayDrafts(() => shared);
    drafts.save('u1', 'e1', draft('Accepted.', 1));
    drafts.sent('u1', 'e1', draft('Accepted.', 1), 1);
    drafts.remove('u1', 'e1');
    expect(drafts.acceptedRevision('u1', 'e1')).toBeUndefined();
    drafts.save('u1', 'stub', draft('Accepted.', 0));
    drafts.sent('u1', 'stub', draft('Accepted.', 0), 1);
    for (let minute = 1; minute <= 10; minute++) drafts.save('u1', `e${minute}`, draft(`Text ${minute}.`, minute));
    expect(drafts.acceptedRevision('u1', 'stub')).toBeUndefined();
    expect(drafts.get('u1', 'e1')).toBeDefined();
    drafts.save('u1', 'e1', draft('Accepted again.', 20));
    drafts.sent('u1', 'e1', draft('Accepted again.', 20), 2);
    await drafts.signOut({ keepUnsent: true });
    expect(drafts.acceptedRevision('u1', 'e1')).toBeUndefined();
  });
  it('стирается только тот же текст того же времени правки: новее набранное остаётся неотправленным', () => {
    const drafts = new EssayDrafts(memory);
    const storage = memory();
    const local = new EssayDrafts(() => storage);
    local.save('u1', 'e1', draft('Newer.', 2));
    local.sent('u1', 'e1', draft('Older.', 1), 2);
    expect(local.get('u1', 'e1')).toMatchObject({ body: 'Newer.', sent: false });
    local.sent('u1', 'e1', draft('Newer.', 2), 3);
    expect(local.get('u1', 'e1')).toBeUndefined();
    drafts.sent('u1', 'missing', draft('', 0), 1);
  });
  it('вход стирает копии, которые прежние выпуски оставляли «дошло»; неотправленное остаётся', async () => {
    const storage = memory();
    const drafts = new EssayDrafts(() => storage);
    drafts.save('u1', 'e1', draft('Waiting.', 1));
    drafts.save('u1', 'e2', draft('Already on the server.', 2, true));
    await drafts.signedIn('u1');
    expect(drafts.get('u1', 'e2')).toBeUndefined();
    expect(drafts.get('u1', 'e1')).toMatchObject({ body: 'Waiting.', sent: false });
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
    storage.setItem('greprep.theme', 'dark');
    drafts.save('u2', 'e3', draft('Again.'));
    await drafts.signOut();
    // Выход стирает только черновики: остальное приложения на устройстве остаётся, плюс отметка выхода для соседних вкладок.
    expect([...Array(storage.length).keys()].map((index) => storage.key(index)).sort()).toEqual(['greprep.essay-drafts.epoch', 'greprep.theme']);
  });
  it('нечитаемые данные и отказ хранилища — отчёт и пустой черновик, запись честно говорит «не записалось»', async () => {
    const report = vi.fn();
    const storage = memory();
    storage.setItem(draftKey('e1'), JSON.stringify({ owner: 'u1', body: 1 }));
    expect(new EssayDrafts(() => storage, report).get('u1', 'e1')).toBeUndefined();
    expect(report).toHaveBeenCalledTimes(1);
    storage.setItem(draftKey('e1'), '{');
    expect(new EssayDrafts(() => storage, report).get('u1', 'e1')).toBeUndefined();
    expect(report).toHaveBeenCalledTimes(2);
    // Нечитаемый черновик стирается входом.
    await new EssayDrafts(() => storage, report).signedIn('u1');
    expect(storage.getItem(draftKey('e1'))).toBeNull();
    const failing = new EssayDrafts(() => memory(true), report);
    expect(failing.save('u1', 'e1', draft('Lost.'))).toBe(false);
    expect(report).toHaveBeenCalledTimes(4);
  });
  // Обзор 10.12.2026: на общем компьютере выход в одной вкладке, а вторая при уходе с экрана эссе пишет текст обратно.
  it('выход в соседней вкладке — поздняя запись этой вкладки не возвращает текст прежнего человека', async () => {
    const storage = memory();
    const tabA = new EssayDrafts(() => storage), tabB = new EssayDrafts(() => storage);
    await tabA.signedIn('u1'); await tabB.signedIn('u1');
    expect(tabB.save('u1', 'e1', draft('Before.'))).toBe(true);
    await tabA.signOut();
    expect(tabB.save('u1', 'e1', draft('Mine, after sign-out.'))).toBe(false);
    expect(storage.getItem(draftKey('e1'))).toBeNull();
    // И в самой вкладке, которая вышла: размонтированный экран не пишет после выхода.
    expect(tabA.save('u1', 'e1', draft('Late.'))).toBe(false);
    // Новый вход — новая эпоха: черновики пишутся снова.
    await tabB.signedIn('u2');
    expect(tabB.save('u2', 'e2', draft('Next person.'))).toBe(true);
  });

  it('ответ сохранения, пришедший во вкладку после выхода в соседней, не помечает черновик нового входа', async () => {
    const storage = memory();
    const tabA = new EssayDrafts(() => storage), tabB = new EssayDrafts(() => storage);
    await tabA.signedIn('u1'); await tabB.signedIn('u1');
    await tabA.signOut(); await tabA.signedIn('u1');
    expect(tabA.save('u1', 'e1', draft('Again.'))).toBe(true);
    tabB.sent('u1', 'e1', draft('Again.'), 7);
    expect(tabA.get('u1', 'e1')).toEqual(draft('Again.'));
  });

  it('отметка прошлого выхода уже лежит — выход в соседней вкладке всё равно останавливает запись этой', async () => {
    const storage = memory();
    storage.setItem('greprep.essay-drafts.epoch', 'earlier-sign-out');
    const tabA = new EssayDrafts(() => storage), tabB = new EssayDrafts(() => storage);
    await tabA.signedIn('u1'); await tabB.signedIn('u1');
    expect(tabB.save('u1', 'e1', draft('Before.'))).toBe(true);
    await tabA.signOut();
    expect(tabB.save('u1', 'e1', draft('Mine, after sign-out.'))).toBe(false);
  });

  it('сбой чтения отметки выхода, списка черновиков и удаления — в отчёт только имя ошибки', async () => {
    const report = vi.fn();
    // Разные ошибки у отметки выхода (getItem) и у списка (length): видно, что в отчёт уходят обе.
    const broken: Storage = { ...memory(), get length(): number { throw new DOMException('denied', 'SecurityError'); },
      getItem: () => { throw new DOMException('closed', 'InvalidStateError'); }, removeItem: () => { throw new DOMException('denied', 'NotAllowedError'); } };
    const drafts = new EssayDrafts(() => broken, report);
    await drafts.signedIn('u1');
    expect(report).toHaveBeenCalledWith(new Error('essay draft storage failed: InvalidStateError'));
    expect(report).toHaveBeenCalledWith(new Error('essay draft storage failed: SecurityError'));
    report.mockClear();
    // Отметку выхода не записать — тоже в отчёт.
    await new EssayDrafts(() => memory(true), report).signOut();
    expect(report).toHaveBeenCalledWith(new Error('essay draft storage failed: QuotaExceededError'));
    report.mockClear();
    expect(drafts.unsent('u1')).toEqual([]);
    expect(report).toHaveBeenCalledWith(new Error('essay draft storage failed: SecurityError'));
    const removable = memory();
    removable.setItem(draftKey('e1'), JSON.stringify({ owner: 'u1', ...draft('Text.') }));
    const failingRemove = new EssayDrafts(() => ({ ...removable, get length() { return removable.length; }, getItem: (key) => removable.getItem(key), key: (index) => removable.key(index),
      removeItem: () => { throw new DOMException('denied', 'NotAllowedError'); } }), report);
    report.mockClear();
    failingRemove.remove('u1', 'e1');
    expect(report).toHaveBeenCalledWith(new Error('essay draft storage failed: NotAllowedError'));
  });

  it('discard стирает только тот же черновик: записанный новее (соседняя вкладка) и чужой остаются', async () => {
    const storage = memory();
    const drafts = new EssayDrafts(() => storage);
    await drafts.signedIn('u1');
    expect(drafts.save('u1', 'e1', draft('Read before the request.'))).toBe(true);
    expect(drafts.save('u1', 'e1', draft('Typed in another tab meanwhile.', 1))).toBe(true);
    drafts.discard('u1', 'e1', draft('Read before the request.'));
    expect(drafts.get('u1', 'e1')).toEqual(draft('Typed in another tab meanwhile.', 1));
    drafts.discard('u2', 'e1', draft('Typed in another tab meanwhile.', 1));
    expect(drafts.get('u1', 'e1')).toEqual(draft('Typed in another tab meanwhile.', 1));
    drafts.discard('u1', 'e1', draft('Typed in another tab meanwhile.', 1));
    expect(drafts.get('u1', 'e1')).toBeUndefined();
  });

  it('в отчёт уходит только имя ошибки хранилища, а не кусок текста эссе', () => {
    const report = vi.fn();
    const storage = memory();
    storage.setItem(draftKey('e1'), '{"owner":"u1","body":"My secret essay');
    expect(new EssayDrafts(() => storage, report).get('u1', 'e1')).toBeUndefined();
    const sent = report.mock.calls.map(([error]) => String(error instanceof Error ? `${error.name} ${error.message}` : error));
    expect(sent.join(' ')).not.toContain('secret');
    expect(sent).toEqual(['Error essay draft storage failed: SyntaxError']);
  });

  it('хранилище недоступно (данные сайта запрещены) — отчёт, пусто, без исключений', async () => {
    const report = vi.fn();
    const drafts = new EssayDrafts(() => { throw new DOMException('denied', 'SecurityError'); }, report);
    expect(drafts.get('u1', 'e1')).toBeUndefined();
    expect(drafts.save('u1', 'e1', draft('Nowhere.'))).toBe(false);
    drafts.remove('u1', 'e1');
    await drafts.signedIn('u1');
    await drafts.signOut();
    expect(report).toHaveBeenCalled();
  });
});

describe('версия черновика (ревью s2b п. 4)', () => {
  it('закрыли вкладку посреди сохранения: при открытии сервер с ушедшим текстом — своё сохранение, не другое устройство', () => {
    const storage = memory();
    const drafts = new EssayDrafts(() => storage);
    drafts.save('u1', 'e1', { ...draft('Text A.', 1), base: 4 });
    drafts.sending('u1', 'e1', 'Text A.', 4);
    // Допечатали B и ушли со страницы: B на устройстве, ответа на A нет.
    drafts.save('u1', 'e1', { ...draft('Text A. And B.', 2), base: 4 });
    const local = drafts.get('u1', 'e1');
    expect(local).toMatchObject({ body: 'Text A. And B.', base: 4, sending: { body: 'Text A.', base: 4 } });
    const savedAt = draft('', 1).savedAt;
    expect(openDraft(local, { body: 'Text A.', savedAt, revision: 5 })).toEqual({ state: 'draft', base: 5 });
    // На сервере другой текст — это другое устройство.
    expect(openDraft(local, { body: 'Other device.', savedAt, revision: 5 })).toEqual({ state: 'conflict', base: 4 });
    // Ответ пришёл — отметка снята.
    drafts.sent('u1', 'e1', draft('Text A.', 1), 5);
    expect(drafts.get('u1', 'e1')?.sending).toBeUndefined();
  });
  it('отметка «в пути» одной вкладки не переходит к черновику соседней: при открытии — выбор версии (внешнее ревью)', () => {
    const storage = memory();
    const tabA = new EssayDrafts(() => storage), tabB = new EssayDrafts(() => storage);
    tabA.save('u1', 'e1', { ...draft('Text A.', 1), base: 4 });
    tabA.sending('u1', 'e1', 'Text A.', 4);
    // Вкладку A закрыли до ответа; вкладка B набрала своё поверх версии 4.
    tabB.save('u1', 'e1', { ...draft('Text B.', 2), base: 4 });
    expect(tabB.get('u1', 'e1')?.sending).toBeUndefined();
    // Отметку соседней вкладки к этому черновику не поставить: черновик набран не ею.
    tabA.sending('u1', 'e1', 'Text A.', 4);
    expect(tabB.get('u1', 'e1')?.sending).toBeUndefined();
    expect(openDraft(tabB.get('u1', 'e1'), { body: 'Text A.', savedAt: draft('', 1).savedAt, revision: 5 }).state).toBe('conflict');
  });

  it('черновик до версий новее сервера пишется поверх нынешней версии сервера — с If-Match (внешнее ревью)', () => {
    expect(openDraft(draft('Offline text.', 9), { body: 'Server.', savedAt: draft('', 1).savedAt, revision: 3 })).toEqual({ state: 'draft', base: 3 });
  });

  it('ответ на сохранение одной вкладки не поднимает версию неотправленного черновика соседней — при открытии будет выбор', () => {
    const storage = memory();
    const tabA = new EssayDrafts(() => storage), tabB = new EssayDrafts(() => storage);
    expect(tabB.save('u1', 'e1', { ...draft('Text of tab B.', 2), base: 1 })).toBe(true);
    tabA.sent('u1', 'e1', draft('Text of tab A.', 1), 2);
    expect(tabB.get('u1', 'e1')).toMatchObject({ body: 'Text of tab B.', sent: false, base: 1 });
    expect(openDraft(tabB.get('u1', 'e1'), { body: 'Text of tab A.', savedAt: draft('', 1).savedAt, revision: 2 }).state).toBe('conflict');
    // Свой набор вкладка переносит на новую версию: он набран поверх неё.
    tabB.sent('u1', 'e1', draft('Earlier text of tab B.', 1), 2);
    expect(tabB.get('u1', 'e1')).toMatchObject({ body: 'Text of tab B.', sent: false, base: 2 });
  });
  it.each([
    ['черновика нет', undefined, 'server'],
    ['тот же текст', { ...draft('Server.'), base: 1 }, 'server'],
    ['набран поверх той же версии', { ...draft('Mine.'), base: 5 }, 'draft'],
    ['не дошёл, сервер ушёл вперёд', { ...draft('Mine.'), base: 4 }, 'conflict'],
    ['дошёл, сервер ушёл вперёд', { ...draft('Mine.', 0, true), base: 4 }, 'server'],
    ['до версий, новее сервера', draft('Mine.', 30), 'draft'],
    ['до версий, старше сервера', draft('Mine.', 0), 'server'],
  ] as const)('%s', (_, local, want) => {
    expect(openDraft(local, { body: 'Server.', savedAt: new Date(Date.UTC(2026, 11, 10, 10, 10)).toISOString(), revision: 5 }).state).toBe(want);
  });
});
