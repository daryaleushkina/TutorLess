package wordlearn

import (
	"cmp"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

// Kind — вид шага занятия (макеты W3–W6, W10–W12, W14–W16, W18–W20).
type Kind string

const (
	Intro             Kind = "intro"
	ChooseTranslation Kind = "choose_translation"
	ChooseDefinition  Kind = "choose_definition"
	FillSentence      Kind = "fill_sentence"
	ChooseSynonym     Kind = "choose_synonym"
	AssembleLetters   Kind = "assemble_letters"
	WriteMeaning      Kind = "write_meaning"
	Dictation         Kind = "dictation"
	TranslateToRu     Kind = "translate_to_ru"
	TranslateToEn     Kind = "translate_to_en"
	AssemblePhrase    Kind = "assemble_phrase"
	Speak             Kind = "speak"
)

// Слов в занятии: до пяти новых и до пяти знакомых (решение Даши 07.12.2026: лимита новых в день нет, сколько
// занятий — столько новых).
const (
	MaxNew      = 5
	MaxFamiliar = 5
)

// Gap — пропуск в предложении шага fill_sentence.
const Gap = "___"

// Пределы, ради которых шаг пропускается: длинное слово из букв не собрать на экране телефона, длинную фразу
// из плашек — тоже.
const (
	lettersMin   = 3
	lettersMax   = 20
	phraseMin    = 2
	phraseMax    = 12
	extraTiles   = 2
	choiceCount  = 4
	staggerSteps = 2
)

// Sense — значение карточки; поля — как WordSense договора. PartOfSpeech пустая — как у слова.
type Sense struct {
	Definition         string `json:"definition"`
	Translation        string `json:"translation"`
	Example            string `json:"example,omitempty"`
	ExampleTranslation string `json:"exampleTranslation,omitempty"`
	PartOfSpeech       string `json:"partOfSpeech,omitempty"`
	// Ключи озвучки на момент старта: снимок занятия звучит так, как его начали, даже если звук потом переозвучат.
	DefinitionAudioKey string `json:"definitionAudioKey,omitempty"`
	ExampleAudioKey    string `json:"exampleAudioKey,omitempty"`
}

// Card — слово занятия: снимок карточки на момент старта, чтобы начатое занятие не менялось от правки словаря.
type Card struct {
	ID           uuid.UUID `json:"id"`
	Lemma        string    `json:"lemma"`
	PartOfSpeech string    `json:"partOfSpeech,omitempty"`
	IPA          string    `json:"ipa,omitempty"`
	AudioKey     string    `json:"audioKey,omitempty"`
	Senses       []Sense   `json:"senses"`
	Synonyms     []string  `json:"synonyms"`
	Antonyms     []string  `json:"antonyms"`
	New          bool      `json:"isNew"`
}

// Step — шаг занятия; поля и их смысл по видам — WordStep в api/openapi.yaml.
type Step struct {
	Position    int       `json:"position"`
	WordID      uuid.UUID `json:"wordId"`
	Kind        Kind      `json:"kind"`
	Sense       *int      `json:"sense,omitempty"`
	Prompt      string    `json:"prompt,omitempty"`
	GapSentence string    `json:"gapSentence,omitempty"`
	Options     []string  `json:"options,omitempty"`
	AnswerIndex *int      `json:"answerIndex,omitempty"`
	Letters     []string  `json:"letters,omitempty"`
	Accepted    []string  `json:"accepted,omitempty"`
	Tiles       []string  `json:"tiles,omitempty"`
	TileOrder   []int     `json:"tileOrder,omitempty"`
}

// Graded — шаг, на который отвечают. Знакомство только показывает карточку; «сказать вслух» распознаёт
// устройство, и неузнанное слово — не ошибка (макет W16), поэтому ни то ни другое не оценивается.
func (s Step) Graded() bool { return s.Kind != Intro && s.Kind != Speak }

// recognize — «узнать» по кругу; translate — «перевести» по кругу. Слово i начинает круг с i-го вида и берёт
// первый, который позволяет его карточка: так виды в занятии чередуются.
var (
	recognize = []Kind{ChooseTranslation, ChooseDefinition, FillSentence, ChooseSynonym}
	translate = []Kind{TranslateToRu, TranslateToEn, AssemblePhrase}
)

// Random — источник случайности занятия: лишние варианты, порядок вариантов, букв и плашек. В бою — crypto/rand
// (service), в тестах — *rand.Rand с постоянным зерном, чтобы прогон повторялся.
type Random interface {
	IntN(n int) int
	Shuffle(n int, swap func(i, j int))
	Perm(n int) []int
}

// Options — переключатели старта занятия (макет W9).
type Options struct {
	// Sound — звук включён: письменный шаг чередуется по словам — по значению или на слух (решение Даши 09.12.2026).
	Sound bool
	// Microphone — микрофон включён и устройство распознаёт речь: последний шаг каждого слова — сказать вслух.
	Microphone bool
}

// Build собирает занятие: порядок слов (новое, знакомое, новое…) и шаги. Новое слово: знакомство → «узнать» →
// собрать из букв → написать → «перевести» → сказать; знакомое: «узнать» → написать → «перевести» → сказать.
// Шаг, невозможный по карточке, пропускается. pool — другие одобренные слова экзамена для лишних вариантов.
func Build(news, familiar, pool []Card, rnd Random, opts Options) ([]Card, []Step) {
	words := make([]Card, 0, len(news)+len(familiar))
	byEar := make([]bool, 0, len(news)+len(familiar))
	for i := range max(len(news), len(familiar)) {
		if i < len(news) {
			c := news[i]
			c.New = true
			words = append(words, c)
			// На слух — каждое второе слово своей группы: новые начинают с письма по значению, знакомые — с диктанта,
			// чтобы и в занятии из одного нового и одного знакомого был и тот и другой шаг.
			byEar = append(byEar, i%2 == 1)
		}
		if i < len(familiar) {
			c := familiar[i]
			c.New = false
			words = append(words, c)
			byEar = append(byEar, i%2 == 0)
		}
	}
	b := builder{words: words, rnd: rnd, opts: opts}
	b.candidates = slices.Clone(words)
	for _, c := range pool {
		if !slices.ContainsFunc(b.candidates, func(w Card) bool { return w.ID == c.ID }) {
			b.candidates = append(b.candidates, c)
		}
	}
	plans := make([][]Step, len(words))
	for i, w := range words {
		plans[i] = b.plan(i, w, byEar[i])
	}
	return words, interleave(plans)
}

// interleave чередует шаги слов: шагу j слова i назначен такт i + 2j, и следующим берётся шаг с самым ранним
// тактом, но не того же слова, что только что; при равных тактах — слово, у которого шагов осталось больше,
// чтобы в конце занятия не остался хвост одного слова. Шаги одного слова идут через другие слова, а не подряд:
// повторение с промежутком запоминается лучше. Подряд они встают, только когда иначе нельзя.
func interleave(plans [][]Step) []Step {
	next := make([]int, len(plans))
	total := 0
	for _, p := range plans {
		total += len(p)
	}
	steps := make([]Step, 0, total)
	last := -1
	for len(steps) < total {
		best := -1
		key := func(i int) (int, int) { return i + staggerSteps*next[i], len(plans[i]) - next[i] }
		for i := range plans {
			if next[i] == len(plans[i]) || (i == last && hasOther(plans, next, i)) {
				continue
			}
			if best < 0 {
				best = i
				continue
			}
			tick, left := key(i)
			bestTick, bestLeft := key(best)
			if cmp.Or(cmp.Compare(tick, bestTick), cmp.Compare(bestLeft, left)) < 0 {
				best = i
			}
		}
		step := plans[best][next[best]]
		step.Position = len(steps)
		steps = append(steps, step)
		next[best]++
		last = best
	}
	return steps
}

// hasOther — есть ли шаги у слов, кроме i.
func hasOther(plans [][]Step, next []int, i int) bool {
	for j := range plans {
		if j != i && next[j] < len(plans[j]) {
			return true
		}
	}
	return false
}

type builder struct {
	words      []Card
	candidates []Card
	rnd        Random
	opts       Options
}

func (b *builder) plan(i int, w Card, byEar bool) []Step {
	var steps []Step
	if w.New {
		steps = append(steps, Step{WordID: w.ID, Kind: Intro})
	}
	if s, ok := b.firstOf(recognize, i, w); ok {
		steps = append(steps, s)
	}
	if w.New {
		if s, ok := b.letters(w); ok {
			steps = append(steps, s)
		}
	}
	// Диктант — только у озвученного слова: без звука слова писать на слух нечего.
	if b.opts.Sound && byEar && w.AudioKey != "" {
		steps = append(steps, Step{WordID: w.ID, Kind: Dictation, Sense: new(0), Accepted: []string{w.Lemma}})
	} else {
		steps = append(steps, Step{WordID: w.ID, Kind: WriteMeaning, Sense: new(0), Prompt: w.Senses[0].Translation, Accepted: []string{w.Lemma}})
	}
	if s, ok := b.firstOf(translate, i, w); ok {
		steps = append(steps, s)
	}
	if b.opts.Microphone {
		// accepted — что устройство должно услышать; шаг не оценивается, ключ нужен экрану W15–W16.
		steps = append(steps, Step{WordID: w.ID, Kind: Speak, Prompt: w.Lemma, Accepted: []string{w.Lemma}})
	}
	return steps
}

func (b *builder) firstOf(kinds []Kind, i int, w Card) (Step, bool) {
	for k := range kinds {
		if s, ok := b.step(kinds[(i+k)%len(kinds)], w); ok {
			return s, true
		}
	}
	return Step{}, false
}

func (b *builder) step(kind Kind, w Card) (Step, bool) {
	switch kind {
	case ChooseTranslation:
		mine := translationSet(w)
		return b.choice(w, kind, 0, w.Lemma, "", w.Senses[0].Translation, func(c Card) string { return c.Senses[0].Translation },
			func(c Card) bool { return overlaps(mine, translationSet(c)) }, firstSenseIs(partOfSpeech(w, 0)))
	case ChooseDefinition:
		// Определение синонима подходит и цели (mitigate и alleviate): такой «неверный» вариант был бы верным.
		return b.choice(w, kind, 0, w.Lemma, "", w.Senses[0].Definition, func(c Card) string { return c.Senses[0].Definition },
			func(c Card) bool { return synonymous(w, c, w.Lemma) }, firstSenseIs(partOfSpeech(w, 0)))
	case FillSentence:
		for i, s := range w.Senses {
			if gap, ok := gapSentence(s.Example, w.Lemma); ok {
				return b.choice(w, kind, i, "", gap, w.Lemma, func(c Card) string { return c.Lemma },
					func(c Card) bool { return synonymous(w, c, w.Lemma) }, someSenseIs(partOfSpeech(w, i)))
			}
		}
		return Step{}, false
	case ChooseSynonym:
		if len(w.Synonyms) == 0 {
			return Step{}, false
		}
		answer := w.Synonyms[b.rnd.IntN(len(w.Synonyms))]
		return b.choice(w, kind, 0, w.Lemma, "", answer, func(c Card) string { return c.Lemma },
			func(c Card) bool { return synonymous(w, c, answer) }, someSenseIs(partOfSpeech(w, 0)))
	case TranslateToRu:
		// Перевод из одних знаков («,») вариантов не даёт: принимать нечего, шаг не выдаётся.
		accepted := translationList(w)
		return Step{WordID: w.ID, Kind: kind, Prompt: w.Lemma, Accepted: accepted}, len(accepted) > 0
	case TranslateToEn:
		return Step{WordID: w.ID, Kind: kind, Sense: new(0), Prompt: w.Senses[0].Translation, Accepted: []string{w.Lemma}}, true
	case AssemblePhrase:
		return b.phrase(w)
	case Intro, AssembleLetters, WriteMeaning, Dictation, Speak:
	}
	return Step{}, false
}

// choice — шаг с четырьмя вариантами: верный и три лишних из других слов, сначала той же части речи (same).
// conflict отсекает слово, которое тоже было бы верным ответом (синоним, общий перевод).
//
// Вариант длиннее MaxAnswerRunes не уйдёт ответом (WordAnswer.value, Check): такой верный вариант — шаг не выдаётся,
// такой лишний — не берётся. Карточка допускает значения до 4096 знаков, ответ — до 512.
func (b *builder) choice(w Card, kind Kind, sense int, prompt, gap, answer string, value func(Card) string, conflict, same func(Card) bool) (Step, bool) {
	if utf8.RuneCountInString(answer) > MaxAnswerRunes {
		return Step{}, false
	}
	options := []string{answer}
	seen := []string{Normalize(answer)}
	// Кандидаты делятся на «та же часть речи» и прочие одним проходом (same — по разу на кандидата), случайный
	// порядок внутри группы — ленивым тасованием Фишера — Йетса: случайных чисел столько, сколько кандидатов
	// просмотрено, а не перемешивание и сортировка всех на каждый шаг (ревью s2b п. 25: 25,7 → 4,1 тыс. аллокаций).
	var groups [2][]int
	for k, c := range b.candidates {
		if same(c) {
			groups[0] = append(groups[0], k)
		} else {
			groups[1] = append(groups[1], k)
		}
	}
	for _, g := range groups {
		for i := 0; i < len(g) && len(options) < choiceCount; i++ {
			j := i + b.rnd.IntN(len(g)-i)
			g[i], g[j] = g[j], g[i]
			c := b.candidates[g[i]]
			if c.ID == w.ID || (conflict != nil && conflict(c)) {
				continue
			}
			v := value(c)
			if v == "" || utf8.RuneCountInString(v) > MaxAnswerRunes {
				continue
			}
			norm := Normalize(v)
			if slices.Contains(seen, norm) {
				continue
			}
			options = append(options, v)
			seen = append(seen, norm)
		}
	}
	if len(options) < choiceCount {
		return Step{}, false
	}
	b.rnd.Shuffle(len(options), func(i, j int) { options[i], options[j] = options[j], options[i] })
	s := Step{WordID: w.ID, Kind: kind, Sense: new(sense), Prompt: prompt, GapSentence: gap, Options: options, AnswerIndex: new(slices.Index(options, answer))}
	return s, true
}

// partOfSpeech — часть речи значения i: своя у значения, иначе общая у слова (решение Даши 07.12.2026: часть
// речи — у значения; precipitate — глагол, второе значение — прилагательное).
func partOfSpeech(w Card, i int) string {
	if p := w.Senses[i].PartOfSpeech; p != "" {
		return p
	}
	return w.PartOfSpeech
}

// firstSenseIs — годится ли слово лишним переводом или определением: варианты берутся из его первого значения,
// и часть речи нужна именно у него.
func firstSenseIs(pos string) func(Card) bool {
	want := Normalize(pos)
	return func(c Card) bool { return Normalize(partOfSpeech(c, 0)) == want }
}

// someSenseIs — годится ли слово лишним вариантом-словом (пропуск, синоним): слово встаёт в предложение, если
// так употребляется хотя бы одно его значение.
func someSenseIs(pos string) func(Card) bool {
	want := Normalize(pos)
	return func(c Card) bool {
		for i := range c.Senses {
			if Normalize(partOfSpeech(c, i)) == want {
				return true
			}
		}
		return false
	}
}

func (b *builder) letters(w Card) (Step, bool) {
	runes := []rune(strings.ToLower(w.Lemma))
	if len(runes) < lettersMin || len(runes) > lettersMax || slices.ContainsFunc(runes, func(r rune) bool { return !unicode.IsLetter(r) }) {
		return Step{}, false
	}
	shuffled := slices.Clone(runes)
	// Перемешанные буквы не должны сложиться в само слово; у слова из одинаковых букв другого порядка нет.
	for range 10 {
		b.rnd.Shuffle(len(shuffled), func(i, j int) { shuffled[i], shuffled[j] = shuffled[j], shuffled[i] })
		if !slices.Equal(shuffled, runes) {
			break
		}
	}
	letters := make([]string, 0, len(shuffled))
	for _, r := range shuffled {
		letters = append(letters, string(r))
	}
	return Step{WordID: w.ID, Kind: AssembleLetters, Sense: new(0), Prompt: w.Senses[0].Translation, Letters: letters, Accepted: []string{string(runes)}}, true
}

// phrase — перевод примера из плашек и двух лишних плашек из чужих примеров (их видно по экрану W20: лишние
// нужны, чтобы не угадывать по количеству).
func (b *builder) phrase(w Card) (Step, bool) {
	for i, s := range w.Senses {
		if s.Example == "" || s.ExampleTranslation == "" {
			continue
		}
		tokens := PhraseTokens(s.ExampleTranslation)
		// Ответ — плашки через пробел; длиннее MaxAnswerRunes его не отправить (WordAnswer.value, Check).
		if len(tokens) < phraseMin || len(tokens) > phraseMax || utf8.RuneCountInString(strings.Join(tokens, " ")) > MaxAnswerRunes {
			continue
		}
		seen := make([]string, 0, len(tokens)+extraTiles)
		for _, t := range tokens {
			seen = append(seen, Normalize(t))
		}
		var extras []string
		others := slices.Clone(b.candidates)
		b.rnd.Shuffle(len(others), func(i, j int) { others[i], others[j] = others[j], others[i] })
	collect:
		for _, c := range others {
			if c.ID == w.ID {
				continue
			}
			for _, cs := range c.Senses {
				other := PhraseTokens(cs.ExampleTranslation)
				// Первое слово чужой фразы — с большой буквы и выдало бы себя.
				for _, t := range other[min(1, len(other)):] {
					if utf8.RuneCountInString(t) < 2 || slices.Contains(seen, Normalize(t)) {
						continue
					}
					extras = append(extras, t)
					seen = append(seen, Normalize(t))
					if len(extras) == extraTiles {
						break collect
					}
					// Не больше одной лишней плашки из одного слова: две подряд из одной фразы читаются вместе.
					continue collect
				}
			}
		}
		if len(extras) < extraTiles {
			return Step{}, false
		}
		tiles := append(slices.Clone(tokens), extras...)
		var shuffled []string
		var order []int
		// Плашки фразы в банке не должны стоять в её порядке, даже вперемешку с лишними: тогда собирать нечего.
		for range 10 {
			shuffled, order = shuffleTiles(tiles, len(tokens), b.rnd)
			if !slices.IsSorted(order) {
				break
			}
		}
		return Step{WordID: w.ID, Kind: AssemblePhrase, Sense: new(i), Prompt: s.Example, Tiles: shuffled, TileOrder: order}, true
	}
	return Step{}, false
}

// shuffleTiles перемешивает плашки; order[k] — где теперь k-я плашка фразы (первые n из tiles).
func shuffleTiles(tiles []string, n int, rnd Random) (shuffled []string, order []int) {
	perm := rnd.Perm(len(tiles))
	shuffled = make([]string, len(tiles))
	order = make([]int, n)
	for to, from := range perm {
		shuffled[to] = tiles[from]
		if from < n {
			order[from] = to
		}
	}
	return shuffled, order
}

// tilePunctuation — что срезается с краёв плашки: знаки препинания на плашках подсказали бы конец фразы.
const tilePunctuation = `.,;:!?…"«»“”„()—–`

// PhraseTokens — плашки фразы: слова по пробелам без знаков препинания по краям.
func PhraseTokens(s string) []string {
	var out []string
	for f := range strings.FieldsSeq(s) {
		if t := strings.Trim(f, tilePunctuation); t != "" {
			out = append(out, t)
		}
	}
	return out
}

var parenthetical = regexp.MustCompile(`\([^)]*\)`)

// Variants — варианты перевода значения: через запятую или точку с запятой; пояснение в скобках в ответ не
// входит («смягчать (боль)» принимается как «смягчать»).
func Variants(translation string) []string {
	var out []string
	// Делитель — запятая или точка с запятой вне скобок: пояснение «смягчать (боль, страдание)» не рвётся пополам.
	depth := 0
	parts := strings.FieldsFunc(translation, func(r rune) bool {
		switch r {
		case '(':
			depth++
		case ')':
			depth = max(depth-1, 0)
		}
		return depth == 0 && (r == ',' || r == ';')
	})
	for _, part := range parts {
		v := strings.Join(strings.Fields(parenthetical.ReplaceAllString(part, " ")), " ")
		if v == "" {
			v = strings.Join(strings.Fields(part), " ")
		}
		if v != "" && !slices.ContainsFunc(out, func(o string) bool { return Normalize(o) == Normalize(v) }) {
			out = append(out, v)
		}
	}
	return out
}

// translationList — все варианты перевода всех значений: «перевести на русский» принимает любой.
func translationList(w Card) []string {
	var out []string
	for _, s := range w.Senses {
		for _, v := range Variants(s.Translation) {
			// Вариант длиннее ответа не набрать (WordAnswer.value): «почти верно» требовало бы переписать его целиком.
			if utf8.RuneCountInString(v) > MaxAnswerRunes {
				continue
			}
			if !slices.ContainsFunc(out, func(o string) bool { return Normalize(o) == Normalize(v) }) {
				out = append(out, v)
			}
		}
	}
	return out
}

func translationSet(w Card) []string {
	list := translationList(w)
	out := make([]string, 0, len(list))
	for _, v := range list {
		out = append(out, Normalize(v))
	}
	return out
}

func overlaps(a, b []string) bool {
	return slices.ContainsFunc(a, func(x string) bool { return slices.Contains(b, x) })
}

// synonymous — другое слово тоже подошло бы как ответ: оно в синонимах цели, цель или ответ — в его синонимах.
func synonymous(target, other Card, answer string) bool {
	has := func(list []string, s string) bool {
		return slices.ContainsFunc(list, func(x string) bool { return Normalize(x) == Normalize(s) })
	}
	return has(target.Synonyms, other.Lemma) || has(other.Synonyms, target.Lemma) || has(other.Synonyms, answer) ||
		Normalize(other.Lemma) == Normalize(answer)
}

// gapSentence заменяет слово в примере пропуском. Пример написан со словом в словарной форме; если там другая
// форма (mitigated), вставить слово нельзя — шаг пропускается.
func gapSentence(example, lemma string) (string, bool) {
	if example == "" || strings.Contains(example, Gap) {
		return "", false
	}
	re := regexp.MustCompile(`(?i)(^|[^\p{L}])(` + regexp.QuoteMeta(lemma) + `)([^\p{L}]|$)`)
	m := re.FindStringSubmatchIndex(example)
	if m == nil {
		return "", false
	}
	return example[:m[4]] + Gap + example[m[5]:], true
}
