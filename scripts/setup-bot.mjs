// Настройка бота через Bot API: кнопка меню с мини-аппом, веб-хук (пока у сервера его нет — снимается), имя, команды,
// описания. Что именно уходит в Telegram — scripts/bot-calls.ts (#103).
// Запуск: node scripts/setup-bot.mjs  (TELEGRAM_BOT_TOKEN — из .env.local, APP_URL — адрес мини-аппа; WEBHOOK_SECRET —
// когда у сервера появится веб-хук)
// Только тексты (имя, описания и команды), не трогая веб-хук и кнопку меню: node scripts/setup-bot.mjs --texts
import { readFileSync } from 'node:fs';
import { botCalls } from './bot-calls.ts';

// Имя и тексты бота решает Даша. Пока их нет (null) — тексты пропускаются, а не уходят в Telegram заглушкой.
// Формат — BotTexts (scripts/bot-calls.ts): { name: 'Tutorless', langs: [['ru', [{ command: 'start', description: '…' }],
// 'описание до 512', 'короткое до 120'], ['', [...], 'English description', 'short']] }.
const TEXTS = null;

const env = Object.fromEntries(
  readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const TOKEN = env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) throw new Error('Нет TELEGRAM_BOT_TOKEN в .env.local');

const calls = botCalls({ appUrl: process.env.APP_URL ?? env.APP_URL, secret: env.WEBHOOK_SECRET, texts: TEXTS,
  textsOnly: process.argv.includes('--texts') });
if (!TEXTS) console.log('… тексты бота не заданы (TEXTS в scripts/setup-bot.mjs) — имя, команды и описания пропущены');

for (const { method, payload } of calls) {
  const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  console.log(`${body.ok ? '✓' : '✗'} ${method}${body.ok ? '' : `: ${body.description}`}`);
  if (!body.ok) process.exitCode = 1;
}
