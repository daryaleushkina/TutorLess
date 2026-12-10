// Доступность (axe, WCAG 2.2 AA): контраст на стекле, подписи кнопок и ссылок, роли, язык страницы — в состояниях,
// которых нет на пути снимков. Главная, пустой «Прогресс», словарь, «Прогресс» с данными и «Учить слова» проверяет
// axe в screens.spec (checkScreenAccessible), а не вторым прогоном того же пути здесь.
import { expect, expectAccessible, test } from '../fixtures';
import { startSession, finishForReview } from '../training';
import { startCalculator, calculatorKeys } from '../calculator';
import { mockAccessibility } from '../mock';
import { essayAccessibility } from '../essay';
import { geometryArticle } from '../theory';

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

test('пробник X1–X7 и разбор ошибок без нарушений', async ({ miniApp: page }) => {
  await mockAccessibility(page, async () => { await expectAccessible(page); });
});

test('эссе X8–X10: «Мои эссе», темы, письмо, оценка, правка и «было — стало» без нарушений', async ({ miniApp: page }) => {
  await essayAccessibility(page, async () => { await expectAccessible(page); });
});

// Сам путь статьи со схемой (geometryArticle) проверяется только здесь: отдельный прогон в theory.spec повторял бы его.
test('R18: теория со схемой, таблицей и решёнными проверками без нарушений', async ({ miniApp: page }) => {
  await geometryArticle(page);
  await expectAccessible(page);
  await page.goto((new URL(page.url()).pathname.startsWith('/tg/') ? '/tg' : '') + '/theory/contrast-signals');
  await expect(page.getByRole('table')).toBeVisible();
  await expectAccessible(page);
});
