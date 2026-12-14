import type { ReactNode } from 'react';
import { useI18n } from '../i18n/i18n';
import styles from './RetryButton.module.css';

interface Props {
  /** Запрос уже идёт снова (isRetrying): подпись «Загружаем…», нажатие его не повторяет. */
  retrying: boolean;
  onRetry: () => void;
  className?: string;
  /** Подписи экрана на своём языке (пробник — по-английски); по умолчанию — общие «Попробовать снова» и «Загружаем…». */
  labels?: { retry: string; retrying: string };
}

/**
 * Повтор на экране отказа (#110, решение Даши 14.12.2026): пока идёт перезапрос — «Загружаем…» на той же кнопке. Кнопка
 * не пересоздаётся и не выключается (disabled сбросил бы фокус с клавиатуры), а aria-disabled говорит диктору, что
 * нажимать пока нечего. Ширину держит невидимая вторая подпись (aria-hidden): края кнопки не прыгают.
 */
export function RetryButton({ retrying, onRetry, className, labels }: Props): ReactNode {
  const { t } = useI18n();
  const text = labels ?? { retry: t.home.retry, retrying: t.home.retrying };
  return <button type="button" className={`${styles.retry}${className ? ` ${className}` : ''}`} aria-disabled={retrying || undefined}
    onClick={() => { if (!retrying) onRetry(); }}>
    <span className={styles.labels}>
      <span>{retrying ? text.retrying : text.retry}</span>
      <span aria-hidden="true">{retrying ? text.retry : text.retrying}</span>
    </span>
  </button>;
}
