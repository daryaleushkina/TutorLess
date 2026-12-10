// Теория по темам (R18) через интерфейс против настоящего сервера: строка темы в разборе, «Что повторить», статьи стенда.
// Статью со схемой, формулами и мини-проверками (geometryArticle) проходит a11y.spec, R18 — на всех десяти проектах.
import { test } from '../fixtures';
import { theoryFromExplanation, theoryFromSummary } from '../theory';

test('разбор → «Тема: … · теория N мин» → теория, мини-проверка, RU/EN и обратно; у темы без статьи строки нет', async ({ miniApp: page }) => { await theoryFromExplanation(page); });
test('«Что повторить» → теория → «Потренировать» по этой теме', async ({ miniApp: page }) => { await theoryFromSummary(page); });
