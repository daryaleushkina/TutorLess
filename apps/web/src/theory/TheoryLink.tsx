import type { LocalizedText, Section } from '@greprep/api-client';
import { Link } from '@tanstack/react-router';
import { useId, type MouseEvent } from 'react';
import { BookIcon, ChevronRightIcon } from '../components/icons';
import { dictionaries } from '../i18n/dict';
import { useI18n } from '../i18n/i18n';
import type { Locale } from '../i18n/locale';
import styles from '../training/Training.module.css';
import { useRememberTheoryReturn, type TheoryReturn } from './returnPoint';

/** Переход в этой вкладке: с модификатором ссылка открывается рядом, и возвращаться сюда из неё некому. */
const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** Где на экране тренировки была ссылка: вопрос сессии (и раскрыт ли разбор прошлого) или итог. */
export type TheoryReturnTo = Pick<TheoryReturn, 'position' | 'summary' | 'explanation'>;

/**
 * Откуда открыли теорию: тренировка (её сессия или итог) и, если из разбора вопроса, — позиция с фильтром и
 * происхождением разбора. «Назад» и кнопка Telegram возвращают туда (theoryParent), а не по истории браузера.
 */
export interface TheoryOrigin {
  training: string;
  position?: number;
  filter?: 'all' | 'mistakes' | 'flagged';
  history?: Section | 'all' | 'progress';
}

/**
 * Строка «Тема: … · теория N мин» в разборе (макет R4) — только у задания с hasTheory. Минуты приходят в самом задании
 * (Question.theoryMinutes, решение Даши 07.12.2026): статья заранее не запрашивается. Сессия, сохранённая до
 * появления поля, — строка без минут.
 */
export function TheoryTopicRow({ topicId, title, minutes, origin, returnTo = {}, language }: {
  topicId: string; title: LocalizedText; minutes?: number; origin: TheoryOrigin; returnTo?: TheoryReturnTo; language: Locale;
}) {
  const text = dictionaries[language].theory;
  const remember = useRememberTheoryReturn();
  return <Link to="/theory/$topicId" params={{ topicId }} search={{ ...origin, language }} className={styles.topicRow} data-theory-topic={topicId}
    onClick={(event) => { if (plainClick(event)) remember(event.currentTarget, { ...returnTo, topic: topicId }); }}>
    <BookIcon /><span>{text.topic(title[language])}{minutes !== undefined && text.topicMinutes(minutes)}</span><ChevronRightIcon />
  </Link>;
}

/**
 * Тема в «Что повторить» итога (R15): с hasTheory вся строка ведёт на теорию, без неё — как раньше. Ссылка на теорию —
 * третьей строкой под заметкой, «Теория · 2 мин» со значком книги (решение Даши 09.12.2026, как у Apple и Android):
 * метка справа сжимала название темы в две строки.
 */
export function ReviewTopic({ topicId, title, note, theory, minutes, training }: {
  topicId: string; title: LocalizedText; note: string; theory: boolean; minutes?: number; training: string;
}) {
  const { t, locale } = useI18n();
  const noteId = useId();
  const remember = useRememberTheoryReturn();
  const text = <><h3>{title[locale]}</h3><p id={noteId} className={styles.note}>{note}</p></>;
  if (!theory) return <div className={styles.reviewTopic}><i aria-hidden="true" /><div className={styles.reviewTopicText}>{text}</div></div>;
  return <Link to="/theory/$topicId" params={{ topicId }} search={{ training }} className={styles.reviewTopic} data-theory data-theory-topic={topicId}
    onClick={(event) => { if (plainClick(event)) remember(event.currentTarget, { summary: true, topic: topicId }); }} aria-label={t.theory.reviewLink(title[locale])} aria-describedby={noteId}>
    <i aria-hidden="true" /><div className={styles.reviewTopicText}>{text}
      <p className={styles.reviewTopicTheory} aria-hidden="true"><BookIcon />{t.theory.reviewTheory(minutes)}</p></div><ChevronRightIcon />
  </Link>;
}
