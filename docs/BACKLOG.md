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
- [#28](https://github.com/daryaleushkina/TutorLess/issues/28) e2e: вход на сайте в WebKit нестабилен, когда Мак перегружен — гейт краснеет на «flaky»
- [#38](https://github.com/daryaleushkina/TutorLess/issues/38) Агенты gp-explorer и gp-click-path: стенд под наш сервер вместо LifeCommit
- [#48](https://github.com/daryaleushkina/TutorLess/issues/48) Android-гейт возвращает в src/test/snapshots 102 старых снимка удалённых тестов
- [#53](https://github.com/daryaleushkina/TutorLess/issues/53) e2e: screenshot tolerance 0.2% lets small text changes pass (training-b-number lacks the new "meters" unit)
- [#56](https://github.com/daryaleushkina/TutorLess/issues/56) Веб: тест «Прогресс — нет сети — своё состояние и повтор» нестабилен на раннере GitHub
- [#57](https://github.com/daryaleushkina/TutorLess/issues/57) Гейт на ненулевом E2E_SLOT падает: тест «слот 0 сохраняет прежние адреса» читает E2E_SLOT из окружения

## Без метки

- [#17](https://github.com/daryaleushkina/TutorLess/issues/17) Сайт: после входа и конца сессии теряется адрес, с которого пришли
- [#20](https://github.com/daryaleushkina/TutorLess/issues/20) Веб: разбить сборку по экранам — один пакет 528 КБ (165 КБ gzip)
- [#23](https://github.com/daryaleushkina/TutorLess/issues/23) Задания Quant: формулы сверх Unicode — дроби, степени, корни
- [#24](https://github.com/daryaleushkina/TutorLess/issues/24) Админка: правка проверенного задания — новой версией, не на месте; очередь жалоб
- [#32](https://github.com/daryaleushkina/TutorLess/issues/32) Сайт: «Назад» (BackLink) перехватывает Cmd/Ctrl-клик и среднюю кнопку
- [#41](https://github.com/daryaleushkina/TutorLess/issues/41) Apple: снимок training-report-failed-ipad-dark нестабилен — фон системной кнопки «Отмена»
- [#42](https://github.com/daryaleushkina/TutorLess/issues/42) Вход через Telegram на сайте и в приложениях: убрать (решение Даши 10.10.2026)
- [#43](https://github.com/daryaleushkina/TutorLess/issues/43) Android: конструктор на 320 dp при шрифте 200 % — «Тип» рвётся на буквы, кнопка «Начать» обрезана
- [#44](https://github.com/daryaleushkina/TutorLess/issues/44) Токены тени и затемнения для стиля B (шторка, всплывающее окно)
- [#49](https://github.com/daryaleushkina/TutorLess/issues/49) Web calculator: animate folding the sheet instead of a jump
- [#51](https://github.com/daryaleushkina/TutorLess/issues/51) Android: the numeric key in the review keeps a dot and trailing zeros in Russian ($22.50 vs $22,5 on web)
- [#54](https://github.com/daryaleushkina/TutorLess/issues/54) Formulas: exponents over tall bases and stretchy parentheses
- [#55](https://github.com/daryaleushkina/TutorLess/issues/55) Android: a paragraph with a fraction loses its designed line spacing
- [#58](https://github.com/daryaleushkina/TutorLess/issues/58) Формулы: период десятичной дроби озвучивается как список («0, 3 в периоде»)
- [#59](https://github.com/daryaleushkina/TutorLess/issues/59) Android: показатель степени висит выше строчной буквы (x²), не как на вебе
