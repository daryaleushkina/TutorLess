import { test } from '../fixtures';
import { LOOK } from '../look';
import { NEW_TYPES, newTypesSession, numericInvalidPaste, readingScroll, suspendedWriteExit, partialBatch } from '../training-types';
import { allTypesSession, seedFigureSession } from '../figures';

for (const type of NEW_TYPES) test(`B новые: сессия ${type[0]} ${type[1]}, перезагрузка и очередь без сети`, async ({ miniApp }) => { await newTypesSession(miniApp, type); });
test('B новые: плохой ввод из буфера остаётся черновиком', async ({ miniApp }) => { await numericInvalidPaste(miniApp); });
test('B новые: RC сохраняет прокрутку текста и открывает следующий вопрос', async ({ miniApp }) => { await readingScroll(miniApp); });

for (const type of NEW_TYPES) test(`B новые: проверка ${type[0]} ${type[1]}, очередь без сети`, async ({ miniApp }) => { await newTypesSession(miniApp, type, 'check'); });
test('B новые: пустые и частичные поля не попадают в пачку проверки', async ({ miniApp }) => { await partialBatch(miniApp); });
test('B новые: Telegram «Назад» выходит при зависшей записи', async ({ miniApp }) => { await suspendedWriteExit(miniApp, true); });

for (const mode of ['practice', 'check'] as const) {
  test(`все типы GRE в одной сессии: ${mode}`, async ({ miniApp }) => { await allTypesSession(miniApp, mode); });
  test(`рисунок из сида: сервер, сессия, жалоба и разбор ${mode}`, { tag: LOOK }, async ({ miniApp }) => { await seedFigureSession(miniApp, mode); });
}
