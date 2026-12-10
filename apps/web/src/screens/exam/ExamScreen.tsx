// Вкладка «Экзамен» (X1): пробники GRE — формы, незаконченная попытка, прошлые попытки с примерным баллом; эссе с
// оценкой — карточка с остатком лимита и «Мои эссе» (X8–X10). Без проверенных форм пробника — строка о том, что они
// здесь будут (решение Даши 07.12.2026), а карточка эссе есть всегда: эссе от пробника не зависит. У TOEFL — прежняя
// строка: эссе Issue — задание GRE.
import { isApiError, listMocks, type EssayQuota, type EssaySummary, type MockAttemptBrief, type MockForm, type MockScoreRange } from '@greprep/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertIcon, ChevronRightIcon, EssayIcon, OfflineIcon, ResumeIcon } from '../../components/icons';
import { day, useEssays } from '../../essay/hooks';
import { bandText } from '../../essay/rules';
import { ESSAY_TASK } from '../../i18n/essay';
import { useI18n } from '../../i18n/i18n';
import { POWERPREP_URL } from '../../i18n/mock';
import { MOCKS_KEY, useActiveMock } from '../../mock/hooks';
import { PART_NAMES, partClosed } from '../../mock/rules';
import { useAccount } from '../../session/session';
import { useShell } from '../../shellContext';
import { useBackButton } from '../../telegram/hooks';
import { TRAINING_HEADERS } from '../../training/capabilities';
import { useActiveExam } from '../../training/exam';
import { useOnline } from '../../useOnline';
import home from '../home/Home.module.css';
import styles from '../screens.module.css';

const networkFailure = (error: unknown) => isApiError(error) && error.kind === 'network';
type Scope = 'full' | 'one';

export function ExamScreen() {
  const { t } = useI18n();
  const owner = useAccount().id;
  const exam = useActiveExam();
  const online = useOnline();
  const navigate = useNavigate();
  const catalog = useQuery({ queryKey: [MOCKS_KEY, owner, exam], staleTime: 0,
    queryFn: ({ signal }) => listMocks({ exam }, { signal, headers: TRAINING_HEADERS }) });
  const gre = exam !== 'toefl';
  const essays = useEssays(gre);
  const local = useActiveMock();
  const [replacing, setReplacing] = useState<{ formId: string; scope: Scope }>();
  const data = catalog.data;
  const offline = !online || catalog.fetchStatus === 'paused' || networkFailure(catalog.error ?? catalog.failureReason);
  // Незаконченная попытка — с сервера; без сети — с устройства, чтобы продолжить секцию и без него.
  const next = local?.attempt.parts.find((part) => !partClosed(local, part));
  const open = data ? data.openAttempt : local && next && { id: local.attempt.id, formId: local.attempt.formId, title: local.attempt.title, nextPart: next.part };
  const formTitle = (formId: string, title: string) => {
    const index = data?.forms.findIndex((form) => form.id === formId) ?? -1;
    return index === -1 ? title : t.mock.formTitle(index + 1, title);
  };
  const start = (formId: string, scope: Scope) => {
    if (open) setReplacing({ formId, scope });
    else void navigate({ to: '/exam/start/$formId', params: { formId }, search: { scope } });
  };
  const primary = open ? -1 : Math.max(0, data?.forms.findIndex((form) => !data.attempts.some((a) => a.formId === form.id)) ?? 0);
  const past = data?.attempts.filter((attempt) => attempt.finishedAt) ?? [];
  const mocks = data ? data.forms.length === 0 ? <p className={styles.lead}>{t.placeholder[exam === 'toefl' ? 'toefl' : 'exam']}</p>
    : data.forms.map((form, index) => <FormCard key={form.id} form={form} title={formTitle(form.id, form.title)} primary={index === primary} onStart={(scope) => start(form.id, scope)} />)
    : offline || catalog.isError ? <div className={home.state} role="status">
      <span className={home.stateIcon}>{offline ? <OfflineIcon /> : <AlertIcon />}</span>
      <h2>{offline ? t.home.offlineTitle : t.mock.failedTitle}</h2>
      <p>{offline ? t.mock.offlineText : t.home.failedText}</p>
      <button className={home.retry} type="button" onClick={() => void catalog.refetch()}>{t.home.retry}</button>
    </div> : <p role="status" className={styles.lead}>{t.mock.loading}</p>;
  return <section className={`${styles.screen} ${styles.exam}`} aria-busy={!data && !offline && !catalog.isError}>
    <h1 className={styles.title}>{t.tabs.exam}</h1>
    {open && <ContinueCard title={formTitle(open.formId, open.title)} next={open.nextPart && PART_NAMES[open.nextPart]} onContinue={() => void navigate({ to: '/exam/mock/$attemptId', params: { attemptId: open.id } })} />}
    {!gre && !data?.forms.length ? mocks : <div className={styles.examGrid}>
      <div className={styles.examMain}>{mocks}{gre && <EssayCard quota={essays.data?.quota} />}</div>
      <div className={styles.examSide}>
        {past.length > 0 && <ul className={home.list}>{past.map((attempt) => <li key={attempt.id}><PastAttempt attempt={attempt} title={formTitle(attempt.formId, attempt.title)} /></li>)}</ul>}
        {data && data.forms.length > 0 && <a className={styles.quietLink} href={POWERPREP_URL} target="_blank" rel="noreferrer">{t.mock.powerprep}</a>}
        {gre && essays.data && essays.data.items.length > 0 && <MyEssays items={essays.data.items} />}
      </div>
    </div>}
    {replacing && <ReplaceSheet onClose={() => setReplacing(undefined)} onConfirm={() => void navigate({ to: '/exam/start/$formId', params: { formId: replacing.formId }, search: { scope: replacing.scope } })} />}
  </section>;
}

/** Эссе Analyze an Issue (X8): остаток оценок — когда список «Моих эссе» загрузился. */
function EssayCard({ quota }: { quota: EssayQuota | undefined }) {
  const { t } = useI18n();
  return <Link to="/exam/essay" className={`${home.row} ${styles.essayCard}`} data-section="essay">
    <span className={`${home.rowIcon} ${styles.essayIcon}`}><EssayIcon /></span>
    <span className={home.rowBody}><b>{t.essay.card}</b><small className={styles.essayMeta}><span lang="en">{ESSAY_TASK}</span> · {t.essay.minutes}</small></span>
    {quota && <span className={`${home.stat} ${styles.essayQuota}`}><b>{t.essay.quotaOf(quota.remaining, quota.limit)}</b><small>{t.essay.quotaLeft}</small></span>}
    <ChevronRightIcon />
  </Link>;
}

/** «Мои эссе»: дата, тема и полоса оценки; эссе пробника — с пометкой. Нажатие — оценка или письмо (X9, X10). */
function MyEssays({ items }: { items: EssaySummary[] }) {
  const { t, locale } = useI18n();
  return <section className={styles.essays} aria-labelledby="exam-essays-title">
    <h2 id="exam-essays-title" className={home.subtitle}>{t.essay.mine}</h2>
    <ul className={home.list}>{items.map((item) => <li key={item.id}>
      <Link to="/exam/essay/$essayId" params={{ essayId: item.id }} className={home.row}>
        <span className={home.rowBody}><b lang="en" className={styles.essayClaim}>{item.claim}</b>
          <small>{day(item.createdAt, locale)}{item.kind === 'mock' && ` · ${t.essay.mock}`}</small></span>
        {/* Идёт оценка или проверка абзаца — «оценивается», а не «черновик» и не прежняя подпись полосы. */}
        <span className={`${home.stat} ${styles.examScore}`}>{item.band ? <><b>{bandText(item.band, locale).range}</b><small>{item.evaluating ? t.essay.evaluating : t.essay.about}</small></>
          : <small>{item.evaluating ? t.essay.evaluating : item.kind === 'mock' ? t.essay.noScore : t.essay.draft}</small>}</span>
        <ChevronRightIcon />
      </Link>
    </li>)}</ul>
  </section>;
}

function ContinueCard({ title, next, onContinue }: { title: string; next?: string; onContinue: () => void }) {
  const { t } = useI18n();
  return <article className={`${home.startCard} ${styles.examContinue}`}>
    <p className={home.meta}><ResumeIcon className={styles.examContinueIcon} />{t.mock.continueTitle}</p>
    <h2 className={home.startTitle}>{title}</h2>
    {next && <p className={home.note}>{t.mock.continueNext(next)}</p>}
    <div className={home.actions}><button type="button" className={home.startButton} onClick={onContinue}>{t.mock.continueAction}</button></div>
  </article>;
}

function FormCard({ form, title, primary, onStart }: { form: MockForm; title: string; primary: boolean; onStart: (scope: Scope) => void }) {
  const { t } = useI18n();
  const total = form.parts.reduce((sum, part) => sum + part.timeLimitSeconds, 0);
  return <article className={`${home.startCard} ${styles.mockCard}`}>
    <h2 className={home.startTitle}>{title}</h2>
    <p className={home.meta}>{t.mock.formMeta(t.mock.duration(total))}</p>
    <div className={styles.mockStrip} aria-hidden="true">{form.parts.map((part) => <span key={part.part} data-section={part.part.replace(/\d$/, '')} style={{ flexGrow: part.timeLimitSeconds }} />)}</div>
    <div className={`${home.actions} ${styles.mockActions}`}>
      <button type="button" className={primary ? home.startButton : styles.mockSecondary} onClick={() => onStart('full')}>{t.mock.startFull}</button>
      <button type="button" className={styles.mockSecondary} onClick={() => onStart('one')}>{t.mock.startOne}</button>
    </div>
  </article>;
}

const range = (score: MockScoreRange) => `${score.low}–${score.high}`;

function PastAttempt({ attempt, title }: { attempt: MockAttemptBrief; title: string }) {
  const { t, locale } = useI18n();
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(new Date(attempt.startedAt));
  const scores = [attempt.verbal && `V ${range(attempt.verbal)}`, attempt.quant && `Q ${range(attempt.quant)}`].filter(Boolean).join(' · ');
  return <Link to="/exam/mock/$attemptId/result" params={{ attemptId: attempt.id }} className={home.row}>
    <span className={home.rowBody}><b>{title}</b><small>{[date, attempt.scope !== 'full' && t.mock.attemptScope[attempt.scope]].filter(Boolean).join(' · ')}</small></span>
    <span className={`${home.stat} ${styles.examScore}`}>{scores ? <><b>{scores}</b><small>{t.mock.estimate}</small></> : <small>{t.mock.noEstimate}</small>}</span>
    <ChevronRightIcon />
  </Link>;
}

/** Новая попытка при незаконченной: у человека одна незаконченная попытка, сервер закончит прежнюю. */
function ReplaceSheet({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  const { t } = useI18n();
  const { shell } = useShell();
  const dialog = useRef<HTMLDialogElement>(null);
  useBackButton(shell === 'telegram' ? onClose : null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return createPortal(<dialog ref={dialog} className={styles.examDialog} aria-labelledby="exam-replace-title" onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={styles.examSheet}>
      <h2 id="exam-replace-title">{t.mock.replaceTitle}</h2>
      <p>{t.mock.replaceText}</p>
      <div className={home.actions}>
        <button type="button" className={styles.mockSecondary} onClick={onClose}>{t.mock.replaceCancel}</button>
        <button type="button" className={home.startButton} onClick={onConfirm}>{t.mock.replaceConfirm}</button>
      </div>
    </div>
  </dialog>, document.body);
}
