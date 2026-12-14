import type { MockPartName } from '@greprep/api-client';
import type { ReactNode } from 'react';
import { CheckIcon } from '../components/icons';
import { StatusScreen } from '../components/StatusScreen';
import { useShell } from '../shellContext';
import { Cross } from '../training/QuestionContent';
import { EXAM_TEXT } from './examText';
import { measureOf, PART_NAMES } from './rules';
import styles from './Mock.module.css';

export interface PartInfo { part: MockPartName; questions: number; timeLimitSeconds: number }

/** Карта частей — только на старте и между секциями; на вопросе её нет (PRODUCT.md, «Пробный экзамен»). */
export function PartMap({ parts, state, focusable = false }: { parts: PartInfo[]; state: (part: MockPartName) => 'done' | 'next' | 'todo'; focusable?: boolean }) {
  // Между частями в мини-аппе в main нет ни одной кнопки (они в подвале): карта — точка фокуса, чтобы длинный экран
  // листался и с клавиатуры (WCAG 2.1.1, axe scrollable-region-focusable).
  return <ol className={styles.map} {...(focusable && { tabIndex: 0, 'aria-label': EXAM_TEXT.sectionsMap })}>{parts.map((info) => {
    const current = state(info.part);
    return <li key={info.part} className={styles.mapPart} data-section={measureOf(info.part)} data-state={current} aria-current={current === 'next' ? 'step' : undefined}>
      <span className={styles.node}>{current === 'done' && <CheckIcon />}</span>
      <span className={styles.partBody}><b>{PART_NAMES[info.part]}</b><small>{EXAM_TEXT.partDetails(info.part, info.questions)}</small></span>
      <span className={styles.partTime}>{EXAM_TEXT.minutes(info.timeLimitSeconds)}</span>
    </li>;
  })}</ol>;
}

/** Шапка вне секции: на сайте — «Закрыть», в мини-аппе её заменяет кнопка «Назад» Telegram. */
export function ExamHead({ title, closeLabel, onClose }: { title: string; closeLabel: string; onClose: () => void }) {
  const { shell } = useShell();
  return <header className={styles.head}>
    {shell === 'site' && <button type="button" className={styles.iconButton} aria-label={closeLabel} onClick={onClose}><Cross /></button>}
    <span className={styles.headTitle}>{title}</span>
  </header>;
}

/** Состояния загрузки на экранах пробника: без копии на устройстве и без сети — «Нет сети» с повтором. retry.retrying —
 *  запрос уже идёт снова (isRetrying): на кнопке «Loading…» (#110). */
export function ExamState({ storage, pending, offline, failed, retry }: {
  storage: string; pending: boolean; offline: boolean; failed: boolean; retry: { retrying: boolean; onRetry: () => void };
}): ReactNode {
  const text = EXAM_TEXT;
  if (storage === 'unavailable') return <StatusScreen title={text.storageTitle} text={text.storageText} />;
  if (pending) return <p role="status" className={styles.lead}>{text.loading}</p>;
  if (offline || failed) return <StatusScreen live title={offline ? text.offlineTitle : text.failedTitle} text={offline ? text.offlineText : text.failedText}
    retry={{ ...retry, labels: { retry: text.retry, retrying: text.retrying } }} />;
  return <StatusScreen title={text.missing} />;
}
