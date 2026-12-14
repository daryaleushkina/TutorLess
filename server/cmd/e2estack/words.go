package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/content"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/wordaudio"
	"github.com/daryaleushkina/greprepapp/server/internal/words"
)

// silence — 0,2 с тишины в MP3 (ffmpeg anullsrc, 216 байт): озвучка выдуманных слов стенда. Звук в e2e не слушают —
// проверяют, что он скачан, сыгран и что диктант его ждёт.
//
//go:embed silence.mp3
var silence []byte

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
	if _, err := words.Import(sctx, pool, "gre", entries, content.Approved); err != nil {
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
	// Озвучка (часть 2, e2e/learn.ts, learnVoiceFlow): у zorbling и glimlet — слово, у glimlet ещё определение и пример.
	// Второе и четвёртое новые слова занятия: со звуком у них диктант. zorble не озвучен — снимки его карточки не
	// меняются. Звук один, а ключ файла у каждого свой: текст — в теге ID3 перед тишиной. Не хвостом после кадров MPEG:
	// такой файл Chromium играет, а WebKit отвергает (MEDIA_ERR_SRC_NOT_SUPPORTED), и диктант на нём уходил по значению.
	clip := func(lemma string, field wordaudio.Field, text string) wordaudio.Clip {
		return wordaudio.Clip{Lemma: lemma, Field: field, Text: text, Voice: "e2e-silence", Data: append(id3Title(text), silence...)}
	}
	glimlet := []wordaudio.Clip{
		clip("glimlet", wordaudio.FieldWord, "glimlet"),
		clip("glimlet", wordaudio.FieldDefinition, "A tiny light used in a fixture."),
		clip("glimlet", wordaudio.FieldExample, "A glimlet blinked on the desk."),
	}
	if _, err := wordaudio.Import(sctx, pool, "gre", append([]wordaudio.Clip{clip("zorbling", wordaudio.FieldWord, "zorbling")}, glimlet...)); err != nil {
		return fmt.Errorf("prepare e2e word audio: %w", err)
	}
	return nil
}

// id3Title — тег ID3v2.3 с одним кадром TIT2 (название, ISO-8859-1): стандартное начало MP3, которое читают все движки.
// Тексты стенда короткие: весь тег меньше 128 байт, и старшие байты размеров — нули (размер тега «синхробезопасный»,
// по 7 бит в байте, — при таком размере совпадает с обычным).
func id3Title(text string) []byte {
	size := 1 + len(text) // байт кодировки и текст
	tag := 10 + size      // заголовок кадра и кадр
	if size < 0 || size > 0x7F || tag < 0 || tag > 0x7F {
		panic("e2e audio text too long for the short ID3 tag: " + text)
	}
	out := []byte{'I', 'D', '3', 3, 0, 0, 0, 0, 0, byte(tag), 'T', 'I', 'T', '2', 0, 0, 0, byte(size), 0, 0, 0}
	return append(out, text...)
}
