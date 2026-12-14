import { type TheoryArticle } from '@greprep/api-client';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAccount } from '../session/session';
import { AlertIcon, BackIcon, OfflineIcon } from '../components/icons';
import { StatusScreen } from '../components/StatusScreen';
import { dictionaries } from '../i18n/dict';
import { useI18n } from '../i18n/i18n';
import type { Locale } from '../i18n/locale';
import { FocusLayout } from '../layout/AppLayout';
import { HOME_PATH } from '../homePath';
import { useShell } from '../shellContext';
import { useBackButton } from '../telegram/hooks';
import { TrainingActions } from '../training/Action';
import { TrainingHeading } from '../training/ReadTraining';
import { sectionLang } from '../training/sectionLang';
import { SessionFooter } from '../training/SessionFooter';
import { useOnline } from '../useOnline';
import { OpenDiagramContext, type DiagramView } from './diagramContext';
import { DiagramViewer } from './DiagramViewer';
import { forgetOtherTheory, theoryGone, useTheory } from './query';
import { useLeaveTheory } from './returnPoint';
import { TheoryBlockView } from './TheoryBlocks';
import type { TheoryOrigin } from './TheoryLink';
import styles from './Theory.module.css';
import training from '../training/Training.module.css';
import { isOffline } from '../offline';
import { useHeldError } from '../heldError';

type TheorySearch = Partial<TheoryOrigin> & { language?: Locale };

/**
 * Куда ведут «Назад» и кнопка Telegram: в разбор вопроса, в тренировку (сессия или итог) или, по прямой ссылке, на главную.
 * В тренировку — без сброса прокрутки маршрутизатором: экран сам вернёт её к строке темы (returnPoint.ts).
 */
export function theoryParent({ training, position, filter, history, language }: TheorySearch) {
  if (training === undefined) return { to: HOME_PATH } as const;
  if (position === undefined) return { to: '/training/$trainingId', params: { trainingId: training }, search: { language }, resetScroll: false } as const;
  return { to: '/training/$trainingId/review/$position', params: { trainingId: training, position }, search: { filter, language, history }, resetScroll: false } as const;
}

/**
 * Теория темы (R18): заголовок — тема, пометка раздела и время чтения, RU/EN, разделы статьи, внизу «Потренировать».
 * Вложенный экран: на сайте «Назад» сверху, в мини-аппе — кнопка Telegram. Без сети открывается статья из кэша
 * запросов (она же подгружена строкой темы в разборе); иначе — «Нет сети» с повтором.
 */
export function TheoryScreen() {
  const { topicId } = useParams({ from: '/app/theory/$topicId' });
  const search = useSearch({ from: '/app/theory/$topicId' });
  const { t, locale } = useI18n();
  const { shell } = useShell();
  const navigate = useNavigate();
  const parent = theoryParent(search);
  // Схема во весь экран: «Назад» Telegram закрывает сначала её (свой обработчик у окна), фокус — обратно на схему.
  const [viewer, setViewer] = useState<DiagramView>();
  const opener = useRef<HTMLElement>(null);
  const openDiagram = useCallback((view: DiagramView, from: HTMLElement) => { opener.current = from; setViewer(view); }, []);
  const closeDiagram = useCallback(() => setViewer(undefined), []);
  // Фокус — после того, как окно ушло: пока модальное окно открыто, статья под ним недоступна и фокус не примет.
  useEffect(() => { if (!viewer && opener.current) { opener.current.focus(); opener.current = null; } }, [viewer]);
  useBackButton(shell === 'telegram' && !viewer ? () => void navigate(parent) : null);
  useLeaveTheory();
  // Отказ без статьи держится до ответа перезапроса (#110).
  const query = useHeldError(useTheory(topicId));
  const online = useOnline();
  const owner = useAccount().id;
  const client = useQueryClient();
  const [openedAt] = useState(Date.now);
  const networkDown = isOffline(online, query);
  // Статья — ответ сервера этого открытия; из памяти — только без сети. Снятая (404) или закрытая (403) замещает статью
  // в кэше (theoryQuery) и уходит и с уже открытой страницы, а временный сбой показанную статью не убирает.
  const gone = theoryGone(query.data);
  const loaded = query.data && !('gone' in query.data) ? query.data : undefined;
  const article = query.dataUpdatedAt >= openedAt || networkDown ? loaded : undefined;
  const offline = !article && !gone && networkDown;
  useEffect(() => { if (gone === 'forbidden') forgetOtherTheory(client, owner, topicId); }, [gone, client, owner, topicId]);
  // Статья ушла (403, 404, сеть без копии) — окно схемы уходит с ней насовсем: иначе «Назад» Telegram остался бы
  // снятым, а схема открылась бы сама, когда статья вернётся.
  useEffect(() => { if (!article) setViewer(undefined); }, [article]);
  const language = search.language ?? locale;
  const setLanguage = (next: Locale) => void navigate({ to: '/theory/$topicId', params: { topicId }, search: { ...search, language: next }, replace: true });
  // Отказ статьи — и ошибка запроса, и 403, который лежит в кэше как ответ ({ gone: 'forbidden' }): на любом экране отказа
  // идущий запрос — это повтор, и «Загружаем…» держит кнопку, пока он не ответит (внешнее ревью, #110).
  const retry = { retrying: query.fetchStatus === 'fetching', onRetry: () => void query.refetch() };
  return <FocusLayout training session footer={article && <SessionFooter><TrainingActions primary={{ text: t.theory.practice, disabled: false,
    onClick: () => void navigate({ to: '/training/new', search: { section: article.section, topic: article.topicId } }) }} /></SessionFooter>}>
    <div className={styles.screen} data-shell={shell} data-section={article?.section}>
      {shell === 'site' && <Link {...parent} className={training.back}><BackIcon />{t.back}</Link>}
      {article ? <OpenDiagramContext value={openDiagram}><Article article={article} language={language} onLanguage={setLanguage} offline={networkDown} /></OpenDiagramContext>
        : offline ? <StatusScreen live icon={<OfflineIcon />} title={t.home.offlineTitle} text={t.theory.offlineText} retry={retry} />
          : gone === 'missing' ? <StatusScreen title={t.theory.missingTitle} text={t.theory.missingText} />
          : gone === 'forbidden' || query.isError ? <StatusScreen live icon={<AlertIcon />} title={t.theory.failedTitle} text={t.home.failedText} retry={retry} />
            : <p role="status" className={styles.loading}>{t.theory.loading}</p>}
      {article && viewer && <DiagramViewer view={viewer} onClose={closeDiagram} />}
    </div>
  </FocusLayout>;
}

/**
 * Статья. Без сети — тихая строка «Нет сети — это сохранённая копия» под заголовком (PRODUCT.md, как у Android): на
 * языке интерфейса, это состояние приложения, а не текст статьи; живая область объявляет и пропажу сети посреди чтения.
 */
function Article({ article, language, onLanguage, offline }: { article: TheoryArticle; language: Locale; onLanguage: (language: Locale) => void; offline: boolean }) {
  const { t, locale } = useI18n();
  const text = dictionaries[language].theory;
  const titleId = useId();
  return <article className={styles.article} lang={language} aria-labelledby={titleId}>
    <header className={styles.header}>
      <p className={styles.kicker}><i aria-hidden="true" /><span>{text.label} · <span lang={sectionLang(article.section)}>{dictionaries[language].sections[article.section]}</span> · {text.readingTime(article.minutes)}</span></p>
      <div className={styles.titleRow}>
        <div id={titleId} className={styles.titleText}><TrainingHeading className={styles.title}>{article.title[language]}</TrainingHeading></div>
        <div className={training.segments} role="group" aria-label={dictionaries[locale].theory.language} lang={locale}>{(['ru', 'en'] as const).map((lang) =>
          <button key={lang} type="button" lang={lang} aria-pressed={language === lang} onClick={() => onLanguage(lang)}>{lang.toUpperCase()}</button>)}</div>
      </div>
      <p role="status" lang={locale} className={offline ? training.offlineNotice : 'visually-hidden'}>{offline && <><OfflineIcon />{t.theory.offlineCopy}</>}</p>
    </header>
    {article.sections.map((section) => <TheorySection key={section.id} section={section} language={language} />)}
  </article>;
}

function TheorySection({ section, language }: { section: TheoryArticle['sections'][number]; language: Locale }) {
  const headingId = useId();
  return <section className={styles.section} aria-labelledby={headingId}>
    <h2 id={headingId}>{section.title[language]}</h2>
    {/* Мини-проверка — по id задания: перезапрос мог принести статью, где на этом месте другая проверка, и её ответ
        не должен достаться чужому заданию. */}
    {section.blocks.map((block, index) => <TheoryBlockView key={block.kind === 'check' && block.question ? block.question.id : index} block={block} language={language} />)}
  </section>;
}
