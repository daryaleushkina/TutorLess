package wordlearn

import (
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/google/uuid"
)

// card — выдуманное слово для тестов: n задаёт id и тексты, pos — часть речи.
func card(n int, pos string) Card {
	lemma := fmt.Sprintf("zorb%c%c", 'a'+rune(n%26), 'a'+rune(n/26))
	return Card{
		ID: uuid.MustParse(fmt.Sprintf("d3f00000-0000-4000-8000-%012d", n)), Lemma: lemma, PartOfSpeech: pos,
		Senses: []Sense{{
			Definition: fmt.Sprintf("definition number %d", n), Translation: fmt.Sprintf("перевод%d, значение%d", n, n),
			Example: fmt.Sprintf("The %s stood near item %d.", lemma, n), ExampleTranslation: fmt.Sprintf("Тут стоял предмет%d рядом.", n),
		}},
		Synonyms: []string{fmt.Sprintf("syn%d", n)}, Antonyms: []string{},
	}
}

func cards(from, n int, pos string) []Card {
	out := make([]Card, 0, n)
	for i := range n {
		out = append(out, card(from+i, pos))
	}
	return out
}

func kinds(steps []Step, id uuid.UUID) []Kind {
	var out []Kind
	for _, s := range steps {
		if s.WordID == id {
			out = append(out, s.Kind)
		}
	}
	return out
}

func TestBuildOrderAndShape(t *testing.T) {
	t.Parallel()
	news, familiar := cards(1, 5, "adjective"), cards(10, 5, "adjective")
	pool := cards(20, 10, "adjective")
	words, steps := Build(news, familiar, pool, rand.New(rand.NewPCG(1, 2)), Options{})
	if len(words) != 10 {
		t.Fatalf("words = %d", len(words))
	}
	// Новое, знакомое, новое…: в начале занятия знакомство, но не пять подряд.
	for i, w := range words {
		if w.New != (i%2 == 0) {
			t.Fatalf("word %d new = %v", i, w.New)
		}
	}
	if steps[0].Kind != Intro {
		t.Fatalf("first step %v", steps[0].Kind)
	}
	for i, s := range steps {
		if s.Position != i {
			t.Fatalf("position %d at %d", s.Position, i)
		}
		if i > 0 && steps[i-1].WordID == s.WordID {
			t.Fatalf("steps %d and %d are of the same word", i-1, i)
		}
	}
	for i, w := range words {
		got := kinds(steps, w.ID)
		var want []Kind
		if w.New {
			want = []Kind{Intro, recognize[i%4], AssembleLetters, WriteMeaning, translate[i%3]}
		} else {
			want = []Kind{recognize[i%4], WriteMeaning, translate[i%3]}
		}
		if !slices.Equal(got, want) {
			t.Fatalf("word %d (%v) kinds %v, want %v", i, w.New, got, want)
		}
	}
	for _, s := range steps {
		checkStepShape(t, s, words)
	}
}

// checkStepShape — шаг можно пройти по своим же данным: верный ответ проходит проверку Check.
func checkStepShape(t *testing.T, s Step, words []Card) {
	t.Helper()
	i := slices.IndexFunc(words, func(w Card) bool { return w.ID == s.WordID })
	if i < 0 {
		t.Fatalf("step of unknown word %v", s)
	}
	w := words[i]
	var answer string
	switch s.Kind {
	case Intro, Speak:
		return
	case ChooseTranslation, ChooseDefinition, FillSentence, ChooseSynonym:
		if len(s.Options) != 4 || s.AnswerIndex == nil {
			t.Fatalf("choice step %+v", s)
		}
		seen := map[string]bool{}
		for _, o := range s.Options {
			if seen[Normalize(o)] {
				t.Fatalf("duplicate option in %+v", s)
			}
			seen[Normalize(o)] = true
		}
		answer = s.Options[*s.AnswerIndex]
		switch s.Kind {
		case ChooseTranslation:
			if answer != w.Senses[0].Translation || s.Prompt != w.Lemma {
				t.Fatalf("translation step %+v", s)
			}
		case FillSentence:
			if answer != w.Lemma || strings.Count(s.GapSentence, Gap) != 1 || strings.Contains(s.GapSentence, w.Lemma) {
				t.Fatalf("gap step %+v", s)
			}
		case ChooseSynonym:
			if !slices.Contains(w.Synonyms, answer) {
				t.Fatalf("synonym step %+v", s)
			}
		case ChooseDefinition:
			if answer != w.Senses[0].Definition {
				t.Fatalf("definition step %+v", s)
			}
		default:
			t.Fatalf("unexpected choice kind %v", s.Kind)
		}
	case AssembleLetters:
		if strings.Join(s.Letters, "") == w.Lemma || len(s.Letters) != len([]rune(w.Lemma)) {
			t.Fatalf("letters %+v", s)
		}
		answer = w.Lemma
	case WriteMeaning, Dictation, TranslateToEn:
		answer = w.Lemma
	case TranslateToRu:
		answer = s.Accepted[len(s.Accepted)-1]
	case AssemblePhrase:
		if len(s.Tiles) != len(s.TileOrder)+2 || slices.IsSorted(s.TileOrder) {
			t.Fatalf("phrase %+v", s)
		}
		parts := make([]string, 0, len(s.TileOrder))
		for _, k := range s.TileOrder {
			parts = append(parts, s.Tiles[k])
		}
		answer = strings.Join(parts, " ")
		if answer != strings.Join(PhraseTokens(w.Senses[0].ExampleTranslation), " ") {
			t.Fatalf("phrase answer %q", answer)
		}
	}
	if v, err := Check(s, answer); err != nil || v != Correct {
		t.Fatalf("own answer %q to %+v: %v %v", answer, s, v, err)
	}
}

func TestBuildWithoutAdjacentStepsWhenPossible(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ news, familiar int }{{5, 5}, {5, 0}, {0, 5}, {3, 2}, {2, 3}, {4, 5}, {1, 2}} {
		for seed := range uint64(20) {
			_, steps := Build(cards(1, c.news, "noun"), cards(10, c.familiar, "noun"), cards(20, 10, "noun"), rand.New(rand.NewPCG(seed, 7)), Options{})
			for i := 1; i < len(steps); i++ {
				if steps[i-1].WordID == steps[i].WordID {
					t.Fatalf("%d+%d seed %d: adjacent steps at %d", c.news, c.familiar, seed, i)
				}
			}
		}
	}
}

func TestBuildSkipsImpossibleSteps(t *testing.T) {
	t.Parallel()
	// Слово без синонимов, примера и с пробелом в лемме: ни вставить, ни подобрать синоним, ни собрать буквы,
	// ни фразу. Лишних вариантов нет — без «узнать» вообще.
	w := Card{ID: uuid.New(), Lemma: "bona fide", PartOfSpeech: "adjective", Senses: []Sense{{Definition: "genuine", Translation: "подлинный"}}}
	words, steps := Build([]Card{w}, nil, nil, rand.New(rand.NewPCG(3, 4)), Options{})
	if got := kinds(steps, words[0].ID); !slices.Equal(got, []Kind{Intro, WriteMeaning, TranslateToRu}) {
		t.Fatalf("lonely word kinds %v", got)
	}
	// Перевод без вариантов: «перевести на русский» невозможен, круг переходит к переводу на английский.
	odd := w
	odd.ID = uuid.New()
	odd.Senses = []Sense{{Definition: "genuine", Translation: ","}}
	if _, steps := Build([]Card{odd}, nil, nil, rand.New(rand.NewPCG(3, 4)), Options{}); !slices.Equal(kinds(steps, odd.ID), []Kind{Intro, WriteMeaning, TranslateToEn}) {
		t.Fatalf("translation without variants: %v", kinds(steps, odd.ID))
	}
	// С тремя другими словами «узнать» появляется, а вставка и синоним по-прежнему невозможны — круг идёт дальше.
	pool := cards(40, 3, "verb")
	_, steps = Build(nil, []Card{w}, pool, rand.New(rand.NewPCG(3, 4)), Options{})
	if got := kinds(steps, w.ID); !slices.Equal(got, []Kind{ChooseTranslation, WriteMeaning, TranslateToRu}) {
		t.Fatalf("familiar kinds %v", got)
	}
	// Слово с примером в другой форме (mitigated): вставка невозможна, круг переходит к синониму.
	m := card(50, "verb")
	m.Lemma = "mitigate"
	m.Senses[0].Example = "Trees mitigated the flood."
	words, steps = Build(nil, []Card{card(51, "verb"), card(52, "verb"), m}, cards(60, 5, "verb"), rand.New(rand.NewPCG(5, 6)), Options{})
	if got := kinds(steps, m.ID)[0]; got != ChooseSynonym {
		t.Fatalf("third familiar word starts with %v", got)
	}
	for _, s := range steps {
		checkStepShape(t, s, words)
	}
}

func TestBuildDistractors(t *testing.T) {
	t.Parallel()
	target := card(1, "verb")
	target.Lemma = "mitigate"
	target.Senses[0].Translation = "смягчать, ослаблять"
	target.Senses[0].Example = "Trees mitigate floods."
	target.Synonyms = []string{"alleviate"}
	// Синоним цели, слово с общим переводом и слово, у которого цель в синонимах, — тоже верные ответы: в
	// варианты они не идут. Слова той же части речи — первыми.
	alleviate := card(2, "verb")
	alleviate.Lemma = "alleviate"
	alleviate.Senses[0].Translation = "облегчать, смягчать"
	soothe := card(3, "verb")
	soothe.Lemma = "soothe"
	soothe.Synonyms = []string{"mitigate"}
	nouns := cards(20, 10, "noun")
	var nounValues []string
	for _, n := range nouns {
		nounValues = append(nounValues, n.Lemma, n.Senses[0].Translation, n.Senses[0].Definition)
	}
	others := append([]Card{alleviate, soothe}, cards(10, 3, "verb")...)
	others = append(others, nouns...)
	// Цель на месте i в занятии: круг «узнать» даёт перевод, определение, вставку и синоним.
	for i, kind := range recognize {
		familiar := append(cards(30, i, "verb"), target)
		for seed := range uint64(30) {
			words, steps := Build(nil, familiar, others, rand.New(rand.NewPCG(seed, 1)), Options{})
			k := slices.IndexFunc(steps, func(s Step) bool { return s.WordID == target.ID })
			s := steps[k]
			if s.Kind != kind {
				t.Fatalf("target at %d starts with %v, want %v", i, s.Kind, kind)
			}
			for _, o := range s.Options {
				if o == "alleviate" && kind != ChooseSynonym || o == "soothe" || o == alleviate.Senses[0].Translation {
					t.Fatalf("seed %d: conflicting option %q in %+v", seed, o, s)
				}
				if slices.Contains(nounValues, o) {
					t.Fatalf("seed %d: noun option %q while verbs are available", seed, o)
				}
			}
			checkStepShape(t, s, words)
		}
	}
}

func TestPhraseExtraTilesComeFromOtherExamples(t *testing.T) {
	t.Parallel()
	w := card(1, "noun")
	w.Senses[0].ExampleTranslation = "Его лаконичный ответ закончил разговор."
	pool := cards(10, 6, "noun")
	_, steps := Build(nil, []Card{card(2, "noun"), card(3, "noun"), w}, pool, rand.New(rand.NewPCG(9, 9)), Options{})
	i := slices.IndexFunc(steps, func(s Step) bool { return s.WordID == w.ID && s.Kind == AssemblePhrase })
	if i < 0 {
		t.Fatalf("no phrase step: %v", kinds(steps, w.ID))
	}
	s := steps[i]
	phrase := []string{"Его", "лаконичный", "ответ", "закончил", "разговор"}
	var extra []string
	for _, tile := range s.Tiles {
		if !slices.Contains(phrase, tile) {
			extra = append(extra, tile)
		}
	}
	if len(extra) != 2 || extra[0] == extra[1] {
		t.Fatalf("extra tiles %q", extra)
	}
	// Первое слово чужой фразы («Тут») с большой буквы выдало бы себя.
	if slices.Contains(extra, "Тут") {
		t.Fatalf("first word of another example among extra tiles %q", extra)
	}
}

func TestGapSentence(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		example, lemma, want string
		ok                   bool
	}{
		{"Laconic replies end talks.", "laconic", "___ replies end talks.", true},
		{"His reply was laconic.", "laconic", "His reply was ___.", true},
		{"Unlaconic is not a word, laconic is.", "laconic", "Unlaconic is not a word, ___ is.", true},
		{"The flood was mitigated.", "mitigate", "", false},
		{"Fill ___ here with laconic.", "laconic", "", false},
		{"", "laconic", "", false},
	} {
		got, ok := gapSentence(c.example, c.lemma)
		if got != c.want || ok != c.ok {
			t.Errorf("gap(%q) = %q %v", c.example, got, ok)
		}
	}
}

// Часть речи — у значения (решение Даши 07.12.2026): precipitate — глагол, второе значение — прилагательное.
// Вставка в предложение второго значения берёт лишние слова-прилагательные, а не глаголы, как у слова в целом.
func TestBuildDistractorsFollowSensePartOfSpeech(t *testing.T) {
	t.Parallel()
	target := card(1, "verb")
	target.Lemma = "precipitate"
	target.Senses = []Sense{
		{Definition: "to make something bad happen suddenly", Translation: "ускорять, вызывать"},
		{
			Definition: "done too quickly, without enough thought", Translation: "опрометчивый, поспешный", PartOfSpeech: "adjective",
			Example: "Her precipitate decision surprised everyone.", ExampleTranslation: "Её поспешное решение всех удивило.",
		},
	}
	target.Synonyms = nil
	verbs, adjectives := cards(10, 10, "verb"), cards(30, 10, "adjective")
	var verbLemmas []string
	for _, v := range verbs {
		verbLemmas = append(verbLemmas, v.Lemma)
	}
	// Цель третьей в занятии: круг «узнать» начинается со вставки.
	familiar := append(cards(50, 2, "adjective"), target)
	for seed := range uint64(30) {
		words, steps := Build(nil, familiar, append(slices.Clone(verbs), adjectives...), rand.New(rand.NewPCG(seed, 5)), Options{})
		s := steps[slices.IndexFunc(steps, func(s Step) bool { return s.WordID == target.ID })]
		if s.Kind != FillSentence || s.Sense == nil || *s.Sense != 1 {
			t.Fatalf("seed %d: want a gap in the second meaning, got %+v", seed, s)
		}
		for _, o := range s.Options {
			if slices.Contains(verbLemmas, o) {
				t.Fatalf("seed %d: verb %q in a gap for an adjective meaning: %+v", seed, o, s)
			}
		}
		checkStepShape(t, s, words)
	}
}

// У лишнего слова тоже смотрится значение: перевод и определение в вариантах — из его первого значения, и
// годится он, только если часть речи этого значения та же; слово-вариант в пропуск годится, если подходит
// любое его значение.
func TestBuildDistractorsUseCandidateSenses(t *testing.T) {
	t.Parallel()
	// Прилагательные со вторым значением-глаголом (как «humble» — скромный и унижать).
	dual := cards(10, 3, "adjective")
	var dualTranslations, dualLemmas []string
	for i := range dual {
		dual[i].Senses = append(dual[i].Senses, Sense{Definition: "to do a thing", Translation: fmt.Sprintf("делать%d", i), PartOfSpeech: "verb"})
		dualTranslations = append(dualTranslations, dual[i].Senses[0].Translation)
		dualLemmas = append(dualLemmas, dual[i].Lemma)
	}
	target := card(1, "verb")
	target.Synonyms = nil
	verbs := cards(30, 5, "verb")
	nouns := cards(40, 10, "noun")
	for seed := range uint64(30) {
		// Перевод глагола: варианты — переводы глаголов, а не первые (прилагательные) значения dual.
		words, steps := Build(nil, []Card{target}, append(append(slices.Clone(dual), verbs...), nouns...), rand.New(rand.NewPCG(seed, 6)), Options{})
		s := steps[slices.IndexFunc(steps, func(s Step) bool { return s.WordID == target.ID })]
		if s.Kind != ChooseTranslation {
			t.Fatalf("seed %d: first step %+v", seed, s)
		}
		for _, o := range s.Options {
			if slices.Contains(dualTranslations, o) {
				t.Fatalf("seed %d: adjective meaning %q among verb translations: %+v", seed, o, s)
			}
		}
		checkStepShape(t, s, words)
		// Вставка глагола без других глаголов: слова dual годятся — у каждого есть значение-глагол.
		familiar := append(cards(50, 2, "noun"), target)
		words, steps = Build(nil, familiar, append(slices.Clone(dual), nouns...), rand.New(rand.NewPCG(seed, 8)), Options{})
		s = steps[slices.IndexFunc(steps, func(s Step) bool { return s.WordID == target.ID })]
		if s.Kind != FillSentence {
			t.Fatalf("seed %d: want a gap, got %+v", seed, s)
		}
		for _, o := range s.Options {
			if o != target.Lemma && !slices.Contains(dualLemmas, o) {
				t.Fatalf("seed %d: option %q is not a word with a verb meaning: %+v", seed, o, s)
			}
		}
		checkStepShape(t, s, words)
	}
}

// Внешнее ревью 07.12.2026: вариант длиннее MaxAnswerRunes не уйдёт ответом — верный такой вариант снимает шаг,
// лишний такой вариант не берётся.
func TestBuildSkipsOptionsLongerThanAnAnswer(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("д", MaxAnswerRunes+1)
	target := card(1, "verb")
	target.Senses[0].Translation = long
	others := cards(10, 6, "verb")
	others[0].Senses[0].Definition = strings.Repeat("x", MaxAnswerRunes+1)
	for seed := range uint64(20) {
		_, steps := Build(nil, []Card{target}, others, rand.New(rand.NewPCG(seed, 9)), Options{})
		for _, s := range steps {
			if s.Kind == ChooseTranslation && s.WordID == target.ID {
				t.Fatalf("seed %d: translation choice with an over-long answer: %+v", seed, s)
			}
			for _, o := range s.Options {
				if utf8.RuneCountInString(o) > MaxAnswerRunes {
					t.Fatalf("seed %d: over-long option in %+v", seed, s.Kind)
				}
			}
		}
		// Определение цели обычное: шаг определения есть, длинное определение другого слова в нём не появилось.
		_, steps = Build(nil, append(cards(30, 1, "verb"), card(2, "verb")), others, rand.New(rand.NewPCG(seed, 10)), Options{})
		for _, s := range steps {
			for _, o := range s.Options {
				if utf8.RuneCountInString(o) > MaxAnswerRunes {
					t.Fatalf("seed %d: over-long distractor in %+v", seed, s.Kind)
				}
			}
		}
	}
}

// Внешнее ревью 07.12.2026, круг 3: фраза из 2–12 плашек, но длиннее ответа, не выдаётся.
func TestPhraseLongerThanAnAnswerIsSkipped(t *testing.T) {
	t.Parallel()
	w := card(1, "noun")
	w.Senses[0].ExampleTranslation = strings.Repeat("д", 300) + " " + strings.Repeat("ж", 300)
	// Слово третье в занятии: круг «перевести» начинается с фразы.
	familiar := append(cards(30, 2, "noun"), w)
	for seed := range uint64(10) {
		_, steps := Build(nil, familiar, cards(10, 6, "noun"), rand.New(rand.NewPCG(seed, 11)), Options{})
		for _, s := range steps {
			if s.Kind == AssemblePhrase && s.WordID == w.ID {
				t.Fatalf("seed %d: phrase step with an over-long answer: %d tiles", seed, len(s.Tiles))
			}
		}
		// Короткий пример у того же места даёт фразу: тест смотрит туда, куда нужно.
		short := familiar[2]
		short.Senses = []Sense{{Definition: "d", Translation: "т", Example: "A zorb.", ExampleTranslation: "Это зорб тут"}}
		_, steps = Build(nil, append(slices.Clone(familiar[:2]), short), cards(10, 6, "noun"), rand.New(rand.NewPCG(seed, 11)), Options{})
		if !slices.ContainsFunc(steps, func(s Step) bool { return s.Kind == AssemblePhrase && s.WordID == w.ID }) {
			t.Fatalf("seed %d: the control word got no phrase step", seed)
		}
	}
}

// Внешнее ревью 07.12.2026, круг 4: запятая внутри пояснения не рвёт вариант; вариант длиннее ответа не принимается,
// а без доступных вариантов шаг «перевести на русский» не выдаётся.
func TestTranslationVariantsRespectBracketsAndLength(t *testing.T) {
	t.Parallel()
	if got := Variants("смягчать (боль, страдание), облегчать"); !slices.Equal(got, []string{"смягчать", "облегчать"}) {
		t.Fatalf("variants %q", got)
	}
	w := card(1, "verb")
	w.Senses[0].Translation = strings.Repeat("д", MaxAnswerRunes+1) + ", ок"
	if got := translationList(w); !slices.Equal(got, []string{"ок"}) {
		t.Fatalf("accepted %q", got)
	}
	w.Senses[0].Translation = strings.Repeat("д", MaxAnswerRunes+1)
	b := builder{rnd: rand.New(rand.NewPCG(1, 1))}
	if _, ok := b.step(TranslateToRu, w); ok {
		t.Fatal("translate_to_ru with no answer that can be typed")
	}
}

// Внешнее ревью 07.12.2026, круг 4: определение синонима цели не идёт неверным вариантом — оно тоже верно.
func TestDefinitionChoiceSkipsSynonyms(t *testing.T) {
	t.Parallel()
	target := card(1, "verb")
	target.Synonyms = []string{"alleviate"}
	alleviate := card(2, "verb")
	alleviate.Lemma = "alleviate"
	reverse := card(3, "verb")
	reverse.Synonyms = []string{target.Lemma}
	others := append([]Card{alleviate, reverse}, cards(10, 3, "verb")...)
	// Цель второй в занятии: круг «узнать» начинается с определения.
	familiar := []Card{card(30, "verb"), target}
	for seed := range uint64(30) {
		_, steps := Build(nil, familiar, others, rand.New(rand.NewPCG(seed, 12)), Options{})
		s := steps[slices.IndexFunc(steps, func(s Step) bool { return s.WordID == target.ID })]
		if s.Kind != ChooseDefinition {
			t.Fatalf("seed %d: first step %v", seed, s.Kind)
		}
		for _, o := range s.Options {
			if o == alleviate.Senses[0].Definition || o == reverse.Senses[0].Definition {
				t.Fatalf("seed %d: a synonym's definition among wrong options: %q", seed, o)
			}
		}
	}
}

// Звук и микрофон (макет W9, решения Даши 09.12.2026): со звуком письменный шаг чередуется по словам — по значению
// или на слух, диктант — только у озвученного слова; с микрофоном последний шаг каждого слова — сказать вслух.
func TestBuildSoundAndMicrophone(t *testing.T) {
	t.Parallel()
	voiced := func(cs []Card) []Card {
		for i := range cs {
			cs[i].AudioKey = fmt.Sprintf("%064x", i+1)
		}
		return cs
	}
	news, familiar := voiced(cards(1, 4, "noun")), voiced(cards(10, 3, "noun"))
	pool := cards(20, 10, "noun")
	writeKind := func(steps []Step, id uuid.UUID) Kind {
		for _, s := range steps {
			if s.WordID == id && (s.Kind == WriteMeaning || s.Kind == Dictation) {
				return s.Kind
			}
		}
		return ""
	}

	words, steps := Build(news, familiar, pool, rand.New(rand.NewPCG(1, 2)), Options{Sound: true})
	for _, s := range steps {
		checkStepShape(t, s, words)
	}
	newIndex, familiarIndex := 0, 0
	for _, w := range words {
		got := writeKind(steps, w.ID)
		var want Kind
		if w.New {
			// Новые начинают с письма по значению, знакомые — с диктанта.
			want = map[bool]Kind{false: WriteMeaning, true: Dictation}[newIndex%2 == 1]
			newIndex++
		} else {
			want = map[bool]Kind{false: WriteMeaning, true: Dictation}[familiarIndex%2 == 0]
			familiarIndex++
		}
		if got != want {
			t.Errorf("%s (new %v): write step %s, want %s", w.Lemma, w.New, got, want)
		}
		if slices.Contains(kinds(steps, w.ID), Speak) {
			t.Errorf("%s: speak without microphone", w.Lemma)
		}
	}
	for _, s := range steps {
		if s.Kind != Dictation {
			continue
		}
		w := words[slices.IndexFunc(words, func(c Card) bool { return c.ID == s.WordID })]
		if s.Prompt != "" || s.Sense == nil || *s.Sense != 0 || !slices.Equal(s.Accepted, []string{w.Lemma}) {
			t.Errorf("dictation step %+v: the word must sound, not show", s)
		}
		if !s.Graded() {
			t.Errorf("dictation must be graded")
		}
	}

	// Без звука — только по значению; озвучки нет — тоже по значению, даже со звуком.
	for name, c := range map[string]struct {
		opts             Options
		news, familiar   []Card
		wantNoDictations bool
	}{
		"sound off":   {Options{}, news, familiar, true},
		"not voiced":  {Options{Sound: true}, cards(1, 4, "noun"), cards(10, 3, "noun"), true},
		"microphone":  {Options{Microphone: true}, news, familiar, true},
		"sound + mic": {Options{Sound: true, Microphone: true}, news, familiar, false},
	} {
		_, steps := Build(c.news, c.familiar, pool, rand.New(rand.NewPCG(3, 4)), c.opts)
		if has := slices.ContainsFunc(steps, func(s Step) bool { return s.Kind == Dictation }); has == c.wantNoDictations {
			t.Errorf("%s: dictation present = %v", name, has)
		}
	}

	words, steps = Build(news, familiar, pool, rand.New(rand.NewPCG(5, 6)), Options{Microphone: true})
	for _, w := range words {
		ks := kinds(steps, w.ID)
		if ks[len(ks)-1] != Speak || slices.Index(ks, Speak) != len(ks)-1 {
			t.Errorf("%s kinds %v: speak must be the last step, once", w.Lemma, ks)
		}
	}
	for _, s := range steps {
		if s.Kind != Speak {
			continue
		}
		w := words[slices.IndexFunc(words, func(c Card) bool { return c.ID == s.WordID })]
		if s.Graded() || s.Sense != nil || s.Prompt != w.Lemma || !slices.Equal(s.Accepted, []string{w.Lemma}) {
			t.Errorf("speak step %+v", s)
		}
	}
	// «Сказать» не оценивается: слово с верными ответами на все остальные шаги — выучено, хотя speak без ответа.
	var answers []Answer
	for _, s := range steps {
		if s.Graded() {
			answers = append(answers, Answer{Position: s.Position, Attempt: 1, Verdict: Correct})
		}
	}
	for id, r := range Results(words, steps, answers, nil) {
		if r != Learned {
			t.Errorf("word %s: %s, want learned", id, r)
		}
	}
}

// Сборка занятия из 10 слов с пулом 120 — цена на старт занятия (ревью s2b п. 25: выбор вариантов перемешивал и
// сортировал всех кандидатов на каждый шаг).
func BenchmarkBuild(b *testing.B) {
	pos := []string{"noun", "verb", "adjective", "adverb"}
	var all []Card
	for i := range 130 {
		all = append(all, cards(i*3+1, 1, pos[i%len(pos)])...)
	}
	news, familiar, pool := all[:5], all[5:10], all[10:]
	rnd := rand.New(rand.NewPCG(1, 2))
	b.ReportAllocs()
	for b.Loop() {
		Build(news, familiar, pool, rnd, Options{Sound: true})
	}
}
