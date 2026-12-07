export type Plural = (n: number) => string;

const ruRules = new Intl.PluralRules('ru');
const enRules = new Intl.PluralRules('en');

/** Русские формы: one — 1, 21; few — 2–4, 22–24; many — 5–20, 25–30; other — дроби. */
export function ru(forms: { one: string; few: string; many: string; other: string }): Plural {
  return (n) => {
    const rule = ruRules.select(n);
    const form = rule === 'one' ? forms.one : rule === 'few' ? forms.few : rule === 'many' ? forms.many : forms.other;
    return form.replace('#', String(n));
  };
}

export function en(one: string, other: string): Plural {
  return (n) => (enRules.select(n) === 'one' ? one : other).replace('#', String(n));
}
