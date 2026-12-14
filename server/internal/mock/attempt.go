package mock

import (
	"errors"
	"time"
)

// PartState — часть попытки, как её хранит база: место, ступень второй секции и время.
type PartState struct {
	Part       Part
	Position   int
	Stage      *Stage
	StartedAt  *time.Time
	Deadline   *time.Time
	FinishedAt *time.Time
	TimedOut   bool
}

// Attempt — части попытки по порядку и её конец. Правила переходов — здесь, без базы (ревью s2b п. 31): обработчик
// читает попытку, спрашивает правило и пишет его итог.
type Attempt struct {
	Parts      []PartState
	FinishedAt *time.Time
}

// Отказы переходов; обработчик переводит их в коды договора (mock_part_order, mock_part_finished, mock_finished).
var (
	ErrPartOrder    = errors.New("this part is not next")
	ErrPartFinished = errors.New("this part is closed")
	ErrFinished     = errors.New("this mock attempt is finished")
)

// PartStatus — состояние части для клиента.
type PartStatus string

const (
	PartPending  PartStatus = "pending"
	PartActive   PartStatus = "active"
	PartFinished PartStatus = "finished"
)

// Part — часть p попытки; ok=false — её нет в охвате.
func (a Attempt) Part(p Part) (PartState, bool) {
	for _, ps := range a.Parts {
		if ps.Part == p {
			return ps, true
		}
	}
	return PartState{}, false
}

// Expired — идущая часть, время которой вышло раньше now − grace: её закрывают «по таймеру» на дедлайне. У законченной
// попытки закрывать нечего.
func (a Attempt) Expired(now time.Time, grace time.Duration) (PartState, bool) {
	if a.FinishedAt != nil {
		return PartState{}, false
	}
	for _, ps := range a.Parts {
		if ps.StartedAt != nil && ps.FinishedAt == nil && now.After(ps.Deadline.Add(grace)) {
			return ps, true
		}
	}
	return PartState{}, false
}

// Start — можно ли запустить таймер части p. running — часть уже идёт: повтор старта ничего не меняет. Начать можно
// только следующую: все части раньше неё закрыты.
func (a Attempt) Start(p Part) (target PartState, running bool, err error) {
	target, ok := a.Part(p)
	switch {
	case !ok:
		return PartState{}, false, ErrPartOrder
	case target.StartedAt != nil && target.FinishedAt == nil && a.FinishedAt == nil:
		return target, true, nil
	case target.FinishedAt != nil:
		return target, false, ErrPartFinished
	case a.FinishedAt != nil:
		return target, false, ErrFinished
	}
	for _, ps := range a.Parts {
		if ps.Position < target.Position && ps.FinishedAt == nil {
			return target, false, ErrPartOrder
		}
	}
	return target, false, nil
}

// Active — часть, в которую можно отвечать и писать эссе: начата, не закрыта, попытка идёт.
func (a Attempt) Active(p Part) (PartState, error) {
	target, ok := a.Part(p)
	switch {
	case !ok || target.StartedAt == nil:
		return PartState{}, ErrPartOrder
	case target.FinishedAt != nil:
		return PartState{}, ErrPartFinished
	case a.FinishedAt != nil:
		return PartState{}, ErrFinished
	}
	return target, nil
}

// Closing — как закрыть часть по запросу клиента.
type Closing struct {
	Part     PartState
	End      time.Time
	TimedOut bool
}

// Finish — закрытие части p по запросу клиента: конец — по часам устройства, но не позже now и дедлайна и не раньше
// старта (она главнее); конец на дедлайне или позже — «вышло время». done — часть уже закрыта (повтор или закрыта по
// таймеру): та же попытка без изменений.
func (a Attempt) Finish(p Part, requested time.Time, timedOut bool, now time.Time) (c Closing, done bool, err error) {
	target, ok := a.Part(p)
	switch {
	case !ok || target.StartedAt == nil:
		return Closing{}, false, ErrPartOrder
	case target.FinishedAt != nil:
		return Closing{}, true, nil
	case a.FinishedAt != nil:
		return Closing{}, false, ErrFinished
	}
	// Нижняя граница — последней: часы сервера, ушедшие назад раньше старта, не дадут конец раньше начала.
	end := requested
	if end.After(now) {
		end = now
	}
	if end.Before(*target.StartedAt) {
		end = *target.StartedAt
	}
	timedOut = timedOut || !end.Before(*target.Deadline)
	if end.After(*target.Deadline) {
		end = *target.Deadline
	}
	return Closing{Part: target, End: end, TimedOut: timedOut}, false, nil
}

// Last — закрытие части p заканчивает попытку: это последняя часть охвата.
func (a Attempt) Last(p Part) bool {
	return len(a.Parts) > 0 && a.Parts[len(a.Parts)-1].Part == p
}

// Status — состояние части для клиента: не начата, идёт или закрыта (сама или концом попытки).
func (a Attempt) Status(ps PartState) PartStatus {
	switch {
	case ps.StartedAt == nil:
		return PartPending
	case ps.FinishedAt != nil || a.FinishedAt != nil:
		return PartFinished
	default:
		return PartActive
	}
}

// Duration — время в частях без пауз между ними: от старта до конца части, не дольше её лимита; часть, оборванная
// концом попытки, — до него.
func (a Attempt) Duration() time.Duration {
	var total time.Duration
	for _, ps := range a.Parts {
		if ps.StartedAt == nil {
			continue
		}
		end := *ps.Deadline
		if ps.FinishedAt != nil && ps.FinishedAt.Before(end) {
			end = *ps.FinishedAt
		} else if ps.FinishedAt == nil && a.FinishedAt != nil && a.FinishedAt.Before(end) {
			end = *a.FinishedAt
		}
		if end.After(*ps.StartedAt) {
			total += end.Sub(*ps.StartedAt)
		}
	}
	return total
}
