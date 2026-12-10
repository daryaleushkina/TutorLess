// Какие сценарии идут на всех десяти проектах, а какие — на пяти (решение Даши 08.12.2026, ускорение гейта).
//
// Вид — снимки, доступность (axe) и вёрстка — проверяется на всех десяти проектах: темы, ширины и движки рисуют
// по-разному. Поведение (вход, офлайн, жалобы, тренировки целиком, выбор темы) от темы и ширины почти не зависит и
// идёт на пяти основных проектах (FULL_PROJECTS): так прогон короче примерно на треть. Ошибку поведения, которая
// проявляется только в тёмной теме или на средней ширине, эти пять ловят хуже — вид остальных пяти по-прежнему держат
// снимки.
//
// Как отбирается:
//   • файлы LOOK_FILES целиком про вид (screens — снимки экранов, a11y, layout, session-layout) и идут везде;
//   • в остальных файлах сценарий со снимком или axe помечается тегом: test('…', { tag: LOOK }, …).
// Помощники снимка и axe в fixtures.ts требуют одно из двух: без тега сценарий упадёт на первом снимке, а не тихо
// потеряет проверку вида на пяти проектах. Тег без снимка и axe тоже роняет сценарий: иначе он незаметно тянул бы
// поведение на все десять проектов. Снимок и axe напрямую, в обход помощников fixtures.ts, запрещает
// scripts/e2e-look.test.ts.
//
// Ещё три тега сужают набор проектов там, где лишний прогон ничего не проверяет (порция s6, 10.12.2026):
//   • LAYOUT — вёрстка без цвета: на тёмных двойниках (THEME_TWINS) не идёт;
//   • SAFARI — один прогон в WebKit на компьютере (SAFARI_PROJECT), логику держит vitest в Chromium;
//   • POINTER — наведение мыши: на сенсорных проектах (hasTouch) не идёт.
// Отбор по тегам — в playwright.config.ts (projectScope), его сверяет scripts/e2e-look.test.ts.

/** Тег сценария, который проверяет вид. */
export const LOOK = '@look';

/**
 * Тег вёрстки без цвета: размеры, переносы, место над панелью. Между темами меняются только цвета, тени и градиенты
 * (design/tokens/build.mjs роняет сборку на любом другом различии), а стилей под тему в приложении нет — это сверяет
 * scripts/e2e-look.test.ts. Поэтому на тёмном двойнике такой сценарий повторял бы светлый проект той же ширины.
 */
export const LAYOUT = '@layout';

/** Тег сценария, которому нужен один прогон в WebKit на компьютере: его логику уже держит vitest в Chromium. */
export const SAFARI = '@safari';

/** Тег сценария про наведение мыши: на сенсорном экране наведения нет. */
export const POINTER = '@pointer';

/** Шаблон тега в строке, по которой Playwright отбирает сценарии проекта: «проект файл describe название теги». */
export const tagPattern = (tag: string) => new RegExp(`(?:^|\\s)${tag}(?=\\s|$)`);

export const LOOK_TAG = tagPattern(LOOK);

/**
 * Файлы целиком про вид. Шаблон находит имя файла и в пути к нему (TestInfo.file), и в строке отбора Playwright, где
 * за путём файла идёт пробел.
 */
export const LOOK_FILES = /(?:^|[\s/\\])(?:screens|a11y|layout|session-layout)\.spec\.ts(?=\s|$)/;

/**
 * Проекты, на которых идёт всё: мини-апп iPhone и Android, сайт на компьютере в Chromium и Safari, телефон. Светлые
 * проекты сохраняют выбор темы, тёмные — первый запуск без него (fixtures.ts, savedTheme): у мини-аппа и у сайта
 * поведение проверяется в обоих состояниях.
 */
export const FULL_PROJECTS: readonly string[] = ['tg-ios-light', 'tg-android-dark', 'site-desktop-light', 'site-desktop-safari-dark', 'site-phone'];

/** Тёмные двойники: ширина, устройство и движок те же, что у светлого проекта рядом, — отличается только тема. */
export const THEME_TWINS: Readonly<Record<string, string>> = { 'site-medium-dark': 'site-medium', 'site-phone-dark': 'site-phone' };

/** Проект для сценариев SAFARI. */
export const SAFARI_PROJECT = 'site-desktop-safari-dark';

/**
 * Какие сценарии берёт проект (playwright.config.ts): вне пяти основных — только вид; тёмные двойники не повторяют
 * вёрстку без цвета; SAFARI — только на SAFARI_PROJECT; POINTER — только с мышью.
 */
export function projectScope(name: string, hasTouch: boolean): { grep?: RegExp[]; grepInvert?: RegExp[] } {
  const grepInvert = [
    ...(name in THEME_TWINS ? [tagPattern(LAYOUT)] : []),
    ...(name === SAFARI_PROJECT ? [] : [tagPattern(SAFARI)]),
    ...(hasTouch ? [tagPattern(POINTER)] : []),
  ];
  return { ...(!FULL_PROJECTS.includes(name) && { grep: [LOOK_TAG, LOOK_FILES] }), ...(grepInvert.length > 0 && { grepInvert }) };
}
