// CSP страниц (apps/web/src/csp.ts): стенд e2e отдаёт их под строгой политикой из сборки — той же, что Caddy ставит в
// бою. Нарушения в остальных сценариях ловит фикстура watch (сообщения консоли); здесь — что политика вообще стоит,
// пропускает свои страницы целиком и правда блокирует: контрольное нарушение доходит до браузера событием.
import { expect, test } from '../fixtures';

/**
 * Нарушения CSP страницы — событием браузера, с самого начала её загрузки. Без одного: <style> без источника вставляет
 * инспектор WebKit, через который работает Playwright (e2e/fixtures.ts, watch); у стилей страницы и её скриптов
 * источник есть всегда.
 */
async function collectViolations(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { cspViolations: string[] }).cspViolations = seen;
    document.addEventListener('securitypolicyviolation', (event) => {
      if (event.effectiveDirective === 'style-src-elem' && event.blockedURI === 'inline' && !event.sourceFile) return;
      seen.push(`${event.effectiveDirective} ${event.blockedURI}`);
    });
  });
  return () => page.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations);
}

for (const [name, path, ready] of [
  ['лендинг', '/', 'heading'],
  ['вход', '/signin', 'button'],
] as const) {
  test(`${name}: строгая CSP из сборки, без нарушений`, async ({ page }) => {
    const violations = await collectViolations(page);
    const response = await page.goto(path);
    const policy = response?.headers()['content-security-policy'] ?? '';
    expect(policy).toMatch(/^default-src 'self'; script-src 'self'( 'sha256-[A-Za-z0-9+/]+=*')+; style-src 'self'; /u);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain('unsafe-inline');
    await expect(page.getByRole(ready).first()).toBeVisible();
    // Встроенный скрипт темы выполнился (он один ставит color-scheme прямо на <html>) — его хэш в политике сошёлся.
    expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toMatch(/^(light|dark)$/u);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect(await violations()).toEqual([]);

    // Контроль: встроенный стиль политика не пропускает, и браузер об этом сообщает.
    await page.evaluate(() => document.body.setAttribute('style', 'outline: 1px solid red'));
    await expect.poll(violations).toEqual([expect.stringMatching(/^style-src(-attr)? inline$/u)]);
  });
}
