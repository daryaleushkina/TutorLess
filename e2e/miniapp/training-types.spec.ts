import { test } from '../fixtures';
import { LOOK } from '../look';
import { NEW_TYPES, newTypesSession, numericConformanceUi, numericInvalidPaste, readingScroll, explicitNumericExamples, flaggedHover, longOpenQuestion, suspendedWriteExit, partialBatch } from '../training-types';

for (const type of NEW_TYPES) test(`B новые: сессия ${type[0]} ${type[1]}, перезагрузка и очередь без сети`, async ({ miniApp }) => { await newTypesSession(miniApp, type); });
test('B новые: ввод по общим примерам правил', async ({ miniApp }) => { await numericConformanceUi(miniApp); });
test('B новые: плохой ввод из буфера остаётся черновиком', async ({ miniApp }) => { await numericInvalidPaste(miniApp); });
test('B новые: RC сохраняет прокрутку текста и открывает следующий вопрос', async ({ miniApp }) => { await readingScroll(miniApp); });
test('B новые: 22,5 = 22.50 и 9/15 = 3/5, черновик после перезагрузки', async ({ miniApp }) => { await explicitNumericExamples(miniApp); });
test('B новые: отметка проверки читается под указателем', async ({ miniApp }, info) => { if (!info.project.use.hasTouch) await flaggedHover(miniApp); });

for (const type of NEW_TYPES) test(`B новые: проверка ${type[0]} ${type[1]}, очередь без сети`, async ({ miniApp }) => { await newTypesSession(miniApp, type, 'check'); });
test('B новые: пустые и частичные поля не попадают в пачку проверки', async ({ miniApp }) => { await partialBatch(miniApp); });
test('B новые: проверка вопроса, открытого больше суток', async ({ miniApp }) => { await longOpenQuestion(miniApp); });
test('B новые: Telegram «Назад» выходит при зависшей записи', async ({ miniApp }) => { await suspendedWriteExit(miniApp, true); });

import { allTypesSession, seedFigureSession } from '../figures';
for (const mode of ['practice', 'check'] as const) {
  test(`все типы GRE в одной сессии: ${mode}`, async ({ miniApp }) => { await allTypesSession(miniApp, mode); });
  test(`рисунок из сида: сервер, сессия, жалоба и разбор ${mode}`, { tag: LOOK }, async ({ miniApp }) => { await seedFigureSession(miniApp, mode); });
}
