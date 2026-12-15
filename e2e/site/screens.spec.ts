// Каждый экран сайта на ширине своего проекта: вёрстка и эталонный снимок (AGENTS.md, «Тесты»).
import { schemas } from '../../packages/api-client/src';
import { checkScreen, checkScreenAccessible, expect, expectAccessible, navLink, test } from '../fixtures';
import { historyMasks, historyTrainingMasks, openHistory, openHistoryTraining, openProgress, progressMasks, progressNumbers, seedProgress } from '../progress';
import { mockScreens } from '../mock';
import { essayScreens } from '../essay';
import { stableTrainingScreens, stableReviewScreens, stableCheckReviewScreens } from '../training';
import { homeNoNetworkScreen, homeStatsScreens, selectionScreens, homeFirstOfflineScreen } from '../shellScreens';
import { formulaScreens, NEW_TYPES, newTypeScreens, newTypeWrongScreen, numericUnitsAndMissingKey, WRONG_NEW_TYPES } from '../training-types';
import { wordsScreens } from '../words';
import { calculatorScreens } from '../calculator';
import { figureCloseLines, figureScreens } from '../figures';
import { learnScreens, learnSummaryScreen, learnVoiceScreens } from '../learn';
import { theoryScreens } from '../theory';

// Имя аккаунта стенда уникально для изоляции; на эталонах отображаем одно синтетическое имя.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    if (!response.ok()) { await route.fulfill({ response }); return; }
    const account = schemas.User.parse(await response.json());
    await route.fulfill({ response, json: { ...account, name: 'Тест', identities: [{ provider: 'apple', linkedAt: '2026-10-01T00:00:00Z' }] } });
  });
});

test('вход', async ({ page, watch }) => {
  watch(page);
  await page.goto('/signin');
  await expect(page.getByRole('button', { name: 'Вход с Apple' })).toBeVisible();
  // axe — до того, как форма входа подменой спрятана: на стенде она часть экрана.
  await expectAccessible(page);
  // Вход подменой — только на стенде; на снимке его нет, чтобы эталон был тем экраном, что видят люди.
  await page.locator('form').evaluate((form) => { form.style.display = 'none'; });
  await checkScreen(page, 'signin');
  await page.goto('/signin?reason=expired');
  await expect(page.getByRole('alert')).toBeVisible();
  await page.locator('form').evaluate((form) => { form.style.display = 'none'; });
  await checkScreen(page, 'signin-expired');
  await page.goto('/signin?reason=failed');
  await expect(page.getByRole('alert')).toHaveText('Не получилось войти. Попробуйте ещё раз.');
  await page.locator('form').evaluate((form) => { form.style.display = 'none'; });
  await checkScreen(page, 'signin-failed');
});

test('главная T2, пустые вкладки и настройки', async ({ site: page, me }) => {
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible();
  await checkScreenAccessible(page, 'home');
  // Без проверенных форм вкладка «Экзамен» — прежняя строка о том, что здесь будет; у стенда форма есть.
  await page.route('**/api/mocks?**', (route) => route.fulfill({ json: { forms: [], attempts: [] } }));
  await navLink(page, 'Экзамен').click();
  await expect(page.getByText('Здесь будут пробные экзамены GRE.')).toBeVisible();
  await checkScreen(page, 'exam');
  await navLink(page, 'Прогресс').click();
  await expect(page.getByText('После первой тренировки здесь появятся точность по\u00a0разделам, слабые темы и\u00a0календарь занятий.')).toBeVisible();
  await checkScreen(page, 'progress');
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Выйти', exact: true })).toBeVisible();
  await expect(page.getByText('Вход с Apple', { exact: true })).toBeVisible();
  if (page.viewportSize()!.width >= 900) await expect(page.getByRole('navigation', { name: 'Разделы' }).locator('[aria-current="page"]')).toHaveCount(1);
  await checkScreen(page, 'settings');
  await page.getByRole('button', { name: 'Крупнее', exact: true }).click();
  await checkScreen(page, 'profile-large');
  await page.getByRole('button', { name: 'Обычный', exact: true }).click();
  // «Выйти» с неотправленным (решение Даши 11.12.2026): «Выйти» сначала досылает черновик эссе (чтение эссе, затем
  // запись текста), и шторка — только когда он не дошёл. Связь до этого эссе обрывается: без обрыва стенд ответил бы
  // 404 (такого эссе нет), черновик стёрся бы как безнадёжный, и шторки бы не было.
  const draftBody = (url: URL) => url.pathname.startsWith('/api/essays/00000000-0000-4000-8000-0000000000e1');
  await page.route(draftBody, (route) => route.abort('internetdisconnected'));
  await page.evaluate((owner) => localStorage.setItem('greprep.essay-draft.00000000-0000-4000-8000-0000000000e1',
    JSON.stringify({ owner, body: 'Typed offline.', savedAt: '2026-12-11T09:00:00.000Z', sent: false })), me.user.id);
  await page.getByRole('button', { name: 'Выйти', exact: true }).click();
  await expect(page.getByRole('alertdialog', { name: 'Не всё отправлено' })).toBeVisible();
  await checkScreen(page, 'sign-out-unsent');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.unroute(draftBody);

});

test('конструктор и темы тренировки', async ({ site: page }) => {
  await page.getByRole('link', { name: 'Настроить тренировку' }).click();
  await expect(page.getByRole('button', { name: /^(Начать ·|Начинаем…)/ })).toBeEnabled();
  await checkScreen(page, 'training-b-builder');
  await page.getByRole('button', { name: /^Тип/ }).click();
  await checkScreen(page, 'training-b-types');
  await page.getByRole('radio', { name: 'Text Completion', exact: true }).click();
  await page.getByRole('button', { name: /Темы и сложность/ }).click();
  await expect(page.getByRole('heading', { name: 'Темы и сложность' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Готово · 3 темы из 3', exact: true })).toBeVisible();
  await checkScreen(page, 'training-b-topics');
  await page.getByRole('button', { name: /^Готово ·/ }).click();
  await page.getByRole('button', { name: /^(Начать ·|Начинаем…)/ }).click();
  await expect(page.getByRole('heading', { name: /Text Completion/ })).toBeVisible();
  await page.getByRole('button', { name: 'Закрыть тренировку' }).click();
  await expect(page.getByRole('link', { name: /Продолжить тренировку/ })).toBeVisible();
  await checkScreen(page, 'home-training');
});

test('вопросы, разбор, проверка со списком и итог', async ({ site: page }) => { await stableTrainingScreens(page); });
test('все ответы, отдельный разбор и жалоба', async ({ site: page }) => { await stableReviewScreens(page); });

test('главная T5 — загрузка', async ({ site: page }) => {
  const readyCard = await page.locator('article').boundingBox();
  const readySections = await page.getByRole('heading', { name: 'Разделы', exact: true }).boundingBox();
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/trainings/options?**', async (route) => { await held; await route.continue(); });
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Загружаем тренировку' })).toBeAttached();
  await checkScreen(page, 'home-loading');
  const loadingCard = await page.locator('article').boundingBox();
  const loadingSections = await page.getByRole('heading', { name: 'Разделы', exact: true }).boundingBox();
  expect(Math.abs(loadingCard!.height - readyCard!.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(loadingSections!.y - readySections!.y)).toBeLessThanOrEqual(1);
  release();
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible();
});

test('ошибка главной и повтор', async ({ site: page }) => {
  test.info().annotations.push({ type: 'expects-5xx', description: 'сервер падает нарочно' });
  let fail = true;
  await page.route('**/api/trainings/options?**', (route) => fail ? route.fulfill({ status: 500, json: { code: 'internal', message: 'e2e', requestId: 'e2e' } }) : route.continue());
  await page.reload();
  await expect(page.getByText('Не получилось загрузить тренировку')).toBeVisible();
  await checkScreen(page, 'home-failed');
  fail = false;
  await page.getByRole('button', { name: 'Попробовать снова' }).click();
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible();
});

test('T3, T3-busy, T7 и пустой TOEFL', async ({ site }) => selectionScreens(site, 'site'));
test('T1 и T2-offline на загруженных данных', async ({ site }) => homeStatsScreens(site));
test('T5-offline: загрузить нечего', async ({ site }) => homeNoNetworkScreen(site));

test('T2-offline: отказ старта внутри первой карточки', async ({ site: page }) => { await homeFirstOfflineScreen(page); });

test('проверка: все ответы, отмеченные и разбор Quant по фильтру', async ({ site: page }) => { await stableCheckReviewScreens(page); });

for (const [type] of NEW_TYPES) test(`B новые: экраны ${type}`, async ({ site }) => { await newTypeScreens(site, type); });
for (const type of WRONG_NEW_TYPES) test(`B новые: неверный ответ ${type}`, async ({ site }) => { await newTypeWrongScreen(site, type); });
test('B новые: единицы у числа и разбор без ключа', async ({ site }) => { await numericUnitsAndMissingKey(site); });
test('формулы Quant: величины, задание, варианты, разбор и ввод числа', async ({ site }) => { await formulaScreens(site); });

test('R13: калькулятор, ошибка и крупный текст', async ({ site }) => calculatorScreens(site));
test('словарь: список, пустой поиск и карточка', async ({ site }) => wordsScreens(site));

test('R12: bar, line, table и широкая таблица', async ({ site }) => { await figureScreens(site); });
test('R12: линии с близкими значениями — подписи не под чужими маркерами (#116)', async ({ site }) => { await figureCloseLines(site); });

test('«Прогресс» G1 с данными', async ({ site: page, me }) => {
  await seedProgress(me);
  await openProgress(page);
  await checkScreen(page, 'progress-data', { mask: progressMasks(page) });
  await progressNumbers(page);
});

test('«Вся история» G7 и тренировка из истории G8', async ({ site: page, me }) => {
  await seedProgress(me);
  await openProgress(page);
  await expectAccessible(page);
  await openHistory(page);
  await checkScreenAccessible(page, 'progress-history', { mask: historyMasks(page) });
  await openHistoryTraining(page);
  await checkScreenAccessible(page, 'progress-history-item', { mask: historyTrainingMasks(page) });
});

test('пробник X1–X7: вкладка, старт, эссе, пауза, вопрос, Review и итог', async ({ site }) => { await mockScreens(site); });
test('эссе X8–X10: «Мои эссе», темы, письмо, ожидание, оценка, правка и «было — стало»', async ({ site, me }) => { await essayScreens(site, me); });
test('учить слова: W1, старт, карта и шаги занятия', async ({ site: page }) => {
  // Тринадцать снимков и тринадцать проверок axe подряд под нагрузкой всех проектов дольше обычной минуты теста.
  test.slow();
  await learnScreens(page, (name) => checkScreenAccessible(page, name));
});
test('учить слова: итог W17', async ({ site: page }) => learnSummaryScreen(page, (name) => checkScreenAccessible(page, name)));
test('учить слова: звук и голос — знакомство со звуком, диктант, «сказать вслух»', async ({ site: page }) => learnVoiceScreens(page, (name) => checkScreenAccessible(page, name)));

test('R18: теория — строка темы в разборе, статья с таблицей, схема и решённая проверка', async ({ site: page }) => theoryScreens(page));
