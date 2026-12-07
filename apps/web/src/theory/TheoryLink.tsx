import type { LocalizedText, Section } from '@greprep/api-client';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { BookIcon, ChevronRightIcon } from '../components/icons';
import { dictionaries } from '../i18n/dict';
import { useI18n } from '../i18n/i18n';
import type { Locale } from '../i18n/locale';
import styles from '../training/Training.module.css';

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
export function TheoryTopicRow({ topicId, title, minutes, origin, language }: { topicId: string; title: LocalizedText; minutes?: number; origin: TheoryOrigin; language: Locale }) {
  const text = dictionaries[language].theory;
  return <Link to="/theory/$topicId" params={{ topicId }} search={{ ...origin, language }} className={styles.topicRow}>
    <BookIcon /><span>{text.topic(title[language])}{minutes !== undefined && text.topicMinutes(minutes)}</span><ChevronRightIcon />
  </Link>;
}

/** Тема в «Что повторить» итога (R15): с hasTheory вся строка ведёт на теорию, без неё — как раньше. */
export function ReviewTopic({ topicId, title, note, theory, training }: { topicId: string; title: LocalizedText; note: string; theory: boolean; training: string }) {
  const { t, locale } = useI18n();
  const noteId = useId();
  const content = <><i aria-hidden="true" /><div className={styles.reviewTopicText}><h3>{title[locale]}</h3><p id={noteId} className={styles.note}>{note}</p></div></>;
  if (!theory) return <div className={styles.reviewTopic}>{content}</div>;
  return <Link to="/theory/$topicId" params={{ topicId }} search={{ training }} className={styles.reviewTopic} data-theory
    aria-label={t.theory.reviewLink(title[locale])} aria-describedby={noteId}>
    {content}<span className={styles.reviewTopicTheory} aria-hidden="true"><BookIcon />{t.theory.review}</span><ChevronRightIcon />
  </Link>;
}
