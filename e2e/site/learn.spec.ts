import { test } from '../fixtures';
import { learnFlow, learnFromCard, learnOffline, learnVoiceFlow } from '../learn';

test('занятие целиком: «Уже знаю», ошибка и повтор, итог и «Ещё занятие»', async ({ site, me }) => learnFlow(site, me));
test('«Учить» на карточке возвращает слово, отмеченное «Уже знаю»', async ({ site, me }) => learnFromCard(site, me));
test('без сети занятие идёт дальше, ответы уходят, когда сеть вернётся', async ({ site, me }) => learnOffline(site, me));
test('звук и голос: переключатели, звук скачан заранее, диктант, «сказать вслух»', async ({ site, me }) => learnVoiceFlow(site, me));
