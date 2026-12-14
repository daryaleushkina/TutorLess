package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

// Предохранитель: BreakerTrips сбоев провайдера подряд закрывают оценку на BreakerOpen; любой ответ модели (даже
// негодный) сбрасывает счёт; закрытый — открывается сам по сроку (ревью s2b п. 5).
func TestEssayBreaker(t *testing.T) {
	t.Parallel()
	l := EssayLimits{BreakerTrips: 3, BreakerOpen: time.Minute}
	var b essayBreaker
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	down := fmt.Errorf("%w: anthropic 529", essay.ErrUnavailable)
	b.record(down, now, l)
	b.record(down, now, l)
	b.record(fmt.Errorf("%w: refused", essay.ErrBadAnswer), now, l) // модель ответила — провайдер жив
	b.record(down, now, l)
	b.record(down, now, l)
	if wait := b.openFor(now); wait != 0 {
		t.Fatalf("opened after a model answer reset the count: %v", wait)
	}
	if !b.record(down, now, l) {
		t.Fatal("three provider failures in a row did not trip")
	}
	if wait := b.openFor(now.Add(10 * time.Second)); wait != 50*time.Second {
		t.Fatalf("open for %v, want 50s", wait)
	}
	if wait := b.openFor(now.Add(time.Minute)); wait != 0 {
		t.Fatalf("still open after BreakerOpen: %v", wait)
	}
	b.record(nil, now, l)
	if b.failures != 0 {
		t.Fatal("success did not reset the count")
	}
	if b.record(errors.New("other"), now, l) {
		t.Fatal("a non-provider error tripped the breaker")
	}
}

// Бюджет запроса оценки — сумма шагов; срок записи ответа и остановки выводятся из него (ревью s2b п. 1).
func TestEssayRequestBudget(t *testing.T) {
	t.Parallel()
	l := DefaultEssayLimits()
	if got, want := EssayRequestBudget(), l.SlotWait+l.CallTimeout+4*dbTimeout; got != want {
		t.Fatalf("budget %v, want %v", got, want)
	}
	if l.PendingTTL <= EssayRequestBudget() {
		t.Fatalf("pending TTL %v must outlive the longest evaluation %v: the sweeper would close a running one", l.PendingTTL, EssayRequestBudget())
	}
}

// If-Match по RFC 9110 §13.1.1 и §5.6.1: «*», список тегов с пустыми элементами и пробелами, запятая внутри тега;
// слабые и чужие теги разбираются, но не совпадают ни с чем; неверный синтаксис — ошибка, а не запись без условия.
func TestParseIfMatch(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		in   string
		any  bool
		want []int64
		bad  bool
	}{
		{in: `*`, any: true},
		{in: ` * `, any: true},
		{in: `"7"`, want: []int64{7}},
		{in: `"0"`, want: []int64{0}},
		{in: `, "7" ,, "9",`, want: []int64{7, 9}},
		{in: `W/"7"`, want: []int64{}},
		{in: `"a,b", "3"`, want: []int64{3}},
		{in: `"-1"`, want: []int64{}},
		{in: `"99999999999999999999"`, want: []int64{}},
		{in: "\"\x80\"", want: []int64{}},
		{in: `""`, want: []int64{}},
		{in: `7`, bad: true},
		{in: `"7`, bad: true},
		{in: `"7" "8"`, bad: true},
		{in: `*, "7"`, bad: true},
		{in: `w/"7"`, bad: true},
		{in: `"7 8"`, bad: true},
		{in: `,`, bad: true},
		{in: ``, bad: true},
	} {
		p, err := parseIfMatch(c.in)
		if c.bad {
			if err == nil {
				t.Errorf("%q: parsed as %+v, want an error", c.in, p)
			}
			continue
		}
		if err != nil || p.any != c.any || !slices.Equal(p.revisions, c.want) || (!c.any && p.revisions == nil) {
			t.Errorf("%q: %+v, %v; want any=%v %v", c.in, p, err, c.any, c.want)
		}
	}
}

// cutScorer — балл отвечает негодным ответом сразу, советы ждут отмены: так провал одного вызова обрывает другой.
type cutScorer struct{ essay.Fake }

func (cutScorer) Score(context.Context, essay.Task, string) (essay.ScoreResult, essay.Usage, error) {
	return essay.ScoreResult{}, essay.Usage{InputTokens: 100, OutputTokens: 10}, fmt.Errorf("%w: bad JSON", essay.ErrBadAnswer)
}

func (cutScorer) Tips(ctx context.Context, _ essay.Task, _, _ string) ([]essay.Tip, essay.Usage, error) {
	<-ctx.Done()
	return nil, essay.Usage{}, fmt.Errorf("tips: %w", ctx.Err())
}

// Провал балла оборвал советы посреди вызова: ошибка несёт errCallCut (запись не дешевле резерва) и остаётся
// негодным ответом модели (в вину человеку); свой срок оценки обрывом соседа не считается (внешнее ревью).
func TestScoreAndTipsMarksTheCutCall(t *testing.T) {
	t.Parallel()
	_, u, err := scoreAndTips(t.Context(), cutScorer{}, essay.Task{}, "Body.", "ru")
	if !errors.Is(err, errCallCut) || !errors.Is(err, essay.ErrBadAnswer) || u.InputTokens != 100 {
		t.Fatalf("err %v, usage %+v; want a bad answer with a cut call", err, u)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, _, err := scoreAndTips(ctx, cutScorer{}, essay.Task{}, "Body.", "ru"); errors.Is(err, errCallCut) {
		t.Fatalf("the evaluation's own end marked as a cut call: %v", err)
	}
}

// Совет к переписанному абзацу — по абзацу текста оценки, только если такой абзац в нём один: номер в запросе — абзац
// текущего текста, подсказки по номеру у текста оценки нет. Два одинаковых абзаца — совет ищется по цитате.
func TestTipOfParagraphNeedsAUniqueParagraph(t *testing.T) {
	t.Parallel()
	tips, err := json.Marshal([]essay.Tip{{Paragraph: 1, Quote: "never quoted", Title: "Tip one"}})
	if err != nil {
		t.Fatal(err)
	}
	last := db.EssayEvaluation{EssayBody: "Opening.\n\nRepeated paragraph.\n\nRepeated paragraph.", Tips: tips}
	if tip, found, err := tipOfParagraph(last, "Repeated paragraph."); err != nil || found {
		t.Fatalf("a repeated paragraph picked tip %+v, %v", tip, err)
	}
	last.EssayBody = "Opening.\n\nRepeated paragraph.\n\nClosing."
	if tip, found, err := tipOfParagraph(last, "Repeated paragraph."); err != nil || !found || tip.Title != "Tip one" {
		t.Fatalf("the only such paragraph: %+v, %v, %v", tip, found, err)
	}
}
