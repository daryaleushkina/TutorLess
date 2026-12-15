// Каждый экран мини-аппа: вёрстка (ничего не наезжает на капсулу, не шире экрана, последнее видно, листается) и
// эталонный снимок. Новый экран или состояние — новая строка здесь (AGENTS.md, «Тесты»).
import { checkScreen, checkScreenAccessible, expect, expectAccessible, miniAppUrl, navLink, signInitData, test } from '../fixtures';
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

test('«Тренировка»', async ({ miniApp: page }) => {
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible();
  await checkScreenAccessible(page, 'home');
});

test('пустые вкладки и настройки', async ({ miniApp: page }) => {
  // Без проверенных форм вкладка «Экзамен» — прежняя строка о том, что здесь будет; у стенда форма есть.
  await page.route('**/api/mocks?**', (route) => route.fulfill({ json: { forms: [], attempts: [] } }));
  await navLink(page, 'Экзамен').click();
  await expect(page.getByText('Здесь будут пробные экзамены GRE.')).toBeVisible();
  await checkScreen(page, 'exam');
  await navLink(page, 'Прогресс').click();
  await expect(page.getByText('После первой тренировки здесь появятся точность по\u00a0разделам, слабые темы и\u00a0календарь занятий.')).toBeVisible();
  await checkScreenAccessible(page, 'progress');
  await page.getByRole('link', { name: 'Профиль', exact: true }).click();
  await expect(page.getByText('Версия e2e')).toBeVisible();
  await checkScreen(page, 'settings');
  await page.getByRole('button', { name: 'Крупнее', exact: true }).click();
  await checkScreen(page, 'profile-large');
  await page.getByRole('button', { name: 'Обычный', exact: true }).click();
  await page.locator('#tg-mock-back').click();

});

test('раздел не догрузился — «Нет сети» с повтором и доступными вкладками', async ({ page, watch, tgUser, tgTheme, tgPlatform, tgInsets, me }) => {
  watch(page);
  await me.api('PUT', '/me/exam', { exam: 'gre' });
  await page.route(/\/sections\.lazy-[^/]+\.js(?:\?.*)?$/, (route) => route.abort('internetdisconnected'));
  await page.goto(miniAppUrl(tgUser, { tgTheme, tgPlatform, tgInsets }));
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible();
  await navLink(page, 'Прогресс').click();
  await expect(page.getByRole('heading', { name: 'Нет сети', exact: true })).toBeVisible();
  await checkScreen(page, 'section-offline');
});

test('загрузка — скелет T5', async ({ page, watch, tgUser, tgTheme, tgPlatform, tgInsets, me }) => {
  watch(page);
  await me.api('PUT', '/me/exam', { exam: 'gre' });
  // Запрос вариантов держим, пока снимаем скелет; потом отпускаем — дальше обычный экран.
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/trainings/options?**', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(miniAppUrl(tgUser, { tgTheme, tgPlatform, tgInsets }));
  await expect(page.getByRole('status').filter({ hasText: 'Загружаем тренировку' })).toBeAttached();
  await expect(page.getByRole('button', { name: 'Экзамен: GRE, сменить' })).toBeVisible();
  await checkScreen(page, 'home-loading');
  release();
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible();
});

test('не получилось загрузить тренировку — «Попробовать снова»', async ({ page, watch, tgUser, tgTheme, tgPlatform, tgInsets, me }) => {
  test.info().annotations.push({ type: 'expects-5xx', description: 'сервер «падает» нарочно' });
  watch(page);
  await me.api('PUT', '/me/exam', { exam: 'gre' });
  let fail = true;
  await page.route('**/api/trainings/options?**', (route) =>
    fail ? route.fulfill({ status: 500, json: { code: 'internal', message: 'e2e', requestId: 'e2e' } }) : route.continue(),
  );
  await page.goto(miniAppUrl(tgUser, { tgTheme, tgPlatform, tgInsets }));
  await expect(page.getByText('Не получилось загрузить тренировку')).toBeVisible();
  await checkScreen(page, 'home-failed');
  fail = false;
  await page.getByRole('button', { name: 'Попробовать снова' }).click();
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible();
});

test('Telegram сообщил высоту больше видимой — капсула вкладок всё равно на экране', async ({ page, watch, tgUser, tgTheme, tgPlatform, tgInsets, me }) => {
  watch(page);
  await me.api('PUT', '/me/exam', { exam: 'gre' });
  // Так бывает на iPhone (docs/HANDOFF.md, «Telegram»): stableHeight на 120 px больше видимой части.
  await page.goto(`${miniAppUrl(tgUser, { tgTheme, tgPlatform, tgInsets })}&tgViewportExtra=120`);
  await expect(page.getByText('После каждого ответа — разбор на вашем языке: почему верно и где ловушка в остальных вариантах.', { exact: true })).toBeVisible();
  // Тот же кадр, что обычная главная: лишняя высота от Telegram ничего на экране не меняет.
  await checkScreen(page, 'home');
});

test('вход не прошёл (initData подделана) — «Не получилось войти» во весь экран', async ({ page, watch, tgUser, tgTheme, tgPlatform, tgInsets, me }) => {
  watch(page);
  await me.api('PUT', '/me/exam', { exam: 'gre' });
  const forged = new URLSearchParams(signInitData(tgUser));
  forged.set('user', JSON.stringify({ ...tgUser, id: tgUser.id + 1 }));
  const url = new URL(miniAppUrl(tgUser, { tgTheme, tgPlatform, tgInsets }), 'https://x');
  url.searchParams.set('tgInitData', forged.toString());
  await page.goto(url.pathname + url.search);
  await expect(page.getByRole('heading', { name: 'Не получилось войти' })).toBeVisible();
  await checkScreen(page, 'signin-failed');
});

// Мини-апп свёрнут дольше срока: initData протухла, повтор с ней не поможет — только открыть мини-апп заново.
test('initData протухла — «Откройте мини-апп заново» и «Закрыть» во весь экран', async ({ page, watch, tgUser, tgTheme, tgPlatform, tgInsets, me }) => {
  watch(page);
  await me.api('PUT', '/me/exam', { exam: 'gre' });
  const url = new URL(miniAppUrl(tgUser, { tgTheme, tgPlatform, tgInsets }), 'https://x');
  url.searchParams.set('tgInitData', signInitData(tgUser, Math.floor(Date.now() / 1000) - 2 * 60 * 60)); // стенд: срок — час
  await page.goto(url.pathname + url.search);
  await expect(page.getByRole('heading', { name: 'Откройте мини-апп заново' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Закрыть' })).toBeVisible();
  await checkScreen(page, 'signin-expired');
});

test('конструктор и темы тренировки', async ({ miniApp: page }) => {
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
  await page.locator('#tg-mock-back').click();
  await expect(page.getByRole('link', { name: /Продолжить тренировку/ })).toBeVisible();
  await checkScreen(page, 'home-training');
});

test('вопросы, разбор, проверка со списком и итог', async ({ miniApp: page }) => { await stableTrainingScreens(page); });
test('все ответы, отдельный разбор и жалоба', async ({ miniApp: page }) => { await stableReviewScreens(page); });

test('T3, T3-busy, T7 и пустой TOEFL', async ({ miniApp }) => selectionScreens(miniApp, 'telegram'));
test('T1 и T2-offline на загруженных данных', async ({ miniApp }) => homeStatsScreens(miniApp));
test('T5-offline: загрузить нечего', async ({ miniApp }) => homeNoNetworkScreen(miniApp));

test('T2-offline: отказ старта внутри первой карточки', async ({ miniApp: page }) => { await homeFirstOfflineScreen(page); });

test('проверка: все ответы, отмеченные и разбор Quant по фильтру', async ({ miniApp: page }) => { await stableCheckReviewScreens(page); });

for (const [type] of NEW_TYPES) test(`B новые: экраны ${type}`, async ({ miniApp }) => { await newTypeScreens(miniApp, type); });
for (const type of WRONG_NEW_TYPES) test(`B новые: неверный ответ ${type}`, async ({ miniApp }) => { await newTypeWrongScreen(miniApp, type); });
test('B новые: единицы у числа и разбор без ключа', async ({ miniApp }) => { await numericUnitsAndMissingKey(miniApp); });
test('формулы Quant: величины, задание, варианты, разбор и ввод числа', async ({ miniApp }) => { await formulaScreens(miniApp); });

test('R13: калькулятор, ошибка и крупный текст', async ({ miniApp }) => calculatorScreens(miniApp));
test('словарь: список, пустой поиск и карточка', async ({ miniApp }) => wordsScreens(miniApp));

test('R12: bar, line, table и широкая таблица', async ({ miniApp }) => { await figureScreens(miniApp); });
test('R12: линии с близкими значениями — подписи не под чужими маркерами (#116)', async ({ miniApp }) => { await figureCloseLines(miniApp); });

test('«Прогресс» G1 с данными', async ({ miniApp: page, me }) => {
  await seedProgress(me);
  await openProgress(page);
  await checkScreen(page, 'progress-data', { mask: progressMasks(page) });
  await progressNumbers(page);
});

test('«Вся история» G7 и тренировка из истории G8', async ({ miniApp: page, me }) => {
  await seedProgress(me);
  await openProgress(page);
  await expectAccessible(page);
  await openHistory(page);
  await checkScreenAccessible(page, 'progress-history', { mask: historyMasks(page) });
  await openHistoryTraining(page);
  await checkScreenAccessible(page, 'progress-history-item', { mask: historyTrainingMasks(page) });
});

test('пробник X1–X7: вкладка, старт, эссе, пауза, вопрос, Review и итог', async ({ miniApp }) => { await mockScreens(miniApp); });
test('эссе X8–X10: «Мои эссе», темы, письмо, ожидание, оценка, правка и «было — стало»', async ({ miniApp, me }) => { await essayScreens(miniApp, me); });
test('учить слова: W1, старт, карта и шаги занятия', async ({ miniApp: page }) => {
  // Тринадцать снимков и тринадцать проверок axe подряд под нагрузкой всех проектов дольше обычной минуты теста.
  test.slow();
  await learnScreens(page, (name) => checkScreenAccessible(page, name));
});
test('учить слова: итог W17', async ({ miniApp: page }) => learnSummaryScreen(page, (name) => checkScreenAccessible(page, name)));
test('учить слова: звук и голос — знакомство со звуком, диктант, «сказать вслух»', async ({ miniApp: page }) => learnVoiceScreens(page, (name) => checkScreenAccessible(page, name)));

test('R18: теория — строка темы в разборе, статья с таблицей, схема и решённая проверка', async ({ miniApp: page }) => theoryScreens(page));
