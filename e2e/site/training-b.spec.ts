import { expect, test } from '../fixtures';
import { LOOK, SAFARI } from '../look';
import { checkStatesB, existingAnswersB, EXISTING_ANSWERS_B, quantBuilderB, invalidReviewBackB, exitCheckB, timeoutOverlayB, reportRetryB } from '../training-b';
import { calculatorFlow, calculatorKeyboard } from '../calculator';
test('B: конструктор Quant запрашивает секцию и обещает доступное число', async ({ site }) => { await quantBuilderB(site); });
test('B: неверная ссылка разбора сохраняет возврат к списку', { tag: LOOK }, async ({ site }) => { await invalidReviewBackB(site); });
for (const answer of EXISTING_ANSWERS_B) test(`B: полные ответы ${answer[0]} и всех пропусков`, async ({ site }) => { await existingAnswersB(site, answer); });
test('B: минута до конца, подтверждение с пропусками, таймаут и фильтр отмеченных', async ({ site }) => { await checkStatesB(site); });

test('B ревью: выход сохраняет ответы и время продолжает идти', async ({ site }) => { await exitCheckB(site); });
for (const overlay of ['overview', 'exit'] as const) test(`B ревью: таймаут со шторкой ${overlay}`, async ({ site }) => { await timeoutOverlayB(site, overlay); });

for (const mode of ['practice', 'check'] as const) test(`R13: калькулятор Quant, память и перенос (${mode})`, async ({ site }) => calculatorFlow(site, mode));
// Клавиатуру калькулятора держит Calculator.test.tsx в Chromium; здесь — один прогон настоящей клавиатуры в WebKit.
test('R13: клавиатура калькулятора изолирована от сессии', { tag: SAFARI }, async ({ site }) => calculatorKeyboard(site));
test('R13: калькулятора в Verbal нет', async ({ site }) => {
  const { startSession } = await import('../training'); await startSession(site);
  await expect(site.getByRole('button', { name: 'Калькулятор', exact: true })).toHaveCount(0);
});
test('B ревью: потерянный ответ жалобы повторяется с тем же id', async ({ site, me }) => { await reportRetryB(site, me); });
