// Тексты теории по темам (R18, решения Даши 07.12.2026): страница темы, строка «Тема: …» в разборе и ссылка в
// «Что повторить». Сама статья приходит с сервера на двух языках; здесь — только подписи интерфейса.

export interface TheoryDict {
  /** Пометка над заголовком: «Теория · Verbal · 2 мин чтения» — раздел вставляется отдельным элементом с lang="en". */
  label: string;
  readingTime: (minutes: number) => string;
  language: string;
  traps: string;
  example: string;
  check: string;
  checkNote: string;
  practice: string;
  /** Строка темы в разборе (макет R4): «Тема: Слова-сигналы контраста» и, когда статья уже пришла, « · теория 2 мин». */
  topic: (title: string) => string;
  topicMinutes: (minutes: number) => string;
  /** Тема в «Что повторить» ведёт на теорию. */
  review: string;
  /** Третья строка темы в «Что повторить»: «Теория · 2 мин»; без минут (сессия до theoryMinutes) — «Теория». */
  reviewTheory: (minutes: number | undefined) => string;
  reviewLink: (title: string) => string;
  loading: string;
  offlineText: string;
  /** Тихая строка над статьёй, открытой из памяти без сети. */
  offlineCopy: string;
  missingTitle: string;
  missingText: string;
  failedTitle: string;
  diagramFailed: string;
  /** Просмотр схемы во весь экран: кнопка на схеме, имя окна и кнопка «Закрыть». */
  diagramOpen: string;
  diagram: string;
  diagramClose: string;
  tableScroll: string;
}

export const theoryRu: TheoryDict = {
  label: 'Теория',
  readingTime: (minutes) => `${minutes}\u00a0мин чтения`,
  language: 'Язык теории',
  traps: 'Ловушки',
  example: 'Пример',
  check: 'Проверьте себя',
  checkNote: 'Ответ не\u00a0идёт в\u00a0статистику',
  practice: 'Потренировать',
  topic: (title) => `Тема: ${title}`,
  topicMinutes: (minutes) => ` · теория ${minutes}\u00a0мин`,
  review: 'Теория',
  reviewTheory: (minutes) => minutes === undefined ? 'Теория' : `Теория · ${minutes}\u00a0мин`,
  reviewLink: (title) => `Теория: ${title}`,
  loading: 'Загружаем теорию…',
  offlineText: 'Теория загрузится, когда сеть вернётся.',
  offlineCopy: 'Нет сети\u00a0— это сохранённая копия. Обновим, когда сеть вернётся.',
  missingTitle: 'Теории по\u00a0этой теме пока нет',
  missingText: 'У\u00a0каждого задания этой темы есть подробный разбор.',
  failedTitle: 'Не получилось загрузить теорию',
  diagramFailed: 'Схему не\u00a0удалось нарисовать. Что на\u00a0ней:',
  diagramOpen: 'Схема во\u00a0весь экран',
  diagram: 'Схема',
  diagramClose: 'Закрыть',
  tableScroll: 'Таблица листается по\u00a0горизонтали',
};

export const theoryEn: TheoryDict = {
  label: 'Theory',
  readingTime: (minutes) => `${minutes}\u00a0min read`,
  language: 'Theory language',
  traps: 'Traps',
  example: 'Example',
  check: 'Check yourself',
  checkNote: 'Doesn’t count toward your stats',
  practice: 'Practice this topic',
  topic: (title) => `Topic: ${title}`,
  topicMinutes: (minutes) => ` · theory, ${minutes}\u00a0min`,
  review: 'Theory',
  reviewTheory: (minutes) => minutes === undefined ? 'Theory' : `Theory · ${minutes}\u00a0min`,
  reviewLink: (title) => `Theory: ${title}`,
  loading: 'Loading theory…',
  offlineText: 'The theory will load once you’re back online.',
  offlineCopy: 'No connection\u00a0— this is a saved copy. It’ll update once you’re back online.',
  missingTitle: 'No theory for this topic yet',
  missingText: 'Every question on this topic comes with a full explanation.',
  failedTitle: 'Couldn’t load the theory',
  diagramFailed: 'Couldn’t draw the diagram. What it shows:',
  diagramOpen: 'Open the diagram full screen',
  diagram: 'Diagram',
  diagramClose: 'Close',
  tableScroll: 'The table scrolls horizontally',
};
