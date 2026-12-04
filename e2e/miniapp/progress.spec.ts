// «Прогресс»: вся история (G7) и тренировка из истории (G8) через интерфейс, против настоящего сервера.
import { test } from '../fixtures';
import { historyFlow, historyPages, seedProgress } from '../progress';

test('«Вся история» → тренировка → вопрос → разбор и обратно', async ({ miniApp: page, me }) => {
  await seedProgress(me);
  await historyFlow(page);
});

test('«Показать ещё» догружает старые тренировки по курсору сервера', async ({ miniApp: page, me }) => {
  await seedProgress(me);
  await historyPages(page);
});
