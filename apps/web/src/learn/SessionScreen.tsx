import { onlineManager } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BackIcon, OfflineIcon } from '../components/icons';
import { Cross } from '../training/QuestionContent';
import { StatusScreen } from '../components/StatusScreen';
import { useI18n } from '../i18n/i18n';
import { FocusLayout } from '../layout/AppLayout';
import { useShell } from '../shellContext';
import { useBackButton } from '../telegram/hooks';
import { TrainingActions } from '../training/Action';
import { useTrainingStorage } from '../training/hooks';
import { TrainingStorageBlocked } from '../training/ReadTraining';
import { SessionFooter } from '../training/SessionFooter';
import { SessionHeader } from '../training/SessionHeader';
import training from '../training/Training.module.css';
import { useOnline } from '../useOnline';
import { useStoredWordSession } from './hooks';
import type { StoredWordSession } from './model';
import { attemptKey, buildPlan, currentEntry, isDone, localSummary, wordProgress } from './plan';
import { KNOWN_UNDO_MS, wordRepository } from './repository';
import { wordPlayer } from './audio';
import { ChoiceStep, IntroStep, LettersStep, PhraseStep, SpeakStep, TypedStep, type StepProps } from './steps';
import { useStartWordSession } from './useStart';
import styles from './Learn.module.css';
import { isRetrying } from '../heldError';

const STEP_VIEWS = {
  intro: IntroStep, choose_translation: ChoiceStep, choose_definition: ChoiceStep, fill_sentence: ChoiceStep, choose_synonym: ChoiceStep,
  assemble_letters: LettersStep, write_meaning: TypedStep, dictation: TypedStep, translate_to_en: TypedStep, translate_to_ru: TypedStep,
  assemble_phrase: PhraseStep, speak: SpeakStep,
} satisfies Record<StepProps['step']['kind'], (props: StepProps) => ReactNode>;

/** Занятие «Учить слова»: с устройства, а нет здесь — с сервера; начатое работает без сети (как тренировка). */
export function LearnSessionScreen() {
  const { sessionId } = useParams({ from: '/app/learn/session/$sessionId' });
  const { t } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const stored = useStoredWordSession(sessionId);
  const storage = useTrainingStorage();
  const ready = storage !== 'blocked' && storage !== 'unavailable' && !stored.isPending && Boolean(stored.data);
  useBackButton(shell === 'telegram' && !ready ? () => void navigate({ to: '/words' }) : null);
  // Копию на устройстве могли продолжить на другом: один раз при открытии с сетью попытки сервера сливаются с ней
  // (как #50 у тренировок). Не в queryFn — её перезапускает каждая запись ответа.
  const reconciled = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (storage !== 'ready' || reconciled.current === sessionId || !onlineManager.isOnline()) return;
    reconciled.current = sessionId;
    void wordRepository.reconcile(sessionId);
  }, [storage, sessionId]);
  // Звук занятия, начатого на другом устройстве или скачанного не до конца, — докачать, пока есть сеть. Когда запись
  // появилась: занятие с сервера ложится на устройство уже после открытия экрана.
  // Сеть вернулась (открыли без сети, загрузка оборвалась) — докачка снова.
  const present = Boolean(stored.data);
  const online = useOnline();
  useEffect(() => {
    if (storage === 'ready' && present && online) void wordRepository.fetchAudio(sessionId);
  }, [storage, sessionId, present, online]);
  if (ready && stored.data) return <ActiveWordSession key={sessionId} incoming={stored.data} />;
  return <FocusLayout session>
    <div className={styles.screen}>
      {shell === 'site' && <Link to="/words" className={styles.back}><BackIcon />{t.learn.back}</Link>}
      {storage === 'blocked' ? <TrainingStorageBlocked /> : storage === 'unavailable' ? <StatusScreen title={t.training.training_storage_title} text={t.learn.storageText} />
        : stored.isPending ? <p role="status" className={styles.note}>{t.learn.loading}</p>
          : stored.offline || stored.failed ? <StatusScreen live icon={stored.offline ? <OfflineIcon /> : undefined} title={stored.offline ? t.home.offlineTitle : t.learn.failedTitle}
            text={stored.offline ? t.learn.offlineText : t.home.failedText} retry={{ retrying: isRetrying(stored), onRetry: () => void stored.refetch() }} />
            : <StatusScreen title={t.learn.missingTitle} text={t.learn.missingText} />}
    </div>
  </FocusLayout>;
}

/**
 * Ход занятия: шаг на экране выводится из записи (plan.ts), поэтому перезагрузка, вторая вкладка и другое устройство
 * продолжают с того же места. Каждое действие — одна запись в IndexedDB; пока она идёт, повторные нажатия не
 * принимаются (кнопки не мигают выключением).
 */
function ActiveWordSession({ incoming }: { incoming: StoredWordSession }) {
  const { t } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const online = useOnline();
  const [session, setSession] = useState(incoming);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const id = incoming.session.id;
  // Первое касание в занятии со звуком «разблокирует» плеер (iOS): дальше слово на знакомстве и в диктанте звучит само.
  // Без звука плеер не трогаем вовсе: тихий кадр на iOS занял бы аудиосессию и прервал музыку человека. Ушли из занятия —
  // звук замолкает.
  const sound = session.sound;
  useEffect(() => {
    if (!sound) return;
    const unlock = () => wordPlayer.unlock();
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', unlock, { capture: true });
      window.removeEventListener('keydown', unlock, { capture: true });
      wordPlayer.stop();
    };
  }, [sound]);
  // Запись соседней вкладки или сверка с сервером приходят новой копией — кроме момента, когда пишем сами.
  useEffect(() => { if (!pending.current) setSession(incoming); }, [incoming]);
  // Ушли из занятия — окно отмены «Уже знаю» закрыто: отметки встают в очередь сразу (решение Даши 07.12.2026).
  useEffect(() => () => { wordRepository.releaseKnown(id).catch((error: unknown) => console.warn('word marks release failed', error)); }, [id]);
  const run = (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    void (async () => {
      try {
        await action();
        const fresh = await wordRepository.get(id);
        if (fresh) setSession(fresh);
        setFailed(false);
      } catch { setFailed(true); }
      // Сброс — после catch, а не в finally: finally не умеет React Compiler (reactCompiler.test.ts); catch не бросает.
      pending.current = false;
    })();
  };
  const close = () => void navigate({ to: '/words' });
  const plan = buildPlan(session);
  const current = currentEntry(session, plan);
  const summary = Boolean(session.finish || !current);
  // Итог держит свою кнопку «назад» Telegram: один обработчик, а не два.
  useBackButton(shell === 'telegram' && !summary ? close : null);
  // Пройдено всё, а конца нет (ответы пришли с другого устройства) — заканчиваем здесь, один раз.
  const finishing = useRef(false);
  useEffect(() => {
    if (session.finish || current || finishing.current) return;
    finishing.current = true;
    run(() => wordRepository.next(id));
  });
  const undo = <UndoKnown session={session} onUndo={(wordId) => run(() => wordRepository.undoKnown(id, wordId))} />;
  if (summary) return <><Summary session={session} />{undo}</>;
  const entry = current!.entry;
  const step = session.session.steps[entry.position]!;
  const word = session.session.words.find((w) => w.id === step.wordId)!;
  const attempt = session.attempts[attemptKey(entry.position, entry.attempt)];
  const undone = plan.filter((e) => !isDone(session, e)).length;
  const View = STEP_VIEWS[step.kind];
  const count = wordProgress(session);
  const counter = t.learn.wordOf(count.word, count.words);
  const header = <SessionHeader section="words" label="" title={t.learn.label} closeLabel={t.learn.close} progressLabel={counter} counter={counter} fraction={count.fraction}
    position={current!.index} total={plan.length} onClose={close} />;
  const notices = <>
    {!online && <p className={training.offlineNotice} role="status"><OfflineIcon />{t.learn.offline}</p>}
    {failed && <p role="alert" className={styles.note}>{t.learn.storageText}</p>}
  </>;
  return <>
    <View key={attemptKey(entry.position, entry.attempt)} step={step} word={word} attempt={attempt} attemptNumber={entry.attempt}
      last={attempt ? undone === 0 : undone === 1} header={header} notices={notices}
      onAnswer={(value, hinted) => run(() => wordRepository.answer(id, entry, value, hinted))}
      onNext={() => run(() => wordRepository.next(id))}
      onSeen={() => run(() => wordRepository.see(id, entry.position))}
      onKnown={() => run(() => wordRepository.markKnown(id, word.id))}
      exam={session.session.exam} sound={session.sound} microphone={session.microphone}
      onSkipSpeak={() => run(() => wordRepository.skipSpeak(id))} />
    {undo}
  </>;
}

/**
 * Плашка «Слово убрано · Вернуть» (решение Даши 07.12.2026): пять секунд после «Уже знаю», поверх следующих шагов и
 * итога. Время считается от отметки в записи — после перезагрузки плашка доживает своё; ушли из занятия — окно закрыто.
 */
function UndoKnown({ session, onUndo }: { session: StoredWordSession; onUndo: (wordId: string) => void }) {
  const { t } = useI18n();
  const wordId = session.heldKnown.at(-1);
  const until = wordId ? Date.parse(session.known[wordId]!) + KNOWN_UNDO_MS : 0;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!wordId) return;
    const left = until - Date.now();
    const timer = setTimeout(() => setNow(Date.now()), Math.max(left, 0));
    return () => clearTimeout(timer);
  }, [wordId, until]);
  if (!wordId || now >= until) return null;
  return <div className={styles.undo} role="status">
    <span>{t.learn.wordRemoved}</span>
    <button type="button" onClick={() => onUndo(wordId)}>{t.learn.undo}</button>
  </div>;
}

/**
 * W17 — итог: «в копилке» (все задания с первого раза), «Вернутся в следующих занятиях» (были ошибки или дошли не до
 * всех) и «Уже знали» (решения Даши 07.12.2026). Итог сервера главнее посчитанного здесь; без сети — по тем же правилам.
 * Занятие, законченное на сервере до того, как копия пришла сюда, здесь не пересчитывается: пока итог сервера не пришёл,
 * экран так и говорит. «Ещё занятие» сразу начинает новое; обе кнопки — в один ряд, как в макете.
 */
function Summary({ session }: { session: StoredWordSession }) {
  const { t } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const more = useStartWordSession(session.session.exam, t.learn.moreFailed);
  const heading = useRef<HTMLHeadingElement>(null);
  const online = useOnline();
  const summary = session.summary ?? (session.session.finishedAt ? undefined : localSummary(session, session.startedAtMillis));
  const words = summary?.words ?? [];
  const learned = words.filter((w) => w.result === 'learned');
  const again = words.filter((w) => w.result === 'again' || w.result === 'unfinished');
  const known = words.filter((w) => w.result === 'known');
  const minutes = Math.round((summary?.durationSeconds ?? 0) / 60);
  const done = () => void navigate({ to: '/words' });
  useBackButton(shell === 'telegram' ? done : null);
  useEffect(() => {
    document.querySelector('main')?.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, []);
  const list = (title: string, items: typeof learned, hidden = false) => items.length > 0 && <section className={styles.results}>
    <h2 className={hidden ? 'visually-hidden' : undefined}>{title}</h2>
    <ul>{items.map((w) => <li key={w.wordId}><b lang="en">{w.lemma}</b><span lang="ru">{w.translation}</span></li>)}</ul>
  </section>;
  return <FocusLayout scrollable training session footer={<SessionFooter>
    {more.note && <p role="status" className={styles.footerNote}>{more.note}</p>}
    <TrainingActions secondary={{ text: t.learn.more, disabled: more.disabled, busy: more.busy, onClick: () => void more.start() }}
      primary={{ text: t.learn.done, disabled: false, onClick: done }} />
  </SessionFooter>}>
    <div className={`${training.session} ${styles.screen}`} data-shell={shell} data-section="words">
      {shell === 'site' && <Link to="/words" className={training.close} aria-label={t.learn.closeSummary}><Cross /></Link>}
      <section className={styles.summaryCard}>
        {!summary ? <>
          <h1 ref={heading} tabIndex={-1}>{t.learn.finishedAlready}</h1>
          <p role="status">{online ? t.learn.summaryLoading : t.learn.summaryOffline}</p>
        </> : <>
          {learned.length > 0
            ? <h1 ref={heading} tabIndex={-1}><b>+{learned.length}</b><span>{t.learn.learnedUnit(learned.length)}</span></h1>
            : <h1 ref={heading} tabIndex={-1}>{t.learn.nothingLearned}</h1>}
          <p>{learned.length > 0 ? `${t.learn.duration(minutes)}, ${t.learn.firstTry(learned.length)}` : again.length > 0 ? t.learn.nothingLearnedNote : t.learn.duration(minutes)}</p>
        </>}
      </section>
      {list(t.learn.learnedList, learned, true)}
      {list(t.learn.again, again)}
      {list(t.learn.alreadyKnown, known)}
    </div>
  </FocusLayout>;
}
