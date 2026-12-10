import { ApiError } from '@greprep/api-client';
import { describe, expect, it, vi } from 'vitest';
import { START_INTENT_TTL_MS, StartIntents } from './startIntents';

/** Хранилище страницы в памяти: localStorage в node нет, а в тестах нужен общий для «вкладок» и «перезагрузок». */
class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length() { return this.items.size; }
  clear() { this.items.clear(); }
  getItem(key: string) { return this.items.get(key) ?? null; }
  key(index: number) { return [...this.items.keys()][index] ?? null; }
  removeItem(key: string) { this.items.delete(key); }
  setItem(key: string, value: string) { this.items.set(key, String(value)); }
}

const OWNER = 'user-1';
/** Записи намерений в хранилище (метка выхода — не запись). */
const intentKeys = (storage: Storage) => Array.from({ length: storage.length }, (_, index) => storage.key(index)!).filter((key) => key.startsWith('greprep.start-intent.'));
const REQUEST = { exam: 'gre', section: 'verbal', questionTypes: ['text_completion'], count: 10, mode: 'practice' };
const CAPS = 'text_completion,passage';
const offline = () => new ApiError('network', { message: 'POST /api/trainings: network error' });

/** Счётчик общий у всех экземпляров: «перезагруженная» страница не должна случайно выдумать тот же ключ. */
let next = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;

function setup(storage: Storage = new MemoryStorage()) {
  let now = 1_000_000;
  const intents = new StartIntents(() => storage, () => now, uuid);
  return { intents, storage, advance: (ms: number) => { now += ms; } };
}

/** Старт, который отдаёт ключ или падает той ошибкой, что дали. */
const sendWith = (keys: string[], error?: unknown) => (key: string) => {
  keys.push(key);
  return error === undefined ? Promise.resolve(key) : Promise.reject(error);
};

describe('StartIntents', () => {
  it('повтор того же старта после обрыва идёт с тем же ключом, успех освобождает ключ', async () => {
    const { intents } = setup();
    const keys: string[] = [];
    await expect(intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, offline()))).rejects.toThrow(ApiError);
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    // Сервер ответил: следующее нажатие — новое намерение.
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('другие настройки, другая операция, другие возможности клиента и другой человек — другой ключ', async () => {
    const { intents } = setup();
    const keys: string[] = [];
    const fail = sendWith(keys, offline());
    await intents.start(OWNER, 'training', REQUEST, CAPS, fail).catch(() => {});
    await intents.start(OWNER, 'training', { ...REQUEST, count: 11 }, CAPS, fail).catch(() => {});
    await intents.start(OWNER, 'words', REQUEST, CAPS, fail).catch(() => {});
    await intents.start(OWNER, 'training', REQUEST, `${CAPS},figure`, fail).catch(() => {});
    await intents.start('user-2', 'training', REQUEST, CAPS, fail).catch(() => {});
    expect(new Set(keys).size).toBe(5);
  });

  it('у каждого набора своих настроек свой ключ: перебор разделов «Ошибок» не теряет ключ первого', async () => {
    const { intents } = setup();
    const keys: string[] = [];
    const second = { ...REQUEST, section: 'quant' };
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, offline())).catch(() => {});
    await intents.start(OWNER, 'training', second, CAPS, sendWith(keys, offline())).catch(() => {});
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, offline())).catch(() => {});
    await intents.start(OWNER, 'training', second, CAPS, sendWith(keys, offline())).catch(() => {});
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).toBe(keys[1]);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('ключ живёт десять минут с последней попытки (решение Даши 11.12.2026)', async () => {
    const { intents, advance } = setup();
    const keys: string[] = [];
    const fail = sendWith(keys, offline());
    await intents.start(OWNER, 'essay', { random: true }, '', fail).catch(() => {});
    advance(START_INTENT_TTL_MS - 1);
    await intents.start(OWNER, 'essay', { random: true }, '', fail).catch(() => {});
    // Отсчёт — от последней попытки: человек, который всё это время повторял, всё ещё повторяет то же нажатие.
    advance(START_INTENT_TTL_MS - 1);
    await intents.start(OWNER, 'essay', { random: true }, '', fail).catch(() => {});
    advance(START_INTENT_TTL_MS);
    await intents.start(OWNER, 'essay', { random: true }, '', fail).catch(() => {});
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[0]);
  });

  it('ключ записан до отправки: перезагрузка посреди запроса и вторая вкладка повторяют тот же ключ', async () => {
    const storage = new MemoryStorage();
    const first = setup(storage);
    const keys: string[] = [];
    let release!: () => void;
    const pending = first.intents.start(OWNER, 'words', REQUEST, '', (key) => { keys.push(key); return new Promise<string>((resolve) => { release = () => resolve(key); }); });
    await vi.waitFor(() => expect(keys).toHaveLength(1));
    // Новая страница — новый экземпляр с тем же хранилищем.
    const reloaded = setup(storage);
    await reloaded.intents.start(OWNER, 'words', REQUEST, '', sendWith(keys));
    expect(keys[1]).toBe(keys[0]);
    release();
    await pending;
  });

  it('422 idempotency_key_reused освобождает ключ: следующее нажатие идёт с новым', async () => {
    const { intents } = setup();
    const keys: string[] = [];
    const reused = new ApiError('server', { status: 422, code: 'idempotency_key_reused', message: 'reused' });
    await expect(intents.start(OWNER, 'essay', { random: true }, '', sendWith(keys, reused))).rejects.toBe(reused);
    await intents.start(OWNER, 'essay', { random: true }, '', sendWith(keys));
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('отказ сервера ключ не занимает (договор): повтор того же нажатия идёт с тем же ключом', async () => {
    const { intents } = setup();
    const keys: string[] = [];
    const noQuestions = new ApiError('server', { status: 409, code: 'no_questions', message: 'none' });
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, noQuestions)).catch(() => {});
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, new ApiError('server', { status: 503, code: 'unavailable', message: 'down' }))).catch(() => {});
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
  });

  it('хранит только отпечаток запроса: своей темы эссе в хранилище нет', async () => {
    const { intents, storage } = setup();
    await intents.start(OWNER, 'essay', { claim: 'Private thoughts about my family', timed: true }, '', sendWith([], offline())).catch(() => {});
    const stored = Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!)).join('\n');
    expect(stored).toContain(OWNER);
    expect(stored).not.toContain('Private');
    expect(stored).not.toContain('claim');
  });

  it('выход стирает ключи, вход другого человека — ключи прежнего', async () => {
    const storage = new MemoryStorage();
    const { intents } = setup(storage);
    const keys: string[] = [];
    const fail = sendWith(keys, offline());
    await intents.start(OWNER, 'training', REQUEST, CAPS, fail).catch(() => {});
    await intents.signedIn(OWNER);
    await intents.start(OWNER, 'training', REQUEST, CAPS, fail).catch(() => {});
    await intents.signOut();
    expect(intentKeys(storage)).toEqual([]);
    await intents.signedIn(OWNER);
    await intents.start(OWNER, 'training', REQUEST, CAPS, fail).catch(() => {});
    await intents.signedIn('user-2');
    expect(intentKeys(storage)).toEqual([]);
    await intents.signedIn(OWNER);
    await intents.start(OWNER, 'training', REQUEST, CAPS, fail).catch(() => {});
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[2]);
    // Пауза после 401 ключи оставляет: тот же человек войдёт и повторит.
    intents.pause();
    intents.setUnauthorizedHandler();
    await intents.start(OWNER, 'training', REQUEST, CAPS, fail).catch(() => {});
    expect(keys[4]).toBe(keys[3]);
  });

  it('испорченная запись после перезагрузки не мешает старту и заменяется (своя вкладка помнит ключ сама)', async () => {
    const storage = new MemoryStorage();
    const keys: string[] = [];
    await setup(storage).intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, offline())).catch(() => {});
    const [name] = intentKeys(storage);
    storage.setItem(name!, '{"owner":');
    await setup(storage).intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, offline())).catch(() => {});
    storage.setItem(name!, JSON.stringify({ owner: OWNER, key: 'not-a-uuid', at: 1 }));
    await setup(storage).intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    expect(new Set(keys).size).toBe(3);
    expect(keys.every((key) => /^[0-9a-f-]{36}$/.test(key))).toBe(true);
  });

  it('хранилище перестало принимать записи (переполнено): повтор идёт с ключом из памяти вкладки, а не с новым', async () => {
    const storage = new MemoryStorage();
    const { intents } = setup(storage);
    const keys: string[] = [];
    await intents.start(OWNER, 'training', { ...REQUEST, count: 1 }, CAPS, sendWith(keys, offline())).catch(() => {});
    vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, offline())).catch(() => {});
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    expect(keys[2]).toBe(keys[1]);
    // Ответ сервера освободил ключ и в памяти: следующее нажатие — новое намерение.
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    expect(keys[3]).not.toBe(keys[1]);
  });

  it('переполнение в одной вкладке не стирает записи соседней: её повтор идёт с прежним ключом', async () => {
    const storage = new MemoryStorage();
    const a = setup(storage).intents;
    const b = setup(storage).intents;
    const keys: string[] = [];
    await a.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, offline())).catch(() => {});
    const setItem = vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    await b.start(OWNER, 'essay', { random: true }, '', sendWith([], offline())).catch(() => {});
    setItem.mockRestore();
    expect(intentKeys(storage)).toHaveLength(1);
    await a.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    expect(keys[1]).toBe(keys[0]);
  });

  it('вкладке после выхода в соседней писать нельзя, но свой повтор она помнит в памяти', async () => {
    const storage = new MemoryStorage();
    const stale = setup(storage).intents;
    const fresh = setup(storage).intents;
    await stale.signedIn(OWNER);
    await fresh.signedIn(OWNER);
    await fresh.signOut();
    await fresh.signedIn(OWNER);
    const keys: string[] = [];
    await stale.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, offline())).catch(() => {});
    await stale.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    await stale.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(intentKeys(storage)).toEqual([]);
  });

  it('выход посреди старта (пока считается отпечаток) — запись не остаётся на устройстве', async () => {
    const storage = new MemoryStorage();
    const { intents } = setup(storage);
    await intents.signedIn(OWNER);
    const pending = intents.start(OWNER, 'training', REQUEST, CAPS, sendWith([], offline())).catch(() => {});
    await intents.signOut();
    await pending;
    expect(intentKeys(storage)).toEqual([]);
  });

  it('вкладка, вошедшая до выхода в соседней вкладке, записей уже не кладёт и чужих не трогает', async () => {
    const storage = new MemoryStorage();
    const stale = setup(storage).intents;
    const fresh = setup(storage).intents;
    await stale.signedIn(OWNER);
    await fresh.signedIn(OWNER);
    await fresh.signOut();
    await fresh.signedIn('user-2');
    await fresh.start('user-2', 'essay', { random: true }, '', sendWith([], offline())).catch(() => {});
    const before = intentKeys(storage);
    expect(before).toHaveLength(1);
    await stale.start(OWNER, 'training', REQUEST, CAPS, sendWith([], offline())).catch(() => {});
    expect(intentKeys(storage)).toEqual(before);
  });

  it('недоступное хранилище страницы (Safari без данных сайта): ключ живёт в памяти вкладки', async () => {
    const broken = () => { throw new DOMException('denied', 'SecurityError'); };
    const intents = new StartIntents(broken, () => 0, uuid);
    const keys: string[] = [];
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys, offline())).catch(() => {});
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    await intents.signOut();
    await intents.start(OWNER, 'training', REQUEST, CAPS, sendWith(keys));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('записей не больше предела: самые старые уходят', async () => {
    const { intents, advance } = setup();
    const keys: string[] = [];
    for (let count = 1; count <= 25; count++) {
      await intents.start(OWNER, 'training', { ...REQUEST, count }, CAPS, sendWith(keys, offline())).catch(() => {});
      advance(1);
    }
    await intents.start(OWNER, 'training', { ...REQUEST, count: 25 }, CAPS, sendWith(keys, offline())).catch(() => {});
    await intents.start(OWNER, 'training', { ...REQUEST, count: 1 }, CAPS, sendWith(keys, offline())).catch(() => {});
    expect(keys[25]).toBe(keys[24]);
    expect(keys[26]).not.toBe(keys[0]);
  });
});
