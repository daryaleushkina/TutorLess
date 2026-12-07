// «Как проходит занятие» (W21) показывается само перед первым занятием (решение Даши 07.12.2026): флажок в браузере,
// на каждом устройстве свой. Дальше карта открывается по ссылке со старта W9.
const KEY = 'greprep.learn.howSeen';

export function howSeen(): boolean {
  try { return localStorage.getItem(KEY) === '1'; }
  catch {
    // Хранилище браузера закрыто: карта покажется ещё раз — это безопасно, у неё та же кнопка «Начать».
    return false;
  }
}

export function markHowSeen(): void {
  try { localStorage.setItem(KEY, '1'); }
  catch (error) {
    // Необязательный флажок: без него карта просто покажется перед следующим занятием снова.
    console.warn('learn map flag unavailable', error);
  }
}
