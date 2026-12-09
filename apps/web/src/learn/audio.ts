// Озвучка «Учить слова» на устройстве (решения Даши 09.12.2026): файлы MP3 готовит сервер заранее, отдаёт только
// вошедшему (звук — платное содержимое), поэтому ссылку на файл в <audio> не поставить — у мини-аппа вход в заголовке.
// Файлы скачиваются в начале занятия и лежат в IndexedDB тренировок рядом с занятием: начатое занятие звучит и без сети.
import type { WordCard } from '@greprep/api-client';
import type { TrainingOwner, TrainingStore } from '../training/store';

/** Все ключи озвучки карточек: слово, определения и примеры, без повторов. */
export function audioKeys(words: readonly WordCard[]): string[] {
  const keys = new Set<string>();
  for (const word of words) {
    if (word.audioKey) keys.add(word.audioKey);
    for (const sense of word.senses) {
      if (sense.definitionAudioKey) keys.add(sense.definitionAudioKey);
      if (sense.exampleAudioKey) keys.add(sense.exampleAudioKey);
    }
  }
  return [...keys];
}

/**
 * Файлы озвучки в хранилище wordAudio (версия 4): ключ — владелец и ключ файла (sha256: один ключ — всегда тот же
 * файл, поэтому запись не устаревает). Хранится ArrayBuffer, а не Blob: Blob в IndexedDB у Safari и WebView бывал
 * ненадёжен. Не та форма записи — её нет: файл скачается заново.
 */
export class WordAudioStore {
  constructor(private base: TrainingStore) {}

  private key(owner: TrainingOwner, audioKey: string) { return `${owner.userId}/${audioKey}`; }

  async get(owner: TrainingOwner, audioKey: string): Promise<ArrayBuffer | undefined> {
    const raw = await this.base.readAudio(owner, (tx) => tx.objectStore('wordAudio').get(this.key(owner, audioKey)));
    return raw instanceof ArrayBuffer ? raw : undefined;
  }

  /** Каких файлов из keys на устройстве нет. */
  async missing(owner: TrainingOwner, keys: readonly string[]): Promise<string[]> {
    const present = await this.base.readAudio(owner, async (tx) => {
      const store = tx.objectStore('wordAudio');
      return Promise.all(keys.map(async (k) => (await store.get(this.key(owner, k))) instanceof ArrayBuffer));
    });
    return present ? keys.filter((_, i) => !present[i]) : [...keys];
  }

  async put(owner: TrainingOwner, audioKey: string, data: ArrayBuffer): Promise<boolean> {
    return (await this.base.write(owner, async (tx) => { await tx.objectStore('wordAudio').put(data, this.key(owner, audioKey)); return true; })) ?? false;
  }
}

/** Тихие кадры MP3 (ffmpeg anullsrc, 8 кГц, 0,2 с; 216 байт): ими «разблокируется» плеер в жесте человека — дальше Safari играет и без жеста. */
export const SILENCE = 'data:audio/mpeg;base64,/+MYxAAAAANIAAAAAExBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/+MYxDsAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/+MYxHYAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV';

/** cancelled — после этого нажатия человек выбрал другой звук или звук остановили (запись микрофона). */
export type PlayResult = 'played' | 'blocked' | 'failed' | 'cancelled';

/**
 * Один плеер на всё приложение: новое слово останавливает прежнее, а не звучит поверх. iOS разрешает play() без жеста
 * только элементу, который уже играл в жесте, поэтому плеер общий и «разблокируется» первым касанием в занятии.
 */
class WordPlayer {
  private element: HTMLAudioElement | undefined;
  private url: string | undefined;
  private unlocked = false;
  private listeners = new Set<(playing: string | undefined) => void>();
  private playing: string | undefined;
  /** Номер последнего намерения сыграть: файл грузится не мгновенно, и опоздавший не перебивает выбранный позже. */
  private revision = 0;
  /** Идёт запись микрофона: звук из динамика распознавание приняло бы за голос человека. */
  private held = false;
  /** Идёт audio.play(): разблокировка тихим кадром сменила бы src и оборвала этот звук. */
  private starting = false;

  private audio(): HTMLAudioElement | undefined {
    if (typeof Audio === 'undefined') return undefined;
    if (!this.element) {
      this.element = new Audio();
      this.element.preload = 'auto';
      this.element.addEventListener('ended', () => this.setPlaying(undefined));
      this.element.addEventListener('pause', () => this.setPlaying(undefined));
      this.element.addEventListener('error', () => this.setPlaying(undefined));
    }
    return this.element;
  }

  private setPlaying(key: string | undefined) {
    if (this.playing === key) return;
    this.playing = key;
    for (const listener of this.listeners) listener(key);
  }

  subscribe(listener: (playing: string | undefined) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  current() { return this.playing; }

  /** Первое касание в занятии: тихий кадр в жесте — дальше звук знакомства и диктанта играет сам. */
  unlock() {
    const audio = this.audio();
    if (!audio || this.unlocked) return;
    this.unlocked = true;
    if (this.playing || this.starting || !audio.paused) return;
    audio.src = SILENCE;
    // Не вышло (браузер не дал) — звук по кнопке всё равно сработает: кнопка — сама жест.
    audio.play().then(() => { if (!this.playing) audio.pause(); }, () => { this.unlocked = false; });
  }

  /** Новое намерение сыграть — до загрузки файла. Номер передаётся в play: устаревший уже не играет. */
  begin(): number { return ++this.revision; }

  /** Намерение revision — ещё последнее (не перебито другим и не остановлено). */
  isLatest(revision: number): boolean { return revision === this.revision; }

  /** На время записи микрофона — тишина: играющее замолкает, новые намерения отменяются. */
  hold(on: boolean) {
    this.held = on;
    if (on) this.stop();
  }

  /**
   * Играет файл; slow — вполовину медленнее с той же высотой голоса (кнопка «0,5×», W14). revision — номер намерения из
   * begin(): после него выбрали другой звук или остановили — 'cancelled'.
   */
  async play(key: string, data: ArrayBuffer, slow = false, revision = this.begin()): Promise<PlayResult> {
    const audio = this.audio();
    if (!audio) return 'failed';
    if (revision !== this.revision || this.held) return 'cancelled';
    this.pause();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(new Blob([data], { type: 'audio/mpeg' }));
    audio.src = this.url;
    audio.preservesPitch = true;
    audio.playbackRate = slow ? 0.5 : 1;
    // playbackRate сбрасывается при смене src в части браузеров: ставим и после загрузки.
    audio.defaultPlaybackRate = audio.playbackRate;
    const src = audio.src;
    this.starting = true;
    try {
      await audio.play();
      // Пока браузер начинал играть, звук остановили (ушли с экрана) или выбрали другой — этот замолкает. Только если в
      // плеере всё ещё этот файл: новый звук, уже поставленный другим нажатием, не трогаем.
      if (revision !== this.revision || this.held) { if (audio.src === src) this.pause(); return 'cancelled'; }
      this.setPlaying(key);
      return 'played';
    } catch (error) {
      // Попытку вытеснило новое нажатие (его pause() отклоняет прежний play с AbortError) — это отмена, а не плохой
      // файл, и состояние нового звука она не трогает.
      if (revision !== this.revision || error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
      this.setPlaying(undefined);
      return error instanceof DOMException && error.name === 'NotAllowedError' ? 'blocked' : 'failed';
    } finally {
      this.starting = false;
    }
  }

  /** Тишина: играющее замолкает, а загружающиеся намерения отменяются (перед записью микрофона, уход с шага). */
  stop() {
    this.revision++;
    this.pause();
  }

  private pause() {
    const audio = this.element;
    if (audio && !audio.paused) audio.pause();
    this.setPlaying(undefined);
  }
}

export const wordPlayer = new WordPlayer();
