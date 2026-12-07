import { createLazyRoute } from '@tanstack/react-router';
import { BuilderScreen } from './BuilderScreen';
import { SessionScreen } from './SessionScreen';
import { ReviewScreen, ReviewItemScreen } from './ReviewScreens';
import { ReportScreen } from './ReportScreen';
import { TheoryScreen } from '../theory/TheoryScreen';

export const builderRoute = createLazyRoute('/app/training/new')({ component: BuilderScreen });
export const sessionRoute = createLazyRoute('/app/training/$trainingId')({ component: SessionScreen });

export const reviewRoute = createLazyRoute('/app/training/$trainingId/review')({ component: ReviewScreen });
export const reviewItemRoute = createLazyRoute('/app/training/$trainingId/review/$position')({ component: ReviewItemScreen });
export const reportRoute = createLazyRoute('/app/training/$trainingId/report/$position')({ component: ReportScreen });
// Теория темы (R18) живёт в куске тренировок: мини-проверки рисуют те же компоненты задания и разбора, а открывают
// её из разбора и итога — кусок к этому времени уже загружен.
export const theoryRoute = createLazyRoute('/app/theory/$topicId')({ component: TheoryScreen });
