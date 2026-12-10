import type { Exam, WordCard } from '@greprep/api-client';
import type { ReactNode, Ref } from 'react';
import { CheckIcon, CrossIcon } from '../components/icons';
import { useI18n } from '../i18n/i18n';
import words from '../screens/screens.module.css';
import { HintIcon, RecognizeIcon } from './icons';
import { Listen } from './Listen';
import styles from './Learn.module.css';

/**
 * Часть речи, транскрипция и «послушать» с «0,5×» (W10). sound — экзамен, если звук включён: в занятии «Без звука»
 * кнопок нет (макет W9: «слова — только текстом»).
 */
export function WordMeta({ word, sound, disabled = false }: { word: Pick<WordCard, 'lemma' | 'partOfSpeech' | 'ipa' | 'audioKey'>; sound?: Exam; disabled?: boolean }) {
  const { t } = useI18n();
  const listen = sound !== undefined && word.audioKey !== undefined;
  if (!word.partOfSpeech && !word.ipa && !listen) return null;
  // Кнопки «послушать» выше строки текста: строка выравнивается по их середине, иначе транскрипция прилипает к верху.
  return <p className={listen ? `${words.wordsMeta} ${styles.metaAudio}` : words.wordsMeta}>
    {word.partOfSpeech && <span lang="en">{word.partOfSpeech}</span>}{word.ipa && <span className={words.wordsIpa} lang="en">{word.ipa}</span>}
    {listen && <Listen exam={sound} audioKey={word.audioKey} label={t.learn.listenWord(word.lemma)} slow disabled={disabled} />}
  </p>;
}

/**
 * Карточка слова занятия — знакомство W10 и карточка после ответа W7: слово, значения с переводом, определением и
 * примером, синонимы и антонимы. Вид — как у карточки словаря (те же классы), чтобы слово везде выглядело одинаково.
 */
export function WordCardView({ word, level, headingRef, badge, sound }: { word: WordCard; level: 1 | 2; headingRef?: Ref<HTMLHeadingElement>; badge?: string; sound?: Exam }) {
  const { t } = useI18n();
  const Heading = level === 1 ? 'h1' : 'h2';
  const Sub = level === 1 ? 'h2' : 'h3';
  return <article className={styles.card}>
    {badge && <span className={styles.badge}>{badge}</span>}
    <header>
      <Heading ref={headingRef} tabIndex={headingRef ? -1 : undefined} className={styles.headword} lang="en">{word.lemma}</Heading>
      <WordMeta word={word} sound={sound} />
    </header>
    {word.senses.map((sense, index) => <section className={words.wordsSense} key={index} aria-label={`${t.learn.meaning} ${index + 1}`}>
      {sense.partOfSpeech && sense.partOfSpeech !== word.partOfSpeech && <p className={words.wordsSensePart} lang="en">{sense.partOfSpeech}</p>}
      <p className={styles.cardTranslation} lang="ru">{sense.translation}</p>
      {/* Текст и тихая кнопка — в строку «текст | кнопка» (как .wl-prompt-en макета): кнопка не переносится одна. */}
      <p className={sound !== undefined && sense.definitionAudioKey ? `${words.wordsDefinition} ${styles.withListen}` : words.wordsDefinition} lang="en">
        <span>{sense.definition}</span>{sound !== undefined && <Listen exam={sound} audioKey={sense.definitionAudioKey} label={t.learn.listenDefinition} quiet />}</p>
      {(sense.example || sense.exampleTranslation) && <blockquote className={words.wordsExample}>
        {sense.example && <p lang="en" className={sound !== undefined && sense.exampleAudioKey ? styles.withListen : undefined}>
          <span>{sense.example}</span>{sound !== undefined && <Listen exam={sound} audioKey={sense.exampleAudioKey} label={t.learn.listenExample} quiet />}</p>}
        {sense.exampleTranslation && <p lang="ru">{sense.exampleTranslation}</p>}
      </blockquote>}
    </section>)}
    {(['synonyms', 'antonyms'] as const).map((kind) => word[kind].length > 0 && <section className={words.wordsRelations} key={kind}>
      <Sub>{t.learn[kind]}</Sub><ul lang="en">{word[kind].map((lemma) => <li key={lemma}>{lemma}</li>)}</ul>
    </section>)}
  </article>;
}

export type VerdictKind = 'correct' | 'wrong' | 'reveal' | 'almost';

/** Вердикт: «верно» и «неверно» — цветом и значком (DESIGN.md, «Правило двух цветов ответа»), «почти» и «Не знаю» — спокойно. */
export function Verdict({ kind, title, children, note, focusRef }: { kind: VerdictKind; title: string; children?: ReactNode; note?: string; focusRef?: Ref<HTMLDivElement> }) {
  // Фокус на вердикт (tabIndex -1) — его читает диктор, а поле ввода теряет фокус и прячет клавиатуру.
  return <div ref={focusRef} tabIndex={-1} className={styles.verdict} data-result={kind} role="status">
    <span className={styles.verdictIcon} aria-hidden="true">{kind === 'correct' ? <CheckIcon /> : kind === 'wrong' ? <CrossIcon /> : kind === 'almost' ? <HintIcon /> : <RecognizeIcon />}</span>
    <div><span><b>{title}</b>{children}</span>{note && <small>{note}</small>}</div>
  </div>;
}
