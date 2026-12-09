import { test } from '../fixtures';
import { learnFlow, learnFromCard, learnOffline, learnVoiceFlow } from '../learn';

test('занятие целиком: «Уже знаю», ошибка и повтор, итог и «Ещё занятие»', async ({ miniApp, me }) => learnFlow(miniApp, me));
test('«Учить» на карточке возвращает слово, отмеченное «Уже знаю»', async ({ miniApp, me }) => learnFromCard(miniApp, me));
test('без сети занятие идёт дальше, ответы уходят, когда сеть вернётся', async ({ miniApp, me }) => learnOffline(miniApp, me));
test('звук и голос: переключатели, звук скачан заранее, диктант, «сказать вслух»', async ({ miniApp, me }) => learnVoiceFlow(miniApp, me));
