import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { z } from 'zod';
import { reportError } from '../errors/report';
import { storedMockSchema, type StoredMock } from './model';
import { hasPending } from './rules';

// Своя база, а не greprep-trainings: у тренировок свои версии и миграции (решение спецификации 07.12.2026).
// signedOut — «Выйти и сохранить»: данные человека ещё здесь, но вкладки их больше не читают и не пишут, пока он не войдёт.
const ownerSchema = z.object({ userId: z.string().nullable(), revision: z.number().int().nonnegative(), signedOut: z.literal(true).optional() });
const changeSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('owner') }), z.object({ kind: z.literal('attempt'), ids: z.array(z.string()) })]);
export type MockChange = z.infer<typeof changeSchema> & { remote?: boolean };
export interface MockOwner { userId: string; revision: number }
interface MockDB extends DBSchema {
  attempts: { key: string; value: unknown };
  quarantine: { key: string; value: unknown };
  meta: { key: string; value: unknown };
}
type Edit = IDBPTransaction<MockDB, ['attempts', 'quarantine', 'meta'], 'readwrite'>;
const stores: ['attempts', 'quarantine', 'meta'] = ['attempts', 'quarantine', 'meta'];
const KEEP_FINISHED = 3;

/** Как у тренировок: каждая операция сверяет владельца, поздняя запись и другая вкладка не переживают выход. */
export class MockStore {
  private db: Promise<IDBPDatabase<MockDB>> | undefined;
  private listeners = new Set<(change: MockChange) => void>();
  private channel: BroadcastChannel;

  constructor(private name = 'greprep-mocks', private report: (e: unknown) => void = reportError) {
    this.channel = new BroadcastChannel(name);
    this.channel.onmessage = (event: MessageEvent<unknown>) => {
      const parsed = changeSchema.safeParse(event.data);
      if (parsed.success) this.emit({ ...parsed.data, remote: true });
    };
  }

  /**
   * Версия 1 — первая, обновлять нечего. Новая версия в другой вкладке просит закрыть соединение (blocking): закрываем,
   * следующая операция откроет базу заново. Миграция v2 добавит обработку blocked, как у тренировок (training/store.ts).
   */
  private open() {
    if (this.db) return this.db;
    const opening = openDB<MockDB>(this.name, 1, {
      upgrade(db) { db.createObjectStore('attempts'); db.createObjectStore('quarantine'); db.createObjectStore('meta'); },
      blocking: () => { void opening.then((db) => { db.close(); if (this.db === opening) this.db = undefined; }); },
      // Браузер закрыл соединение сам — следующая операция откроет базу заново (как у тренировок, training/store.ts).
      terminated: () => { if (this.db === opening) this.db = undefined; },
    }).catch((error: unknown) => { this.db = undefined; throw error; });
    this.db = opening;
    return opening;
  }
  subscribe = (listener: (change: MockChange) => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private emit(change: MockChange) { for (const listener of this.listeners) listener(change); }
  private changed(change: MockChange) { this.emit(change); this.channel.postMessage(change); }
  async close() { this.channel.close(); this.listeners.clear(); (await this.db)?.close(); }

  async signIn(userId: string): Promise<MockOwner> {
    const tx = (await this.open()).transaction(stores, 'readwrite');
    const parsed = ownerSchema.optional().safeParse(await tx.objectStore('meta').get('owner'));
    const old = parsed.success ? parsed.data : undefined;
    if (old?.userId === userId) {
      // Тот же человек после «Выйти и сохранить» — пометка снимается, сохранённое снова его (ревизия прежняя).
      if (old.signedOut) await tx.objectStore('meta').put({ userId, revision: old.revision }, 'owner');
      await tx.done;
      // Соседние вкладки того же человека ждут владельца с выхода — им сигнал, что он снова здесь.
      if (old.signedOut) this.changed({ kind: 'owner' });
      return { userId, revision: old.revision };
    }
    const lost = (await tx.objectStore('attempts').getAll()).filter((raw) => { const stored = storedMockSchema.safeParse(raw); return stored.success && hasPending(stored.data); }).length;
    await tx.objectStore('attempts').clear();
    await tx.objectStore('quarantine').clear();
    // Нечитаемая ревизия не должна случайно совпасть с ревизией открытой вкладки.
    const owner = { userId, revision: parsed.success ? (old?.revision ?? 0) + 1 : Date.now() };
    await tx.objectStore('meta').put(owner, 'owner');
    await tx.done;
    if (!parsed.success) this.report(new Error('mock owner unreadable'));
    if (lost > 0) this.report(new Error(`mock account changed: ${lost} attempts with unsent answers lost`));
    this.changed({ kind: 'owner' });
    return owner;
  }

  /** Владелец попыток этого человека, и помеченный «Выйти и сохранить» (signedOut) — его видят подсчёт и стирание. */
  async ownerOf(userId: string): Promise<{ owner: MockOwner; signedOut: boolean } | undefined> {
    const tx = (await this.open()).transaction('meta', 'readonly');
    const parsed = ownerSchema.safeParse(await tx.store.get('owner'));
    await tx.done;
    return parsed.success && parsed.data.userId === userId ? { owner: { userId, revision: parsed.data.revision }, signedOut: parsed.data.signedOut === true } : undefined;
  }

  async currentOwner(): Promise<MockOwner | undefined> {
    const tx = (await this.open()).transaction('meta', 'readonly');
    const parsed = ownerSchema.safeParse(await tx.store.get('owner'));
    await tx.done;
    return parsed.success && parsed.data.userId !== null && !parsed.data.signedOut ? { userId: parsed.data.userId, revision: parsed.data.revision } : undefined;
  }
  async owns(owner: MockOwner): Promise<boolean> {
    const current = await this.currentOwner();
    return current?.userId === owner.userId && current.revision === owner.revision;
  }
  /** kept — пустить и к сохранённому при «Выйти и сохранить» (пометка signedOut): подсчёт и стирание из другой вкладки. */
  private matches(raw: unknown, owner: MockOwner, kept = false) {
    const current = ownerSchema.safeParse(raw);
    return current.success && current.data.userId === owner.userId && current.data.revision === owner.revision && (kept || !current.data.signedOut);
  }
  private async edit<T>(owner: MockOwner, action: (tx: Edit) => Promise<T>, kept = false): Promise<T | undefined> {
    const tx = (await this.open()).transaction(stores, 'readwrite');
    if (!this.matches(await tx.objectStore('meta').get('owner'), owner, kept)) { await tx.done; return undefined; }
    let result: T;
    try { result = await action(tx); }
    catch (error) {
      // Исключение JS само не откатывает IndexedDB.
      if (!tx.error) tx.abort();
      return tx.done.then(() => { throw error; }, () => { throw error; });
    }
    await tx.done;
    return result;
  }
  private key(owner: MockOwner, id: string) { return `${owner.userId}/${id}`; }

  async signOut(owner: MockOwner): Promise<void> {
    const cleared = await this.edit(owner, async (tx) => {
      await tx.objectStore('attempts').clear();
      await tx.objectStore('quarantine').clear();
      await tx.objectStore('meta').put({ userId: null, revision: owner.revision + 1 }, 'owner');
      return true;
    }, true);
    if (cleared) this.changed({ kind: 'owner' });
  }

  /**
   * «Выйти и сохранить» (решение Даши 11.12.2026): остаются только попытки с неотправленным (ответы, концы частей,
   * эссе). Владелец прежний: вход того же человека дошлёт их, вход другого сотрёт с отчётом (signIn).
   */
  async keepUnsent(owner: MockOwner): Promise<void> {
    const kept = await this.edit(owner, async (tx) => {
      const attempts = tx.objectStore('attempts');
      for (const key of await attempts.getAllKeys()) {
        const record = storedMockSchema.safeParse(await attempts.get(key));
        if (!record.success || !hasPending(record.data)) await attempts.delete(key);
      }
      await tx.objectStore('quarantine').clear();
      // Соседние вкладки того же человека больше не читают и не пишут сохранённое: их сессия кончилась вместе с этой.
      await tx.objectStore('meta').put({ userId: owner.userId, revision: owner.revision, signedOut: true }, 'owner');
      return true;
    });
    if (kept) this.changed({ kind: 'owner' });
  }

  /** Нечитаемая запись уходит в карантин с отчётом без содержимого: попытка остаётся на сервере. */
  private async quarantine(owner: MockOwner, keys: string[]) {
    if (keys.length === 0) return;
    const removed = await this.edit(owner, async (tx) => {
      const ids: string[] = [];
      for (const key of keys) {
        const raw = await tx.objectStore('attempts').get(key);
        if (raw === undefined || storedMockSchema.safeParse(raw).success) continue;
        await tx.objectStore('quarantine').put(raw, key);
        await tx.objectStore('attempts').delete(key);
        ids.push(key.slice(owner.userId.length + 1));
      }
      return ids;
    });
    if (removed?.length) {
      this.report(new Error(`mock record unreadable: ${removed.length} quarantined`));
      this.changed({ kind: 'attempt', ids: removed });
    }
  }

  async get(owner: MockOwner, id: string): Promise<StoredMock | undefined> {
    const tx = (await this.open()).transaction(['attempts', 'meta'], 'readonly');
    if (!this.matches(await tx.objectStore('meta').get('owner'), owner)) { await tx.done; return undefined; }
    const raw = await tx.objectStore('attempts').get(this.key(owner, id));
    await tx.done;
    if (raw === undefined) return undefined;
    const parsed = storedMockSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
    await this.quarantine(owner, [this.key(owner, id)]);
    return undefined;
  }

  async list(owner: MockOwner, kept = false): Promise<StoredMock[]> {
    const tx = (await this.open()).transaction(['attempts', 'meta'], 'readonly');
    if (!this.matches(await tx.objectStore('meta').get('owner'), owner, kept)) { await tx.done; return []; }
    const [keys, records] = await Promise.all([tx.objectStore('attempts').getAllKeys(), tx.objectStore('attempts').getAll()]);
    await tx.done;
    const all: StoredMock[] = [], invalid: string[] = [];
    records.forEach((raw, index) => {
      const parsed = storedMockSchema.safeParse(raw);
      if (parsed.success) all.push(parsed.data); else invalid.push(keys[index]!);
    });
    await this.quarantine(owner, invalid);
    return all;
  }

  /**
   * Пишет новую копию, а существующую сливает с ней (change): проверка и запись в одной транзакции, поэтому ответы
   * соседней вкладки между чтением и записью не теряются. Другой владелец — undefined.
   */
  async upsert(owner: MockOwner, id: string, change: (existing: StoredMock | undefined) => StoredMock | undefined): Promise<StoredMock | undefined> {
    const key = this.key(owner, id);
    const result = await this.edit(owner, async (tx) => {
      const existing = storedMockSchema.safeParse(await tx.objectStore('attempts').get(key));
      const before = existing.success ? existing.data : undefined;
      const next = change(before);
      if (!next) return { stored: before, changed: false };
      const checked = storedMockSchema.parse(next);
      const changed = JSON.stringify(before) !== JSON.stringify(checked);
      if (changed) await tx.objectStore('attempts').put(checked, key);
      return { stored: checked, changed };
    });
    if (result?.changed) this.changed({ kind: 'attempt', ids: [id] });
    return result?.stored;
  }

  /** Уборка: незаконченные и неотправленные остаются, законченных — три последних. */
  async prune(owner: MockOwner): Promise<void> {
    const finished = (await this.list(owner)).filter((m) => m.attempt.finishedAt && !hasPending(m)).sort((a, b) => b.openedAt - a.openedAt).slice(KEEP_FINISHED);
    if (!finished.length) return;
    const removed = await this.edit(owner, async (tx) => {
      const ids: string[] = [];
      for (const candidate of finished) {
        const parsed = storedMockSchema.safeParse(await tx.objectStore('attempts').get(this.key(owner, candidate.attempt.id)));
        if (!parsed.success || hasPending(parsed.data)) continue;
        await tx.objectStore('attempts').delete(this.key(owner, candidate.attempt.id));
        ids.push(candidate.attempt.id);
      }
      return ids;
    });
    if (removed?.length) this.changed({ kind: 'attempt', ids: removed });
  }
}
