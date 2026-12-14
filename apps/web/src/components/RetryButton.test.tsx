import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { I18nProvider } from '../i18n/i18n';
import screens from '../screens/screens.module.css';
import { RetryButton } from './RetryButton';

// #110: кнопка повтора на экране отказа. Поведение на экранах — в их тестах; здесь вид и имя самой кнопки.
async function button(retrying: boolean, className?: string) {
  const app = await render(<I18nProvider locale="ru"><RetryButton retrying={retrying} onRetry={() => {}} {...(className && { className })} /></I18nProvider>);
  return { app, element: () => page.getByRole('button').element() as HTMLButtonElement };
}

test('имя — только видимая подпись; занята — aria-disabled и цвет недоступной (text-3), не прозрачность', async () => {
  const { app, element } = await button(false);
  await expect.element(page.getByRole('button', { name: 'Попробовать снова', exact: true })).toBeVisible();
  expect(element().getAttribute('aria-disabled')).toBeNull();
  const idle = getComputedStyle(element()).color;
  await app.rerender(<I18nProvider locale="ru"><RetryButton retrying onRetry={() => {}} /></I18nProvider>);
  await expect.element(page.getByRole('button', { name: 'Загружаем…', exact: true })).toHaveAttribute('aria-disabled', 'true');
  const probe = document.createElement('span');
  probe.style.color = 'var(--color-text-3)';
  document.body.append(probe);
  expect(getComputedStyle(element()).color).toBe(getComputedStyle(probe).color);
  expect(getComputedStyle(element()).color).not.toBe(idle);
  expect(getComputedStyle(element()).opacity).toBe('1');
  probe.remove();
});

/** Ширина после загрузки шрифтов. Onest разбит на поднаборы по unicode-range (fontsource), и поднабор с «…» браузер
 *  просит только при раскладке: без ожидания под нагрузкой его догрузка между двумя замерами сдвигала ширину на доли
 *  пикселя (сначала раскладка — она запрашивает поднаборы, потом document.fonts.ready). */
async function settledWidth(element: HTMLElement): Promise<number> {
  element.getBoundingClientRect();
  await document.fonts.ready;
  return element.getBoundingClientRect().width;
}

test('ширина не меняется со сменой подписи — и у владельца с display: inline-flex («Показать ещё»)', async () => {
  for (const className of [undefined, screens.wordsMore]) {
    const { app, element } = await button(false, className);
    const idle = await settledWidth(element());
    await app.rerender(<I18nProvider locale="ru"><RetryButton retrying onRetry={() => {}} {...(className && { className })} /></I18nProvider>);
    await expect.element(page.getByRole('button', { name: 'Загружаем…', exact: true })).toBeVisible();
    expect(await settledWidth(element())).toBe(idle);
    // Скрытая подпись лежит под видимой, а не рядом: обёртка подписей — шириной в самую длинную, а не в их сумму.
    const labels = element().firstElementChild!;
    const widths = [...labels.children].map((child) => child.getBoundingClientRect().width);
    expect(labels.getBoundingClientRect().width).toBeCloseTo(Math.max(...widths), 0);
    await app.unmount();
  }
});

test('нажатие, пока занята, повтор не запускает', async () => {
  let presses = 0;
  await render(<I18nProvider locale="ru"><RetryButton retrying onRetry={() => { presses += 1; }} /></I18nProvider>);
  (page.getByRole('button').element() as HTMLButtonElement).click();
  expect(presses).toBe(0);
});
