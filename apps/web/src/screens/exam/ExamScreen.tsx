// Вкладка «Экзамен» (X1): пробники GRE — формы, незаконченная попытка, прошлые попытки с примерным баллом; эссе с
// оценкой — карточка с остатком лимита и «Мои эссе» (X8–X10). Без проверенных форм пробника — строка о том, что они
// здесь будут (решение Даши 07.12.2026), а карточка эссе есть всегда: эссе от пробника не зависит. У TOEFL — прежняя
// строка: эссе Issue — задание GRE.
import { listMocks, type EssayQuota, type EssaySummary, type MockForm } from '@greprep/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { ConfirmSheet } from '../../components/ConfirmSheet';
import { AlertIcon, ChevronRightIcon, EssayIcon, OfflineIcon, ResumeIcon } from '../../components/icons';
import { day, useEssays } from '../../essay/hooks';
import { bandText } from '../../essay/rules';
import { ESSAY_TASK } from '../../i18n/essay';
import { useI18n } from '../../i18n/i18n';
import { POWERPREP_URL } from '../../i18n/mock';
import { MOCKS_KEY, useActiveMock } from '../../mock/hooks';
import { PART_NAMES, PART_SECONDS, partClosed, SCOPE_PARTS } from '../../mock/rules';
import { useAccount } from '../../session/session';
import { useActiveExam } from '../../training/exam';
import { useOnline } from '../../useOnline';
import home from '../home/Home.module.css';
import styles from '../screens.module.css';
import { isOffline } from '../../offline';
import { isRetrying, useHeldError } from '../../heldError';
import { RetryButton } from '../../components/RetryButton';
import { rememberedForms, rememberForms } from './formCount';
import { finishedAttempts, mockFormTitle, PastAttempt } from './PastAttempt';

type Scope = 'full' | 'one';

export function ExamScreen() {
  const { t } = useI18n();
  const owner = useAccount().id;
  const exam = useActiveExam();
  const online = useOnline();
  const navigate = useNavigate();
  // Отказ держится до ответа перезапроса (#110).
  const catalog = useHeldError(useQuery({ queryKey: [MOCKS_KEY, owner, exam],
    queryFn: ({ signal }) => listMocks({ exam }, { signal }) }));
  const gre = exam !== 'toefl';
  const essays = useEssays(gre);
  const local = useActiveMock();
  const [replacing, setReplacing] = useState<{ formId: string; scope: Scope }>();
  const data = catalog.data;
  const offline = isOffline(online, catalog);
  // Сколько форм пришло — на устройство: в следующий раз заготовка займёт столько же места (#77).
  const forms = data?.forms.length;
  useEffect(() => { if (forms !== undefined) rememberForms(owner, exam, forms); }, [forms, owner, exam]);
  // Незаконченная попытка — с сервера; без сети — с устройства, чтобы продолжить секцию и без него.
  const next = local?.attempt.parts.find((part) => !partClosed(local, part));
  const open = data ? data.openAttempt : local && next && { id: local.attempt.id, formId: local.attempt.formId, title: local.attempt.title, nextPart: next.part };
  const formTitle = (formId: string, title: string) => mockFormTitle(data, formId, title, t);
  const start = (formId: string, scope: Scope) => {
    if (open) setReplacing({ formId, scope });
    else void navigate({ to: '/exam/start/$formId', params: { formId }, search: { scope } });
  };
  const primary = open ? -1 : Math.max(0, data?.forms.findIndex((form) => !data.attempts.some((a) => a.formId === form.id)) ?? 0);
  const past = finishedAttempts(data);
  const placeholder = t.placeholder[exam === 'toefl' ? 'toefl' : 'exam'];
  const mocks = data ? data.forms.length === 0 ? <p className={styles.lead}>{placeholder}</p>
    : data.forms.map((form, index) => <FormCard key={form.id} form={form} title={formTitle(form.id, form.title)} primary={index === primary} onStart={(scope) => start(form.id, scope)} />)
    : offline || catalog.isError ? <div className={home.state} role="status">
      <span className={home.stateIcon}>{offline ? <OfflineIcon /> : <AlertIcon />}</span>
      <h2>{offline ? t.home.offlineTitle : t.mock.failedTitle}</h2>
      <p>{offline ? t.mock.offlineText : t.home.failedText}</p>
      <RetryButton className={home.retry} retrying={isRetrying(catalog)} onRetry={() => void catalog.refetch()} />
    </div> : <FormSkeleton forms={rememberedForms(owner, exam)} placeholder={placeholder} />;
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
    {/* Окно закрывает само «Начать заново», а не уход с экрана: пока грузится экран старта, оно не висит с «Отменой»,
        которая уже ничего не отменяет, и не встречает вернувшегося на вкладку (#108). */}
    {replacing && <ReplaceSheet onClose={() => setReplacing(undefined)} onConfirm={() => { setReplacing(undefined); void navigate({ to: '/exam/start/$formId', params: { formId: replacing.formId }, search: { scope: replacing.scope } }); }} />}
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

/** Подпись любой формы — полный GRE, его время задаёт ETS: заготовка пишет её же, невидимой (FormSkeleton). */
const FULL_SECONDS = SCOPE_PARTS.full.reduce((sum, part) => sum + PART_SECONDS[part], 0);

/**
 * Каталог пробников ещё грузится: столько карточек-заготовок, сколько форм было в прошлый раз (formCount.ts), или
 * строка-заготовка, если их не было, — иначе карточка эссе под ними прыгала бы, когда приходят формы (#77). Подпись формы
 * и строка «Здесь будут…» — их настоящим текстом с прозрачными буквами на полосе заготовки: на узком экране подпись
 * переносится на вторую строку, как у формы, и заготовка ровно той же высоты. Текст «Загружаем» — для диктора.
 */
function FormSkeleton({ forms, placeholder }: { forms: number; placeholder: string }) {
  const { t } = useI18n();
  return <>
    <p role="status" className="visually-hidden">{t.mock.loading}</p>
    {forms === 0 ? <p className={styles.lead} aria-hidden="true"><span className={`${home.sk} ${styles.skText}`}>{placeholder}</span></p>
      : Array.from({ length: forms }, (_, index) => <article key={index} className={`${home.startCard} ${home.skeletonCard} ${styles.mockCard}`} aria-hidden="true">
        <span className={`${home.sk} ${home.skTitle}`} />
        <p className={home.meta}><span className={`${home.sk} ${styles.skText}`}>{t.mock.formMeta(t.mock.duration(FULL_SECONDS))}</span></p>
        <span className={`${home.sk} ${styles.mockStripSkeleton}`} />
        <div className={`${home.actions} ${styles.mockActions}`}><span className={`${home.sk} ${home.skButton}`} /><span className={`${home.sk} ${home.skButton}`} /></div>
      </article>)}
  </>;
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

/** Новая попытка при незаконченной: у человека одна незаконченная попытка, сервер закончит прежнюю. */
function ReplaceSheet({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  const { t } = useI18n();
  return <ConfirmSheet title={t.mock.replaceTitle} text={t.mock.replaceText} onCancel={onClose}
    actions={[{ text: t.mock.replaceCancel, tone: 'secondary', onClick: onClose }, { text: t.mock.replaceConfirm, tone: 'primary', onClick: onConfirm }]} />;
}
