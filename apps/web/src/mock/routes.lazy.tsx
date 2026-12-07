import { createLazyRoute } from '@tanstack/react-router';
import { AttemptScreen } from './AttemptScreen';
import { ResultScreen, ReviewScreen } from './ResultScreen';
import { StartScreen } from './StartScreen';

export const startRoute = createLazyRoute('/app/exam/start/$formId')({ component: StartScreen });
export const attemptRoute = createLazyRoute('/app/exam/mock/$attemptId')({ component: AttemptScreen });
export const resultRoute = createLazyRoute('/app/exam/mock/$attemptId/result')({ component: ResultScreen });
export const reviewRoute = createLazyRoute('/app/exam/mock/$attemptId/review/$part/$position')({ component: ReviewScreen });
