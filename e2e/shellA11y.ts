// Доступность (axe) состояний, которых нет на пути снимков, — один сценарий на обе оболочки: мини-апп и сайт гоняют
// одно и то же (miniapp/a11y.spec.ts, site/a11y.spec.ts), различается только фикстура страницы.
import type { Page } from '@playwright/test';
import { calculatorKeys, startCalculator } from './calculator';
import { expect, expectAccessible } from './fixtures';
import { geometryArticle } from './theory';
import { finishForReview, startSession } from './training';

/** R13: калькулятор, его ошибка и крупный текст. */
export async function calculatorAccessibility(page: Page) {
  await startCalculator(page);
  await expectAccessible(page);
  await calculatorKeys(page, ['1', '÷', '0', '=']);
  await expectAccessible(page);
  await page.evaluate(() => { document.documentElement.dataset.textSize = 'large'; });
  await expectAccessible(page);
}

/** Вопрос тренировки и её итог. */
export async function trainingAccessibility(page: Page) {
  const session = await startSession(page);
  await expectAccessible(page);
  for (let index = 0; index < session.items.length; index++) {
    await page.getByRole('button', { name: 'Не знаю', exact: true }).click();
    await page.getByRole('button', { name: index < session.items.length - 1 ? /^Дальше$/ : 'К итогу', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: '0 из 3 верно' })).toBeVisible();
  await expectAccessible(page);
}

/** Список ответов, разбор вопроса и жалоба. */
export async function reviewAccessibility(page: Page) {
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
}

/** R18: теория со схемой, таблицей и решёнными проверками. Сам путь статьи со схемой (geometryArticle) проверяется
 * только здесь: отдельный прогон в theory.spec повторял бы его. */
export async function theoryAccessibility(page: Page) {
  await geometryArticle(page);
  await expectAccessible(page);
  await page.goto((new URL(page.url()).pathname.startsWith('/tg/') ? '/tg' : '') + '/theory/contrast-signals');
  await expect(page.getByRole('table')).toBeVisible();
  await expectAccessible(page);
}
