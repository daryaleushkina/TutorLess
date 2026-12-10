import type { TrainingSession } from '@greprep/api-client';
import type { ReactNode } from 'react';
import { BackIcon, ChevronRightIcon } from '../components/icons';
import { useI18n } from '../i18n/i18n';
import { useShell } from '../shellContext';
import { Cross } from './QuestionContent';
import { sectionLang } from './sectionLang';
import styles from './Training.module.css';

export function SessionHeader({ section, label, position, total, remaining, busy = false, onClose, onPrevious, onNext, calculator, title, closeLabel, progressLabel, counter, fraction, progressId }: {
  section: TrainingSession['section']; label: string; position: number; total: number; remaining?: number; busy?: boolean;
  /** id счётчика «Вопрос N из M»: заголовок вопроса ссылается на него aria-describedby. */
  progressId?: string;
  onClose: () => void; onPrevious?: () => void; onNext?: () => void;
  calculator?: ReactNode;
  /** Занятие словами: своя подпись вместо «раздел · тип», свои «Закрыть» и счётчик для диктора. */
  title?: string; closeLabel?: string; progressLabel?: string;
  /** Занятие словами: счёт по словам («Слово 3 из 10») и полоса по пройденным шагам, а не по позиции. */
  counter?: string; fraction?: number;
}) {
  const { t, locale } = useI18n();
  const { shell } = useShell();
  const text = t.training;
  return <header className={styles.sessionHeader}>
    {shell === 'site' && <button className={styles.close} aria-label={closeLabel ?? text.question_close} onClick={onClose}><Cross /></button>}
    <span className={styles.sessionLabel}><i aria-hidden="true" />{title ?? <><span lang={sectionLang(section)}>{t.sections[section]}</span> · {label}</>}</span>
    <div id={progressId} lang={locale} className={styles.progress} aria-label={progressLabel ?? text.question_progress_description(position + 1, total)}>{counter ?? text.question_of(position + 1, total)}</div>
    {remaining !== undefined && <span role="timer" className={styles.timer} data-low={remaining <= 60} aria-label={text.timer_description(Math.floor(remaining / 60), remaining % 60, position + 1, total)}>{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}</span>}
    {onPrevious && <button className={styles.iconButton} aria-label={text.previous_question} disabled={busy} onClick={onPrevious}><BackIcon /></button>}
    {onNext && <button className={styles.iconButton} aria-label={text.next_question} disabled={busy} onClick={onNext}><ChevronRightIcon /></button>}
    {calculator}
    <div className={styles.progressTrack} aria-hidden="true"><span style={{ width: `${(fraction ?? (position + 1) / total) * 100}%` }} /></div>
    {remaining !== undefined && <span className="visually-hidden" role="status">{timerThreshold(remaining) !== undefined && text.timer_less(timerThreshold(remaining)!)}</span>}
  </header>;
}

/**
 * Порог, о котором таймер говорит диктору: меньше 10, 5 и 1 минуты. Текст живой области меняется только на пороге —
 * объявление не перебивает чтение вопроса каждую минуту (обзор 10.12.2026, WCAG 4.1.3). Видимое время — в role="timer".
 */
export function timerThreshold(remainingSeconds: number): number | undefined {
  for (const minutes of [1, 5, 10]) if (remainingSeconds <= minutes * 60) return minutes;
  return undefined;
}

