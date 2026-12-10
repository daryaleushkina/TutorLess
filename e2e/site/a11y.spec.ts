// Доступность (axe, WCAG 2.2 AA) на ширине проекта: состояния, которых нет на пути снимков. Экраны, которые
// screens.spec и landing.spec и так проходят ради снимков (лендинг, вход, главная, словарь, «Прогресс», «Учить
// слова»), проверяет axe там же — checkScreenAccessible, — а не вторым прогоном того же пути здесь.
import { expectAccessible, test } from '../fixtures';
import { calculatorAccessibility, reviewAccessibility, theoryAccessibility, trainingAccessibility } from '../shellA11y';
import { mockAccessibility } from '../mock';
import { essayAccessibility } from '../essay';

test('R13: калькулятор и ошибка без нарушений', async ({ site: page }) => {
  await calculatorAccessibility(page);
});

test('вопрос и итог тренировки без нарушений', async ({ site: page }) => {
  await trainingAccessibility(page);
});

test('список ответов, разбор и жалоба без нарушений', async ({ site: page }) => {
  await reviewAccessibility(page);
});

test('пробник X1–X7 и разбор ошибок без нарушений', async ({ site: page }) => {
  await mockAccessibility(page, async () => { await expectAccessible(page); });
});

test('эссе X8–X10: «Мои эссе», темы, письмо, оценка, правка и «было — стало» без нарушений', async ({ site: page }) => {
  await essayAccessibility(page, async () => { await expectAccessible(page); });
});

test('R18: теория со схемой, таблицей и решёнными проверками без нарушений', async ({ site: page }) => {
  await theoryAccessibility(page);
});
