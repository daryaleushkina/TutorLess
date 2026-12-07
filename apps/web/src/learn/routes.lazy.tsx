import { createLazyRoute } from '@tanstack/react-router';
import { LearnHowScreen, LearnStartScreen } from './StartScreens';
import { LearnSessionScreen } from './SessionScreen';

// «Учить слова» — свой ленивый кусок сборки, как тренировка: он не утяжеляет главную и вкладку «Слова».
export const startRoute = createLazyRoute('/app/learn')({ component: LearnStartScreen });
export const howRoute = createLazyRoute('/app/learn/how')({ component: LearnHowScreen });
export const sessionRoute = createLazyRoute('/app/learn/session/$sessionId')({ component: LearnSessionScreen });
