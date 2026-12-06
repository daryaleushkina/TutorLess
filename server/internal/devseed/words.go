package devseed

import (
	"bytes"
	"context"
	_ "embed"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/words"
)

// wordsRaw — 30 слов GRE с полными карточками для режима «Учить слова» на локальном сервере, стенде и в тестах.
// Тексты свои: определения, переводы, примеры; значения — общеизвестные словарные. Формат — тот же, что у файлов
// карточек контента (greprep import-word-cards), и проверяется тем же разбором. Пример содержит слово в
// словарной форме: иначе задание «вставить в предложение» для слова не собрать.
//
//go:embed words.jsonl
var wordsRaw []byte

// WordsExam — экзамен набора слов.
const WordsExam = "gre"

// LoadWords читает и проверяет встроенный набор слов.
func LoadWords() ([]words.Card, error) {
	cards, err := words.ReadCards(bytes.NewReader(wordsRaw))
	if err != nil {
		return nil, fmt.Errorf("dev seed words: %w", err)
	}
	return cards, nil
}

// ApplyWords записывает набор одной транзакцией: новые слова — одобренными, у слова из импортированного списка
// без карточки — карточка и одобрение; настоящую карточку и снятое слово не трогает (UpsertDevWord).
func ApplyWords(ctx context.Context, pool *pgxpool.Pool, cards []words.Card) error {
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		for _, c := range cards {
			_, err := q.UpsertDevWord(ctx, db.UpsertDevWordParams{
				ExamID: WordsExam, Lemma: c.Lemma, Rank: c.Rank, PartOfSpeech: c.PartOfSpeech,
				Senses: c.Senses, Synonyms: c.Synonyms, Antonyms: c.Antonyms,
			})
			if err != nil {
				return fmt.Errorf("upsert dev word %s: %w", c.Lemma, err)
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("apply dev seed words: %w", err)
	}
	return nil
}
