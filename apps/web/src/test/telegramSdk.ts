// Подменный @tma.js/sdk-react для экранов мини-аппа — один на все тесты: кнопка «Назад» Telegram с подписчиками,
// главная и вторая кнопки и подтверждение закрытия «недоступны» (экран рисует свои кнопки), свайп и хаптика — шпионы.
// vi.mock поднимается выше импортов, поэтому объект создаётся в vi.hoisted, а модуль не тянет код приложения:
//   const sdk = await vi.hoisted(async () => (await import('../test/telegramSdk')).telegramSdk());
//   vi.mock('@tma.js/sdk-react', () => sdk);
import { vi } from 'vitest';

const unavailableButton = () => ({
  setParams: { isAvailable: vi.fn(() => false), ifAvailable: vi.fn() },
  onClick: { ifAvailable: vi.fn((_handler: () => void) => ({ ok: true, data: () => {} })) },
});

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
    mainButton: unavailableButton(),
    secondaryButton: unavailableButton(),
    closingBehavior: {
      mount: { ifAvailable: vi.fn() },
      isConfirmationEnabled: vi.fn(() => false),
      enableConfirmation: { isAvailable: vi.fn(() => false), ifAvailable: vi.fn() },
      disableConfirmation: { ifAvailable: vi.fn() },
    },
    swipeBehavior: {
      disableVertical: { isAvailable: vi.fn(() => true), ifAvailable: vi.fn() },
      enableVertical: { ifAvailable: vi.fn() },
      isVerticalEnabled: vi.fn(() => true),
    },
    miniApp: { ready: { ifAvailable: vi.fn() } },
    hapticFeedback: { impactOccurred: { ifAvailable: vi.fn() }, notificationOccurred: { ifAvailable: vi.fn() } },
  };
}
