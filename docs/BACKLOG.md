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
- [#11](https://github.com/daryaleushkina/TutorLess/issues/11) Стенд: вход подменой даёт роль admin кому угодно
- [#15](https://github.com/daryaleushkina/TutorLess/issues/15) Приложение Apple: правила вёрстки в тестах и прогон на iOS 18 в CI
- [#38](https://github.com/daryaleushkina/TutorLess/issues/38) Агенты gp-explorer и gp-click-path: стенд под наш сервер вместо LifeCommit
- [#48](https://github.com/daryaleushkina/TutorLess/issues/48) Android-гейт возвращает в src/test/snapshots 102 старых снимка удалённых тестов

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
- [#99](https://github.com/daryaleushkina/TutorLess/issues/99) Эссе и теория на Mac: главная кнопка переезжает между шагами, нижняя полоса разная
- [#100](https://github.com/daryaleushkina/TutorLess/issues/100) Mac, мелочи вёрстки: штрихи на концах капсул, A/B разной высоты, слово в пропуске не выделено, плитки экзаменов
- [#104](https://github.com/daryaleushkina/TutorLess/issues/104) Mac: выход из тренировки и эссе — справа вверху в системной полосе окна, неочевидно
- [#130](https://github.com/daryaleushkina/TutorLess/issues/130) Граница полей и вариантов lineStrong — 1,46 : 1 в светлой теме, ниже 3 : 1 для границы элемента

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
- [#68](https://github.com/daryaleushkina/TutorLess/issues/68) Android и Apple: показатель буквы раздвигает модуль, черту и числитель; знак корня тянется до индекса — на вебе нет
- [#69](https://github.com/daryaleushkina/TutorLess/issues/69) Android: снимки планшета иногда падают с OutOfMemoryError в JVM тестов
- [#70](https://github.com/daryaleushkina/TutorLess/issues/70) Android: знак препинания после перенесённой группы в скобках уходит на следующую строку
- [#71](https://github.com/daryaleushkina/TutorLess/issues/71) Android: бегунок SegmentedChoice почти не виден (surface на surface-2, 1,17 : 1)
- [#72](https://github.com/daryaleushkina/TutorLess/issues/72) Кнопка проверки по-английски: «Check answer» на вебе, «Check» на Android
- [#73](https://github.com/daryaleushkina/TutorLess/issues/73) Android: проверить на устройстве, что TalkBack читает вердикт мини-проверки теории
- [#74](https://github.com/daryaleushkina/TutorLess/issues/74) Вердикт и подписи «Quantity A/B»: платформы пишут по-разному
- [#75](https://github.com/daryaleushkina/TutorLess/issues/75) Apple и Android: «Выйти на других устройствах» в профиле, как на вебе
- [#81](https://github.com/daryaleushkina/TutorLess/issues/81) Политика конфиденциальности: тексты эссе уходят на оценку в Anthropic
- [#82](https://github.com/daryaleushkina/TutorLess/issues/82) Apple: essay-topics snapshot shifts 2–3 px under load (multiline claim field height)
- [#83](https://github.com/daryaleushkina/TutorLess/issues/83) Apple: приложение называется «GrePrepApp», а не «Tutorless»
- [#92](https://github.com/daryaleushkina/TutorLess/issues/92) Эссе в светлой теме: томатный и горчичный текст ниже 4,5 : 1
- [#95](https://github.com/daryaleushkina/TutorLess/issues/95) Mac: подсказка клавиш на экране задания обещает не то
- [#107](https://github.com/daryaleushkina/TutorLess/issues/107) Эссе (Android и Apple): черновик, целиком дошедший до сервера, остаётся на устройстве — на вебе сделано
- [#109](https://github.com/daryaleushkina/TutorLess/issues/109) Apple: ошибки старта на главной тренировки не объявляются диктору
- [#113](https://github.com/daryaleushkina/TutorLess/issues/113) Веб: лишний выбор в «несколько ответов» — отказ с напоминанием, как в SE
- [#117](https://github.com/daryaleushkina/TutorLess/issues/117) Android: английский текст задания TalkBack читает русским голосом
- [#120](https://github.com/daryaleushkina/TutorLess/issues/120) Android: кольцо фокуса color.focus у кнопок — с клавиатуры фокус почти не виден
- [#121](https://github.com/daryaleushkina/TutorLess/issues/121) Английские тексты тренировки: «flagged» на вебе и «marked» в приложениях
- [#122](https://github.com/daryaleushkina/TutorLess/issues/122) Эссе: промпт балла v2 с тегами — с ключом Anthropic и калибровкой
- [#124](https://github.com/daryaleushkina/TutorLess/issues/124) Веб: Reading Comprehension на узком экране — после «Проверить» с вкладки «Текст» переходить на «Вопрос»
- [#125](https://github.com/daryaleushkina/TutorLess/issues/125) Веб: «Выберите 5 ответа» — падежи у «Нескольких ответов» с числом и «Выберите ещё N ответов»
- [#126](https://github.com/daryaleushkina/TutorLess/issues/126) Android: «Несколько ответов» с числом — «ответ», а не «вариант», как на вебе и Apple
- [#127](https://github.com/daryaleushkina/TutorLess/issues/127) Android: разбор ввода числа — строки «Ваш ответ / Верный ответ», как на вебе и Apple
- [#128](https://github.com/daryaleushkina/TutorLess/issues/128) Веб и Android: при отказе лишнего выбора коротко подсвечивать строку задания (R6)
- [#129](https://github.com/daryaleushkina/TutorLess/issues/129) Apple: английский текст задания VoiceOver читает русским голосом
- [#131](https://github.com/daryaleushkina/TutorLess/issues/131) Веб: мини-проверка теории без ключа пишет «Ответ сохранён», хотя ничего не сохраняется
- [#132](https://github.com/daryaleushkina/TutorLess/issues/132) Apple iPad: клавиши сессии тренировки не доходят до неё — буквы, ← →, Return, ↑ ↓
- [#133](https://github.com/daryaleushkina/TutorLess/issues/133) Таблица DI: у частично видимого столбца заголовок на месте, а числа за краем — столбец читается пустым
- [#134](https://github.com/daryaleushkina/TutorLess/issues/134) Вердикт в несколько строк: значок стоит по центру блока, а не у первой строки
- [#140](https://github.com/daryaleushkina/TutorLess/issues/140) Android планшет: «Выбор предложения» одной колонкой по центру, а на сайте и Apple — вопрос с текстом слева, разбор справа
- [#141](https://github.com/daryaleushkina/TutorLess/issues/141) Калькулятор на сайте закрывает условие в пробнике и в заданиях с рисунком или текстом Reading
- [#142](https://github.com/daryaleushkina/TutorLess/issues/142) Условие задания: висячие последние слова — у .prompt нет text-wrap: pretty, как у текста Reading
- [#143](https://github.com/daryaleushkina/TutorLess/issues/143) Нестабильный тест эссе: «сервер и после перечитывания старее (откатили)» — поле не пустеет за 15 с
- [#144](https://github.com/daryaleushkina/TutorLess/issues/144) Калькулятор на сайте 900–1024 px: у задания с рисунком и полем ответа первое «Переставить окно к другому краю» ничего не двигает
