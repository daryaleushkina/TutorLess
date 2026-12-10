// Эссе с оценкой на сайте через интерфейс на настоящем сервере стенда (e2e/essay.ts).
import { test } from '../fixtures';
import { essayFlow, essayTooShort, essayTwoDevices, mockEssayScore, ownTopic } from '../essay';

test('тема из списка: письмо с таймером, автосохранение, оценка, правка абзаца и «Мои эссе»', async ({ site: page, me }) => { await essayFlow(page, me); });
test('меньше 50 слов — оценка не тратится', async ({ site: page, me }) => { await essayTooShort(page, me); });
test('своя тема без таймера и ссылка на пул ETS', async ({ site: page, me }) => { await ownTopic(page, me); });
test('эссе пробника: оценка с итога и советы только для чтения', async ({ site: page }) => { await mockEssayScore(page); });
test('два устройства: плашка «изменено на другом устройстве» и выбор версии', async ({ site: page, me }) => { await essayTwoDevices(page, me); });
