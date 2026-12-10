package words

import (
	"context"
	"strings"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/testdb"
)

// Выдуманные слова: настоящие карточки живут в приватном репозитории и в тесты не попадают.
const zorbleCard = `{"rank":1,"lemma":"Zorble","partOfSpeech":"noun","ipa":"/ˈzɔrbəl/","senses":[{"definition":"An imaginary fixture.","translation":"выдуманный предмет, макет","example":"A zorble glows.","exampleTranslation":"Зорбл светится."}],"synonyms":["flimble"],"antonyms":[],"check":{"dictionaries":["one","two"],"ok":true}}`

const flimbleCard = `{"rank":2,"lemma":"flimble","senses":[{"definition":"A second fixture.","translation":"второй предмет"}],"synonyms":[],"antonyms":["zorble"]}`

func TestReadCards(t *testing.T) {
	t.Parallel()
	cards, err := ReadCards(strings.NewReader("\n" + zorbleCard + "\n\n" + flimbleCard + "\n"))
	if err != nil {
		t.Fatal(err)
	}
	if len(cards) != 2 || cards[0].Lemma != "Zorble" || *cards[0].PartOfSpeech != "noun" || cards[1].PartOfSpeech != nil || len(cards[1].Antonyms) != 1 ||
		*cards[0].IPA != "/ˈzɔrbəl/" || cards[1].IPA != nil {
		t.Fatalf("cards: %+v", cards)
	}
	// Сверка по словарям в карточку не попадает.
	if strings.Contains(string(cards[0].Senses), "dictionaries") {
		t.Fatalf("check leaked into senses: %s", cards[0].Senses)
	}
	// Часть речи у значения (решение Даши 07.12.2026) сохраняется в значении.
	dual, err := ReadCards(strings.NewReader(strings.Replace(flimbleCard, `"второй предмет"`, `"второй предмет","partOfSpeech":"adjective"`, 1)))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(dual[0].Senses), `"partOfSpeech":"adjective"`) {
		t.Fatalf("sense part of speech lost: %s", dual[0].Senses)
	}
	bad := map[string]string{
		"empty file":          "\n\n",
		"duplicate lemma":     zorbleCard + "\n" + strings.Replace(zorbleCard, `"Zorble"`, `"zorble"`, 1),
		"unknown field":       strings.Replace(flimbleCard, `"rank":2`, `"rank":2,"audioKey":"f"`, 1),
		"ipa without slashes": strings.Replace(flimbleCard, `"rank":2`, `"rank":2,"ipa":"flɪmbəl"`, 1),
		"empty ipa":           strings.Replace(flimbleCard, `"rank":2`, `"rank":2,"ipa":"//"`, 1),
		"ipa inner slash":     strings.Replace(flimbleCard, `"rank":2`, `"rank":2,"ipa":"/flɪm/bəl/"`, 1),
		"padded ipa":          strings.Replace(flimbleCard, `"rank":2`, `"rank":2,"ipa":"/ flɪmbəl/"`, 1),
		"sense audio key":     strings.Replace(flimbleCard, `"второй предмет"`, `"второй предмет","definitionAudioKey":"0000000000000000000000000000000000000000000000000000000000000000"`, 1),
		"no senses":           strings.Replace(flimbleCard, `"senses":[{"definition":"A second fixture.","translation":"второй предмет"}]`, `"senses":[]`, 1),
		"missing senses":      `{"rank":2,"lemma":"flimble","synonyms":[],"antonyms":[]}`,
		"sense extra field":   strings.Replace(flimbleCard, `"второй предмет"`, `"второй предмет","note":"x"`, 1),
		"empty definition":    strings.Replace(flimbleCard, `"A second fixture."`, `""`, 1),
		"null synonyms":       strings.Replace(flimbleCard, `"synonyms":[]`, `"synonyms":null`, 1),
		"missing antonyms":    strings.Replace(flimbleCard, `,"antonyms":["zorble"]`, ``, 1),
		"empty synonym":       strings.Replace(flimbleCard, `"synonyms":[]`, `"synonyms":[""]`, 1),
		"padded synonym":      strings.Replace(flimbleCard, `"synonyms":[]`, `"synonyms":[" flimble"]`, 1),
		"zero rank":           strings.Replace(flimbleCard, `"rank":2`, `"rank":0`, 1),
		"padded lemma":        strings.Replace(flimbleCard, `"flimble"`, `" flimble"`, 1),
		"empty part":          strings.Replace(zorbleCard, `"noun"`, `""`, 1),
		"short part":          strings.Replace(zorbleCard, `"noun"`, `"n."`, 1),
		"unknown part":        strings.Replace(zorbleCard, `"noun"`, `"Noun"`, 1),
		"empty sense part":    strings.Replace(flimbleCard, `"второй предмет"`, `"второй предмет","partOfSpeech":""`, 1),
		"short sense part":    strings.Replace(flimbleCard, `"второй предмет"`, `"второй предмет","partOfSpeech":"adj."`, 1),
		"two objects a line":  flimbleCard + " " + flimbleCard,
		"not json":            "rank,lemma",
	}
	for name, input := range bad {
		if _, err := ReadCards(strings.NewReader(input)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestImportCards(t *testing.T) {
	t.Parallel()
	pool := testdb.New(t)
	ctx := context.Background()
	_, err := pool.Exec(ctx, `INSERT INTO words (exam_id, lemma, rank, status) VALUES
		('gre', 'zorble', 1, 'approved'), ('gre', 'flimble', 2, 'draft'), ('toefl', 'plindle', 1, 'draft')`)
	if err != nil {
		t.Fatal(err)
	}
	cards, err := ReadCards(strings.NewReader(zorbleCard + "\n" + flimbleCard))
	if err != nil {
		t.Fatal(err)
	}
	read := func() string {
		t.Helper()
		var v string
		err := pool.QueryRow(ctx, `SELECT jsonb_agg(jsonb_build_object('lemma', lemma, 'status', status, 'pos', part_of_speech,
			'senses', senses, 'synonyms', synonyms, 'antonyms', antonyms, 'updated', updated_at) ORDER BY exam_id, rank)::text FROM words`).Scan(&v)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	before := read()
	// Слова нет в словаре экзамена — ошибка, и не записано ничего, даже карточки известных слов.
	plindle := strings.Replace(flimbleCard, `"flimble"`, `"plindle"`, 1)
	unknown, err := ReadCards(strings.NewReader(zorbleCard + "\n" + plindle))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ImportCards(ctx, pool, "gre", unknown); err == nil || !strings.Contains(err.Error(), "plindle") {
		t.Fatalf("unknown word: %v", err)
	}
	if _, err := ImportCards(ctx, pool, "sat", cards); err == nil {
		t.Fatal("unknown exam accepted")
	}
	if read() != before {
		t.Fatal("failed import changed words")
	}

	changed, err := ImportCards(ctx, pool, "gre", cards)
	if err != nil || changed != 2 {
		t.Fatalf("import: %d %v", changed, err)
	}
	var status, senses, pos, ipa string
	var synonyms []string
	err = pool.QueryRow(ctx, `SELECT status, senses::text, part_of_speech, synonyms, ipa FROM words WHERE lemma = 'zorble'`).Scan(&status, &senses, &pos, &synonyms, &ipa)
	if err != nil {
		t.Fatal(err)
	}
	if ipa != "/ˈzɔrbəl/" {
		t.Fatalf("zorble ipa %q", ipa)
	}
	// Одобренное слово не становится черновиком; lemma в файле с другим регистром находит то же слово.
	if status != "approved" || pos != "noun" || len(synonyms) != 1 || !strings.Contains(senses, "выдуманный предмет, макет") || strings.Contains(senses, "check") {
		t.Fatalf("zorble: %s %s %s %v", status, pos, senses, synonyms)
	}
	if err := pool.QueryRow(ctx, `SELECT status FROM words WHERE lemma = 'flimble'`).Scan(&status); err != nil || status != "draft" {
		t.Fatalf("draft stays draft: %s %v", status, err)
	}
	// Повтор — ноль изменений и те же метки времени.
	after := read()
	changed, err = ImportCards(ctx, pool, "gre", cards)
	if err != nil || changed != 0 || read() != after {
		t.Fatalf("repeat: %d %v", changed, err)
	}
	if _, err := ImportCards(ctx, pool, "gre", nil); err == nil {
		t.Fatal("empty import accepted")
	}
	// Транскрипция — содержимое карточки: новая заменяет старую, карточка без неё снимает её у слова.
	retold, err := ReadCards(strings.NewReader(strings.Replace(zorbleCard, `"/ˈzɔrbəl/"`, `"/ˈzɔːbəl/"`, 1)))
	if err != nil {
		t.Fatal(err)
	}
	if changed, err := ImportCards(ctx, pool, "gre", retold); err != nil || changed != 1 {
		t.Fatalf("new ipa: %d %v", changed, err)
	}
	bare, err := ReadCards(strings.NewReader(strings.Replace(zorbleCard, `"ipa":"/ˈzɔrbəl/",`, ``, 1)))
	if err != nil {
		t.Fatal(err)
	}
	if changed, err := ImportCards(ctx, pool, "gre", bare); err != nil || changed != 1 {
		t.Fatalf("no ipa: %d %v", changed, err)
	}
	var cleared *string
	if err := pool.QueryRow(ctx, `SELECT ipa FROM words WHERE lemma = 'zorble'`).Scan(&cleared); err != nil || cleared != nil {
		t.Fatalf("ipa after a card without it: %v %v", cleared, err)
	}
}
