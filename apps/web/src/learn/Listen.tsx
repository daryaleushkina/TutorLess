// Кнопки «послушать» (W10, W14 холста; решения Даши 09.12.2026): слово — с медленным вариантом «0,5×», определение и
// пример — одной кнопкой. Сам звук звучит только на знакомстве и в диктанте (useAutoplay); остальное — по кнопке.
import type { Exam } from '@greprep/api-client';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/i18n';
import { SpeakerIcon } from '../components/icons';
import { wordPlayer } from './audio';
import { useWordSound } from './hooks';
import { wordRepository } from './repository';
import styles from './Learn.module.css';

/**
 * Звук сам на знакомстве и в диктанте: шаг открылся — слово звучит; ушли с шага — замолкает. Отказ браузера (без жеста)
 * — тихо: кнопка «послушать» рядом. Итог — достали ли файл: диктант без звука пишется по значению.
 */
export function useAutoplay(exam: Exam, audioKey: string | undefined, enabled: boolean): 'off' | 'loading' | 'ready' | 'missing' {
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>('loading');
  useEffect(() => {
    if (!enabled || !audioKey) return;
    let alive = true;
    setStatus('loading');
    void (async () => {
      const data = await wordRepository.audio(exam, audioKey);
      if (!alive) return;
      setStatus(data ? 'ready' : 'missing');
      if (data) await wordPlayer.play(audioKey, data);
    })();
    return () => { alive = false; wordPlayer.stop(); };
  }, [exam, audioKey, enabled]);
  return !enabled ? 'off' : !audioKey ? 'missing' : status;
}

/**
 * Кнопка «послушать» и, для слова, «0,5×». Звука нет (не озвучено) — кнопок нет; не достать (нет сети и файла на
 * устройстве) — кнопка остаётся, но говорит, что звук недоступен. label — что звучит, для диктора.
 */
export function Listen({ exam, audioKey, label, slow = false, big = false }: { exam: Exam; audioKey?: string; label: string; slow?: boolean; big?: boolean }) {
  const { t } = useI18n();
  const sound = useWordSound(exam, audioKey);
  if (!audioKey) return null;
  const off = !sound.available;
  return <span className={big ? styles.bigAudio : styles.audio}>
    <button type="button" className={big ? styles.bigPlay : styles.play} aria-label={off ? t.learn.soundUnavailable : label}
      aria-busy={sound.loading || undefined} aria-disabled={off || undefined} data-playing={sound.playing || undefined}
      onClick={() => { if (!off) void sound.play(); }}><SpeakerIcon /></button>
    {slow && !off && <button type="button" className={styles.slow} aria-label={t.learn.listenSlow} onClick={() => void sound.play(true)}>0,5×</button>}
  </span>;
}
