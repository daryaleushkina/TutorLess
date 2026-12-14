import { isApiError, learnWord, type Exam, type Word } from '@greprep/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { AlertIcon, BackIcon, OfflineIcon, SpeakerIcon } from '../../components/icons';
import { StatusScreen } from '../../components/StatusScreen';
import { useI18n } from '../../i18n/i18n';
import { useShell } from '../../shellContext';
import { useBackButton } from '../../telegram/hooks';
import { onUnauthorized, useAccount } from '../../session/session';
import { useActiveExam } from '../../training/exam';
import { useWordSound } from '../../learn/hooks';
import { useOnline } from '../../useOnline';
import { useWord } from '../../words/hooks';
import { wordSearchParams } from '../../words/search';
import styles from '../screens.module.css';
import { isOffline } from '../../offline';
import { isRetrying, useHeldError } from '../../heldError';

export function WordScreen() {
  const { t } = useI18n();
  const { shell } = useShell();
  const { wordId } = useParams({ from: '/app/tabs/words/$wordId' });
  const { q = '' } = useSearch({ from: '/app/tabs/words/$wordId' });
  const navigate = useNavigate();
  useBackButton(shell === 'telegram' ? () => { void navigate({ to: '/words', search: wordSearchParams(q) }); } : null);
  const exam = useActiveExam();
  // Отказ без карточки держится до ответа перезапроса (#110).
  const query = useHeldError(useWord(exam, wordId));
  const online = useOnline();
  const error = query.error ?? query.failureReason;
  const offline = isOffline(online, query);
  const missing = isApiError(error) && error.status === 404;
  const word = query.data;
  return <div className={styles.wordsCard}>
    {shell === 'site' && <Link to="/words" search={wordSearchParams(q)} className={styles.wordsBack}><BackIcon />{t.back}</Link>}
    {/* Загруженная карточка остаётся на экране и без сети, и после сбоя фонового обновления — тихой строкой, как у списка
        слов, «Прогресса» и теории (обзор 10.12.2026); полный экран «Нет сети» или ошибки — только без данных. */}
    {!word ? offline ? <StatusScreen live icon={<OfflineIcon />} title={t.home.offlineTitle} text={t.words.offline} retry={{ retrying: isRetrying(query), onRetry: () => void query.refetch() }} />
      : query.isError ? <StatusScreen live icon={<AlertIcon />} title={missing ? t.words.missing : t.words.cardFailed}
        {...(!missing && { retry: { retrying: isRetrying(query), onRetry: () => void query.refetch() } })} />
        : <p role="status" className={styles.wordsNotice}>{t.words.loading}</p>
          : <>
            {offline ? <p role="status" className={styles.wordsNotice}>{t.home.staleOffline}</p>
              : query.isRefetchError && <p role="status" className={styles.wordsNotice}>{t.home.staleFailed}</p>}
            <header><h1 className={styles.wordsHeadword} lang="en">{word.lemma}</h1>
              {/* Карточка словаря звучит всегда, когда слово озвучено: переключатель «Без звука» — только для занятия. */}
              {(word.partOfSpeech || word.ipa || word.audioKey) && <p className={word.audioKey ? `${styles.wordsMeta} ${styles.wordsMetaAudio}` : styles.wordsMeta}>{word.partOfSpeech && <span lang="en">{word.partOfSpeech}</span>}{word.ipa && <span className={styles.wordsIpa} lang="en">{word.ipa}</span>}<WordListen exam={exam} audioKey={word.audioKey} label={t.learn.listenWord(word.lemma)} slow /></p>}
            </header>
            <LearnAction key={word.id} word={word} exam={exam} />
            {word.senses.map((sense, index) => <section className={styles.wordsSense} key={index} aria-label={`${t.words.meaning} ${index + 1}`}>
              {/* Часть речи — у значения (решение Даши 07.12.2026): видна, когда не та, что у слова (precipitate — глагол,
                  второе значение — прилагательное). */}
              {sense.partOfSpeech && sense.partOfSpeech !== word.partOfSpeech && <p className={styles.wordsSensePart} lang="en">{sense.partOfSpeech}</p>}
              <p className={styles.wordsTranslation} lang="ru">{sense.translation}</p>
              <p className={sense.definitionAudioKey ? `${styles.wordsDefinition} ${styles.wordsWithListen}` : styles.wordsDefinition} lang="en"><span>{sense.definition}</span><WordListen exam={exam} audioKey={sense.definitionAudioKey} label={t.learn.listenDefinition} quiet /></p>
              {(sense.example || sense.exampleTranslation) && <blockquote className={styles.wordsExample}>
                {sense.example && <p lang="en" className={sense.exampleAudioKey ? styles.wordsWithListen : undefined}><span>{sense.example}</span><WordListen exam={exam} audioKey={sense.exampleAudioKey} label={t.learn.listenExample} quiet /></p>}{sense.exampleTranslation && <p lang="ru">{sense.exampleTranslation}</p>}
              </blockquote>}
            </section>)}
            {(['synonyms', 'antonyms'] as const).map((kind) => word[kind].length > 0 && <section className={styles.wordsRelations} key={kind}>
              <h2>{t.words[kind]}</h2><ul lang="en">{word[kind].map((lemma, index) => <li key={index}>{lemma}</li>)}</ul>
            </section>)}
          </>}
  </div>;
}

/**
 * «Учить» на карточке (решение Даши 07.12.2026): слово не в изучении — кнопка ставит его первым среди новых. Отмеченное
 * «Уже знаю» говорит об этом и тоже возвращается кнопкой. После «Учить» карточка перечитывается, кнопка уходит, остаётся
 * подтверждение. Карточка без сети не открывается (экран «Нет сети»), поэтому оборванный запрос — своя строка.
 */
function LearnAction({ word, exam }: { word: Word; exam: Exam }) {
  const { t } = useI18n();
  const { shell } = useShell();
  const client = useQueryClient();
  const owner = useAccount().id;
  const [state, setState] = useState<'idle' | 'busy' | 'added' | 'failed' | 'offline' | 'noCard'>('idle');
  if (state === 'added') return <div className={styles.wordsLearn}><p role="status">{t.learn.learnAdded}</p></div>;
  // Без значений слово в занятие не попадёт (сервер ответит 409 no_words): кнопку не показываем вовсе.
  if (word.inStudy || !word.senses.length) return null;
  if (state === 'noCard') return <div className={styles.wordsLearn}><p role="status">{t.learn.learnNoCard}</p></div>;
  const learn = async () => {
    setState('busy');
    try {
      await learnWord(word.id, { exam });
      setState('added');
      void client.invalidateQueries({ queryKey: ['words-today'] });
      await client.invalidateQueries({ queryKey: ['word', owner, exam, word.id] });
    } catch (error) {
      onUnauthorized(client, error, shell === 'telegram');
      setState(isApiError(error) && error.kind === 'network' ? 'offline' : isApiError(error) && error.code === 'no_words' ? 'noCard' : 'failed');
    }
  };
  const note = state === 'offline' ? t.learn.learnOffline : state === 'failed' ? t.learn.learnFailed : undefined;
  return <div className={styles.wordsLearn}>
    {word.known && <p>{t.learn.markedKnown}</p>}
    <button type="button" disabled={state === 'busy'} aria-busy={state === 'busy'} onClick={() => void learn()}>{t.learn.learn}</button>
    {note && <p role="status">{note}</p>}
  </div>;
}

/**
 * «Послушать» на карточке словаря — как Listen в занятии: у слова ещё «0,5×», у определения и примера — тихая кнопка;
 * не достать — строка рядом говорит почему, новое нажатие пробует снова. Свой компонент, а не Listen: тот живёт в
 * ленивом пакете занятия (sections.build.test.ts).
 */
function WordListen({ exam, audioKey, label, slow = false, quiet = false }: { exam: Exam; audioKey?: string; label: string; slow?: boolean; quiet?: boolean }) {
  const { t } = useI18n();
  const sound = useWordSound(exam, audioKey);
  if (!audioKey) return null;
  return <span className={styles.wordsAudio}>
    <button type="button" className={quiet ? styles.wordsListenQuiet : styles.wordsListen} aria-label={label} aria-busy={sound.loading || undefined}
      data-loading={sound.loading || undefined} data-playing={sound.playing || undefined} onClick={() => void sound.play()}><SpeakerIcon /></button>
    {slow && <button type="button" className={styles.wordsSlow} aria-label={`${t.learn.slow} — ${t.learn.listenSlow}`} onClick={() => void sound.play(true)}>{t.learn.slow}</button>}
    {sound.failure && <span role="status" className={styles.wordsSoundNote}>{sound.failure === 'offline' ? t.learn.soundOffline : t.learn.soundFailed}</span>}
  </span>;
}
