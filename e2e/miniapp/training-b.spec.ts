import { expect, test } from '../fixtures';
import { LOOK } from '../look';
import { checkStatesB, existingAnswersB, EXISTING_ANSWERS_B, quantBuilderB, invalidReviewBackB, exitCheckB, timeoutOverlayB, reportRetryB } from '../training-b';
import { calculatorFlow } from '../calculator';
test('B: конструктор Quant запрашивает секцию и обещает доступное число', async ({ miniApp }) => { await quantBuilderB(miniApp); });
test('B: неверная ссылка разбора сохраняет возврат к списку', { tag: LOOK }, async ({ miniApp }) => { await invalidReviewBackB(miniApp); });
for (const answer of EXISTING_ANSWERS_B) test(`B: полные ответы ${answer[0]} и всех пропусков`, async ({ miniApp }) => { await existingAnswersB(miniApp, answer); });
test('B: минута до конца, подтверждение с пропусками, таймаут и фильтр отмеченных', async ({ miniApp }) => { await checkStatesB(miniApp); });

test('B ревью: выход сохраняет ответы и время продолжает идти', async ({ miniApp }) => { await exitCheckB(miniApp); });
for (const overlay of ['overview', 'exit'] as const) test(`B ревью: таймаут со шторкой ${overlay}`, async ({ miniApp }) => { await timeoutOverlayB(miniApp, overlay); });

for (const mode of ['practice', 'check'] as const) test(`R13: калькулятор Quant, память и перенос (${mode})`, async ({ miniApp }) => calculatorFlow(miniApp, mode));
test('R13: калькулятора в Verbal нет', async ({ miniApp }) => {
  const { startSession } = await import('../training'); await startSession(miniApp);
  await expect(miniApp.getByRole('button', { name: 'Калькулятор', exact: true })).toHaveCount(0);
});
test('B ревью: потерянный ответ жалобы повторяется с тем же id', async ({ miniApp, me }) => { await reportRetryB(miniApp, me, true); });
