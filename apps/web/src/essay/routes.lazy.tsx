import { createLazyRoute } from '@tanstack/react-router';
import { EssayScreen } from './EssayScreen';
import { TopicsScreen } from './TopicsScreen';

export const topicsRoute = createLazyRoute('/app/tabs/exam/essay')({ component: TopicsScreen });
export const essayRoute = createLazyRoute('/app/exam/essay/$essayId')({ component: EssayScreen });
