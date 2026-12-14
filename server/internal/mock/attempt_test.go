package mock

import (
	"errors"
	"testing"
	"time"
)

var t0 = time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)

func at(m int) *time.Time { v := t0.Add(time.Duration(m) * time.Minute); return &v }

// part — часть охвата verbal: started/finished — минута от t0 или -1 (нет), лимит — как у экзамена.
func part(p Part, pos, started, finished int) PartState {
	ps := PartState{Part: p, Position: pos}
	if started >= 0 {
		ps.StartedAt = at(started)
		ps.Deadline = at(started + int(TimeLimit(p)/time.Minute))
	}
	if finished >= 0 {
		ps.FinishedAt = at(finished)
	}
	return ps
}

func verbal(v1Start, v1End, v2Start, v2End int) Attempt {
	return Attempt{Parts: []PartState{part(Verbal1, 0, v1Start, v1End), part(Verbal2, 1, v2Start, v2End)}}
}

func TestAttemptStart(t *testing.T) {
	t.Parallel()
	finished := verbal(0, 10, 11, 20)
	finished.FinishedAt = at(20)
	abandoned := verbal(-1, -1, -1, -1)
	abandoned.FinishedAt = at(1)
	for _, c := range []struct {
		name    string
		a       Attempt
		p       Part
		running bool
		err     error
	}{
		{"first part", verbal(-1, -1, -1, -1), Verbal1, false, nil},
		{"second before the first ends", verbal(0, -1, -1, -1), Verbal2, false, ErrPartOrder},
		{"second after the first", verbal(0, 10, -1, -1), Verbal2, false, nil},
		{"repeat of a running part", verbal(0, -1, -1, -1), Verbal1, true, nil},
		{"closed part", verbal(0, 10, -1, -1), Verbal1, false, ErrPartFinished},
		{"part out of scope", verbal(-1, -1, -1, -1), Quant1, false, ErrPartOrder},
		{"abandoned attempt", abandoned, Verbal1, false, ErrFinished},
		{"finished attempt", finished, Verbal2, false, ErrPartFinished},
	} {
		_, running, err := c.a.Start(c.p)
		if running != c.running || !errors.Is(err, c.err) {
			t.Errorf("%s: running %v, err %v; want %v, %v", c.name, running, err, c.running, c.err)
		}
	}
}

func TestAttemptActive(t *testing.T) {
	t.Parallel()
	ended := verbal(0, -1, -1, -1)
	ended.FinishedAt = at(5)
	for _, c := range []struct {
		name string
		a    Attempt
		p    Part
		err  error
	}{
		{"running", verbal(0, -1, -1, -1), Verbal1, nil},
		{"not started", verbal(-1, -1, -1, -1), Verbal1, ErrPartOrder},
		{"closed", verbal(0, 10, -1, -1), Verbal1, ErrPartFinished},
		{"attempt ended", ended, Verbal1, ErrFinished},
		{"out of scope", verbal(0, -1, -1, -1), Essay, ErrPartOrder},
	} {
		if _, err := c.a.Active(c.p); !errors.Is(err, c.err) {
			t.Errorf("%s: err %v, want %v", c.name, err, c.err)
		}
	}
}

// Часть закрывается «по таймеру», только когда время вышло раньше now − grace; у законченной попытки — никогда.
func TestAttemptExpired(t *testing.T) {
	t.Parallel()
	a := verbal(0, -1, -1, -1) // дедлайн — 18-я минута
	if _, ok := a.Expired(*at(18), 0); ok {
		t.Fatal("expired exactly at the deadline")
	}
	if p, ok := a.Expired(at(18).Add(time.Second), 0); !ok || p.Part != Verbal1 {
		t.Fatalf("a second past the deadline: %v, %v", p, ok)
	}
	if _, ok := a.Expired(*at(19), 2*time.Minute); ok {
		t.Fatal("expired inside the grace")
	}
	a.FinishedAt = at(30)
	if _, ok := a.Expired(*at(60), 0); ok {
		t.Fatal("a part of a finished attempt expired")
	}
}

func TestAttemptFinish(t *testing.T) {
	t.Parallel()
	running := verbal(0, -1, -1, -1) // старт 0, дедлайн 18
	for _, c := range []struct {
		name      string
		requested *time.Time
		reported  bool
		now       *time.Time
		end       *time.Time
		timedOut  bool
	}{
		{"in time", at(10), false, at(10), at(10), false},
		{"device clock before the start", at(-5), false, at(10), at(0), false},
		{"device clock ahead of the server", at(15), false, at(12), at(12), false},
		{"after the deadline", at(25), false, at(25), at(18), true},
		{"exactly at the deadline", at(18), false, at(20), at(18), true},
		{"the device says time is up", at(10), true, at(10), at(10), true},
		{"server clock went back before the start", at(-5), false, at(-2), at(0), false},
	} {
		got, done, err := running.Finish(Verbal1, *c.requested, c.reported, *c.now)
		if err != nil || done || !got.End.Equal(*c.end) || got.TimedOut != c.timedOut || got.Part.Part != Verbal1 {
			t.Errorf("%s: %+v, done %v, %v; want end %v timedOut %v", c.name, got, done, err, c.end, c.timedOut)
		}
	}
	if _, done, err := verbal(0, 10, -1, -1).Finish(Verbal1, *at(12), false, *at(12)); !done || err != nil {
		t.Fatalf("repeat of a closed part: done %v, %v", done, err)
	}
	if _, _, err := verbal(-1, -1, -1, -1).Finish(Verbal1, *at(1), false, *at(1)); !errors.Is(err, ErrPartOrder) {
		t.Fatalf("finish before start: %v", err)
	}
	ended := verbal(0, -1, -1, -1)
	ended.FinishedAt = at(5)
	if _, _, err := ended.Finish(Verbal1, *at(6), false, *at(6)); !errors.Is(err, ErrFinished) {
		t.Fatalf("finish in an ended attempt: %v", err)
	}
}

func TestAttemptStatusLastAndDuration(t *testing.T) {
	t.Parallel()
	a := verbal(0, 10, 11, -1)
	if a.Status(a.Parts[0]) != PartFinished || a.Status(a.Parts[1]) != PartActive || !a.Last(Verbal2) || a.Last(Verbal1) {
		t.Fatalf("status/last: %v %v", a.Status(a.Parts[0]), a.Status(a.Parts[1]))
	}
	if a.Status(verbal(-1, -1, -1, -1).Parts[0]) != PartPending {
		t.Fatal("not started is pending")
	}
	// Без пауз: 10 минут первой части; вторая идёт, попытка не закончена — до дедлайна (лимит 23).
	if got := a.Duration(); got != 33*time.Minute {
		t.Fatalf("duration of a running attempt = %v", got)
	}
	a.FinishedAt = at(15) // оборвана концом попытки — вторая до 15-й минуты
	if got := a.Duration(); got != 14*time.Minute {
		t.Fatalf("duration of an abandoned attempt = %v", got)
	}
	if a.Status(a.Parts[1]) != PartFinished {
		t.Fatal("a running part of an ended attempt is finished")
	}
	if (Attempt{}).Last(Verbal1) {
		t.Fatal("an attempt without parts has a last part")
	}
}
