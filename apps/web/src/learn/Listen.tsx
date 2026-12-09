// Кнопки «послушать» (W10, W14 холста; решения Даши 09.12.2026): слово — с медленным вариантом «0,5×», определение и
// пример — тихой кнопкой. Сам звук звучит только на знакомстве и в диктанте (useAutoplay); остальное — по кнопке.
import type { Exam } from '@greprep/api-client';
import { useEffect, useState } from 'react';
import { SpeakerIcon } from '../components/icons';
import { useI18n } from '../i18n/i18n';
import { wordPlayer } from './audio';
import { useWordSound } from './hooks';
import { wordRepository } from './repository';
import styles from './Learn.module.css';

export type AutoplayStatus = 'off' | 'loading' | 'ready' | 'blocked' | 'missing';

/**
 * Файл звука для шага: load — достать (диктант решает по нему, писать на слух или по значению), play — ещё и сыграть
 * сам, когда шаг открылся (знакомство, диктант до ответа). Ушли с шага — замолкает. Браузер не дал играть без жеста —
 * 'blocked': рядом подсказка нажать. Не достать — 'missing'.
 */
export function useAutoplay(exam: Exam, audioKey: string | undefined, load: boolean, play = load): AutoplayStatus {
  const [status, setStatus] = useState<'loading' | 'ready' | 'blocked' | 'failed'>('loading');
  // Файл получен любым запросом (в том числе нажатием «послушать», пока этот грузился) — звук есть, диктант на слух.
  useEffect(() => {
    if (!load || !audioKey) return;
    return wordRepository.onAudioLoaded(audioKey, () => setStatus((was) => was === 'loading' || was === 'failed' || was === 'blocked' ? 'ready' : was));
  }, [load, audioKey]);
  useEffect(() => {
    if (!load || !audioKey) return;
    let alive = true;
    // Статус не сбрасывается: после ответа меняется только play, и вид шага (на слух или по значению) не должен мигать.
    const revision = play ? wordPlayer.begin() : 0;
    void (async () => {
      const data = await wordRepository.audio(exam, audioKey);
      if (!alive) return;
      // Этот запрос не достал файл — звука нет, если его не достал и другой (тогда статус уже ready).
      if (typeof data === 'string') { setStatus((was) => was === 'ready' || was === 'blocked' ? was : 'failed'); return; }
      setStatus('ready');
      if (!play) return;
      // Браузер не дал играть без жеста — подсказка нажать; не смог сыграть файл вовсе — звука нет, как без файла;
      // человек успел нажать другой звук — тот главнее.
      const result = await wordPlayer.play(audioKey, data, false, revision);
      if (alive && (result === 'blocked' || result === 'failed')) setStatus(result);
    })();
    return () => { alive = false; if (play) wordPlayer.stop(); };
  }, [exam, audioKey, load, play]);
  return !load ? 'off' : !audioKey || status === 'failed' ? 'missing' : status;
}

/**
 * Кнопка «послушать» и, для слова, «0,5×». disabled — пока идёт запись микрофона (W15): звук из динамика распознавание
 * приняло бы за голос человека. Звука нет (не озвучено) — кнопок нет. Не достать — строка рядом говорит
 * почему (без сети или не загрузился), а новое нажатие пробует снова. Загрузка дольше мгновения видна на значке.
 * quiet — у определения и примера: тише, чтобы три одинаковые кнопки не спорили со словом. label — что звучит.
 */
export function Listen({ exam, audioKey, label, slow = false, big = false, quiet = false, disabled = false }: { exam: Exam; audioKey?: string; label: string; slow?: boolean; big?: boolean; quiet?: boolean; disabled?: boolean }) {
  const { t } = useI18n();
  const sound = useWordSound(exam, audioKey);
  const loading = useDelayed(sound.loading);
  if (!audioKey) return null;
  return <span className={big ? styles.bigAudio : styles.audio}>
    <button type="button" className={big ? styles.bigPlay : quiet ? styles.playQuiet : styles.play} aria-label={label}
      aria-busy={sound.loading || undefined} data-loading={loading || undefined} data-playing={sound.playing || undefined} disabled={disabled}
      onClick={() => void sound.play()}><SpeakerIcon /></button>
    {slow && <button type="button" className={styles.slow} aria-label={`${t.learn.slow} — ${t.learn.listenSlow}`} disabled={disabled} onClick={() => void sound.play(true)}>{t.learn.slow}</button>}
    {sound.failure && <span role="status" className={styles.soundNote}>{sound.failure === 'offline' ? t.learn.soundOffline : t.learn.soundFailed}</span>}
  </span>;
}

/** Загрузка, которая длится дольше 150 мс: мгновенная не мигает значком. */
export function useDelayed(on: boolean, ms = 150): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) { setShown(false); return; }
    const timer = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && shown;
}
