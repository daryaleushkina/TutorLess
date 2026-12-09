// X10 «Эссе — оценка»: общие данные трёх вариантов и сборка рамок, как в каталоге night-studio.
// Страница варианта описывает только разметку своих состояний; эссе, советы, полоса и «было — стало»
// берутся отсюда, чтобы варианты отличались устройством экрана, а не текстом.

window.NS = window.NS || {
  icons: '',
  icon(id, body) { this.icons += `<symbol id="${id}" viewBox="0 0 24 24">${body}</symbol>`; },
};
NS.icon('i-x-clock', '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>');
NS.icon('i-search', '<circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 16l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>');
NS.icon('i-pen', '<path d="M4 20h4L19 9a2.8 2.8 0 00-4-4L4 16v4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M13.5 6.5l4 4" fill="none" stroke="currentColor" stroke-width="2"/>');

const E = (window.E = {});

// Эссе из X9 («A city that closes its center to cars…»). Для совета 3 в текст добавлены пять пропусков
// артикля — типичная ошибка русскоязычных; первый показан, остальные четыре ученик ищет сам.
// [n]…[/n] — фрагмент, к которому относится совет n.
E.paras = [
  'Closing a city center to cars is usually presented [3]as simple gain[/3]: cleaner air, quieter streets, safer crossings. I agree that most residents benefit, but the claim that everyone does goes too far, and the exceptions matter for how such a policy should be designed.',
  'The strongest case for the claim is what happens to public space. Single traffic lane can move a few hundred cars an hour; the same strip, given to pedestrians, cafés and trees, becomes a place where people stay. Shops on car-free streets often report more customers, not fewer, because a walking visitor passes every window instead of only the one they parked near.',
  'Yet “everyone” includes people for whom the car is not a convenience but a necessity. An elderly resident with limited mobility, a nurse finishing night shift when buses no longer run, a plumber carrying forty kilograms of tools: for them, a closed center can mean a longer, harder or more expensive day. A policy that ignores them is not making the city better for everyone; it is shifting costs onto the people least able to bear them.',
  'This does not defeat the claim so much as qualify it. [1]The cities where car-free centers work best[/1] are the ones that pair the ban with exceptions and alternatives: delivery windows in early morning, permits for residents with disabilities, frequent night buses. With those in place, the benefits reach nearly everyone, and the remaining costs are small and shared.',
  'In the end, closing a center to cars [2]makes a city better for most of its residents[/2], and it can make it better for almost all of them, but only if policy is built around the people the car still serves.',
];

// Абзац i (с нуля) с пометками: wrap(n, текст) возвращает разметку пометки; без wrap — чистый текст.
E.para = (i, wrap) => E.paras[i].replace(/\[(\d)\](.*?)\[\/\1\]/g, (_, n, t) => (wrap ? wrap(Number(n), t) : t));

E.tips = [
  {
    n: 1, kind: 'Аргумент', para: 4,
    title: 'Ответ на&nbsp;возражение&nbsp;— без единого примера',
    quote: (m) => `“${m('The cities where car-free centers work best')} are the ones that pair the ban with exceptions and alternatives…”`,
    short: '“The cities where car-free centers work best…”',
    why: 'Какие города? Возражение в&nbsp;3-м абзаце сильное, а&nbsp;ответ на&nbsp;него&nbsp;— список мер без места и&nbsp;результата. Назовите один город и&nbsp;что там изменилось.',
    brief: 'Назовите один город и&nbsp;что там изменилось.',
  },
  {
    n: 2, kind: 'Связность', para: 5,
    title: 'Вывод повторяет вступление',
    quote: (m) => `“…closing a center to cars ${m('makes a city better for most of its residents')}…”`,
    short: '“…better for most of its residents…”',
    why: 'Это мысль первого абзаца почти теми&nbsp;же словами. Закончите тем, что следует из&nbsp;ваших доводов: с&nbsp;чего начать городу, который только планирует запрет.',
  },
  {
    n: 3, kind: 'Язык', para: 1,
    title: 'Пропущен артикль',
    quote: (m) => `“…is usually presented ${m('as simple gain')}…”`,
    short: '“…presented as simple gain…”',
    why: 'Перед исчисляемым существительным в&nbsp;единственном числе нужен артикль: <span lang="en" class="e-fix">a&nbsp;simple gain</span>.',
    find: 'Ещё 4&nbsp;места&nbsp;— найдите сами',
  },
];

E.txt = {
  words: 'Эссе · 312&nbsp;слов',
  time: 'Писали 34&nbsp;минуты&nbsp;— дольше 30',
  left: 'Осталось 17 из&nbsp;20 оценок до&nbsp;14&nbsp;января',
  leftAfter: 'Осталось 16 из&nbsp;20 оценок до&nbsp;14&nbsp;января',
  costs: 'Проверка займёт 1 из&nbsp;20 оценок&nbsp;— останется 16',
  practice: 'Тренировочная оценка, не&nbsp;балл ETS',
  noScore: 'Балл не&nbsp;пересчитываем: это проверка совета, а&nbsp;не&nbsp;новая оценка.',
  verdict: 'Совет учтён',
  comment: 'Теперь у&nbsp;ответа есть город и&nbsp;конкретные исключения&nbsp;— возражение из&nbsp;3-го абзаца закрыто. Будет ещё сильнее, если одной фразой показать, кому из&nbsp;тех людей это помогло.',
};

// Полоса 0–6: «примерно 3,5–4,5 · ближе к 4» (решение Даши 08.12.2026: полоса, а не точка).
E.band = { from: 3.5, to: 4.5, at: 4, max: 6 };
E.bandLabel = 'Оценка примерно от&nbsp;3,5 до&nbsp;4,5 из&nbsp;6, ближе к&nbsp;4';
E.bandBar = () => `
  <div class="e-band" role="img" aria-label="${E.bandLabel}">
    <div class="e-band-track"><span class="e-band-range" style="--from:${E.band.from};--to:${E.band.to}"></span><span class="e-band-dot" style="--at:${E.band.at}"></span></div>
    <div class="e-band-scale" aria-hidden="true">${[0, 1, 2, 3, 4, 5, 6].map((v) => `<span>${v}</span>`).join('')}</div>
  </div>`;

// Абзац 4 после правки ученика: было → стало по предложениям (s — без изменений, d — убрано, i — добавлено).
E.rewrite = {
  para: 4,
  sentences: [
    { before: 'This does not defeat the claim so much as qualify it.', after: 'This does not defeat the claim so much as qualify it.' },
    {
      before: 'The cities where car-free centers work best are the ones that pair the ban with exceptions and alternatives: delivery windows in early morning, permits for residents with disabilities, frequent night buses.',
      after: 'Pontevedra, in Spain, closed its center to through traffic in 1999, yet delivery vans may still stop there for short periods and residents can reach their own garages.',
    },
    {
      before: 'With those in place, the benefits reach nearly everyone, and the remaining costs are small and shared.',
      after: 'With those [+exceptions] in place, the benefits reach nearly everyone, and the remaining costs are small and shared.',
    },
  ],
  // Сплошной текст с правками внутри: для «было — стало» в одном абзаце.
  inline: [
    ['s', 'This does not defeat the claim so much as qualify it. '],
    ['d', 'The cities where car-free centers work best are the ones that pair the ban with exceptions and alternatives: delivery windows in early morning, permits for residents with disabilities, frequent night buses.'],
    ['i', 'Pontevedra, in Spain, closed its center to through traffic in 1999, yet delivery vans may still stop there for short periods and residents can reach their own garages.'],
    ['s', ' With those '],
    ['i', 'exceptions'],
    ['s', ' in place, the benefits reach nearly everyone, and the remaining costs are small and shared.'],
  ],
};
// Текст «стало» для правки (поле ввода): курсор стоит после второго предложения.
E.editing = {
  head: 'This does not defeat the claim so much as qualify it. ',
  typed: 'Pontevedra, in Spain, closed its center to through traffic in 1999, yet delivery vans may still stop there for short periods and residents can reach their own garages.',
  tail: ' With those exceptions in place, the benefits reach nearly everyone, and the remaining costs are small and shared.',
  words: 58,
};
// Разметка «было» и «стало» из inline: del/ins — классы варианта.
E.before = (del) => E.rewrite.inline.filter(([t]) => t !== 'i').map(([t, s]) => (t === 'd' ? `<span class="${del}">${s}</span>` : s)).join('');
E.after = (ins) => E.rewrite.inline.filter(([t]) => t !== 'd').map(([t, s]) => (t === 'i' ? `<span class="${ins}">${s}</span>` : s)).join('');
E.both = (del, ins) => E.rewrite.inline.map(([t, s]) => (t === 'd' ? `<span class="${del}">${s}</span> ` : t === 'i' ? `<span class="${ins}">${s}</span>` : s)).join('');

// ---------- Сборка страницы ----------
// Каждое состояние — ряд рамок: телефон (первый экран и прокрученный вниз) и компьютер, обе темы.
// Рамка «прокручено вниз» показывается, только если экран действительно листается.
E.mount = (variant, states) => {
  document.getElementById('sprite').innerHTML = NS.icons;
  const root = document.getElementById('states');
  const cells = [
    ['phone', 'light', 'top'], ['phone', 'light', 'end'], ['phone', 'dark', 'top'], ['phone', 'dark', 'end'],
    ['desktop', 'light', 'top'], ['desktop', 'light', 'end'], ['desktop', 'dark', 'top'], ['desktop', 'dark', 'end'],
  ];
  states.forEach((s, i) => {
    const sec = document.createElement('section');
    sec.className = 'v-state';
    sec.id = `${variant}-${i + 1}`;
    sec.innerHTML = `<h2>${i + 1}. ${s.title}</h2><p>${s.desc}</p><div class="v-frames"></div>`;
    const row = sec.querySelector('.v-frames');
    for (const [device, theme, pos] of cells) {
      const fig = document.createElement('figure');
      fig.className = `v-cell v-${device}`;
      fig.dataset.pos = pos;
      fig.dataset.shot = `${variant}-${i + 1}-${s.key}-${device}-${theme}${pos === 'end' ? '-end' : ''}`;
      const cap = `${device === 'phone' ? 'Телефон' : 'Компьютер'} · ${theme === 'light' ? 'светлая' : 'тёмная'}${pos === 'end' ? ' · прокручено вниз' : ''}`;
      fig.innerHTML = `<figcaption>${cap}</figcaption><div class="frame device-${device}" data-theme="${theme}">${s.html}</div>`;
      row.append(fig);
    }
    root.append(sec);
  });
  document.fonts.ready.then(() => requestAnimationFrame(E.settle));
};

E.settle = () => {
  document.querySelectorAll('.v-cell').forEach((fig) => {
    const scrollers = [...fig.querySelectorAll('[data-scroller]')];
    scrollers.forEach((el) => { el.scrollTop = 0; });
    if (fig.dataset.pos !== 'end') return;
    fig.hidden = false;
    const scrollable = scrollers.some((el) => el.scrollHeight > el.clientHeight + 4);
    if (!scrollable) { fig.hidden = true; return; }
    scrollers.forEach((el) => { el.scrollTop = el.scrollHeight; });
  });
};

document.addEventListener('click', (e) => { if (e.target.closest('.frame a, .frame button')) e.preventDefault(); });
