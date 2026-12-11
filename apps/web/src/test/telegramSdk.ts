// Подменный @tma.js/sdk-react для экранов мини-аппа — общий для всех тестов, но строгий: в подмене только то, что тест
// подключил. Основа — кнопка «Назад» с подписчиками, свайп, готовность и лёгкая хаптика; главная и вторая кнопки,
// подтверждение закрытия и хаптика уведомлений — отдельными частями. Экран, который позовёт неподключённое, роняет
// тест (vitest: «No "mainButton" export is defined on the mock»), как раньше роняли свои подмены в каждом файле.
// vi.mock поднимается выше импортов, поэтому объект создаётся в vi.hoisted, а модуль не тянет код приложения:
//   const sdk = await vi.hoisted(async () => {
//     const t = await import('../test/telegramSdk');
//     return { ...t.telegramSdk(), ...t.telegramButtons() };
//   });
//   vi.mock('@tma.js/sdk-react', () => sdk);
import { vi } from 'vitest';

export function telegramSdk() {
  let visible = false;
  const handlers = new Set<() => void>();
  return {
    /** Видна ли кнопка «Назад» Telegram. */
    visible: () => visible,
    /** Сколько подписчиков у «Назад»: ушедший экран обязан отписаться. */
    handlers: () => handlers.size,
    /** Нажатие «Назад» Telegram. */
    clickBack: () => {
      for (const handler of [...handlers]) handler();
    },
    backButton: {
      show: { ifAvailable: vi.fn(() => { visible = true; }) },
      hide: { ifAvailable: vi.fn(() => { visible = false; }) },
      onClick: {
        ifAvailable: vi.fn((handler: () => void) => {
          handlers.add(handler);
          return { ok: true, data: () => { handlers.delete(handler); } };
        }),
      },
    },
    swipeBehavior: {
      disableVertical: { isAvailable: vi.fn(() => true), ifAvailable: vi.fn() },
      enableVertical: { ifAvailable: vi.fn() },
      isVerticalEnabled: vi.fn(() => true),
    },
    miniApp: { ready: { ifAvailable: vi.fn() } },
    hapticFeedback: { impactOccurred: { ifAvailable: vi.fn() } },
  };
}

const unavailableButton = () => ({
  setParams: { isAvailable: vi.fn(() => false), ifAvailable: vi.fn() },
  onClick: { ifAvailable: vi.fn((_handler: () => void) => ({ ok: true, data: () => {} })) },
});

/** Главная и вторая кнопки Telegram — «недоступны»: экран рисует свои. */
export function telegramButtons() {
  return { mainButton: unavailableButton(), secondaryButton: unavailableButton() };
}

/** Подтверждение закрытия мини-аппа — «недоступно». */
export function telegramClosing() {
  return {
    closingBehavior: {
      mount: { ifAvailable: vi.fn() },
      isConfirmationEnabled: vi.fn(() => false),
      enableConfirmation: { isAvailable: vi.fn(() => false), ifAvailable: vi.fn() },
      disableConfirmation: { ifAvailable: vi.fn() },
    },
  };
}

/** Хаптика вместе с уведомлениями (успех, ошибка) — заменяет hapticFeedback основы. */
export function telegramHaptics() {
  return { hapticFeedback: { impactOccurred: { ifAvailable: vi.fn() }, notificationOccurred: { ifAvailable: vi.fn() } } };
}
