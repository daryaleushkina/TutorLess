// Package wordlearn — правила режима «Учить слова» без базы: проверка ответа, состав и порядок шагов занятия,
// оценка слова и расписание повторений FSRS. Те же правила проверки повторяют клиенты: общий набор примеров —
// api/conformance/word-answers.json.
package wordlearn

import (
	"errors"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Verdict — проверка ответа сервером.
type Verdict string

const (
	Correct Verdict = "correct"
	// Almost — «почти верно»: одна правка до верного слова. Не засчитывается, слово возвращается в занятии.
	Almost Verdict = "almost"
	Wrong  Verdict = "wrong"
)

// almostMinRunes — с какой длины верного слова одна опечатка считается «почти верно»: в коротком слове одна
// буква меняет слово целиком (cat — car), это уже другой ответ.
const almostMinRunes = 5

// MaxAnswerRunes — предел ответа; длиннее фраза из плашек не бывает.
const MaxAnswerRunes = 512

// ErrBadAnswer — ответ не может прийти от честного клиента: вариант не из списка, буквы не те, ответ на
// знакомство. Это неверный ввод (400), а не ошибка человека.
var ErrBadAnswer = errors.New("answer does not fit the step")

// Normalize — форма ответа для сравнения. Её повторяют клиенты: Unicode NFC, нижний регистр, «ё» как «е»,
// типографские апострофы и дефисы как ASCII, любые пробелы — один пробел, по краям без пробелов и концевой
// пунктуации. Клавиатура iPhone сама ставит «’» вместо «'», а точку в конце человек ставит машинально — это не
// ошибка в слове.
func Normalize(s string) string {
	s = strings.ToLower(norm.NFC.String(s))
	s = strings.Map(func(r rune) rune {
		switch r {
		case 'ё':
			return 'е'
		case '’', '‘', 'ʼ':
			return '\''
		case '‐', '‑':
			return '-'
		}
		if unicode.IsSpace(r) {
			return ' '
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	return strings.TrimFunc(s, func(r rune) bool { return r == ' ' || strings.ContainsRune(edgePunctuation, r) })
}

// edgePunctuation — что срезается по краям ответа.
const edgePunctuation = `.,;:!?…"«»“”„`

// distance — расстояние Дамерау–Левенштейна в варианте «оптимального выравнивания строк»: вставка, удаление,
// замена и перестановка соседних букв. Для вопроса «ровно одна правка?» он совпадает с полным вариантом.
func distance(a, b []rune) int {
	prev2 := make([]int, len(b)+1)
	prev := make([]int, len(b)+1)
	cur := make([]int, len(b)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(a); i++ {
		cur[0] = i
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
			if i > 1 && j > 1 && a[i-1] == b[j-2] && a[i-2] == b[j-1] {
				cur[j] = min(cur[j], prev2[j-2]+1)
			}
		}
		prev2, prev, cur = prev, cur, prev2
	}
	return prev[len(b)]
}

// Check проверяет ответ на шаг. Пустой ответ — «Не знаю», он неверный. ErrBadAnswer — ответ не из этого шага.
func Check(s Step, value string) (Verdict, error) {
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > MaxAnswerRunes ||
		strings.ContainsFunc(value, func(r rune) bool { return unicode.IsControl(r) && !unicode.IsSpace(r) }) {
		return "", ErrBadAnswer
	}
	switch s.Kind {
	case Intro, Speak:
		// Знакомство и «сказать вслух» не проверяются: «выучено» — только по ответам на задания (PRODUCT.md,
		// «Словарь»), а речь распознаёт устройство, и неузнанное слово — не ошибка (макет W16).
		return "", ErrBadAnswer
	case ChooseTranslation, ChooseDefinition, FillSentence, ChooseSynonym:
		return checkChoice(s, value)
	case AssembleLetters:
		return checkLetters(s, value)
	case AssemblePhrase:
		return checkPhrase(s, value)
	case WriteMeaning, Dictation, TranslateToRu, TranslateToEn:
		return checkTyped(s.Accepted, value), nil
	}
	return "", ErrBadAnswer
}

func checkChoice(s Step, value string) (Verdict, error) {
	if value == "" {
		return Wrong, nil
	}
	i := slices.Index(s.Options, value)
	if i < 0 || s.AnswerIndex == nil {
		return "", ErrBadAnswer
	}
	if i == *s.AnswerIndex {
		return Correct, nil
	}
	return Wrong, nil
}

func checkLetters(s Step, value string) (Verdict, error) {
	if value == "" {
		return Wrong, nil
	}
	// Собрать можно только из выданных букв и только целиком: кнопка «Проверить» ждёт все ячейки.
	got := []rune(value)
	want := make([]rune, 0, len(s.Letters))
	for _, l := range s.Letters {
		want = append(want, []rune(l)...)
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		return "", ErrBadAnswer
	}
	for _, a := range s.Accepted {
		if Normalize(a) == Normalize(value) {
			return Correct, nil
		}
	}
	return Wrong, nil
}

func checkPhrase(s Step, value string) (Verdict, error) {
	if value == "" {
		return Wrong, nil
	}
	// Ответ — выбранные плашки через один пробел; плашку нельзя взять дважды.
	left := slices.Clone(s.Tiles)
	for token := range strings.SplitSeq(value, " ") {
		i := slices.Index(left, token)
		if i < 0 {
			return "", ErrBadAnswer
		}
		left = slices.Delete(left, i, i+1)
	}
	want := make([]string, 0, len(s.TileOrder))
	for _, i := range s.TileOrder {
		if i < 0 || i >= len(s.Tiles) {
			return "", ErrBadAnswer
		}
		want = append(want, s.Tiles[i])
	}
	if Normalize(value) == Normalize(strings.Join(want, " ")) {
		return Correct, nil
	}
	return Wrong, nil
}

// checkTyped — ответ с клавиатуры: верный — совпадает с одним из принятых; «почти верно» — одна правка до
// принятого слова длиной от пяти букв.
func checkTyped(accepted []string, value string) Verdict {
	got := Normalize(value)
	if got == "" {
		return Wrong
	}
	for _, a := range accepted {
		if Normalize(a) == got {
			return Correct
		}
	}
	gotRunes := []rune(got)
	for _, a := range accepted {
		want := []rune(Normalize(a))
		if len(want) >= almostMinRunes && distance(gotRunes, want) == 1 {
			return Almost
		}
	}
	return Wrong
}
