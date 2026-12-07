// Пробник GRE в мини-аппе через интерфейс на настоящем сервере (e2e/mock.ts).
import { test } from '../fixtures';
import { essayAutosave, offlineAnswer, quantWithRoute, resultWithoutScore, resumeAfterReload, timeRunsOut } from '../mock';

test('мера целиком: маршрут второй секции, итог с баллом и разбор ошибок', async ({ miniApp: page, me }) => { await quantWithRoute(page, me); });
test('эссе: автосохранение на сервер, перезагрузка, конец части', async ({ miniApp: page, me }) => { await essayAutosave(page, me); });
test('время вышло на вопросе — часть закрыта по таймеру', async ({ miniApp: page, me }) => { await timeRunsOut(page, me); });
test('одна секция меры и «End test» — итог без балла', async ({ miniApp: page }) => { await resultWithoutScore(page); });
test('после перезагрузки и выхода — тот же вопрос', async ({ miniApp: page, me }) => { await resumeAfterReload(page, me); });
test('без сети ответ ждёт на устройстве и уходит потом', async ({ miniApp: page, me }) => { await offlineAnswer(page, me); });
