// План вызовов Bot API для scripts/setup-bot.mjs — без сети и .env.local, чтобы его проверял тест (#103).

/**
 * Путь веб-хука бота на сервере. null — сервер обновлений бота не принимает (в api/openapi.yaml такого маршрута нет):
 * веб-хук не ставится, а прежний, если стоит, снимается. Раньше скрипт ставил `${APP_URL}/bot/webhook` — путь Worker из
 * LifeCommit, которого у сервера на Go нет: Telegram слал бы обновления в 404. Появится маршрут — здесь его путь из
 * договора; scripts/setup-bot.test.ts сверяет одно с другим.
 */
export const WEBHOOK_PATH: string | null = null;

/** Обновления, которые бот принял бы веб-хуком. */
const ALLOWED_UPDATES = ['message', 'my_chat_member', 'callback_query'];

/** Имя, команды и описания бота; пустой язык — «все остальные». Их решает Даша. */
export interface BotTexts {
  name: string;
  langs: [lang: string, commands: { command: string; description: string }[], description: string, short: string][];
}

export interface BotCall { method: string; payload: Record<string, unknown> }

export function botCalls({ appUrl, secret, texts, textsOnly, webhookPath = WEBHOOK_PATH }: {
  appUrl: string | undefined; secret: string | undefined; texts: BotTexts | null; textsOnly: boolean; webhookPath?: string | null;
}): BotCall[] {
  const calls: BotCall[] = [];
  if (!textsOnly) {
    if (!appUrl) throw new Error('Нет APP_URL (в окружении или в .env.local) — некуда вести кнопку меню');
    // Накопленные у Telegram обновления не сбрасываются ни при снятии, ни при смене адреса: это сообщения людей
    // (LifeCommit сбрасывал их при каждом запуске).
    if (webhookPath) {
      if (!secret) throw new Error('Нет WEBHOOK_SECRET в .env.local — веб-хук без секрета не ставится');
      calls.push({ method: 'setWebhook', payload: { url: new URL(webhookPath, appUrl).href, secret_token: secret, allowed_updates: ALLOWED_UPDATES } });
    } else {
      calls.push({ method: 'deleteWebhook', payload: { drop_pending_updates: false } });
    }
    calls.push({ method: 'setChatMenuButton', payload: { menu_button: { type: 'web_app', text: texts?.name ?? 'Открыть', web_app: { url: appUrl } } } });
  }
  if (texts) {
    calls.push({ method: 'setMyName', payload: { name: texts.name } });
    for (const [lang, commands, description, short] of texts.langs) {
      const language = lang ? { language_code: lang } : {};
      calls.push({ method: 'setMyCommands', payload: { commands, ...language } });
      calls.push({ method: 'setMyDescription', payload: { description, ...language } });
      calls.push({ method: 'setMyShortDescription', payload: { short_description: short, ...language } });
    }
  }
  return calls;
}
