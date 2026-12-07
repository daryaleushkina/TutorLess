// Package mock — правила пробника GRE без базы: части и их лимиты, маршрут ко второй секции, пересчёт числа
// верных в 130–170 с диапазоном и перцентилями, когда балл не показывать (docs/SCORING.md). Обработчики
// (internal/service) читают и пишут базу вокруг этих правил; таблицы пересчёта и перцентилей приходят из базы.
package mock

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// Part — часть пробника. Порядок как на карте частей (макет X2): эссе, Verbal 1–2, Quant 1–2.
type Part string

const (
	Essay   Part = "essay"
	Verbal1 Part = "verbal1"
	Verbal2 Part = "verbal2"
	Quant1  Part = "quant1"
	Quant2  Part = "quant2"
)

// Order — все части в порядке прохождения.
var Order = []Part{Essay, Verbal1, Verbal2, Quant1, Quant2}

// Scope — что проходит человек: весь пробник, только эссе или одну меру целиком (обе секции — иначе балла нет,
// docs/SCORING.md, §6; «одна секция» из 12 вопросов балла не даёт и не предлагается — сводка Даше 07.12.2026).
type Scope string

const (
	Full       Scope = "full"
	EssayOnly  Scope = "essay"
	VerbalOnly Scope = "verbal"
	QuantOnly  Scope = "quant"
)

// Parts — части охвата в порядке прохождения; неизвестный охват — ошибка.
func Parts(s Scope) ([]Part, error) {
	switch s {
	case Full:
		return slices.Clone(Order), nil
	case EssayOnly:
		return []Part{Essay}, nil
	case VerbalOnly:
		return []Part{Verbal1, Verbal2}, nil
	case QuantOnly:
		return []Part{Quant1, Quant2}, nil
	default:
		return nil, fmt.Errorf("unknown scope %q", s)
	}
}

// TimeLimit — время части как на экзамене: эссе 30 мин, Verbal 18 и 23, Quant 21 и 26 (ETS, Test Structure).
func TimeLimit(p Part) time.Duration {
	switch p {
	case Essay:
		return 30 * time.Minute
	case Verbal1:
		return 18 * time.Minute
	case Verbal2:
		return 23 * time.Minute
	case Quant1:
		return 21 * time.Minute
	case Quant2:
		return 26 * time.Minute
	default:
		return 0
	}
}

// Questions — число вопросов секции: 12 в первой, 15 во второй; у эссе вопросов нет.
func Questions(p Part) int {
	switch p {
	case Verbal1, Quant1:
		return 12
	case Verbal2, Quant2:
		return 15
	default:
		return 0
	}
}

// MeasureOf — мера секции; у эссе меры нет.
func MeasureOf(p Part) (training.Section, bool) {
	switch p {
	case Verbal1, Verbal2:
		return training.Verbal, true
	case Quant1, Quant2:
		return training.Quant, true
	default:
		return "", false
	}
}

// First — первая ли это секция меры (по ней выбирается вторая).
func First(p Part) bool { return p == Verbal1 || p == Quant1 }

// Second — вторая секция той же меры.
func Second(p Part) Part {
	switch p {
	case Verbal1:
		return Verbal2
	case Quant1:
		return Quant2
	default:
		return ""
	}
}

// Stage — ступень в раскладке формы: первая секция и три варианта второй.
type Stage string

const (
	S1     Stage = "s1"
	Easy   Stage = "easy"
	Medium Stage = "medium"
	Hard   Stage = "hard"
)

// Route — вариант второй секции по числу верных в первой (пропуск — неверно). Пороги совпадают с таблицей
// POWERPREP 1, чтобы пересчёт шёл без экстраполяции (docs/SCORING.md, §1): Quant ≥ 8 — hard, 4–7 — medium;
// Verbal ≥ 9 — hard, 5–8 — medium; меньше — easy.
func Route(m training.Section, s1Correct int) Stage {
	hard, medium := 9, 5
	if m == training.Quant {
		hard, medium = 8, 4
	}
	switch {
	case s1Correct >= hard:
		return Hard
	case s1Correct >= medium:
		return Medium
	default:
		return Easy
	}
}

// Scale — таблица пересчёта одной версии: мера → ступень второй секции → верных из 27 → балл; и полуширина
// 80-процентного диапазона до калибровки.
type Scale struct {
	ID        string
	HalfWidth map[training.Section]int
	Table     map[training.Section]map[Stage]map[int]int
}

// Estimate — примерный балл меры: диапазон крупно, точка мелко (решение Даши 06.10.2026).
type Estimate struct {
	Point, Low, High int
}

// ErrNoConversion — в таблице нет такой суммы на этой ступени. Маршрут и таблица согласованы, поэтому это
// поломка данных, а не ответ человеку.
var ErrNoConversion = errors.New("no conversion for this raw score")

// Estimate — балл меры по ступени второй секции и сумме верных за обе секции.
func (s Scale) Estimate(m training.Section, tier Stage, raw int) (Estimate, error) {
	point, ok := s.Table[m][tier][raw]
	if !ok {
		return Estimate{}, fmt.Errorf("%w: %s %s %d in scale %s", ErrNoConversion, m, tier, raw, s.ID)
	}
	half := max(s.HalfWidth[m], FloorHalfWidth(m, point))
	return Estimate{Point: point, Low: max(130, point-half), High: min(170, point+half)}, nil
}

// csem — условная стандартная ошибка ETS по баллам 130, 135 … 170 (Reliability and SEM, Table 4C).
var csem = map[training.Section][9]float64{
	training.Verbal: {4.3, 3.9, 3.3, 2.9, 2.7, 2.5, 2.5, 2.6, 1.7},
	training.Quant:  {4.2, 3.6, 3.0, 2.8, 2.7, 2.6, 2.7, 2.5, 1.2},
}

// FloorHalfWidth — предел ETS: даже идеальный пробник предсказывает балл с ошибкой не меньше SEM разности двух
// измерений, ≈ √2·CSEM; полуширина 80 % — ⌈1,28·√2·CSEM⌉, между точками таблицы — линейно (docs/SCORING.md, §3).
// Диапазон не бывает уже этого предела, даже после калибровки.
func FloorHalfWidth(m training.Section, score int) int {
	table := csem[m]
	score = min(max(score, 130), 170)
	i := min((score-130)/5, len(table)-2)
	frac := float64(score-130-5*i) / 5
	v := table[i] + (table[i+1]-table[i])*frac
	// Округление до сотых убирает хвост двоичной арифметики: 1,28·√2·CSEM на точке таблицы не должен давать
	// лишнюю единицу из-за 5,0000000001.
	return int(math.Ceil(math.Round(1.28*math.Sqrt2*v*100) / 100))
}

// Percentiles — издание таблицы перцентилей ETS: мера → балл → перцентиль; nil — пустая ячейка ETS («< 1»).
type Percentiles struct {
	Edition string
	Table   map[training.Section]map[int]*int
}

// Percentile — перцентиль балла и есть ли он в таблице.
func (p Percentiles) Percentile(m training.Section, score int) (value *int, ok bool) {
	value, ok = p.Table[m][score]
	return value, ok
}

// Response — ответ на вопрос секции для правил балла.
type Response struct {
	Answered  bool
	Correct   bool
	OptionIDs []string
	ElapsedMs *int
}

// Withheld — почему шкальный балл меры не показан (docs/SCORING.md, §6). Пусто — показан.
type Withheld string

const (
	// BothSectionsNeeded — пройдена одна секция меры или попытка брошена до конца второй.
	BothSectionsNeeded Withheld = "both_sections_needed"
	// NoAnswers — в мере нет ни одного ответа (аналог NS у ETS).
	NoAnswers Withheld = "no_answers"
)

// Careless — признаки небрежности: медианное время на отвеченный вопрос меньше 15 секунд или 8 одинаковых
// ответов подряд. Балл не скрывается насовсем: экран показывает предупреждение и кнопку «всё равно показать»,
// а в калибровку такая попытка не идёт. Пороги стартовые, их пересмотрим по данным беты.
func Careless(responses []Response) bool {
	var elapsed []int
	run, longest := 0, 0
	var prev []string
	for _, r := range responses {
		if r.Answered && r.ElapsedMs != nil {
			elapsed = append(elapsed, *r.ElapsedMs)
		}
		// Серия — подряд одинаковые выборы вариантов; пропуск, число или предложение её обрывают.
		chose := r.Answered && len(r.OptionIDs) > 0
		switch {
		case chose && prev != nil && slices.Equal(r.OptionIDs, prev):
			run++
		case chose:
			run = 1
		default:
			run = 0
		}
		longest = max(longest, run)
		prev = nil
		if chose {
			prev = r.OptionIDs
		}
	}
	if longest >= 8 {
		return true
	}
	if len(elapsed) == 0 {
		return false
	}
	slices.Sort(elapsed)
	n := len(elapsed)
	median := float64(elapsed[n/2])
	if n%2 == 0 {
		median = float64(elapsed[n/2-1]+elapsed[n/2]) / 2
	}
	return median < 15000
}

// Section — пройденная или начатая секция меры для итога.
type Section struct {
	Stage     Stage
	Finished  bool
	Responses []Response
}

// MeasureResult — итог меры: верные из всех вопросов начатых секций, балл или причина, почему его нет.
type MeasureResult struct {
	Measure  training.Section
	Correct  int
	Total    int
	Tier     Stage
	Estimate *Estimate
	Withheld Withheld
	Careless bool
}

// Measure — итог меры по её секциям (second — nil, если вторая не начиналась). Сырой балл — число верных за
// обе секции, пропуск и «не успел» — неверно, как у ETS; балл — по ступени второй секции.
func Measure(m training.Section, first Section, second *Section, scale Scale) (MeasureResult, error) {
	all := slices.Clone(first.Responses)
	if second != nil {
		all = append(all, second.Responses...)
	}
	res := MeasureResult{Measure: m, Total: len(all)}
	answered := 0
	for _, r := range all {
		if r.Answered {
			answered++
		}
		if r.Correct {
			res.Correct++
		}
	}
	switch {
	case !first.Finished || second == nil || !second.Finished:
		res.Withheld = BothSectionsNeeded
	case answered == 0:
		res.Withheld = NoAnswers
	}
	if res.Withheld != "" {
		return res, nil
	}
	est, err := scale.Estimate(m, second.Stage, res.Correct)
	if err != nil {
		return MeasureResult{}, err
	}
	res.Tier, res.Estimate, res.Careless = second.Stage, &est, Careless(all)
	return res, nil
}
