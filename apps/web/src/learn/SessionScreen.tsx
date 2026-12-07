import { onlineManager } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BackIcon, OfflineIcon } from '../components/icons';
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
import { attemptKey, buildPlan, currentEntry, isDone, localSummary } from './plan';
import { wordRepository } from './repository';
import { ChoiceStep, IntroStep, LettersStep, PhraseStep, TypedStep, type StepProps } from './steps';
import { useStartWordSession } from './useStart';
import styles from './Learn.module.css';

const STEP_VIEWS = {
  intro: IntroStep, choose_translation: ChoiceStep, choose_definition: ChoiceStep, fill_sentence: ChoiceStep, choose_synonym: ChoiceStep,
  assemble_letters: LettersStep, write_meaning: TypedStep, translate_to_en: TypedStep, translate_to_ru: TypedStep, assemble_phrase: PhraseStep,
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
  if (ready && stored.data) return <ActiveWordSession key={sessionId} incoming={stored.data} />;
  return <FocusLayout session>
    <div className={styles.screen}>
      {shell === 'site' && <Link to="/words" className={styles.back}><BackIcon />{t.learn.back}</Link>}
      {storage === 'blocked' ? <TrainingStorageBlocked /> : storage === 'unavailable' ? <StatusScreen title={t.training.training_storage_title} text={t.learn.storageText} />
        : stored.isPending ? <p role="status" className={styles.note}>{t.learn.loading}</p>
          : stored.offline || stored.failed ? <StatusScreen live icon={stored.offline ? <OfflineIcon /> : undefined} title={stored.offline ? t.home.offlineTitle : t.learn.failedTitle}
            text={stored.offline ? t.learn.offlineText : t.home.failedText} action={{ label: t.home.retry, onClick: () => void stored.refetch() }} />
            : <StatusScreen title={t.learn.missingTitle} text={t.learn.missingText} />}
    </div>
  </FocusLayout>;
}

/**
 * Ход занятия: шаг на экране выводится из записи (plan.ts), поэтому перезагрузка, вторая вкладка и другое устройство
 * продолжают с того же места. Каждое действие — одна запись в IndexedDB; пока она идёт, кнопки выключены.
 */
function ActiveWordSession({ incoming }: { incoming: StoredWordSession }) {
  const { t } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const online = useOnline();
  const [session, setSession] = useState(incoming);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const id = incoming.session.id;
  // Запись соседней вкладки или сверка с сервером приходят новой копией — кроме момента, когда пишем сами.
  useEffect(() => { if (!pending.current) setSession(incoming); }, [incoming]);
  const run = (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true; setBusy(true);
    void (async () => {
      try {
        await action();
        const fresh = await wordRepository.get(id);
        if (fresh) setSession(fresh);
        setFailed(false);
      } catch { setFailed(true); }
      finally { pending.current = false; setBusy(false); }
    })();
  };
  const close = () => void navigate({ to: '/words' });
  useBackButton(shell === 'telegram' ? close : null);
  const plan = buildPlan(session);
  const current = currentEntry(session, plan);
  // Пройдено всё, а конца нет (ответы пришли с другого устройства) — заканчиваем здесь, один раз.
  const finishing = useRef(false);
  useEffect(() => {
    if (session.finish || current || finishing.current) return;
    finishing.current = true;
    run(() => wordRepository.next(id));
  });
  if (session.finish || !current) return <Summary session={session} />;
  const step = session.session.steps[current.entry.position]!;
  const word = session.session.words.find((w) => w.id === step.wordId)!;
  const attempt = session.attempts[attemptKey(current.entry.position, current.entry.attempt)];
  const undone = plan.filter((entry) => !isDone(session, entry)).length;
  const View = STEP_VIEWS[step.kind];
  const header = <SessionHeader section="words" label="" title={t.learn.label} closeLabel={t.learn.close} progressLabel={t.learn.progress(current.index + 1, plan.length)}
    position={current.index} total={plan.length} busy={busy} onClose={close} />;
  const notices = <>
    {!online && <p className={training.offlineNotice} role="status"><OfflineIcon />{t.learn.offline}</p>}
    {failed && <p role="alert" className={styles.note}>{t.learn.storageText}</p>}
  </>;
  return <View key={attemptKey(current.entry.position, current.entry.attempt)} step={step} word={word} attempt={attempt} attemptNumber={current.entry.attempt}
    last={attempt ? undone === 0 : undone === 1} busy={busy} header={header} notices={notices}
    onAnswer={(value, hinted) => run(() => wordRepository.answer(id, current.entry, value, hinted))}
    onNext={() => run(() => wordRepository.next(id))}
    onSeen={() => run(() => wordRepository.seeIntro(id, current.entry.position))}
    onKnown={() => run(() => wordRepository.markKnown(id, word.id))} />;
}

/**
 * W17 — итог: «в копилке» (все задания с первого раза), «Вернутся в следующих занятиях» (были ошибки или дошли не до
 * всех) и «Уже знали» (решения Даши 07.12.2026). Итог сервера главнее посчитанного здесь; без сети — по тем же правилам.
 * «Ещё занятие» сразу начинает новое.
 */
function Summary({ session }: { session: StoredWordSession }) {
  const { t } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const more = useStartWordSession(session.session.exam, t.learn.moreFailed);
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = session.summary ?? localSummary(session, session.startedAtMillis);
  const learned = summary.words.filter((w) => w.result === 'learned');
  const again = summary.words.filter((w) => w.result === 'again' || w.result === 'unfinished');
  const known = summary.words.filter((w) => w.result === 'known');
  const minutes = Math.round(summary.durationSeconds / 60);
  const done = () => void navigate({ to: '/words' });
  useBackButton(shell === 'telegram' ? done : null);
  useEffect(() => {
    document.querySelector('main')?.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, []);
  const list = (title: string | undefined, items: typeof learned) => items.length > 0 && <section className={styles.results}>
    {title && <h2>{title}</h2>}
    <ul>{items.map((w) => <li key={w.wordId}><b lang="en">{w.lemma}</b><span lang="ru">{w.translation}</span></li>)}</ul>
  </section>;
  return <FocusLayout scrollable training session footer={<SessionFooter>
    {more.note && <p role="status" className={styles.footerNote}>{more.note}</p>}
    <div className={training.summaryActions}><TrainingActions secondary={{ text: t.learn.more, disabled: more.disabled, busy: more.busy, onClick: () => void more.start() }}
      primary={{ text: t.learn.done, disabled: false, onClick: done }} /></div>
  </SessionFooter>}>
    <div className={`${training.session} ${styles.screen}`} data-shell={shell} data-section="words">
      {shell === 'site' && <Link to="/words" className={training.close} aria-label={t.learn.done}><BackIcon /></Link>}
      <section className={styles.summaryCard}>
        {learned.length > 0
          ? <h1 ref={heading} tabIndex={-1}><b>+{learned.length}</b><span>{t.learn.learnedUnit(learned.length)}</span></h1>
          : <h1 ref={heading} tabIndex={-1}>{t.learn.nothingLearned}</h1>}
        <p>{learned.length > 0 ? `${t.learn.duration(minutes)}, ${t.learn.firstTry(learned.length)}` : again.length > 0 ? t.learn.nothingLearnedNote : t.learn.duration(minutes)}</p>
      </section>
      {list(undefined, learned)}
      {list(t.learn.again, again)}
      {list(t.learn.alreadyKnown, known)}
    </div>
  </FocusLayout>;
}
