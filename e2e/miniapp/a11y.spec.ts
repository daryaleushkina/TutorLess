// Доступность (axe, WCAG 2.2 AA): контраст на стекле, подписи кнопок и ссылок, роли, язык страницы — в состояниях,
// которых нет на пути снимков. Главная, пустой «Прогресс», словарь, «Прогресс» с данными и «Учить слова» проверяет
// axe в screens.spec (checkScreenAccessible), а не вторым прогоном того же пути здесь.
import { expectAccessible, test } from '../fixtures';
import { calculatorAccessibility, reviewAccessibility, theoryAccessibility, trainingAccessibility } from '../shellA11y';
import { mockAccessibility } from '../mock';
import { essayAccessibility } from '../essay';

test('R13: калькулятор и ошибка без нарушений', async ({ miniApp: page }) => {
  await calculatorAccessibility(page);
});

test('вопрос и итог тренировки без нарушений', async ({ miniApp: page }) => {
  await trainingAccessibility(page);
});

test('список ответов, разбор и жалоба без нарушений', async ({ miniApp: page }) => {
  await reviewAccessibility(page);
});

test('пробник X1–X7 и разбор ошибок без нарушений', async ({ miniApp: page }) => {
  await mockAccessibility(page, async () => { await expectAccessible(page); });
});

test('эссе X8–X10: «Мои эссе», темы, письмо, оценка, правка и «было — стало» без нарушений', async ({ miniApp: page }) => {
  await essayAccessibility(page, async () => { await expectAccessible(page); });
});

test('R18: теория со схемой, таблицей и решёнными проверками без нарушений', async ({ miniApp: page }) => {
  await theoryAccessibility(page);
});
