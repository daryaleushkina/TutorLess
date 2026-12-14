import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { botCalls, WEBHOOK_PATH, type BotTexts } from './bot-calls.ts';

// #103: скрипт настройки бота не ставит веб-хук на путь, которого у сервера нет, и не сбрасывает обновления людей.
const APP = 'https://tutorless.app/tg/';
const methods = (calls: { method: string }[]) => calls.map((call) => call.method);

test('путь веб-хука — из договора: маршрута у сервера нет — нет и пути', () => {
  const contract = readFileSync(new URL('../api/openapi.yaml', import.meta.url), 'utf8');
  const webhooks = [...contract.matchAll(/^ {2}(\/\S*webhook\S*):\s*$/gim)].map((match) => match[1]);
  expect(webhooks.length).toBeLessThanOrEqual(1);
  expect(WEBHOOK_PATH).toBe(webhooks[0] ?? null);
});

test('сервер обновлений не принимает — веб-хук не ставится, прежний снимается без сброса обновлений; кнопка меню — мини-апп', () => {
  const calls = botCalls({ appUrl: APP, secret: undefined, texts: null, textsOnly: false, webhookPath: null });
  expect(methods(calls)).toEqual(['deleteWebhook', 'setChatMenuButton']);
  expect(calls[0]!.payload).toEqual({ drop_pending_updates: false });
  expect(calls[1]!.payload).toEqual({ menu_button: { type: 'web_app', text: 'Открыть', web_app: { url: APP } } });
});

test('маршрут появится — веб-хук на путь сервера от его адреса, с секретом и без сброса обновлений', () => {
  const calls = botCalls({ appUrl: APP, secret: 's3cret', texts: null, textsOnly: false, webhookPath: '/api/telegram/webhook' });
  expect(methods(calls)).toEqual(['setWebhook', 'setChatMenuButton']);
  expect(calls[0]!.payload).toEqual({ url: 'https://tutorless.app/api/telegram/webhook', secret_token: 's3cret',
    allowed_updates: ['message', 'my_chat_member', 'callback_query'] });
  expect(() => botCalls({ appUrl: APP, secret: undefined, texts: null, textsOnly: false, webhookPath: '/api/telegram/webhook' }))
    .toThrow(/WEBHOOK_SECRET/);
});

test('без адреса мини-аппа кнопку меню вести некуда — отказ до любого вызова', () => {
  expect(() => botCalls({ appUrl: undefined, secret: undefined, texts: null, textsOnly: false })).toThrow(/APP_URL/);
});

test('--texts — только имя, команды и описания по языкам; без текстов — ничего', () => {
  const texts: BotTexts = { name: 'Tutorless', langs: [['ru', [{ command: 'start', description: 'Начать' }], 'Описание', 'Коротко'],
    ['', [{ command: 'start', description: 'Start' }], 'Description', 'Short']] };
  const calls = botCalls({ appUrl: undefined, secret: undefined, texts, textsOnly: true });
  expect(methods(calls)).toEqual(['setMyName', 'setMyCommands', 'setMyDescription', 'setMyShortDescription',
    'setMyCommands', 'setMyDescription', 'setMyShortDescription']);
  expect(calls[1]!.payload).toEqual({ commands: [{ command: 'start', description: 'Начать' }], language_code: 'ru' });
  expect(calls[4]!.payload).toEqual({ commands: [{ command: 'start', description: 'Start' }] });
  expect(botCalls({ appUrl: undefined, secret: undefined, texts: null, textsOnly: true })).toEqual([]);
  // С текстами кнопка меню подписана именем бота.
  expect(botCalls({ appUrl: APP, secret: undefined, texts, textsOnly: false })[1]!.payload)
    .toEqual({ menu_button: { type: 'web_app', text: 'Tutorless', web_app: { url: APP } } });
});
