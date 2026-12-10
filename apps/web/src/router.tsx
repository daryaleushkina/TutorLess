// Маршруты. Одно дерево на обе оболочки: мини-апп живёт под /tg (basepath), сайт — в корне.
// Главная — /training: корень / сайта отдаёт лендинг и вошедшим (решение Даши 09.12.2026), а у кабинета нет общего
// префикса. / внутри приложения и /tg/, который открывает бот, переадресуют на главную.
//   /                 переадресация на /training (мини-апп и переходы внутри приложения; полную загрузку / на сайте
//                     сервер отдаёт лендингу)
//   /training         «Тренировка»          (вкладка, главная)
//   /words /exam /progress               (вкладки)
//   /progress/history[/$trainingId]       вся история G7 и тренировка из истории G8 (внутри вкладки «Прогресс»)
//   /settings         настройки          (на компьютере — пункт панели, на телефоне — аватар в шапке)
//   /training/new     конструктор        (ленивый маршрут)
//   /training/$trainingId локальная сессия и итог
//   /exam/start/$formId              старт пробника X2 (ленивый маршрут, вне вкладок, как тренировка)
//   /exam/mock/$attemptId            попытка: эссе, вопрос, Review и пауза между частями (X3–X6)
//   /exam/mock/$attemptId/result     итог пробника X7
//   /exam/mock/$attemptId/review/$part/$position разбор ошибки пробника
//   /exam/essay       выбор темы эссе X8 (шаг внутри вкладки «Экзамен»; ленивый кусок эссе)
//   /exam/essay/$essayId эссе: письмо X9, ожидание оценки и оценка X10 с правкой абзаца (вне вкладок, как тренировка)
//   /learn            «Учить слова»: старт W9 (ленивый маршрут, вне вкладок, как тренировка)
//   /learn/how        карта занятия W21
//   /learn/session/$sessionId занятие словами и итог W17
//   /theory/$topicId  теория темы R18 (из разбора и «Что повторить»; ленивый кусок тренировок)
//   /signin           вход               (только сайт)
//   /auth/callback    возврат от провайдера входа (только сайт)
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, createLazyRoute, lazyRouteComponent, Outlet, redirect, type RouterHistory } from '@tanstack/react-router';
import { schemas } from '@greprep/api-client';
import { z } from 'zod';
import { safeReturnTo } from './auth/returnTo';
import { HOME_PATH } from './homePath';
import { SectionUnavailable } from './errors/SectionUnavailable';
import { loadSections, screenChunk, SectionLoadError } from './sections';
import { Crashed, reportRouteError } from './errors/ErrorBoundary';
import { AppGate, TabsLayout } from './layout/AppLayout';
import { SignInScreen } from './screens/signin/SignInScreen';
import { HomeScreen } from './screens/home/HomeScreen';
import { wordSearch } from './words/search';
import { TELEGRAM_BASE, type Shell } from './shell';

export interface RouterContext {
  queryClient: QueryClient;
  shell: Shell;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({ component: Outlet });

/** Почему человек на экране входа: адрес — внешний ввод, поэтому разбор по схеме, неизвестное — пропускаем. */
const signInSearch = z.object({
  reason: z.enum(['expired', 'cancelled', 'failed', 'offline', 'tooMany']).optional().catch(undefined),
  returnTo: z.unknown().transform(safeReturnTo).optional(),
});
export type SignInReason = NonNullable<z.infer<typeof signInSearch>['reason']>;

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'signin',
  validateSearch: signInSearch,
  component: SignInScreen,
});

const callbackRoute = createRoute({ getParentRoute: () => rootRoute, path: 'auth/callback', component: lazyRouteComponent(() => import('./screens/signin/AuthCallback'), 'AuthCallback') });

const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app', component: AppGate });
const tabsRoute = createRoute({ getParentRoute: () => appRoute, id: 'tabs', component: TabsLayout });

// Старый адрес главной: параметры и якорь переезжают вместе с ним (метка ?exam= и адреса возврата старых ссылок).
// Работает внутри приложения и в мини-аппе (/tg/); полную загрузку / сайта сервер отдаёт лендингу, а метку оттуда
// переносят «Войти» и «Начать» (landing/prefs.ts, appEntryHref).
const rootIndexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/',
  beforeLoad: ({ location }) => { throw redirect({ to: HOME_PATH, search: location.search, hash: location.hash, replace: true }); } });
const homeRoute = createRoute({ getParentRoute: () => tabsRoute, path: 'training', component: HomeScreen });
// Фабрика маршрутов загружается с первым экраном. Иначе WebKit может закэшировать отказ её
// общего чанка в офлайне; новый URL пакета разделов не сбрасывает отказ статической зависимости.
const wordsRoute = createRoute({ getParentRoute: () => tabsRoute, path: 'words', validateSearch: wordSearch, errorComponent: SectionUnavailable })
  .lazy(() => loadSections().then((m) => createLazyRoute('/app/tabs/words')({ component: m.WordsScreen })));
const wordRoute = createRoute({ getParentRoute: () => tabsRoute, path: 'words/$wordId', validateSearch: wordSearch, errorComponent: SectionUnavailable })
  .lazy(() => loadSections().then((m) => createLazyRoute('/app/tabs/words/$wordId')({ component: m.WordScreen })));
const examRoute = createRoute({ getParentRoute: () => tabsRoute, path: 'exam', errorComponent: SectionUnavailable })
  .lazy(() => loadSections().then((m) => createLazyRoute('/app/tabs/exam')({ component: m.ExamScreen })));
const progressRoute = createRoute({ getParentRoute: () => tabsRoute, path: 'progress', errorComponent: SectionUnavailable })
  .lazy(() => loadSections().then((m) => createLazyRoute('/app/tabs/progress')({ component: m.ProgressScreen })));
// section — фильтр «Всей истории»; тренировка из истории (G8) помнит его, чтобы «Назад» вернул тот же список.
const historySearch = z.object({ section: schemas.Section.optional().catch(undefined) });
const historyRoute = createRoute({ getParentRoute: () => tabsRoute, path: 'progress/history', validateSearch: historySearch, errorComponent: SectionUnavailable })
  .lazy(() => loadSections().then((m) => createLazyRoute('/app/tabs/progress/history')({ component: m.HistoryScreen })));
// from=progress — тренировку открыли с «Прогресса» (G1): «Назад» возвращает туда, а не во всю историю.
const historyItemSearch = historySearch.extend({ from: z.literal('progress').optional().catch(undefined) });
const historyItemRoute = createRoute({ getParentRoute: () => tabsRoute, path: 'progress/history/$trainingId', validateSearch: historyItemSearch, errorComponent: SectionUnavailable })
  .lazy(() => loadSections().then((m) => createLazyRoute('/app/tabs/progress/history/$trainingId')({ component: m.HistoryTrainingScreen })));
const settingsRoute = createRoute({ getParentRoute: () => tabsRoute, path: 'settings', errorComponent: SectionUnavailable })
  .lazy(() => loadSections().then((m) => createLazyRoute('/app/tabs/settings')({ component: m.SettingsScreen })));

const builderRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'training/new',
  // topic — тема из «Слабее всего» в «Прогрессе»; та, которой нет у выбранного типа, отбрасывается в конструкторе.
  validateSearch: z.object({ section: schemas.Section.optional().catch(undefined), type: schemas.QuestionType.optional().catch(undefined),
    topic: z.string().min(1).max(64).optional().catch(undefined) }),
}).lazy(() => screenChunk(() => import('./training/routes.lazy')).then((m) => m.builderRoute));
const trainingRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'training/$trainingId', validateSearch: z.object({ language: z.enum(['ru', 'en']).optional().catch(undefined) }) })
  .lazy(() => screenChunk(() => import('./training/routes.lazy')).then((m) => m.sessionRoute));
const learnStartRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'learn' })
  .lazy(() => screenChunk(() => import('./learn/routes.lazy')).then((m) => m.startRoute));
const learnHowRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'learn/how' })
  .lazy(() => screenChunk(() => import('./learn/routes.lazy')).then((m) => m.howRoute));
const learnSessionRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'learn/session/$sessionId' })
  .lazy(() => screenChunk(() => import('./learn/routes.lazy')).then((m) => m.sessionRoute));

// history — разбор открыт из тренировки истории (G8): «Назад» и «К итогу» ведут туда. Значение — откуда открыли G8:
// фильтр «Всей истории» (all — без фильтра) или progress — с «Прогресса».
const historyOrigin = z.union([z.literal('all'), z.literal('progress'), schemas.Section]).optional().catch(undefined);
const reviewSearch = z.object({ filter: z.enum(['all', 'mistakes', 'flagged']).optional().catch(undefined), language: z.enum(['ru', 'en']).optional().catch(undefined), history: historyOrigin });
const reviewRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'training/$trainingId/review', validateSearch: reviewSearch })
  .lazy(() => screenChunk(() => import('./training/routes.lazy')).then((m) => m.reviewRoute));
const trainingPosition = z.object({ trainingId: z.string(), position: z.string().regex(/^(0|[1-9]\d*)$/)
  .transform(Number).refine(Number.isSafeInteger).nullable().catch(null) });
const positionParams = { parse: (params: Record<string, string>) => trainingPosition.parse(params), stringify: (params: z.infer<typeof trainingPosition>) => ({ ...params, position: String(params.position) }) };
const reviewItemRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'training/$trainingId/review/$position', params: positionParams, validateSearch: reviewSearch })
  .lazy(() => screenChunk(() => import('./training/routes.lazy')).then((m) => m.reviewItemRoute));
const reportRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'training/$trainingId/report/$position', params: positionParams,
  validateSearch: z.object({ returnTo: z.enum(['session', 'review']).catch('session').default('session'), language: z.enum(['ru', 'en']).optional().catch(undefined), filter: z.enum(['all', 'mistakes', 'flagged']).optional().catch(undefined), history: historyOrigin }),
}).lazy(() => screenChunk(() => import('./training/routes.lazy')).then((m) => m.reportRoute));

// Теория темы (R18). Откуда открыли — тренировка, а из разбора ещё позиция, фильтр и история: «Назад» ведёт туда.
// language — язык статьи; при возврате он же становится языком разбора, как у жалобы.
const theoryRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'theory/$topicId',
  validateSearch: z.object({ language: z.enum(['ru', 'en']).optional().catch(undefined), training: z.string().min(1).max(64).optional().catch(undefined),
    position: z.number().int().nonnegative().optional().catch(undefined), filter: z.enum(['all', 'mistakes', 'flagged']).optional().catch(undefined), history: historyOrigin }),
}).lazy(() => screenChunk(() => import('./training/routes.lazy')).then((m) => m.theoryRoute));
// Пробник: X2–X7 и разбор — один ленивый кусок (mock/routes.lazy.tsx), вкладка «Экзамен» (X1) — в пакете разделов.
// one — «Одна секция» без выбранной меры: X2 спросит, какую.
const mockStartRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'exam/start/$formId',
  validateSearch: z.object({ scope: z.enum(['full', 'one', 'essay', 'verbal', 'quant']).catch('full').default('full') }),
}).lazy(() => screenChunk(() => import('./mock/routes.lazy')).then((m) => m.startRoute));
const mockAttemptRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'exam/mock/$attemptId' })
  .lazy(() => screenChunk(() => import('./mock/routes.lazy')).then((m) => m.attemptRoute));
const mockResultRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'exam/mock/$attemptId/result' })
  .lazy(() => screenChunk(() => import('./mock/routes.lazy')).then((m) => m.resultRoute));
const mockQuestion = z.object({ attemptId: z.string(), part: schemas.MockPartName.nullable().catch(null), position: z.string().regex(/^(0|[1-9]\d?)$/).transform(Number).nullable().catch(null) });
const mockReviewRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'exam/mock/$attemptId/review/$part/$position',
  params: { parse: (params: Record<string, string>) => mockQuestion.parse(params), stringify: (params: z.infer<typeof mockQuestion>) => ({ ...params, part: String(params.part), position: String(params.position) }) },
  validateSearch: z.object({ language: z.enum(['ru', 'en']).optional().catch(undefined) }),
}).lazy(() => screenChunk(() => import('./mock/routes.lazy')).then((m) => m.reviewRoute));

// Эссе с оценкой (X8–X10) — свой ленивый кусок (essay/routes.lazy.tsx). X8 — внутри вкладки, письмо и оценка — вне её.
const essayTopicsRoute = createRoute({ getParentRoute: () => tabsRoute, errorComponent: SectionUnavailable, path: 'exam/essay' })
  .lazy(() => screenChunk(() => import('./essay/routes.lazy')).then((m) => m.topicsRoute));
const essayRoute = createRoute({ getParentRoute: () => appRoute, errorComponent: SectionUnavailable, path: 'exam/essay/$essayId' })
  .lazy(() => screenChunk(() => import('./essay/routes.lazy')).then((m) => m.essayRoute));

const routeTree = rootRoute.addChildren([
  rootIndexRoute,
  signInRoute,
  callbackRoute,
  appRoute.addChildren([tabsRoute.addChildren([homeRoute, wordsRoute, wordRoute, examRoute, essayTopicsRoute, progressRoute, historyRoute, historyItemRoute, settingsRoute]), builderRoute, trainingRoute, reviewRoute, reviewItemRoute, reportRoute,
    mockStartRoute, mockAttemptRoute, mockResultRoute, mockReviewRoute, essayRoute,
    learnStartRoute, learnHowRoute, learnSessionRoute, theoryRoute]),
]);

/** history — для тестов (память вместо адресной строки); в приложении — адресная строка браузера. */
export function makeRouter(context: RouterContext, history?: RouterHistory) {
  return createRouter({
    routeTree,
    context,
    ...(history && { history }),
    basepath: context.shell === 'telegram' ? TELEGRAM_BASE : '/',
    defaultPreload: 'intent',
    // У маршрутизатора свой перехват ошибок экранов — без этих двух ErrorBoundary снаружи их бы не увидел:
    // человек получил бы английскую заглушку, а отчёт не ушёл бы.
    defaultErrorComponent: Crashed,
    defaultOnCatch: (error, info) => {
      // Отсутствие сети — ожидаемый отказ загрузки, падение самого экрана по-прежнему уходит в отчёт.
      if (!(error instanceof SectionLoadError)) reportRouteError(error, info);
    },
    scrollRestoration: true,
    // Вкладки делят один контейнер прокрутки: новая вкладка — сверху, а не с прокруткой прошлой.
    scrollToTopSelectors: ['#main'],
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
