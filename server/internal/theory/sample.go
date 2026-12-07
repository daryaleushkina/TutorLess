package theory

import _ "embed" // go:embed статей-образцов

// Sample — две свои маленькие статьи (testdata/theory.json) для тестов сервера, стенда e2e и `greprep seed-dev`
// (гейт Apple заполняет сервер только им); тот же файл берут тесты приложений Apple и Android. Темы — из набора
// разработки: contrast-signals (таблица, проверка Text Completion) и geometry (схема, формулы, сравнение величин и ввод
// числа). Настоящая теория — платный контент и в публичный репозиторий не попадает.
//
//go:embed testdata/theory.json
var Sample []byte
