package words

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// cardLine — строка файла карточек (приватный TutorLess-content/vocab/cards/*.jsonl).
type cardLine struct {
	Rank         int             `json:"rank"`
	Lemma        string          `json:"lemma"`
	PartOfSpeech *string         `json:"partOfSpeech"`
	IPA          *string         `json:"ipa"`
	Senses       json.RawMessage `json:"senses"`
	Synonyms     *[]string       `json:"synonyms"`
	Antonyms     *[]string       `json:"antonyms"`
	// Check — сверка по двум словарям для проверки Даши; в продукт не идёт и в базу не сохраняется.
	Check json.RawMessage `json:"check"`
}

// Card — проверенная карточка: значения уже в форме договора (WordSense), готовы к записи.
type Card struct {
	Rank         int
	Lemma        string
	PartOfSpeech *string
	// IPA — американская транскрипция в косых скобках; нет в файле — у слова её не будет (импорт снимает старую).
	IPA      *string
	Senses   []byte
	Synonyms []string
	Antonyms []string
}

// maxCardLine — предел строки файла: сто значений по четыре поля до 4096 знаков — около 6 МБ в UTF-8.
const maxCardLine = 8 << 20

// ReadCards читает и проверяет весь файл до записи в базу: одна ошибка — ни одной карточки.
func ReadCards(r io.Reader) ([]Card, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64<<10), maxCardLine)
	var cards []Card
	seen := map[string]int{}
	for line := 1; scanner.Scan(); line++ {
		raw := bytes.TrimSpace(scanner.Bytes())
		if len(raw) == 0 {
			continue
		}
		c, err := parseCard(raw)
		if err != nil {
			return nil, fmt.Errorf("card line %d: %w", line, err)
		}
		key := strings.ToLower(c.Lemma)
		if first, ok := seen[key]; ok {
			return nil, fmt.Errorf("card line %d: duplicate word, first at line %d", line, first)
		}
		seen[key] = line
		cards = append(cards, c)
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("read cards: %w", err)
	}
	if len(cards) == 0 {
		return nil, errors.New("card file contains no cards")
	}
	return cards, nil
}

func parseCard(raw []byte) (Card, error) {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	var l cardLine
	if err := d.Decode(&l); err != nil {
		return Card{}, fmt.Errorf("decode card: %w", err)
	}
	if err := d.Decode(new(any)); !errors.Is(err, io.EOF) {
		return Card{}, errors.New("card line contains trailing data")
	}
	if err := validateEntry(Entry{Lemma: l.Lemma, Rank: l.Rank}); err != nil {
		return Card{}, err
	}
	if l.PartOfSpeech != nil && !ValidPartOfSpeech(*l.PartOfSpeech) {
		return Card{}, fmt.Errorf("partOfSpeech %q: want one of %v", *l.PartOfSpeech, partsOfSpeech)
	}
	if l.IPA != nil && !validIPA(*l.IPA) {
		return Card{}, fmt.Errorf("ipa %q: want a transcription of 3 to 256 characters in slashes, like /ɪˈkwɪvəkəl/", *l.IPA)
	}
	if len(l.Senses) == 0 {
		return Card{}, errors.New("senses are required")
	}
	senses, err := ParseCardSenses(l.Senses)
	if err != nil {
		return Card{}, err
	}
	if len(senses) == 0 {
		return Card{}, errors.New("card must have at least one meaning")
	}
	for i, sense := range senses {
		if p := sense.PartOfSpeech; p != "" && !ValidPartOfSpeech(p) {
			return Card{}, fmt.Errorf("sense %d partOfSpeech %q: want one of %v", i+1, p, partsOfSpeech)
		}
	}
	// Хранится каноническая форма хранения (Sense), а не байты файла: повтор с другими пробелами — не изменение.
	canonical, err := json.Marshal(senses)
	if err != nil {
		return Card{}, fmt.Errorf("encode senses: %w", err)
	}
	synonyms, err := relations("synonyms", l.Synonyms)
	if err != nil {
		return Card{}, err
	}
	antonyms, err := relations("antonyms", l.Antonyms)
	if err != nil {
		return Card{}, err
	}
	return Card{Rank: l.Rank, Lemma: l.Lemma, PartOfSpeech: l.PartOfSpeech, IPA: l.IPA, Senses: canonical, Synonyms: synonyms, Antonyms: antonyms}, nil
}

// validIPA — транскрипция в косых скобках без пробелов по краям и слешей внутри: экран показывает её как есть.
func validIPA(s string) bool {
	inner, ok := strings.CutPrefix(s, "/")
	if !ok {
		return false
	}
	inner, ok = strings.CutSuffix(inner, "/")
	return ok && validText(s, 256) && inner != "" && strings.TrimSpace(inner) == inner && !strings.Contains(inner, "/")
}

// partsOfSpeech — части речи карточек. Договор держит строку, а не enum (#4), поэтому единый набор держит импорт:
// лишние варианты в занятии подбираются по точному совпадению части речи, и «adj.» рядом с «adjective» разбили бы
// слова на две группы. Клиенты сокращают сами (макет W2: «adj.»).
var partsOfSpeech = []string{"noun", "verb", "adjective", "adverb"}

// ValidPartOfSpeech — часть речи из набора карточек; для слова и для значения правило одно.
func ValidPartOfSpeech(p string) bool { return slices.Contains(partsOfSpeech, p) }

// relations — синонимы или антонимы в пределах CHECK таблицы words: до 100 непустых строк по 128 знаков.
func relations(name string, list *[]string) ([]string, error) {
	if list == nil {
		return nil, fmt.Errorf("%s must be an array", name)
	}
	if len(*list) > 100 {
		return nil, fmt.Errorf("%s: at most 100 items", name)
	}
	for i, item := range *list {
		if !validText(item, 128) {
			return nil, fmt.Errorf("%s item %d must be text of 1 to 128 characters without surrounding whitespace", name, i+1)
		}
	}
	return slices.Clone(*list), nil
}

func validText(s string, maxRunes int) bool {
	return utf8.ValidString(s) && s != "" && strings.TrimSpace(s) == s && utf8.RuneCountInString(s) <= maxRunes &&
		!strings.ContainsFunc(s, unicode.IsControl)
}

// ImportCards записывает карточки одной транзакцией. Слово ищется по (exam, lemma без учёта регистра); слова нет
// в словаре — ошибка и ни одной записи: карточка без слова — опечатка в lemma или файл не того экзамена.
// Статус слова не меняется. Нулевой changed — точный повтор.
func ImportCards(ctx context.Context, pool *pgxpool.Pool, exam string, cards []Card) (int64, error) {
	if len(cards) == 0 {
		return 0, errors.New("no cards to import")
	}
	lemmas := make([]string, 0, len(cards))
	for _, c := range cards {
		lemmas = append(lemmas, strings.ToLower(c.Lemma))
	}
	var changed int64
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		exists, err := q.WordExamExists(ctx, exam)
		if err != nil {
			return fmt.Errorf("find import exam: %w", err)
		}
		if !exists {
			return fmt.Errorf("unknown exam %q", exam)
		}
		known, err := q.ExistingWordLemmas(ctx, db.ExistingWordLemmasParams{ExamID: exam, Lemmas: lemmas})
		if err != nil {
			return fmt.Errorf("find card words: %w", err)
		}
		var missing []string
		for _, l := range lemmas {
			if !slices.Contains(known, l) {
				missing = append(missing, l)
			}
		}
		if len(missing) > 0 {
			return fmt.Errorf("%d cards have no word in the %s list, first: %q", len(missing), exam, missing[0])
		}
		for i, c := range cards {
			n, err := q.UpdateWordCard(ctx, db.UpdateWordCardParams{
				ExamID: exam, Lemma: c.Lemma, PartOfSpeech: c.PartOfSpeech, Ipa: c.IPA, Senses: c.Senses, Synonyms: c.Synonyms, Antonyms: c.Antonyms,
			})
			if err != nil {
				return fmt.Errorf("import card %d: %w", i+1, err)
			}
			changed += n
		}
		return nil
	})
	if err != nil {
		return 0, fmt.Errorf("import word cards: %w", err)
	}
	return changed, nil
}
