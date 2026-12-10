import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBackButton } from '../telegram/hooks';
import { useShell } from '../shellContext';
import { useI18n } from '../i18n/i18n';
import { Cross } from './QuestionContent';
import styles from './Training.module.css';

/** Нативный dialog удерживает фокус и закрывает фон для клавиатуры и диктора. */
export function TrainingSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { shell } = useShell();
  const { t, locale } = useI18n();
  useBackButton(shell === 'telegram' ? onClose : null);
  // Фокус возвращается на то, чем шторку открыли (WCAG 2.4.3): портал снимается раньше, чем отработал бы close(), и браузер
  // сам фокус не вернул бы — он падал на body (обзор 10.12.2026).
  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    element.showModal();
    return () => {
      element.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  // Портал выходит из обёртки экрана с lang: язык шторки — свой (английские окна пробника, WCAG 3.1.2).
  return createPortal(<dialog ref={dialog} className={styles.sheetDialog} aria-label={title} lang={locale}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={styles.sheetBody}>
      <div className={styles.sheetHeading}><h2>{title}</h2><button className={styles.iconButton} aria-label={t.back} onClick={onClose}><Cross /></button></div>
      {children}
    </div>
  </dialog>, document.body);
}
