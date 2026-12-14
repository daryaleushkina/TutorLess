// «Прогресс»: вся история (G7) и тренировка из истории (G8) через интерфейс, против настоящего сервера.
import { test } from '../fixtures';
import { historyFlow, historyPages, mockInProgress, seedProgress } from '../progress';

test('«Вся история» → тренировка → вопрос → разбор и обратно', async ({ miniApp: page, me }) => {
  await seedProgress(me);
  await historyFlow(page);
});

test('«Показать ещё» догружает старые тренировки по курсору сервера', async ({ miniApp: page, me }) => {
  await seedProgress(me);
  await historyPages(page);
});

test('пробник: карточка в «Прогрессе» и блок во «Всей истории» ведут к итогу', async ({ miniApp: page, me }) => { await mockInProgress(page, me); });
