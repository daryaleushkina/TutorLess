// Подтверждение действия, которого не отменить: начать пробник заново, выйти с неотправленным на устройстве, удалить
// эссе. Нативный dialog держит фокус внутри и закрывает фон для клавиатуры и диктора; alertdialog — роль окна, которое
// требует ответа (WAI-ARIA APG, «Alert and Message Dialogs»). Первым в фокусе — первое действие, а если оно само стирает
// данные (destructive) — самое безопасное, отмена: случайный Enter не удалит (APG, «Alert Dialog»). Esc, щелчок мимо окна и
// «Назад» Telegram — отмена. Два действия — в строку, больше — столбцом, отмена последней (Apple HIG, «Alerts»).
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useShell } from '../shellContext';
import { useBackButton } from '../telegram/hooks';
import home from '../screens/home/Home.module.css';
import styles from '../screens/screens.module.css';

export interface ConfirmAction {
  text: string;
  /** primary — томатная главная кнопка (одна на окно); destructive — потеря данных: красный текст, не заливка (DESIGN.md). */
  tone: 'primary' | 'secondary' | 'destructive';
  onClick: () => void;
}

const TONES: Record<ConfirmAction['tone'], string> = {
  primary: home.startButton!, secondary: styles.mockSecondary!, destructive: `${styles.mockSecondary} ${styles.confirmDestructive}`,
};

interface Props {
  title: string;
  text: string;
  actions: ConfirmAction[];
  onCancel: () => void;
  /** Действие не удалось (нет сети, сервер отказал): причина — в том же окне, рядом с кнопками, и диктор её читает. */
  error?: string | undefined;
}

export function ConfirmSheet({ title, text, actions, onCancel, error }: Props): ReactNode {
  const { shell } = useShell();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const textId = useId();
  // Фокус не открывается на действии, которое стирает данные: если первое действие destructive, он переходит на отмену —
  // последнее вторичное действие (Apple HIG). Иначе остаётся на первом, даже если destructive есть ниже: в окне «Выйти»
  // первое «Выйти и сохранить» ничего не теряет (решение Даши 14.12.2026).
  const safest = actions[0]?.tone === 'destructive' ? actions.findLastIndex((action) => action.tone === 'secondary') : -1;
  const initial = useRef<HTMLButtonElement>(null);
  useBackButton(shell === 'telegram' ? onCancel : null);
  // Закрыть — до того, как React уберёт окно из документа (layout, а не обычный эффект): тогда браузер сам вернёт фокус
  // туда, откуда окно открыли, а не в начало страницы (HTML, «dialog focusing steps»). showModal ставит фокус на первое
  // действие; если оно destructive, фокус сразу переходит на отмену — возврат фокуса при закрытии от этого не меняется.
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    initial.current?.focus();
    return () => element.close();
  }, []);
  return createPortal(<dialog ref={dialog} role="alertdialog" className={styles.confirmDialog} aria-labelledby={titleId} aria-describedby={textId}
    onCancel={(event) => { event.preventDefault(); onCancel(); }} onClick={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
    <div className={styles.confirmSheet}>
      <h2 id={titleId}>{title}</h2>
      <p id={textId}>{text}</p>
      {error && <p role="alert" className={styles.confirmError}>{error}</p>}
      <div className={`${home.actions} ${styles.confirmActions}`} data-stacked={actions.length > 2 || undefined}>
        {actions.map((action, index) => <button key={action.text} ref={index === safest ? initial : undefined} type="button" className={TONES[action.tone]} onClick={action.onClick}>{action.text}</button>)}
      </div>
    </div>
  </dialog>, document.body);
}
