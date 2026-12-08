import { HOME_PATH } from '../homePath';

export const TAB_ROOTS = { train: HOME_PATH, words: '/words', exam: '/exam', progress: '/progress' } as const;
export type Tab = keyof typeof TAB_ROOTS;

export function tabForPath(path: string): Tab | undefined {
  if (path === HOME_PATH || path.startsWith(`${HOME_PATH}/`)) return 'train';
  for (const tab of ['words', 'exam', 'progress'] as const) {
    if (path === TAB_ROOTS[tab] || path.startsWith(`${TAB_ROOTS[tab]}/`)) return tab;
  }
  return undefined;
}

/**
 * Вкладка адреса с параметрами. Разбор и жалоба, открытые из тренировки истории G8 (`?history=…`), — шаг «Прогресса»:
 * засчитай их «Тренировке», и её кнопка снова открывала бы разбор, а все выходы из разбора ведут в историю — петля (#52).
 */
export function tabForHref(href: string): Tab | undefined {
  const [path = '', query = ''] = href.split('#')[0]!.split('?');
  if (path.startsWith('/training/') && new URLSearchParams(query).has('history')) return 'progress';
  return tabForPath(path);
}

/** Последний адрес каждой вкладки живёт в оболочке аккаунта, включая поиск и якорь. */
export class TabHistory {
  private addresses: Record<Tab, string> = { ...TAB_ROOTS };
  active: Tab = 'train';
  profileBack: string = HOME_PATH;
  visit(href: string): void {
    const tab = tabForHref(href);
    if (!tab) return;
    this.active = tab;
    this.addresses[tab] = href;
    this.profileBack = href;
  }
  destination(tab: Tab): string { return this.addresses[tab]; }
}
