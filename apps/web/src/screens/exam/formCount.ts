// Сколько форм пробника человек видел на вкладке «Экзамен» в прошлый раз (#77): пока каталог грузится, заготовка держит
// место под столько же карточек, и карточка эссе под ними не прыгает, когда формы приходят (на бою сейчас форм нет —
// одна карточка заготовки сдвигала эссе вверх; две формы — вниз). Число не личное; ключ один на устройство, а владелец —
// внутри: другой человек на том же компьютере начинает с числа по умолчанию, а не с чужого.
import { z } from 'zod';

const KEY = 'greprep.mock-forms';
/** Первый визит: одна карточка — как выглядит вкладка с одной формой. */
export const DEFAULT_FORMS = 1;
/** Заготовок ниже экрана не нужно: их сдвиг не виден, а сотня карточек из испорченной записи — видна. */
export const MAX_SKELETON_FORMS = 6;
const recordSchema = z.object({ owner: z.string(), forms: z.record(z.string(), z.int().nonnegative()) });
type Remembered = z.infer<typeof recordSchema>;

/** Запись этого устройства; нет или испорчена — undefined (её заменит следующий каталог). Недоступное хранилище — бросает. */
function read(storage: () => Storage): Remembered | undefined {
  const raw = storage().getItem(KEY);
  if (raw === null) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = recordSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Число карточек заготовки для этого человека и экзамена; не знаем или хранилище недоступно — по умолчанию. */
export function rememberedForms(owner: string, exam: string, storage: () => Storage = () => localStorage): number {
  try {
    const record = read(storage);
    const forms = record?.owner === owner ? record.forms[exam] : undefined;
    return Math.min(forms ?? DEFAULT_FORMS, MAX_SKELETON_FORMS);
  } catch {
    // Заготовка — удобство: без хранилища (запрет данных сайта) она просто по умолчанию.
    return DEFAULT_FORMS;
  }
}

/** Каталог пришёл: запомнить, сколько в нём форм. Тот же счёт не переписывается. */
export function rememberForms(owner: string, exam: string, forms: number, storage: () => Storage = () => localStorage): void {
  try {
    const record = read(storage);
    const known = record?.owner === owner ? record.forms : {};
    if (known[exam] === forms) return;
    storage().setItem(KEY, JSON.stringify({ owner, forms: { ...known, [exam]: forms } }));
  } catch {
    // Не записалось (место, запрет данных сайта) — в следующий раз заготовка по умолчанию.
  }
}
