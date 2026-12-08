// Подстановка текстов в шаблон body.html. Отдельно от pages.ts (тот работает в Node на сборке): этот модуль нужен ещё
// и тестам в браузере, которые собирают страницу так же, как сборка.
import type { LandingTexts } from './texts.ts';

/** Подставляет тексты в шаблон: {{ключ}} без текста — ошибка сборки, а не пустое место на странице. */
export function fillTemplate(template: string, texts: LandingTexts): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    if (!Object.hasOwn(texts, key)) throw new Error(`лендинг: в texts.ts нет текста «${key}»`);
    return texts[key as keyof LandingTexts];
  });
}
