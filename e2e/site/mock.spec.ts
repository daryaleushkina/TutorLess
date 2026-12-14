// Пробник GRE на сайте через интерфейс на настоящем сервере (e2e/mock.ts).
import { test } from '../fixtures';
import { essayAutosave, mockKeys, offlineAnswer, quantWithRoute, resultWithoutScore, resumeAfterReload, timeRunsOut } from '../mock';

test('мера целиком: маршрут второй секции, итог с баллом и разбор ошибок', async ({ site: page, me }) => { await quantWithRoute(page, me); });
test('эссе: автосохранение на сервер, перезагрузка, конец части', async ({ site: page, me }) => { await essayAutosave(page, me); });
test('время вышло на вопросе — часть закрыта по таймеру', async ({ site: page, me }) => { await timeRunsOut(page, me); });
test('одна секция меры и «End test» — итог без балла', async ({ site: page }) => { await resultWithoutScore(page); });
test('после перезагрузки и выхода — тот же вопрос', async ({ site: page, me }) => { await resumeAfterReload(page, me); });
test('без сети ответ ждёт на устройстве и уходит потом', async ({ site: page, me }) => { await offlineAnswer(page, me); });
test('клавиши, как в тренировке: буква выбирает, Enter и стрелки листают, в Review — нет', async ({ site: page, me }) => { await mockKeys(page, me); });
