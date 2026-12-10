// Доступность (axe, WCAG 2.2 AA): контраст на стекле, подписи кнопок и ссылок, роли, язык страницы.
import { expect, expectAccessible, navLink, test } from '../fixtures';


test('«Тренировка» и настройки без нарушений', async ({ miniApp: page }) => {
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
  await expectAccessible(page);
  await navLink(page, 'Прогресс').click();
  await expect(page.getByText('После первой тренировки здесь появятся точность по\u00a0разделам, слабые темы и\u00a0календарь занятий.')).toBeVisible();
  await expectAccessible(page);
});

import { startSession } from '../training';
import { openHistory, openHistoryTraining, openProgress, seedProgress } from '../progress';
import { startCalculator, calculatorKeys } from '../calculator';
test('R13: калькулятор и ошибка без нарушений', async ({ miniApp }) => {
  await startCalculator(miniApp); await expectAccessible(miniApp);
  await calculatorKeys(miniApp, ['1', '÷', '0', '=']); await expectAccessible(miniApp);
  await miniApp.evaluate(() => { document.documentElement.dataset.textSize = 'large'; }); await expectAccessible(miniApp);
});
test('вопрос и итог тренировки без нарушений', async ({ miniApp: page }) => {
  const session = await startSession(page);
  await expectAccessible(page);
  for (let index = 0; index < session.items.length; index++) {
    await page.getByRole('button', { name: 'Не знаю', exact: true }).click();
    await page.getByRole('button', { name: index < session.items.length - 1 ? /^Дальше$/ : 'К итогу', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: '0 из 3 верно' })).toBeVisible();
  await expectAccessible(page);
});

import { finishForReview } from '../training';
test('список ответов, разбор и жалоба без нарушений', async ({ miniApp: page }) => {
  await finishForReview(page);
  await page.getByRole('link', { name: 'Все ответы и разборы' }).click();
  await expect(page.getByRole('heading', { name: 'Разбор проверки' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('link', { name: /Вопрос 1, неверно/ }).click();
  await page.getByRole('button', { name: /^Почему не/ }).click();
  await expectAccessible(page);
  await page.getByRole('link', { name: 'Сообщить об ошибке' }).click();
  await expect(page.getByRole('heading', { name: 'Сообщить об ошибке' })).toBeVisible();
  await expectAccessible(page);
});

import { navLink as wordsNav } from '../fixtures';
test('словарь и карточка без нарушений', async ({ miniApp: page }) => {
 await wordsNav(page, 'Слова').click();
 await expect(page.getByRole('link', { name: /^zorble\b/ })).toBeVisible();
 await expectAccessible(page);
 await page.getByRole('link', { name: /^zorble\b/ }).click();
 await expect(page.getByRole('heading', { name: /^zorble\b/ })).toBeVisible();
 await expectAccessible(page);
});

test('«Прогресс» с данными, вся история и тренировка из истории без нарушений', async ({ miniApp: page, me }) => {
  await seedProgress(me);
  await openProgress(page);
  await expectAccessible(page);
  await openHistory(page);
  await expectAccessible(page);
  await openHistoryTraining(page);
  await expectAccessible(page);
});

import { mockAccessibility } from '../mock';
test('пробник X1–X7 и разбор ошибок без нарушений', async ({ miniApp: page }) => {
  await mockAccessibility(page, async () => { await expectAccessible(page); });
});

import { essayAccessibility } from '../essay';
test('эссе X8–X10: «Мои эссе», темы, письмо, оценка, правка и «было — стало» без нарушений', async ({ miniApp: page }) => {
  await essayAccessibility(page, async () => { await expectAccessible(page); });
});
import { learnScreens, learnSummaryScreen, learnVoiceScreens } from '../learn';
test('учить слова: W1, старт, карта и шаги без нарушений', async ({ miniApp: page }) => {
  // Тринадцать проверок axe подряд под нагрузкой всех проектов дольше обычной минуты теста.
  test.slow();
  await learnScreens(page, async () => { await expectAccessible(page); });
});
test('учить слова: итог без нарушений', async ({ miniApp: page }) => learnSummaryScreen(page, async () => { await expectAccessible(page); }));
test('учить слова: звук и голос без нарушений', async ({ miniApp: page }) => learnVoiceScreens(page, async () => { await expectAccessible(page); }));

import { geometryArticle } from '../theory';
test('R18: теория со схемой, таблицей и решёнными проверками без нарушений', async ({ miniApp: page }) => {
  await geometryArticle(page);
  await expectAccessible(page);
  await page.goto((new URL(page.url()).pathname.startsWith('/tg/') ? '/tg' : '') + '/theory/contrast-signals');
  await expect(page.getByRole('table')).toBeVisible();
  await expectAccessible(page);
});
