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

## Инфраструктура

- [#4](https://github.com/daryaleushkina/TutorLess/issues/4) Договор API: новое значение enum в ответе ломает уже установленные приложения
- [#9](https://github.com/daryaleushkina/TutorLess/issues/9) /gp-review: линзы доступа и интерфейса не включаются для server/ и apps/web
- [#10](https://github.com/daryaleushkina/TutorLess/issues/10) CI токенов: корневой lockfile pnpm и Node 24
- [#11](https://github.com/daryaleushkina/TutorLess/issues/11) Стенд: вход подменой даёт роль admin кому угодно
- [#15](https://github.com/daryaleushkina/TutorLess/issues/15) Приложение Apple: правила вёрстки в тестах и прогон на iOS 18 в CI
- [#38](https://github.com/daryaleushkina/TutorLess/issues/38) Агенты gp-explorer и gp-click-path: стенд под наш сервер вместо LifeCommit
- [#48](https://github.com/daryaleushkina/TutorLess/issues/48) Android-гейт возвращает в src/test/snapshots 102 старых снимка удалённых тестов
- [#53](https://github.com/daryaleushkina/TutorLess/issues/53) e2e: screenshot tolerance 0.2% lets small text changes pass (training-b-number lacks the new "meters" unit)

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
- [#61](https://github.com/daryaleushkina/TutorLess/issues/61) Android и Apple: черта корня над показателем выше, чем на вебе (√(x²+y²))
- [#62](https://github.com/daryaleushkina/TutorLess/issues/62) Android и Apple: длинная группа в растянутых скобках в узкой ячейке уменьшается, а не переносится
- [#63](https://github.com/daryaleushkina/TutorLess/issues/63) Формулы: степень при индексе у высокого основания (\left(\frac12\right)_n^2) — на вебе от строки, на Android и Apple от бокса
- [#64](https://github.com/daryaleushkina/TutorLess/issues/64) Формулы: длинный или составной показатель в узкой ячейке QC не переносится
- [#65](https://github.com/daryaleushkina/TutorLess/issues/65) Пробник в «Прогрессе» и «Всей истории»: последний балл и попытки
- [#66](https://github.com/daryaleushkina/TutorLess/issues/66) Пробник: клавиши выбора ответа и Enter на вопросах, как в тренировке
- [#67](https://github.com/daryaleushkina/TutorLess/issues/67) Тренировка: после сбоя сервера (5xx) очередь ответов ждёт только сеть или возврат на вкладку
