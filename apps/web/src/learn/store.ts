import { reportError } from '../errors/report';
import type { TrainingOwner, TrainingStore } from '../training/store';
import { audioKeys } from './audio';
import { storedWordSessionSchema, type StoredWordSession } from './model';

/** Законченных и отправленных занятий хватает трёх: итог открывают сразу после конца. */
const KEEP_FINISHED = 3;

/**
 * Занятия «Учить слова» в IndexedDB тренировок (хранилище wordSessions, с версии 3): владелец с ревизией общий, поэтому
 * выход и смена аккаунта стирают и слова, а поздняя запись старого владельца никуда не ложится. Запись не той формы
 * уходит в карантин, как у тренировок.
 */
export class WordSessionStore {
  constructor(readonly base: TrainingStore, private report: (e: unknown) => void = reportError) {}

  private key(owner: TrainingOwner, id: string) { return `${owner.userId}/${id}`; }
  private changed(ids: string[]) { if (ids.length) this.base.announce({ kind: 'words', ids }); }

  private async quarantine(owner: TrainingOwner, keys: string[]) {
    if (!keys.length) return;
    const removed = await this.base.write(owner, async (tx) => {
      const ids: string[] = [];
      for (const key of keys) {
        const raw = await tx.objectStore('wordSessions').get(key);
        if (raw === undefined || storedWordSessionSchema.safeParse(raw).success) continue;
        await tx.objectStore('quarantine').put(raw, `words/${key}`);
        await tx.objectStore('wordSessions').delete(key);
        ids.push(key.slice(owner.userId.length + 1));
      }
      return ids;
    });
    for (const _id of removed ?? []) this.report(new Error('word session record unreadable'));
    this.changed(removed ?? []);
  }

  async get(owner: TrainingOwner, id: string): Promise<StoredWordSession | undefined> {
    const key = this.key(owner, id);
    const raw = await this.base.readWords(owner, (tx) => tx.objectStore('wordSessions').get(key));
    if (raw === undefined) return undefined;
    const parsed = storedWordSessionSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
    await this.quarantine(owner, [key]);
    return undefined;
  }

  /** kept — и сохранённое «Выйти и сохранить» (подсчёт из другой вкладки, training/store.ts). */
  async list(owner: TrainingOwner, kept = false): Promise<StoredWordSession[]> {
    const read = await this.base.readWords(owner, async (tx) => {
      const store = tx.objectStore('wordSessions');
      return Promise.all([store.getAllKeys(), store.getAll()]);
    }, kept);
    if (!read) return [];
    const [keys, records] = read;
    const all: StoredWordSession[] = [], invalid: string[] = [];
    records.forEach((raw, index) => {
      const parsed = storedWordSessionSchema.safeParse(raw);
      if (parsed.success) all.push(parsed.data); else invalid.push(keys[index]!);
    });
    await this.quarantine(owner, invalid);
    return all;
  }

  async put(owner: TrainingOwner, session: StoredWordSession): Promise<boolean> {
    const checked = storedWordSessionSchema.parse(session);
    const written = await this.base.write(owner, async (tx) => { await tx.objectStore('wordSessions').put(checked, this.key(owner, checked.session.id)); return true; });
    if (written) this.changed([checked.session.id]);
    return written ?? false;
  }

  /** Записывает, только если занятия ещё нет: копия с сервера не затирает то, что соседняя вкладка успела записать. */
  async add(owner: TrainingOwner, session: StoredWordSession): Promise<StoredWordSession | undefined> {
    const checked = storedWordSessionSchema.parse(session);
    const key = this.key(owner, checked.session.id);
    const result = await this.base.write(owner, async (tx) => {
      const existing = storedWordSessionSchema.safeParse(await tx.objectStore('wordSessions').get(key));
      if (existing.success) return { session: existing.data, added: false };
      await tx.objectStore('wordSessions').put(checked, key);
      return { session: checked, added: true };
    });
    if (result?.added) this.changed([checked.session.id]);
    return result?.session;
  }

  /** Изменение — в одной транзакции с чтением: соседняя вкладка не теряет своих попыток. false — нет записи или владельца. */
  async update(owner: TrainingOwner, id: string, change: (s: StoredWordSession) => StoredWordSession): Promise<boolean> {
    const key = this.key(owner, id);
    const result = await this.base.write(owner, async (tx) => {
      const parsed = storedWordSessionSchema.safeParse(await tx.objectStore('wordSessions').get(key));
      if (!parsed.success) return undefined;
      const next = storedWordSessionSchema.parse(change(parsed.data));
      const changed = JSON.stringify(next) !== JSON.stringify(parsed.data);
      if (changed) await tx.objectStore('wordSessions').put(next, key);
      return changed;
    });
    if (result) this.changed([id]);
    return result !== undefined;
  }

  /**
   * Уборка: три законченных и отправленных занятия и по одному незаконченному на экзамен — с которым работали последним
   * (у каждого экзамена своё «Продолжить»). Неотправленное, в том числе «Уже знаю» в окне отмены, не удаляется никогда;
   * решение перепроверяется в транзакции записи. Заодно уходит озвучка, которая не нужна ни одному оставшемуся занятию
   * (в том числе послушанная на карточке словаря).
   */
  async prune(owner: TrainingOwner): Promise<void> {
    const all = await this.list(owner);
    const sent = (s: StoredWordSession) => !s.unsent.length && !s.unsentKnown.length && !s.heldKnown.length && !Object.keys(s.lateKnown).length && (!s.finish || s.finishSent);
    const latest = (a: StoredWordSession, b: StoredWordSession) => b.touchedAtMillis - a.touchedAtMillis;
    const finished = all.filter((s) => s.finish).sort(latest).slice(KEEP_FINISHED);
    const unfinished = all.filter((s) => !s.finish).sort(latest);
    const abandoned = unfinished.filter((s) => unfinished.find((other) => other.session.exam === s.session.exam) !== s);
    const candidates = [...finished, ...abandoned].filter(sent);
    // Лишняя озвучка — по чтению без блокировки; убирать нечего — записи нет вовсе (старт занятия её не ждёт).
    const kept = new Set(all.filter((s) => !candidates.includes(s)).flatMap((s) => audioKeys(s.session.words).map((k) => this.key(owner, k))));
    const stored = await this.base.readAudio(owner, (tx) => tx.objectStore('wordAudio').getAllKeys()) ?? [];
    if (!candidates.length && stored.every((key) => kept.has(key))) return;
    const removed = await this.base.write(owner, async (tx) => {
      const ids: string[] = [];
      for (const candidate of candidates) {
        const key = this.key(owner, candidate.session.id);
        const parsed = storedWordSessionSchema.safeParse(await tx.objectStore('wordSessions').get(key));
        if (!parsed.success || !sent(parsed.data)) continue;
        await tx.objectStore('wordSessions').delete(key);
        ids.push(candidate.session.id);
      }
      // Ключи озвучки — по занятиям, оставшимся в этой же транзакции: соседняя вкладка не потеряет звук только что начатого.
      const keep = new Set<string>();
      for (const raw of await tx.objectStore('wordSessions').getAll()) {
        const parsed = storedWordSessionSchema.safeParse(raw);
        if (parsed.success) for (const audioKey of audioKeys(parsed.data.session.words)) keep.add(this.key(owner, audioKey));
      }
      for (const key of await tx.objectStore('wordAudio').getAllKeys()) {
        if (!keep.has(key)) await tx.objectStore('wordAudio').delete(key);
      }
      return ids;
    });
    this.changed(removed ?? []);
  }
}
