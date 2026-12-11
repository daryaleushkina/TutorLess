// Снимки варианта X10 без сервера (страница открывается из файла). Остался выбранный Б (b.html): отклонённые А и В
// удалены вместе со снимками.
//   node design/night-studio/essay-x10/shot.mjs [b]
// Кладёт в shots/: каждую рамку отдельно (<вариант>-<состояние>-<устройство>-<тема>[-end].png,
// компьютер в натуральную величину) и ряд состояния целиком (<вариант>-<n>-<состояние>-sheet.png).
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

// X10_DIR — если скрипт запущен копией из папки, где установлен playwright.
const here = process.env.X10_DIR || dirname(fileURLToPath(import.meta.url));
const variants = process.argv.slice(2).length ? process.argv.slice(2) : ['b'];
const out = join(here, 'shots');
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
for (const v of variants) {
  const open = async (scale) => {
    const p = await browser.newPage({ viewport: { width: 1840, height: 1000 }, deviceScaleFactor: scale });
    await p.goto(pathToFileURL(join(here, `${v}.html`)).href);
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(400);
    await p.addStyleTag({ content: '.cat-head{position:static}' });
    return p;
  };

  // Ряды состояний — в том виде, как на странице (компьютер уменьшен), в 1×: это обзор.
  const sheet = await open(1);
  await sheet.evaluate(() => window.E.settle());
  for (const sec of await sheet.locator('.v-state').all()) {
    const id = await sec.getAttribute('id');
    const key = await sec.locator('.v-cell').first().getAttribute('data-shot');
    await sec.screenshot({ path: join(out, `${id}-${key.split('-')[2]}-sheet.png`) });
  }
  await sheet.close();

  // Отдельные рамки в 2×: компьютер в натуральную величину.
  const page = await open(2);
  await page.evaluate(() => { document.documentElement.classList.add('shooting'); window.E.settle(); });
  await page.waitForTimeout(150);
  for (const cell of await page.locator('.v-cell:not([hidden])').all()) {
    const name = await cell.getAttribute('data-shot');
    await cell.locator('.frame').screenshot({ path: join(out, `${name}.png`) });
  }
  await page.close();
}
await browser.close();
console.log(`shots → ${out}`);
