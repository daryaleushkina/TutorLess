// Подмена SDK Telegram строгая: чего тест не подключил, того в подмене нет. Экран, который начнёт звать главную кнопку
// или подтверждение закрытия там, где тест их не ждёт, упадёт («No "mainButton" export is defined on the mock»), а не
// получит молча «недоступно».
import { describe, expect, it } from 'vitest';
import { telegramButtons, telegramClosing, telegramHaptics, telegramSdk } from './telegramSdk';

describe('telegramSdk', () => {
  it('основа — только «Назад», свайп, готовность и лёгкая хаптика', () => {
    const sdk = telegramSdk();
    expect(Object.keys(sdk).sort()).toEqual(['backButton', 'clickBack', 'handlers', 'hapticFeedback', 'miniApp', 'swipeBehavior', 'visible']);
    expect(Object.keys(sdk.hapticFeedback)).toEqual(['impactOccurred']);
  });

  it('кнопки, подтверждение закрытия и хаптика уведомлений — только по просьбе теста', () => {
    expect(Object.keys(telegramButtons()).sort()).toEqual(['mainButton', 'secondaryButton']);
    expect(Object.keys(telegramClosing())).toEqual(['closingBehavior']);
    expect(Object.keys(telegramHaptics().hapticFeedback).sort()).toEqual(['impactOccurred', 'notificationOccurred']);
  });

  it('«Назад» зовёт подписчиков, отписка убирает их', () => {
    const sdk = telegramSdk();
    const calls: string[] = [];
    const off = sdk.backButton.onClick.ifAvailable(() => calls.push('screen'));
    expect(sdk.handlers()).toBe(1);
    sdk.clickBack();
    off.data();
    sdk.clickBack();
    expect(calls).toEqual(['screen']);
    expect(sdk.handlers()).toBe(0);
  });
});
