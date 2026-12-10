import type { MockPartName } from '@greprep/api-client';
import type { ReactNode } from 'react';
import { useShell } from '../shellContext';
import { Cross } from '../training/QuestionContent';
import { TrainingActions } from '../training/Action';
import { TrainingSheet } from '../training/TrainingSheet';
import { EXAM_TEXT } from './examText';
import { clock, measureOf } from './rules';
import styles from './Mock.module.css';
import { timerThreshold } from '../training/SessionHeader';

/**
 * Полоса секции — header внутри main: калькулятор открывается под ней. Таймер объявляется диктору на порогах — меньше
 * 10, 5 и 1 минуты (role="timer" сам не озвучивается), видимое время — каждую секунду.
 */
export function ExamBar({ part, label, remaining, onClose }: { part: MockPartName; label: ReactNode; remaining: number; onClose: () => void }) {
  const { shell } = useShell();
  return <header className={styles.bar} data-section={measureOf(part)}>
    {shell === 'site' && <button type="button" className={styles.iconButton} aria-label={EXAM_TEXT.close} onClick={onClose}><Cross /></button>}
    <span className={styles.barSection}><span>{label}</span></span>
    <span role="timer" className={styles.time} data-low={remaining <= 60} aria-label={EXAM_TEXT.timeLeft(remaining)}>{clock(remaining)}</span>
    <span className="visually-hidden" role="status">{timerThreshold(remaining) !== undefined && EXAM_TEXT.lessThanLeft(timerThreshold(remaining)!)}</span>
  </header>;
}

/** Уход посреди секции: время продолжает идти (решение Даши 07.12.2026) — человек должен это знать до ухода. */
export function LeaveSheet({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  return <TrainingSheet title={EXAM_TEXT.leaveTitle} onClose={onStay}>
    <p lang="en">{EXAM_TEXT.leaveText}</p>
    <TrainingActions secondary={{ text: EXAM_TEXT.stay, disabled: false, onClick: onStay }} primary={{ text: EXAM_TEXT.leave, disabled: false, onClick: onLeave }} />
  </TrainingSheet>;
}
