package mock

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

func TestParts(t *testing.T) {
	cases := map[Scope][]Part{
		Full:       {Essay, Verbal1, Verbal2, Quant1, Quant2},
		EssayOnly:  {Essay},
		VerbalOnly: {Verbal1, Verbal2},
		QuantOnly:  {Quant1, Quant2},
	}
	for scope, want := range cases {
		got, err := Parts(scope)
		if err != nil || !slices.Equal(got, want) {
			t.Errorf("Parts(%s) = %v, %v; want %v", scope, got, err, want)
		}
	}
	if _, err := Parts("section"); err == nil {
		t.Error("unknown scope: want error")
	}
	// Возвращается копия: правка результата не меняет порядок частей.
	got, _ := Parts(Full)
	got[0] = Quant2
	if Order[0] != Essay {
		t.Error("Parts(Full) returned the shared Order slice")
	}
}

func TestLimitsAndQuestions(t *testing.T) {
	cases := []struct {
		part      Part
		limit     time.Duration
		questions int
		measure   training.Section
	}{
		{Essay, 30 * time.Minute, 0, ""},
		{Verbal1, 18 * time.Minute, 12, training.Verbal},
		{Verbal2, 23 * time.Minute, 15, training.Verbal},
		{Quant1, 21 * time.Minute, 12, training.Quant},
		{Quant2, 26 * time.Minute, 15, training.Quant},
		{"other", 0, 0, ""},
	}
	for _, c := range cases {
		if got := TimeLimit(c.part); got != c.limit {
			t.Errorf("TimeLimit(%s) = %v, want %v", c.part, got, c.limit)
		}
		if got := Questions(c.part); got != c.questions {
			t.Errorf("Questions(%s) = %d, want %d", c.part, got, c.questions)
		}
		m, ok := MeasureOf(c.part)
		if m != c.measure || ok != (c.measure != "") {
			t.Errorf("MeasureOf(%s) = %q, %v", c.part, m, ok)
		}
	}
	if !First(Verbal1) || !First(Quant1) || First(Verbal2) || First(Essay) {
		t.Error("First: only verbal1 and quant1 route the second section")
	}
	if Second(Verbal1) != Verbal2 || Second(Quant1) != Quant2 || Second(Essay) != "" || Second(Quant2) != "" {
		t.Error("Second: wrong pairing")
	}
}

// Пороги — как в таблице POWERPREP 1 (docs/SCORING.md, §1): каждая граница с обеих сторон.
func TestRoute(t *testing.T) {
	cases := []struct {
		m       training.Section
		correct int
		want    Stage
	}{
		{training.Quant, 0, Easy},
		{training.Quant, 3, Easy},
		{training.Quant, 4, Medium},
		{training.Quant, 7, Medium},
		{training.Quant, 8, Hard},
		{training.Quant, 12, Hard},
		{training.Verbal, 0, Easy},
		{training.Verbal, 4, Easy},
		{training.Verbal, 5, Medium},
		{training.Verbal, 8, Medium},
		{training.Verbal, 9, Hard},
		{training.Verbal, 12, Hard},
	}
	for _, c := range cases {
		if got := Route(c.m, c.correct); got != c.want {
			t.Errorf("Route(%s, %d) = %s, want %s", c.m, c.correct, got, c.want)
		}
	}
}

// Предел полуширины из docs/SCORING.md, §3, во всех девяти точках таблицы CSEM ETS.
func TestFloorHalfWidthMatchesScoringTable(t *testing.T) {
	scores := []int{130, 135, 140, 145, 150, 155, 160, 165, 170}
	want := map[training.Section][]int{
		training.Verbal: {8, 8, 6, 6, 5, 5, 5, 5, 4},
		training.Quant:  {8, 7, 6, 6, 5, 5, 5, 5, 3},
	}
	for m, w := range want {
		for i, s := range scores {
			if got := FloorHalfWidth(m, s); got != w[i] {
				t.Errorf("FloorHalfWidth(%s, %d) = %d, want %d", m, s, got, w[i])
			}
		}
	}
	// Между точками — линейно: Quant 132 — CSEM 3,96, предел ⌈7,17⌉ = 8.
	if got := FloorHalfWidth(training.Quant, 132); got != 8 {
		t.Errorf("FloorHalfWidth(quant, 132) = %d, want 8", got)
	}
	// Вне шкалы — как на краю, без выхода за таблицу.
	if FloorHalfWidth(training.Verbal, 120) != 8 || FloorHalfWidth(training.Quant, 175) != 3 {
		t.Error("FloorHalfWidth outside the scale must clamp to the edge")
	}
}

func testScale() Scale {
	return Scale{
		ID:        "test",
		HalfWidth: map[training.Section]int{training.Verbal: 8, training.Quant: 7},
		Table: map[training.Section]map[Stage]map[int]int{
			training.Quant:  {Hard: {22: 161, 26: 168, 27: 170}, Easy: {2: 130, 3: 131}, Medium: {22: 158}},
			training.Verbal: {Medium: {15: 155}, Easy: {3: 131}},
		},
	}
}

func TestEstimate(t *testing.T) {
	s := testScale()
	cases := []struct {
		name string
		m    training.Section
		tier Stage
		raw  int
		want Estimate
	}{
		// Примеры docs/SCORING.md, §3: точка 168 по Quant — 161–170 (обрезка сверху).
		{"quant top clamps at 170", training.Quant, Hard, 26, Estimate{168, 161, 170}},
		{"quant 170", training.Quant, Hard, 27, Estimate{170, 163, 170}},
		// Ступень решает: та же сумма 22 — 158 на medium и 161 на hard.
		{"same raw on medium", training.Quant, Medium, 22, Estimate{158, 151, 165}},
		{"same raw on hard", training.Quant, Hard, 22, Estimate{161, 154, 168}},
		// У нижнего края предел ETS шире стартовых ±7: Quant 131 — ±8, обрезка снизу.
		{"quant low edge uses the ETS floor", training.Quant, Easy, 3, Estimate{131, 130, 139}},
		{"verbal middle", training.Verbal, Medium, 15, Estimate{155, 147, 163}},
	}
	for _, c := range cases {
		got, err := s.Estimate(c.m, c.tier, c.raw)
		if err != nil || got != c.want {
			t.Errorf("%s: Estimate = %+v, %v; want %+v", c.name, got, err, c.want)
		}
	}
	if _, err := s.Estimate(training.Quant, Easy, 19); !errors.Is(err, ErrNoConversion) {
		t.Errorf("impossible raw on a tier: want ErrNoConversion, got %v", err)
	}
}

func TestPercentile(t *testing.T) {
	ninety := 90
	p := Percentiles{Edition: "e", Table: map[training.Section]map[int]*int{training.Verbal: {163: &ninety, 130: nil}}}
	if v, ok := p.Percentile(training.Verbal, 163); !ok || v == nil || *v != 90 {
		t.Errorf("Percentile(163) = %v, %v", v, ok)
	}
	if v, ok := p.Percentile(training.Verbal, 130); !ok || v != nil {
		t.Errorf("empty ETS cell: want present nil, got %v, %v", v, ok)
	}
	if _, ok := p.Percentile(training.Quant, 150); ok {
		t.Error("missing measure: want not ok")
	}
}

func answered(option string, elapsed int, correct bool) Response {
	return Response{Answered: true, Correct: correct, OptionIDs: []string{option}, ElapsedMs: new(elapsed)}
}

func TestCareless(t *testing.T) {
	t.Run("slow and varied is fine", func(t *testing.T) {
		var r []Response
		for i := range 12 {
			r = append(r, answered(string(rune('A'+i%4)), 60000, true))
		}
		if Careless(r) {
			t.Error("want not careless")
		}
	})
	t.Run("median under 15 seconds", func(t *testing.T) {
		r := []Response{answered("A", 5000, true), answered("B", 9000, true), answered("C", 60000, true)}
		if !Careless(r) {
			t.Error("median 9 s: want careless")
		}
	})
	t.Run("even count takes the mean of the middle two", func(t *testing.T) {
		// Середина — 14 и 16 секунд, медиана 15: ровно на пороге — не небрежно.
		r := []Response{answered("A", 1000, true), answered("B", 14000, true), answered("C", 16000, true), answered("D", 90000, true)}
		if Careless(r) {
			t.Error("median exactly 15 s: want not careless")
		}
	})
	t.Run("eight identical answers in a row", func(t *testing.T) {
		var r []Response
		for range 8 {
			r = append(r, answered("C", 60000, false))
		}
		if !Careless(r) {
			t.Error("8 × C: want careless")
		}
		if Careless(r[:7]) {
			t.Error("7 × C: want not careless")
		}
	})
	t.Run("a skip breaks the run", func(t *testing.T) {
		var r []Response
		for i := range 9 {
			if i == 4 {
				r = append(r, Response{})
				continue
			}
			r = append(r, answered("C", 60000, false))
		}
		if Careless(r) {
			t.Error("4 + skip + 4: want not careless")
		}
	})
	t.Run("nothing answered", func(t *testing.T) {
		if Careless([]Response{{}, {}}) {
			t.Error("no answers: the no_answers rule handles it, not careless")
		}
	})
}

func section(stage Stage, finished bool, correct, total int) Section {
	s := Section{Stage: stage, Finished: finished}
	for i := range total {
		s.Responses = append(s.Responses, answered(string(rune('A'+i%4)), 60000, i < correct))
	}
	return s
}

func TestMeasure(t *testing.T) {
	scale := testScale()
	t.Run("both sections give a score on the routed tier", func(t *testing.T) {
		second := section(Hard, true, 12, 15)
		got, err := Measure(training.Quant, section(S1, true, 10, 12), &second, scale)
		if err != nil {
			t.Fatal(err)
		}
		// 10 из 12 и 12 из 15 на hard — 161 (проверка на настоящем случае, docs/SCORING.md, §2).
		if got.Correct != 22 || got.Total != 27 || got.Tier != Hard || got.Estimate == nil || got.Estimate.Point != 161 || got.Withheld != "" {
			t.Errorf("got %+v", got)
		}
	})
	t.Run("only the first section", func(t *testing.T) {
		got, err := Measure(training.Quant, section(S1, true, 10, 12), nil, scale)
		if err != nil || got.Withheld != BothSectionsNeeded || got.Estimate != nil || got.Correct != 10 || got.Total != 12 {
			t.Errorf("got %+v, %v", got, err)
		}
	})
	t.Run("second section not finished", func(t *testing.T) {
		second := section(Hard, false, 5, 15)
		got, err := Measure(training.Quant, section(S1, true, 10, 12), &second, scale)
		if err != nil || got.Withheld != BothSectionsNeeded || got.Correct != 15 {
			t.Errorf("got %+v, %v", got, err)
		}
	})
	t.Run("no answers at all", func(t *testing.T) {
		first := Section{Stage: S1, Finished: true, Responses: make([]Response, 12)}
		second := Section{Stage: Easy, Finished: true, Responses: make([]Response, 15)}
		got, err := Measure(training.Verbal, first, &second, scale)
		if err != nil || got.Withheld != NoAnswers || got.Estimate != nil {
			t.Errorf("got %+v, %v", got, err)
		}
	})
	t.Run("careless still gets a score with the flag", func(t *testing.T) {
		first := Section{Stage: S1, Finished: true}
		for range 12 {
			first.Responses = append(first.Responses, answered("A", 3000, false))
		}
		first.Responses[0].Correct, first.Responses[1].Correct = true, true
		second := Section{Stage: Easy, Finished: true}
		for range 15 {
			second.Responses = append(second.Responses, answered("A", 3000, false))
		}
		second.Responses[0].Correct = true
		got, err := Measure(training.Quant, first, &second, scale)
		if err != nil || !got.Careless || got.Estimate == nil || got.Estimate.Point != 131 {
			t.Errorf("got %+v, %v", got, err)
		}
	})
	t.Run("broken table is an error, not a score", func(t *testing.T) {
		second := section(Medium, true, 1, 15)
		if _, err := Measure(training.Quant, section(S1, true, 5, 12), &second, scale); !errors.Is(err, ErrNoConversion) {
			t.Errorf("want ErrNoConversion, got %v", err)
		}
	})
}
