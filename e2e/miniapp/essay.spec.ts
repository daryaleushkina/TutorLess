// Эссе с оценкой в мини-аппе через интерфейс на настоящем сервере стенда (e2e/essay.ts).
import { test } from '../fixtures';
import { essayDelete, essayFlow, essayTooShort, essayTwoDevices, mockEssayScore, ownTopic } from '../essay';

test('тема из списка: письмо с таймером, автосохранение, оценка, правка абзаца и «Мои эссе»', async ({ miniApp: page, me }) => { await essayFlow(page, me); });
test('меньше 50 слов — оценка не тратится', async ({ miniApp: page, me }) => { await essayTooShort(page, me); });
test('своя тема без таймера и ссылка на пул ETS', async ({ miniApp: page, me }) => { await ownTopic(page, me); });
test('эссе пробника: оценка с итога и советы только для чтения', async ({ miniApp: page }) => { await mockEssayScore(page); });
test('два устройства: плашка «изменено на другом устройстве» и выбор версии', async ({ miniApp: page, me }) => { await essayTwoDevices(page, me); });
test('удалить эссе: пустой черновик — сразу, оценённое — через окно; его нет нигде, оценка не вернулась', async ({ miniApp: page, me }) => { await essayDelete(page, me); });
