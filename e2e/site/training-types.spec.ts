import { test } from '../fixtures';
import { LOOK, POINTER, SAFARI } from '../look';
import { NEW_TYPES, newTypesSession, numericInvalidPaste, readingScroll, flaggedHover, readingShortcuts, suspendedWriteExit, partialBatch } from '../training-types';
import { allTypesSession, seedFigureSession } from '../figures';

for (const type of NEW_TYPES) test(`B новые: сессия ${type[0]} ${type[1]}, перезагрузка и очередь без сети`, async ({ site }) => { await newTypesSession(site, type); });
test('B новые: плохой ввод из буфера остаётся черновиком', async ({ site }) => { await numericInvalidPaste(site); });
test('B новые: RC сохраняет прокрутку текста и открывает следующий вопрос', async ({ site }) => { await readingScroll(site); });
test('B новые: отметка проверки читается под указателем', { tag: POINTER }, async ({ site }) => { await flaggedHover(site); });

for (const type of NEW_TYPES) test(`B новые: проверка ${type[0]} ${type[1]}, очередь без сети`, async ({ site }) => { await newTypesSession(site, type, 'check'); });
test('B новые: пустые и частичные поля не попадают в пачку проверки', async ({ site }) => { await partialBatch(site); });
test('B новые: RC выбирает буквами на тексте и проверяет Enter после варианта', async ({ site }) => { await readingShortcuts(site); });
// Срок выхода при зависшей записи держит NewTypes.test.tsx в Chromium; здесь — один прогон зависшей IndexedDB в WebKit.
test('B новые: крестик выходит при зависшей записи', { tag: SAFARI }, async ({ site }) => { await suspendedWriteExit(site); });

for (const mode of ['practice', 'check'] as const) {
  test(`все типы GRE в одной сессии: ${mode}`, async ({ site }) => { await allTypesSession(site, mode); });
  test(`рисунок из сида: сервер, сессия, жалоба и разбор ${mode}`, { tag: LOOK }, async ({ site }) => { await seedFigureSession(site, mode); });
}
