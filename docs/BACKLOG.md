# Задачи

⚠️ **Файл собирается автоматически** командой `tools/dev/backlog.sh` из
открытых задач GitHub. Править руками бессмысленно — следующий прогон затрёт.
Заводить и закрывать нужно в Issues (в облаке, где `gh` нет, — через GitHub MCP,
а зеркало собирать `tools/dev/backlog.py`, см. его шапку):

```bash
gh issue list                  # что открыто
gh issue create --title "…"    # завести
gh issue close 7               # закрыть
tools/dev/backlog.sh           # пересобрать это зеркало
```

Сюда попадает только то, что **точно будем делать**: замеченные ошибки,
недоделки, хвосты от сделанного. Идеи и «хорошо бы когда-нибудь» живут в
`docs/ROADMAP.md` — иначе список разрастётся и его перестанут открывать.

## Ждёт Дарью — сам сделать не могу

- [#5](https://github.com/daryaleushkina/TutorLess/issues/5) Вход через Google в приложении Apple: где менять код на id_token
- [#6](https://github.com/daryaleushkina/TutorLess/issues/6) Аккаунт Apple Developer: подключить к приложению
- [#7](https://github.com/daryaleushkina/TutorLess/issues/7) Экран входа: ссылки на условия и политику конфиденциальности
- [#12](https://github.com/daryaleushkina/TutorLess/issues/12) Android: вход через Google и Apple (без Telegram — решение Даши 10.10.2026)
- [#14](https://github.com/daryaleushkina/TutorLess/issues/14) Android: эмулятор и инструментальные тесты (Keystore, сеть, запуск)
- [#101](https://github.com/daryaleushkina/TutorLess/issues/101) Вход через Apple и Google: проверить российский закон о входе через иностранные аккаунты

## Инфраструктура

- [#4](https://github.com/daryaleushkina/TutorLess/issues/4) Договор API: новое значение enum в ответе ломает уже установленные приложения
- [#9](https://github.com/daryaleushkina/TutorLess/issues/9) /gp-review: линзы доступа и интерфейса не включаются для server/ и apps/web
- [#10](https://github.com/daryaleushkina/TutorLess/issues/10) CI токенов: корневой lockfile pnpm и Node 24
- [#11](https://github.com/daryaleushkina/TutorLess/issues/11) Стенд: вход подменой даёт роль admin кому угодно
- [#15](https://github.com/daryaleushkina/TutorLess/issues/15) Приложение Apple: правила вёрстки в тестах и прогон на iOS 18 в CI
- [#38](https://github.com/daryaleushkina/TutorLess/issues/38) Агенты gp-explorer и gp-click-path: стенд под наш сервер вместо LifeCommit
- [#48](https://github.com/daryaleushkina/TutorLess/issues/48) Android-гейт возвращает в src/test/snapshots 102 старых снимка удалённых тестов
- [#102](https://github.com/daryaleushkina/TutorLess/issues/102) Убрать рудименты: архив дизайна, холст «Шагов», мёртвый код и устаревшие документы
- [#105](https://github.com/daryaleushkina/TutorLess/issues/105) Нестабильные веб-тесты в CI: X6 «Try again» и возврат на главную без перезапроса

## Дизайн

- [#84](https://github.com/daryaleushkina/TutorLess/issues/84) Экран входа: кнопки Apple и Google разного размера, шрифта и подписи
- [#85](https://github.com/daryaleushkina/TutorLess/issues/85) Профиль: «Размер текста» — показать образец вместо «Обычный / Крупнее»
- [#86](https://github.com/daryaleushkina/TutorLess/issues/86) Профиль: переключатели языка, темы и размера текста разной ширины
- [#87](https://github.com/daryaleushkina/TutorLess/issues/87) Mac: выбор экзамена вылезает за границы окна
- [#88](https://github.com/daryaleushkina/TutorLess/issues/88) Mac: серая область в левом верхнем углу развёрнутого окна
- [#89](https://github.com/daryaleushkina/TutorLess/issues/89) Mac: экраны «Нет сети», «Сбой» и «Нет тренировки» сжаты в левый верхний угол окна
- [#90](https://github.com/daryaleushkina/TutorLess/issues/90) Mac: системные кнопки, сегменты, чекбоксы и поля не в стиле приложения и не растут с «Крупнее»
- [#91](https://github.com/daryaleushkina/TutorLess/issues/91) Mac: выбранная вкладка боковой панели — чёрная плашка, в светлой теме не читается; «Профиль» выделен иначе
- [#93](https://github.com/daryaleushkina/TutorLess/issues/93) Mac: колонки, поля и заголовки соседних экранов разные; главная — телефонная раскладка
- [#94](https://github.com/daryaleushkina/TutorLess/issues/94) Тренировка на Mac: после «Проверить» раскладка прыгает, разбор в узкой колонке
- [#97](https://github.com/daryaleushkina/TutorLess/issues/97) Конструктор тренировки: ошибка старта далеко от «Начать» и без вида ошибки
- [#99](https://github.com/daryaleushkina/TutorLess/issues/99) Эссе и теория на Mac: главная кнопка переезжает между шагами, нижняя полоса разная
- [#100](https://github.com/daryaleushkina/TutorLess/issues/100) Mac, мелочи вёрстки: штрихи на концах капсул, A/B разной высоты, слово в пропуске не выделено, плитки экзаменов
- [#104](https://github.com/daryaleushkina/TutorLess/issues/104) Mac: выход из тренировки и эссе — справа вверху в системной полосе окна, неочевидно

## Без метки

- [#20](https://github.com/daryaleushkina/TutorLess/issues/20) Веб: разбить сборку по экранам — один пакет 528 КБ (165 КБ gzip)
- [#24](https://github.com/daryaleushkina/TutorLess/issues/24) Админка: правка проверенного задания — новой версией, не на месте; очередь жалоб
- [#41](https://github.com/daryaleushkina/TutorLess/issues/41) Apple: снимок training-report-failed-ipad-dark нестабилен — фон системной кнопки «Отмена»
- [#42](https://github.com/daryaleushkina/TutorLess/issues/42) Вход через Telegram на сайте и в приложениях: убрать (решение Даши 10.10.2026)
- [#43](https://github.com/daryaleushkina/TutorLess/issues/43) Android: конструктор на 320 dp при шрифте 200 % — «Тип» рвётся на буквы, кнопка «Начать» обрезана
- [#44](https://github.com/daryaleushkina/TutorLess/issues/44) Токены тени и затемнения для стиля B (шторка, всплывающее окно)
- [#51](https://github.com/daryaleushkina/TutorLess/issues/51) Android: the numeric key in the review keeps a dot and trailing zeros in Russian ($22.50 vs $22,5 on web)
- [#55](https://github.com/daryaleushkina/TutorLess/issues/55) Android: a paragraph with a fraction loses its designed line spacing
- [#60](https://github.com/daryaleushkina/TutorLess/issues/60) Android и Apple: индексы и вложенные степени ещё считаются по строке шрифта, не как на вебе
- [#65](https://github.com/daryaleushkina/TutorLess/issues/65) Пробник в «Прогрессе» и «Всей истории»: последний балл и попытки
- [#66](https://github.com/daryaleushkina/TutorLess/issues/66) Пробник: клавиши выбора ответа и Enter на вопросах, как в тренировке
- [#67](https://github.com/daryaleushkina/TutorLess/issues/67) Тренировка: после сбоя сервера (5xx) очередь ответов ждёт только сеть или возврат на вкладку
- [#68](https://github.com/daryaleushkina/TutorLess/issues/68) Android и Apple: показатель буквы раздвигает модуль, черту и числитель; знак корня тянется до индекса — на вебе нет
- [#69](https://github.com/daryaleushkina/TutorLess/issues/69) Android: снимки планшета иногда падают с OutOfMemoryError в JVM тестов
- [#70](https://github.com/daryaleushkina/TutorLess/issues/70) Android: знак препинания после перенесённой группы в скобках уходит на следующую строку
- [#71](https://github.com/daryaleushkina/TutorLess/issues/71) Android: бегунок SegmentedChoice почти не виден (surface на surface-2, 1,17 : 1)
- [#72](https://github.com/daryaleushkina/TutorLess/issues/72) Кнопка проверки по-английски: «Check answer» на вебе, «Check» на Android
- [#73](https://github.com/daryaleushkina/TutorLess/issues/73) Android: проверить на устройстве, что TalkBack читает вердикт мини-проверки теории
- [#74](https://github.com/daryaleushkina/TutorLess/issues/74) Вердикт и подписи «Quantity A/B»: платформы пишут по-разному
- [#75](https://github.com/daryaleushkina/TutorLess/issues/75) Apple и Android: «Выйти на других устройствах» в профиле, как на вебе
- [#77](https://github.com/daryaleushkina/TutorLess/issues/77) Веб, вкладка «Экзамен»: карточка эссе съезжает, когда приходит каталог пробников
- [#78](https://github.com/daryaleushkina/TutorLess/issues/78) Эссе: удаление эссе из «Моих эссе»
- [#79](https://github.com/daryaleushkina/TutorLess/issues/79) Эссе: таймер тренировки идёт по часам устройства, а не сервера
- [#80](https://github.com/daryaleushkina/TutorLess/issues/80) Эссе: свой текст ошибки, когда уже идут две оценки других эссе
- [#81](https://github.com/daryaleushkina/TutorLess/issues/81) Политика конфиденциальности: тексты эссе уходят на оценку в Anthropic
- [#82](https://github.com/daryaleushkina/TutorLess/issues/82) Apple: essay-topics snapshot shifts 2–3 px under load (multiline claim field height)
- [#83](https://github.com/daryaleushkina/TutorLess/issues/83) Apple: приложение называется «GrePrepApp», а не «Tutorless»
- [#92](https://github.com/daryaleushkina/TutorLess/issues/92) Эссе в светлой теме: томатный и горчичный текст ниже 4,5 : 1
- [#95](https://github.com/daryaleushkina/TutorLess/issues/95) Mac: подсказка клавиш на экране задания обещает не то
- [#96](https://github.com/daryaleushkina/TutorLess/issues/96) Итоговый разбор: при «Ошибки · 0» пустой экран без выхода
- [#98](https://github.com/daryaleushkina/TutorLess/issues/98) Тексты тренировки: «скоро» в меню, «Заданий пока нет» при пустом поле, «Не успел»
- [#103](https://github.com/daryaleushkina/TutorLess/issues/103) setup-bot.mjs ставит веб-хук на путь Worker из LifeCommit, которого нет в сервере
