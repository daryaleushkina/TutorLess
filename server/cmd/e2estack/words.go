package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/words"
)

// Только выдуманный словарь стенда. Реальный список не встраивается ни в тесты, ни в сервер.
func seedWords(ctx context.Context, pool *pgxpool.Pool) error {
	sctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	input, err := os.Open("internal/words/testdata/words.csv")
	if err != nil {
		return fmt.Errorf("open e2e words: %w", err)
	}
	entries, readErr := words.ReadCSV(input, 10)
	if err := errors.Join(readErr, input.Close()); err != nil {
		return fmt.Errorf("read e2e words: %w", err)
	}
	if _, err := words.Import(sctx, pool, "gre", entries, "approved"); err != nil {
		return err
	}
	// Карточки у всех шести слов — для занятий «Учить слова» (e2e/learn.ts): в занятии до пяти новых, шестое
	// приходит «Ещё занятием» и кнопкой «Учить». Список словаря от этого не меняется: часть речи слова есть только
	// у zorble (её видно в строке списка), у zorbling нет ни примера, ни синонимов (e2e/words.ts проверяет пустые
	// части карточки).
	_, err = pool.Exec(sctx, `UPDATE words SET part_of_speech='noun', ipa='/ˈzɔːrbəl/',
 senses='[{"definition":"An imaginary object used in a software test.","translation":"Выдуманный предмет для теста.","example":"The zorble glows in the test scene.","exampleTranslation":"Зорбл светится в тестовой сцене."},{"definition":"A name for a make-believe fixture.","translation":"Название выдуманного объекта."}]',
 synonyms=ARRAY['flimble','glimlet'], antonyms=ARRAY['thrumple'] WHERE lemma='zorble';
 UPDATE words SET senses='[{"definition":"A small zorble kept for a second test.","translation":"маленький зорбл"}]' WHERE lemma='zorbling';
 UPDATE words SET senses='[{"definition":"To wobble gently in a test scene.","translation":"тихо покачиваться","example":"The lamps flimble when the scene starts.","exampleTranslation":"Лампы тихо покачиваются, когда начинается сцена."}]' WHERE lemma='flimble';
 UPDATE words SET senses='[{"definition":"A tiny light used in a fixture.","translation":"крошечный огонёк","example":"A glimlet blinked on the desk.","exampleTranslation":"На столе мигнул огонёк."}]' WHERE lemma='glimlet';
 UPDATE words SET senses='[{"definition":"To hum without stopping.","translation":"гудеть без остановки","example":"The old fan will thrumple all night.","exampleTranslation":"Старый вентилятор будет гудеть всю ночь."}]' WHERE lemma='thrumple';
 UPDATE words SET senses='[{"definition":"A neat pile of test cards.","translation":"аккуратная стопка карточек","example":"She put the plindle on the shelf.","exampleTranslation":"Она положила стопку на полку."}]' WHERE lemma='plindle';
 INSERT INTO words (exam_id,lemma,rank,status) VALUES ('gre','draftling',7,'draft'),('gre','retireling',8,'retired'),('toefl','foreignling',1,'approved')`)
	if err != nil {
		return fmt.Errorf("prepare e2e word cards: %w", err)
	}
	return nil
}
