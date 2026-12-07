// Теория по темам (R18) через интерфейс против настоящего сервера: строка темы в разборе, «Что повторить», статьи стенда.
import { test } from '../fixtures';
import { geometryArticle, theoryFromExplanation, theoryFromSummary } from '../theory';

test('разбор → «Тема: … · теория N мин» → теория, мини-проверка, RU/EN и обратно; у темы без статьи строки нет', async ({ miniApp: page }) => { await theoryFromExplanation(page); });
test('«Что повторить» → теория → «Потренировать» по этой теме', async ({ miniApp: page }) => { await theoryFromSummary(page); });
test('схема, формулы и мини-проверки Quant проверяются на устройстве', async ({ miniApp: page }) => { await geometryArticle(page); });
