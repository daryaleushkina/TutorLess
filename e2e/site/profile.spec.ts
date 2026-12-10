import { test } from '../fixtures';
import { firstSelection, profileSettings, repeatRealMistake, signOutKeepsUnsent, switchExam } from '../shellFlows';
test('профиль: тема, размер, язык с сохранением и откатом, disabled и выход', async ({ site }) => profileSettings(site, 'site'));
test('экзамен: смена через T7 и пустые разделы TOEFL', async ({ site }) => switchExam(site));
test('первый вход выбирает экзамен через T3', async ({ site }) => firstSelection(site, 'site'));
test('«Выйти» с неотправленным ответом: шторка, «Отмена», «Выйти и сохранить», ответ уходит после входа', async ({ site, me }) => signOutKeepsUnsent(site, me));

test('повтор реальной ошибки открывает новую тренировку', async ({ site: page }) => repeatRealMistake(page));
