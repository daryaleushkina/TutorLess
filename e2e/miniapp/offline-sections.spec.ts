// Ленивые разделы сохраняют живой мини-апп при потере сети.
import { expect, miniAppUrl, navLink, test } from '../fixtures';

test('после первого экрана все вкладки открываются без сети и перезагрузки', async ({ miniApp: page, context }) => {
  // WebKit вносит шум в performance.timeOrigin; метка принадлежит самому документу и исчезнет при reload.
  const documentId = await page.evaluate(() => document.documentElement.dataset.testDocument = crypto.randomUUID());
  // Дожидаемся фоновой загрузки разделов, не открывая их: сеть пропадёт до первого перехода.
  await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource')
    .some((entry) => /(?:sections\.lazy|ProgressScreen)-.*\.js/.test(entry.name)))).toBe(true);
  await context.setOffline(true);
  for (const name of ['Слова', 'Экзамен', 'Прогресс', 'Тренировка']) {
    await navLink(page, name).click();
    await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.dataset.testDocument)).toBe(documentId);
  }
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
});

test('незагруженный раздел — «Нет сети»; повтор открывает его без перезагрузки', async ({ page, watch, tgUser, tgTheme, tgPlatform, tgInsets, me }) => {
  watch(page);
  await me.api('PUT', '/me/exam', { exam: 'gre' });
  let fail = true;
  // Имитация потери сети только для куска: запросы входа и первого плана проходят.
  await page.route(/\/(?:sections\.lazy|ProgressScreen)-[^/]+\.js(?:\?.*)?$/, (route) => fail ? route.abort('internetdisconnected') : route.continue());
  await page.goto(miniAppUrl(tgUser, { tgTheme, tgPlatform, tgInsets }));
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
  // WebKit вносит шум в performance.timeOrigin; метка принадлежит самому документу и исчезнет при reload.
  const documentId = await page.evaluate(() => document.documentElement.dataset.testDocument = crypto.randomUUID());
  await navLink(page, 'Прогресс').click();
  await expect(page.getByRole('heading', { name: 'Нет сети', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dataset.testDocument)).toBe(documentId);
  fail = false;
  await page.getByRole('button', { name: 'Попробовать снова', exact: true }).click();
  await expect(page.getByText('После первой тренировки здесь появятся точность по\u00a0разделам, слабые темы и\u00a0календарь занятий.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dataset.testDocument)).toBe(documentId);
});

// Обзор 10.12.2026: куски экранов тренировки, слов, пробника и эссе догружаются после первого экрана, как разделы, —
// «Продолжить» в метро без сети открывает экран, а не «Что-то пошло не так».
test('после первого экрана куски экранов загружены: конструктор открывается без сети', async ({ miniApp: page, context }) => {
  const documentId = await page.evaluate(() => document.documentElement.dataset.testDocument = crypto.randomUUID());
  await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource')
    .filter((entry) => /routes\.lazy-[^/]*\.js/.test(entry.name)).length)).toBeGreaterThanOrEqual(4);
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Настроить тренировку' }).click();
  // Экран открылся сам по себе; начать без сети он честно не даёт — задания скачиваются целиком.
  await expect(page.getByRole('heading', { level: 1, name: 'Новая тренировка', exact: true })).toBeVisible();
  await expect(page.getByText('Чтобы начать тренировку, нужна сеть: задания скачаются целиком, и дальше можно без неё.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dataset.testDocument)).toBe(documentId);
});

test('незагруженный кусок экрана — «Нет сети», а не падение; повтор без сети не выгружает приложение', async ({ page, context, watch, tgUser, tgTheme, tgPlatform, tgInsets, me }) => {
  watch(page);
  await me.api('PUT', '/me/exam', { exam: 'gre' });
  // Имитация потери сети только для кусков экранов: вход и первый экран проходят, фоновая догрузка — нет.
  await page.route(/\/routes\.lazy-[^/]+\.js(?:\?.*)?$/, (route) => route.abort('internetdisconnected'));
  await page.goto(miniAppUrl(tgUser, { tgTheme, tgPlatform, tgInsets }));
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.')).toBeVisible();
  const documentId = await page.evaluate(() => document.documentElement.dataset.testDocument = crypto.randomUUID());
  await page.getByRole('link', { name: 'Настроить тренировку' }).click();
  await expect(page.getByRole('heading', { name: 'Нет сети', exact: true })).toBeVisible();
  await expect(page.getByText('Что-то пошло не так')).toHaveCount(0);
  // Без сети повтор — только новая попытка: перезагрузка выгрузила бы мини-апп (при сети повтор перезагружает страницу).
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Попробовать снова', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Нет сети', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dataset.testDocument)).toBe(documentId);
});
