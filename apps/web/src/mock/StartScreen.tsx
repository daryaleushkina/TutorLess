// X2 — старт пробника: карта частей, весь пробник или одна мера целиком, правила. «Start» создаёт попытку и
// запускает таймер первой части — вся секция скачивается сразу, дальше она работает без сети.
import { isApiError, listMocks, type MockScope } from '@greprep/api-client';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useAccount } from '../session/session';
import { useShell } from '../shellContext';
import { useBackButton } from '../telegram/hooks';
import { useActiveExam } from '../training/exam';
import { I18nProvider } from '../i18n/i18n';
import { FocusLayout } from '../layout/AppLayout';
import { TrainingActions } from '../training/Action';
import { SessionFooter } from '../training/SessionFooter';
import { SessionIcon } from '../training/QuestionContent';
import { useOnline } from '../useOnline';
import { EXAM_TEXT } from './examText';
import { MOCKS_KEY, useMockStorage } from './hooks';
import { ExamHead, ExamState, PartMap } from './parts';
import { mockRepository } from './repository';
import { SCOPE_PARTS } from './rules';
import styles from './Mock.module.css';
import { useStillHere } from '../useStillHere';
import { isRetrying, useHeldError } from '../heldError';

type Measure = 'essay' | 'verbal' | 'quant';
const MEASURES: Measure[] = ['essay', 'verbal', 'quant'];

export function StartScreen() {
  const { formId } = useParams({ from: '/app/exam/start/$formId' });
  const { scope: initial } = useSearch({ from: '/app/exam/start/$formId' });
  const navigate = useNavigate();
  const stillHere = useStillHere();
  const { shell } = useShell();
  const owner = useAccount().id;
  const exam = useActiveExam();
  const online = useOnline();
  const storage = useMockStorage();
  const text = EXAM_TEXT;
  // Отказ без каталога держится до ответа перезапроса (#110).
  const catalog = useHeldError(useQuery({ queryKey: [MOCKS_KEY, owner, exam], queryFn: ({ signal }) => listMocks({ exam }, { signal }) }));
  const [length, setLength] = useState<'full' | 'one'>(initial === 'full' ? 'full' : 'one');
  const [measure, setMeasure] = useState<Measure | undefined>(initial === 'full' || initial === 'one' ? undefined : initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const starting = useRef(false);
  const close = () => void navigate({ to: '/exam' });
  useBackButton(shell === 'telegram' ? close : null);
  const form = catalog.data?.forms.find((candidate) => candidate.id === formId);
  const scope: MockScope | undefined = length === 'full' ? 'full' : measure;
  const parts = form?.parts.filter((part) => scope ? SCOPE_PARTS[scope].includes(part.part) : true) ?? [];
  const total = parts.reduce((sum, part) => sum + part.timeLimitSeconds, 0);
  const start = async () => {
    if (!scope || starting.current) return;
    starting.current = true; setBusy(true); setProblem(undefined);
    const here = stillHere();
    try {
      const attemptId = await mockRepository.start(formId, scope);
      if (here()) await navigate({ to: '/exam/mock/$attemptId', params: { attemptId }, replace: true });
    } catch (error) {
      setProblem(isApiError(error) && error.kind === 'network' ? text.startOffline : isApiError(error) && error.code === 'unsupported_training' ? text.unsupported
        : isApiError(error) && error.status === 404 ? text.missing : text.startFailed);
    }
    // Сброс — после catch, а не в finally: finally не умеет React Compiler (reactCompiler.test.ts); catch не бросает.
    starting.current = false; setBusy(false);
  };
  // Хранилище пробников недоступно — Start выключен, и причина названа (обзор 10.12.2026), а не молчаливая кнопка.
  const note = problem ?? (!online ? text.startOffline : storage === 'unavailable' ? text.storageText : undefined);
  // X2 — по-английски, как на экзамене.
  if (!form) return <I18nProvider locale="en"><FocusLayout training session><div className={styles.screen} lang="en">
    <ExamHead title={text.test} closeLabel={text.close} onClose={close} />
    <ExamState storage={storage} pending={catalog.isPending && online} offline={!catalog.data && (!online || isApiError(catalog.error) && catalog.error.kind === 'network')}
      failed={catalog.isError} retry={{ retrying: isRetrying(catalog), onRetry: () => void catalog.refetch() }} />
  </div></FocusLayout></I18nProvider>;
  return <I18nProvider locale="en"><FocusLayout training wide session footer={<SessionFooter><div lang="en" className={styles.en}>
    {note && <p role={problem ? 'alert' : 'status'} className={styles.error}>{note}</p>}
    <TrainingActions primary={{ text: busy ? text.starting : text.start, disabled: !scope || !online || storage !== 'ready', busy, onClick: () => void start() }} />
  </div></SessionFooter>}>
    <div className={styles.screen} lang="en">
      <ExamHead title={form.title} closeLabel={text.close} onClose={close} />
      <div className={styles.start}>
        <section className={styles.startMap}>
          <h1 className={styles.title}>{text.test}</h1>
          <p className={styles.total}><b>{text.total(total)}</b><span>{text.sections(parts.length)}</span></p>
          <PartMap parts={parts} state={() => 'todo'} />
        </section>
        <section className={styles.setup}>
          <div className={styles.segments} role="group" aria-label={text.testLength}>
            <button type="button" aria-pressed={length === 'full'} onClick={() => setLength('full')}>{text.fullTest}</button>
            <button type="button" aria-pressed={length === 'one'} onClick={() => setLength('one')}>{text.oneSection}</button>
          </div>
          {length === 'one' && <div className={styles.choices} role="radiogroup" aria-label={text.chooseSection}>{MEASURES.map((value) => {
            const own = form.parts.filter((part) => SCOPE_PARTS[value].includes(part.part));
            return <button key={value} type="button" role="radio" aria-checked={measure === value} className={styles.choice} onClick={() => setMeasure(value)}>
              <i aria-hidden="true" /><span><span>{text.measureNames[value]}</span><small>{text.measureDetails[value]} · {text.total(own.reduce((sum, part) => sum + part.timeLimitSeconds, 0))}</small></span>
            </button>;
          })}</div>}
          <ul className={styles.rules}>
            <li><SessionIcon><path d="M5 21V4h11l-2 4 2 4H5" /></SessionIcon><span>{text.ruleMark}</span></li>
            {(!scope || scope === 'full' || scope === 'quant') && <li><SessionIcon><rect x="5" y="3" width="14" height="18" rx="2.5" /><path d="M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01" /></SessionIcon><span>{text.ruleCalculator}</span></li>}
            <li><SessionIcon><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></SessionIcon><span>{text.ruleTimer} {text.ruleLeave}</span></li>
          </ul>
        </section>
      </div>
    </div>
  </FocusLayout></I18nProvider>;
}
