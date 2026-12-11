import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { z } from 'zod';
import { reportError } from '../errors/report';
import { pendingReportSchema, storedTrainingSchema, type PendingReport, type StoredTraining } from './model';
import { LeavingDraftStore } from './leavingDraftStore';
import { ReportDraftStore } from './reportDraftStore';

// signedOut — «Выйти и сохранить»: данные человека ещё здесь, но вкладки их больше не читают и не пишут, пока он не войдёт.
const ownerSchema = z.object({ userId: z.string().nullable(), revision: z.number().int().nonnegative(), signedOut: z.literal(true).optional() });
const changeSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('owner') }),
  z.object({ kind: z.literal('training'), ids: z.array(z.string()), activeChanged: z.boolean() }), z.object({ kind: z.literal('reports') }),
  // Занятия «Учить слова» живут в той же базе и у того же владельца (learn/store.ts). confirmed — сервер принял то, что
  // меняет слова человека (старт, отметки «Уже знаю», конец): карточки словаря в кэше устарели.
  z.object({ kind: z.literal('words'), ids: z.array(z.string()), confirmed: z.boolean().optional() }),
  // Круг отправки закончен, и сервер что-то принял (ответы, конец): статистика главной и «Прогресса» устарела. Одно
  // событие на круг, а не на каждую запись — главная не перезапрашивается на каждое подтверждение (обзор 10.12.2026).
  z.object({ kind: z.literal('synced') })]);
export type TrainingChange = z.infer<typeof changeSchema> & { remote?: boolean };
export interface TrainingOwner { userId: string; revision: number }
export interface TrainingDB extends DBSchema {
  trainings: { key: string; value: unknown };
  reports: { key: string; value: unknown };
  quarantine: { key: string; value: unknown };
  meta: { key: string; value: unknown };
  wordSessions: { key: string; value: unknown };
  // Озвучка слов занятий (learn/audio.ts): файлы MP3 по ключу, у того же владельца — выход стирает и их.
  wordAudio: { key: string; value: unknown };
}
type Stores = ['trainings', 'reports', 'quarantine', 'meta', 'wordSessions', 'wordAudio'];
export type StoreEdit = IDBPTransaction<TrainingDB, Stores, 'readwrite'>;
type Edit = StoreEdit;
const stores: Stores = ['trainings', 'reports', 'quarantine', 'meta', 'wordSessions', 'wordAudio'];
const KEEP_FINISHED = 3;
/** Очередь занятия словами — без разбора всей записи (её схема — в learn/model.ts, а база общая). */
const wordQueueSchema = z.object({ unsent: z.array(z.string()), unsentKnown: z.array(z.string()), heldKnown: z.array(z.string()).default([]),
  lateKnown: z.record(z.string(), z.string()).default({}), finish: z.unknown().optional(), finishSent: z.boolean() });

export class TrainingStorageBlockedError extends Error {
  constructor() { super('training database upgrade blocked'); this.name = 'TrainingStorageBlockedError'; }
}
export class TrainingMissingError extends Error {
  constructor() { super('training record missing'); this.name = 'TrainingMissingError'; }
}
export class TrainingOwnerChangedError extends Error {
  constructor() { super('training report not saved: owner changed'); this.name = 'TrainingOwnerChangedError'; }
}

/** Поздняя запись и другая вкладка не возвращают данные после выхода: каждая операция сверяет владельца. */
export class TrainingStore {
  private db: Promise<IDBPDatabase<TrainingDB>> | undefined;
  private listeners = new Set<(change: TrainingChange) => void>();
  private channel: BroadcastChannel;
  readonly reportDrafts: ReportDraftStore;
  readonly leavingDrafts: LeavingDraftStore;

  constructor(private name = 'greprep-trainings', private report: (e: unknown) => void = reportError) {
    this.reportDrafts = new ReportDraftStore(name, report);
    this.leavingDrafts = new LeavingDraftStore(name);
    this.channel = new BroadcastChannel(name);
    this.channel.onmessage = (event: MessageEvent<unknown>) => {
      const parsed = changeSchema.safeParse(event.data);
      if (parsed.success) this.emit({ ...parsed.data, remote: true });
    };
  }

  private open() {
    if (this.db) return this.db;
    let blocked = false;
    let rejectBlocked: (error: Error) => void = () => {};
    const blockedRequest = new Promise<never>((_resolve, reject) => { rejectBlocked = reject; });
    const opening = openDB<TrainingDB>(this.name, 4, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) { db.createObjectStore('trainings'); db.createObjectStore('quarantine'); db.createObjectStore('meta'); }
        if (oldVersion < 2) db.createObjectStore('reports');
        // Занятия «Учить слова» (learn/store.ts): владелец и ревизия — общие с тренировками.
        if (oldVersion < 3) db.createObjectStore('wordSessions');
        if (oldVersion < 4) db.createObjectStore('wordAudio');
      },
      blocked() { blocked = true; rejectBlocked(new TrainingStorageBlockedError()); },
      blocking: () => {
        void opening.then((db) => { db.close(); if (this.db === cached) this.db = undefined; });
      },
      // Браузер закрыл соединение сам (WKWebView потерял процесс IndexedDB, человек очистил данные сайта): следующая
      // операция откроет базу заново, а не будет падать InvalidStateError до перезагрузки (обзор 10.12.2026).
      terminated: () => { if (this.db === cached) this.db = undefined; },
    });
    // Запрос IndexedDB нельзя отменить. После blocked он ещё откроется: закрываем позднее соединение.
    const available = opening.then((db) => { if (blocked) db.close(); return db; });
    const cached = Promise.race([available, blockedRequest]).catch((error: unknown) => {
      if (this.db === cached) this.db = undefined;
      throw error;
    });
    this.db = cached;
    return cached;
  }
  subscribe = (listener: (change: TrainingChange) => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private emit(change: TrainingChange) { for (const listener of this.listeners) listener(change); }
  private changed(change: TrainingChange) { this.emit(change); this.channel.postMessage(change); }
  async close() { this.channel.close(); this.listeners.clear(); (await this.db)?.close(); }

  async signIn(userId: string): Promise<TrainingOwner> {
    const tx = (await this.open()).transaction(stores, 'readwrite');
    const raw = await tx.objectStore('meta').get('owner');
    const parsed = ownerSchema.optional().safeParse(raw);
    const old = parsed.success ? parsed.data : undefined;
    if (old?.userId === userId) {
      // Тот же человек после «Выйти и сохранить» — пометка снимается, сохранённое снова его (ревизия прежняя).
      if (old.signedOut) await tx.objectStore('meta').put({ userId, revision: old.revision }, 'owner');
      await tx.done;
      // Соседние вкладки того же человека ждут владельца с выхода — им сигнал, что он снова здесь.
      if (old.signedOut) this.changed({ kind: 'owner' });
      return { userId, revision: old.revision };
    }
    const lost = (await tx.objectStore('trainings').getAll()).reduce<number>((sum, record) => {
      const pending = z.object({ unsent: z.array(z.number()) }).safeParse(record);
      return sum + (pending.success ? pending.data.unsent.length : 0);
    }, 0);
    const lostReports = await tx.objectStore('reports').count();
    const lostWords = (await tx.objectStore('wordSessions').getAll()).reduce<number>((sum, record) => {
      const pending = z.object({ unsent: z.array(z.string()), unsentKnown: z.array(z.string()), heldKnown: z.array(z.string()).default([]),
        lateKnown: z.record(z.string(), z.string()).default({}) }).safeParse(record);
      return sum + (pending.success ? pending.data.unsent.length + pending.data.unsentKnown.length + pending.data.heldKnown.length + Object.keys(pending.data.lateKnown).length : 0);
    }, 0);
    await tx.objectStore('reports').clear();
    await tx.objectStore('trainings').clear();
    await tx.objectStore('quarantine').clear();
    await tx.objectStore('wordSessions').clear();
    await tx.objectStore('wordAudio').clear();
    // Нечитаемая ревизия не должна случайно совпасть с прежней ревизией открытой вкладки.
    const owner = { userId, revision: parsed.success ? (old?.revision ?? 0) + 1 : Date.now() };
    await tx.objectStore('meta').put(owner, 'owner');
    await tx.done;
    if (old?.userId) this.reportDrafts.clear(old.userId);
    if (!parsed.success) this.report(new Error('training owner unreadable'));
    if (lost > 0) this.report(new Error(`training account changed: ${lost} unsent answers lost`));
    if (lostReports > 0) this.report(new Error(`training account changed: ${lostReports} unsent reports lost`));
    if (lostWords > 0) this.report(new Error(`words account changed: ${lostWords} unsent answers lost`));
    this.changed({ kind: 'owner' });
    return owner;
  }

  /** Владелец записей этого человека, и помеченный «Выйти и сохранить» (signedOut) — его видят подсчёт и стирание. */
  async ownerOf(userId: string): Promise<{ owner: TrainingOwner; signedOut: boolean } | undefined> {
    const tx = (await this.open()).transaction('meta', 'readonly');
    const parsed = ownerSchema.safeParse(await tx.store.get('owner'));
    await tx.done;
    return parsed.success && parsed.data.userId === userId ? { owner: { userId, revision: parsed.data.revision }, signedOut: parsed.data.signedOut === true } : undefined;
  }

  async currentOwner(): Promise<TrainingOwner | undefined> {
    const tx = (await this.open()).transaction('meta', 'readonly');
    const parsed = ownerSchema.safeParse(await tx.store.get('owner'));
    await tx.done;
    return parsed.success && parsed.data.userId !== null && !parsed.data.signedOut ? { userId: parsed.data.userId, revision: parsed.data.revision } : undefined;
  }
  async owns(owner: TrainingOwner): Promise<boolean> {
    const current = await this.currentOwner();
    return current?.userId === owner.userId && current.revision === owner.revision;
  }
  /** kept — пустить и к сохранённому при «Выйти и сохранить» (пометка signedOut): подсчёт и стирание из другой вкладки. */
  private matches(raw: unknown, owner: TrainingOwner, kept = false) {
    const current = ownerSchema.safeParse(raw);
    return current.success && current.data.userId === owner.userId && current.data.revision === owner.revision && (kept || !current.data.signedOut);
  }
  private async edit<T>(owner: TrainingOwner, action: (tx: Edit) => Promise<T>, kept = false): Promise<T | undefined> {
    const tx = (await this.open()).transaction(stores, 'readwrite');
    if (!this.matches(await tx.objectStore('meta').get('owner'), owner, kept)) { await tx.done; return undefined; }
    let result: T;
    try { result = await action(tx); }
    catch (error) {
      // Исключение JS само не откатывает IndexedDB: уже записанная очередь иначе переживёт отказ удаления.
      if (!tx.error) tx.abort();
      return tx.done.then(() => { throw error; }, () => { throw error; });
    }
    await tx.done;
    return result;
  }
  private key(owner: TrainingOwner, id: string) { return `${owner.userId}/${id}`; }

  /** Запись занятий словами (learn/store.ts): та же транзакция с проверкой владельца, что у тренировок. */
  write<T>(owner: TrainingOwner, action: (tx: StoreEdit) => Promise<T>): Promise<T | undefined> { return this.edit(owner, action); }
  /** Чтение занятий словами без блокировки соседних вкладок; другой владелец — undefined. */
  async readWords<T>(owner: TrainingOwner, action: (tx: IDBPTransaction<TrainingDB, ['wordSessions', 'meta'], 'readonly'>) => Promise<T>, kept = false): Promise<T | undefined> {
    const tx = (await this.open()).transaction(['wordSessions', 'meta'], 'readonly');
    if (!this.matches(await tx.objectStore('meta').get('owner'), owner, kept)) { await tx.done; return undefined; }
    const result = await action(tx);
    await tx.done;
    return result;
  }
  /** Чтение озвучки слов (learn/audio.ts) без блокировки соседних вкладок; другой владелец — undefined. */
  async readAudio<T>(owner: TrainingOwner, action: (tx: IDBPTransaction<TrainingDB, ['wordAudio', 'meta'], 'readonly'>) => Promise<T>): Promise<T | undefined> {
    const tx = (await this.open()).transaction(['wordAudio', 'meta'], 'readonly');
    if (!this.matches(await tx.objectStore('meta').get('owner'), owner)) { await tx.done; return undefined; }
    const result = await action(tx);
    await tx.done;
    return result;
  }
  /** Изменение занятий словами — своей вкладке и соседним. */
  announce(change: TrainingChange): void { this.changed(change); }

  async signOut(owner: TrainingOwner): Promise<void> {
    this.reportDrafts.clear(owner.userId);
    const cleared = await this.edit(owner, async (tx) => {
      await tx.objectStore('trainings').clear();
      await tx.objectStore('reports').clear();
      await tx.objectStore('quarantine').clear();
      await tx.objectStore('wordSessions').clear();
      await tx.objectStore('wordAudio').clear();
      await tx.objectStore('meta').put({ userId: null, revision: owner.revision + 1 }, 'owner');
      return true;
    }, true);
    if (cleared) this.changed({ kind: 'owner' });
  }

  /**
   * «Выйти и сохранить» (решение Даши 11.12.2026): на устройстве остаётся только то, чего сервер ещё не получил, —
   * тренировки с неотправленными ответами или концом, сообщения об ошибке и занятия словами с очередью. Владелец и
   * ревизия прежние: вход того же человека дошлёт это (requestSync после входа, журнал ухода тоже восстановится), вход
   * другого сотрёт с отчётом о потерянном (signIn). Остальное — копии сессий, звук, карантин — уходит, как при выходе.
   */
  async keepUnsent(owner: TrainingOwner): Promise<void> {
    this.reportDrafts.clear(owner.userId);
    const kept = await this.edit(owner, async (tx) => {
      const trainings = tx.objectStore('trainings');
      for (const key of await trainings.getAllKeys()) {
        const record = storedTrainingSchema.safeParse(await trainings.get(key));
        if (!record.success || record.data.unsent.length === 0 && !(record.data.finish && !record.data.finishSent)) await trainings.delete(key);
      }
      const words = tx.objectStore('wordSessions');
      for (const key of await words.getAllKeys()) {
        const record = wordQueueSchema.safeParse(await words.get(key));
        if (!record.success || !(record.data.finish && !record.data.finishSent) && record.data.unsent.length + record.data.unsentKnown.length
          + record.data.heldKnown.length + Object.keys(record.data.lateKnown).length === 0) await words.delete(key);
      }
      await tx.objectStore('quarantine').clear();
      await tx.objectStore('wordAudio').clear();
      // Соседние вкладки того же человека больше не читают и не пишут сохранённое: их сессия кончилась вместе с этой.
      await tx.objectStore('meta').put({ userId: owner.userId, revision: owner.revision, signedOut: true }, 'owner');
      return true;
    });
    if (kept) this.changed({ kind: 'owner' });
  }

  /** Обычное чтение не мешает соседним вкладкам. Карантин — отдельная запись с повторной проверкой. */
  private async quarantine(owner: TrainingOwner, keys: string[]) {
    if (keys.length === 0) return;
    const removed = await this.edit(owner, async (tx) => {
      const ids: string[] = [];
      for (const key of keys) {
        const raw = await tx.objectStore('trainings').get(key);
        if (raw === undefined || storedTrainingSchema.safeParse(raw).success) continue;
        await tx.objectStore('quarantine').put(raw, key);
        await tx.objectStore('trainings').delete(key);
        ids.push(key.slice(owner.userId.length + 1));
      }
      return ids;
    });
    if (removed?.length) {
      for (const _id of removed) this.report(new Error('training record unreadable: invalid stored training'));
      this.changed({ kind: 'training', ids: removed, activeChanged: true });
    }
  }

  async get(owner: TrainingOwner, id: string): Promise<StoredTraining | undefined> {
    const tx = (await this.open()).transaction(['trainings', 'meta'], 'readonly');
    if (!this.matches(await tx.objectStore('meta').get('owner'), owner)) { await tx.done; return undefined; }
    const key = this.key(owner, id);
    const raw = await tx.objectStore('trainings').get(key);
    await tx.done;
    if (raw === undefined) return undefined;
    const parsed = storedTrainingSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
    await this.quarantine(owner, [key]);
    return undefined;
  }

  async list(owner: TrainingOwner, kept = false): Promise<StoredTraining[]> {
    const tx = (await this.open()).transaction(['trainings', 'meta'], 'readonly');
    if (!this.matches(await tx.objectStore('meta').get('owner'), owner, kept)) { await tx.done; return []; }
    const [keys, records] = await Promise.all([tx.objectStore('trainings').getAllKeys(), tx.objectStore('trainings').getAll()]);
    await tx.done;
    const all: StoredTraining[] = [], invalid: string[] = [];
    records.forEach((raw, index) => {
      const parsed = storedTrainingSchema.safeParse(raw);
      if (parsed.success) all.push(parsed.data); else if (keys[index] !== undefined) invalid.push(keys[index]);
    });
    await this.quarantine(owner, invalid);
    return all;
  }

  async put(owner: TrainingOwner, training: StoredTraining): Promise<boolean> {
    const checked = storedTrainingSchema.parse(training);
    const written = await this.edit(owner, async (tx) => {
      await tx.objectStore('trainings').put(checked, this.key(owner, checked.session.id));
      return true;
    });
    if (written) this.changed({ kind: 'training', ids: [checked.session.id], activeChanged: true });
    return written ?? false;
  }

  /**
   * Записывает, только если такой тренировки ещё нет, — проверка и запись в одной транзакции: копия с сервера
   * не затирает ответы и очередь, которые соседняя вкладка успела сохранить между ними. Возвращает то, что
   * лежит после записи; другой владелец — undefined.
   */
  async add(owner: TrainingOwner, training: StoredTraining): Promise<StoredTraining | undefined> {
    const checked = storedTrainingSchema.parse(training);
    const key = this.key(owner, checked.session.id);
    const result = await this.edit(owner, async (tx) => {
      const existing = storedTrainingSchema.safeParse(await tx.objectStore('trainings').get(key));
      if (existing.success) return { training: existing.data, added: false };
      await tx.objectStore('trainings').put(checked, key);
      return { training: checked, added: true };
    });
    if (result?.added) this.changed({ kind: 'training', ids: [checked.session.id], activeChanged: true });
    return result?.training;
  }

  async update(owner: TrainingOwner, id: string, change: (t: StoredTraining) => StoredTraining): Promise<boolean> {
    const result = await this.edit(owner, async (tx) => {
      const raw = await tx.objectStore('trainings').get(this.key(owner, id));
      const parsed = storedTrainingSchema.safeParse(raw);
      if (!parsed.success) return undefined;
      const next = storedTrainingSchema.parse(change(parsed.data));
      const changed = JSON.stringify(parsed.data) !== JSON.stringify(next);
      if (changed) await tx.objectStore('trainings').put(next, this.key(owner, id));
      return { changed, activeChanged: Boolean(parsed.data.finish) !== Boolean(next.finish) };
    });
    if (result?.changed) this.changed({ kind: 'training', ids: [id], activeChanged: result.activeChanged });
    return result !== undefined;
  }

  /** keep — тренировки, открытые на экранах (замок hold в репозитории): незаконченную такую уборка не трогает. */
  async prune(owner: TrainingOwner, keep: ReadonlySet<string> = new Set()): Promise<void> {
    const all = (await this.list(owner)).sort((a, b) => b.startedAtMillis - a.startedAtMillis);
    const finished = all.filter((t) => t.finish && t.finishSent && t.unsent.length === 0).slice(KEEP_FINISHED);
    // Из незаконченных остаётся та, с которой работали последней (взяли с сервера, ответ или черновик), а не
    // начатая последней: старую сессию можно продолжить из истории «Прогресса», а синхронизация с уборкой идёт
    // и при первом выборе варианта, и при возврате в приложение — без этого открытая сессия удалилась бы.
    const activity = (t: StoredTraining) => Math.max(t.startedAtMillis, t.openedAtMillis ?? 0, ...Object.values(t.editedAt ?? {}));
    const abandoned = all.filter((t) => !t.finish).sort((a, b) => activity(b) - activity(a)).slice(1).filter((t) => t.unsent.length === 0 && !keep.has(t.session.id));
    const candidates = [...finished, ...abandoned];
    if (!candidates.length) {
      if (await this.owns(owner)) this.reportDrafts.prune(owner.userId, all.map((t) => t.session.id));
      return;
    }
    const removed = await this.edit(owner, async (tx) => {
      const ids: string[] = [];
      for (const candidate of candidates) {
        const parsed = storedTrainingSchema.safeParse(await tx.objectStore('trainings').get(this.key(owner, candidate.session.id)));
        if (!parsed.success || parsed.data.unsent.length > 0 || (parsed.data.finish && !parsed.data.finishSent)) continue;
        await tx.objectStore('trainings').delete(this.key(owner, candidate.session.id));
        ids.push(candidate.session.id);
      }
      return ids;
    });
    if (removed?.length) {
      this.changed({ kind: 'training', ids: removed, activeChanged: true });
    }
    // Свежий список учитывает также изменения соседней вкладки; уборка черновиков не держит транзакцию.
    const remaining = await this.list(owner);
    if (await this.owns(owner)) this.reportDrafts.prune(owner.userId, remaining.map((t) => t.session.id));
  }

  async putReport(owner: TrainingOwner, pending: PendingReport): Promise<boolean> {
    const checked = pendingReportSchema.parse(pending);
    const saved = await this.edit(owner, async (tx) => {
      const previous = z.number().int().nonnegative().optional().parse(await tx.objectStore('meta').get('reportOrder')) ?? 0;
      await tx.objectStore('reports').put({ ...checked, order: previous + 1 }, this.key(owner, checked.id));
      await tx.objectStore('meta').put(previous + 1, 'reportOrder');
      return true;
    });
    if (saved) this.changed({ kind: 'reports' });
    return saved ?? false;
  }

  async reports(owner: TrainingOwner, kept = false): Promise<PendingReport[]> {
    const tx = (await this.open()).transaction(['reports', 'meta'], 'readonly');
    if (!this.matches(await tx.objectStore('meta').get('owner'), owner, kept)) { await tx.done; return []; }
    const [keys, records] = await Promise.all([tx.objectStore('reports').getAllKeys(), tx.objectStore('reports').getAll()]);
    await tx.done;
    const valid: PendingReport[] = [], invalid: string[] = [];
    records.forEach((raw, index) => {
      const parsed = pendingReportSchema.safeParse(raw);
      if (parsed.success) valid.push(parsed.data); else if (keys[index] !== undefined) invalid.push(keys[index]);
    });
    if (invalid.length) await this.edit(owner, async (tx) => {
      for (const key of invalid) {
        const raw = await tx.objectStore('reports').get(key);
        if (raw === undefined || pendingReportSchema.safeParse(raw).success) continue;
        await tx.objectStore('quarantine').put(raw, `report/${key}`);
        await tx.objectStore('reports').delete(key);
        this.report(new Error('training report unreadable'));
      }
    });
    return valid.sort((a, b) => a.order - b.order);
  }

  async removeReport(owner: TrainingOwner, id: string): Promise<void> {
    await this.edit(owner, async (tx) => { await tx.objectStore('reports').delete(this.key(owner, id)); });
  }
}
