package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/dblock"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
	"github.com/daryaleushkina/greprepapp/server/internal/mock"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

const (
	// mockCloseGrace — через сколько после дедлайна чтение попытки закрывает часть само: устройство, которое
	// отвечало без сети, успевает дослать очередь и закрыть часть своим временем.
	mockCloseGrace = 2 * time.Minute
	// mockAnswerSlack — допуск на расхождение часов: ответ, данный в последнюю секунду, не теряется из-за того,
	// что поправка часов устройства неточна на пару секунд.
	mockAnswerSlack = 5 * time.Second
)

// Ошибки пробника — коды договора (api/openapi.yaml, Error.code).
func mockPartOrder() error {
	return apperr.New(apperr.MockPartOrder, "this part is not next", nil)
}

func mockPartFinished() error {
	return apperr.New(apperr.MockPartFinished, "this part is closed", nil)
}

func mockFinished() error {
	return apperr.New(apperr.MockFinished, "this mock attempt is finished", nil)
}

func mockLookupError(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return apperr.New(apperr.NotFound, "mock attempt not found", nil)
	}
	return fmt.Errorf("get mock attempt: %w", err)
}

// answerKeyOfItem — ключ ответа из строки вида: попытке, которую отдадут клиенту, вопросы читаются один раз. Поля — как
// у ListMockAnswerKeys (текст отрывка — только у «выделить предложение»); что заполнены все, держит тест.
func answerKeyOfItem(r db.ListMockAnswersRow) db.ListMockAnswerKeysRow {
	k := db.ListMockAnswerKeysRow{
		Part: r.Part, Position: r.Position, QuestionID: r.QuestionID, OptionIds: r.OptionIds, NumericAnswer: r.NumericAnswer,
		SentenceID: r.SentenceID, Flagged: r.Flagged, AnsweredAt: r.AnsweredAt, ElapsedMs: r.ElapsedMs, Correct: r.Correct,
		QuestionType: r.Question.QuestionType, Body: r.Question.Body, Answer: r.Question.Answer,
		QuestionNumericAnswer: r.Question.NumericAnswer, HasPassage: r.Question.PassageID != nil, HasFigure: r.Question.FigureID != nil,
	}
	if training.Type(r.Question.QuestionType) == training.SelectInPassage {
		k.Passage = r.Passage
	}
	return k
}

// mockRuleError — отказ перехода попытки (mock) в коде договора.
func mockRuleError(err error) error {
	switch {
	case errors.Is(err, mock.ErrPartOrder):
		return mockPartOrder()
	case errors.Is(err, mock.ErrPartFinished):
		return mockPartFinished()
	case errors.Is(err, mock.ErrFinished):
		return mockFinished()
	default:
		return err
	}
}

// rules — попытка для правил переходов (mock.Attempt): части и конец.
func (a mockAttempt) rules() mock.Attempt {
	out := mock.Attempt{FinishedAt: a.row.FinishedAt, Parts: make([]mock.PartState, len(a.parts))}
	for i, mp := range a.parts {
		out.Parts[i] = partState(mp)
	}
	return out
}

func partState(mp db.MockPart) mock.PartState {
	return mock.PartState{
		Part: mp.Part, Position: mp.Position, Stage: mp.Stage, StartedAt: mp.StartedAt, Deadline: mp.Deadline,
		FinishedAt: mp.FinishedAt, TimedOut: mp.TimedOut,
	}
}

// mockAttempt — попытка со всем, что нужно для изменения: части, ответы с ключами заданий (без разборов, рисунков и
// тем — ревью s2b п. 30), текст эссе. Вид для клиента дочитывает разборы сам (mockAttemptView).
type mockAttempt struct {
	row     db.MockAttempt
	title   string
	parts   []db.MockPart
	answers []db.ListMockAnswerKeysRow
	essay   *db.MockEssay
	// withView — попытку отдадут клиенту: вопросы прочитаны целиком (items) один раз, ключи для правил — из них.
	withView bool
	items    []db.ListMockAnswersRow
}

func (a mockAttempt) part(p mock.Part) (db.MockPart, bool) {
	for _, mp := range a.parts {
		if mp.Part == p {
			return mp, true
		}
	}
	return db.MockPart{}, false
}

func (a mockAttempt) answersOf(p mock.Part) []db.ListMockAnswerKeysRow {
	return partRows(a.answers, p, func(r db.ListMockAnswerKeysRow) mock.Part { return r.Part })
}

// partRows — строки одной части попытки.
func partRows[T any](rows []T, p mock.Part, partOf func(T) mock.Part) []T {
	var out []T
	for _, r := range rows {
		if partOf(r) == p {
			out = append(out, r)
		}
	}
	return out
}

// loadMockAttempt — попытка со всем содержимым; withView — с вопросами целиком для вида.
func loadMockAttempt(ctx context.Context, q *db.Queries, row db.GetMockAttemptRow, withView bool) (mockAttempt, error) {
	a := mockAttempt{row: row.MockAttempt, title: row.Title, withView: withView}
	var err error
	if a.parts, err = q.ListMockParts(ctx, a.row.ID); err != nil {
		return mockAttempt{}, fmt.Errorf("list mock parts: %w", err)
	}
	if a, err = a.loadAnswers(ctx, q); err != nil {
		return mockAttempt{}, err
	}
	stored, err := q.GetMockEssay(ctx, a.row.ID)
	switch {
	case err == nil:
		a.essay = &stored
	case !errors.Is(err, pgx.ErrNoRows):
		return mockAttempt{}, fmt.Errorf("get mock essay: %w", err)
	}
	return a, nil
}

// loadAnswers — ответы попытки: для вида — с вопросами целиком (один запрос, ключи для правил берутся из них), иначе
// только ключи.
func (a mockAttempt) loadAnswers(ctx context.Context, q *db.Queries) (mockAttempt, error) {
	var err error
	if !a.withView {
		if a.answers, err = q.ListMockAnswerKeys(ctx, a.row.ID); err != nil {
			return a, fmt.Errorf("list mock answer keys: %w", err)
		}
		return a, nil
	}
	if a.items, err = q.ListMockAnswers(ctx, a.row.ID); err != nil {
		return a, fmt.Errorf("list mock answers: %w", err)
	}
	a.answers = make([]db.ListMockAnswerKeysRow, len(a.items))
	for i, r := range a.items {
		a.answers[i] = answerKeyOfItem(r)
	}
	return a, nil
}

// withPart — попытка с новой строкой части (UPDATE … RETURNING): попытка под блокировкой не перечитывается.
func (a mockAttempt) withPart(mp db.MockPart) mockAttempt {
	a.parts = slices.Clone(a.parts)
	for i := range a.parts {
		if a.parts[i].Part == mp.Part {
			a.parts[i] = mp
		}
	}
	return a
}

// lockMockAttempt — своя попытка под блокировкой со всем содержимым.
func lockMockAttempt(ctx context.Context, q *db.Queries, id, userID uuid.UUID, withView bool) (mockAttempt, error) {
	row, err := q.LockMockAttempt(ctx, db.LockMockAttemptParams{ID: id, UserID: userID})
	if err != nil {
		return mockAttempt{}, mockLookupError(err)
	}
	return loadMockAttempt(ctx, q, db.GetMockAttemptRow(row), withView)
}

// ListMocks — проверенные формы экзамена и свои попытки (макет X1).
func (s *Service) ListMocks(ctx context.Context, params api.ListMocksParams) (*api.MockCatalog, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	forms, err := s.q.ListMockForms(qctx, string(params.Exam))
	if err != nil {
		return nil, fmt.Errorf("list mock forms: %w", err)
	}
	attempts, err := s.q.ListMockAttempts(qctx, db.ListMockAttemptsParams{UserID: p.user.ID, ExamID: string(params.Exam)})
	if err != nil {
		return nil, fmt.Errorf("list mock attempts: %w", err)
	}
	out := &api.MockCatalog{Forms: make([]api.MockForm, 0, len(forms)), Attempts: make([]api.MockAttemptBrief, 0, len(attempts))}
	for _, f := range forms {
		parts := make([]api.MockPartInfo, 0, len(mock.Order))
		for _, part := range mock.Order {
			parts = append(parts, api.MockPartInfo{
				Part: api.MockPartName(part), Questions: mock.Questions(part), TimeLimitSeconds: int(mock.TimeLimit(part) / time.Second),
			})
		}
		out.Forms = append(out.Forms, api.MockForm{ID: f.ID, Title: f.Title, Parts: parts})
	}
	for _, a := range attempts {
		brief := api.MockAttemptBrief{
			ID: a.ID, FormId: a.FormID, Title: a.Title, Scope: api.MockScope(a.Scope), StartedAt: a.StartedAt, Abandoned: a.Abandoned,
			Verbal: briefScore(a.VerbalPoint, a.VerbalLow, a.VerbalHigh), Quant: briefScore(a.QuantPoint, a.QuantLow, a.QuantHigh),
		}
		if a.FinishedAt != nil {
			brief.FinishedAt = api.NewOptDateTime(*a.FinishedAt)
		} else {
			// Следующая часть — по живому состоянию попытки: чтение не закрывает части, это делает GET попытки.
			next, err := s.nextMockPart(qctx, a.ID)
			if err != nil {
				return nil, err
			}
			if next != "" {
				brief.NextPart = api.NewOptMockPartName(api.MockPartName(next))
			}
			out.OpenAttempt = api.NewOptMockAttemptBrief(brief)
		}
		out.Attempts = append(out.Attempts, brief)
	}
	return out, nil
}

func (s *Service) nextMockPart(ctx context.Context, attemptID uuid.UUID) (mock.Part, error) {
	parts, err := s.q.ListMockParts(ctx, attemptID)
	if err != nil {
		return "", fmt.Errorf("list mock parts: %w", err)
	}
	for _, p := range parts {
		if p.FinishedAt == nil {
			return p.Part, nil
		}
	}
	return "", nil
}

func briefScore(point, low, high *int) api.OptMockScoreRange {
	if point == nil || low == nil || high == nil {
		return api.OptMockScoreRange{}
	}
	return api.NewOptMockScoreRange(api.MockScoreRange{Point: *point, Low: *low, High: *high})
}

// StartMockAttempt — новая попытка; незаконченная прежняя бросается, двойное нажатие возвращает ту же.
func (s *Service) StartMockAttempt(ctx context.Context, req *api.MockStart, params api.StartMockAttemptParams) (*api.MockAttempt, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	parts, err := mock.Parts(mock.Scope(req.Scope))
	if err != nil {
		return nil, apperr.Invalid("unknown scope", err)
	}
	var out *api.MockAttempt
	err = s.inTx(ctx, func(tctx context.Context, q *db.Queries) error {
		formID, err := q.GetApprovedMockForm(tctx, req.FormId)
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.New(apperr.NotFound, "mock form not found", nil)
		}
		if err != nil {
			return fmt.Errorf("get mock form: %w", err)
		}
		// Проверяются только меры охвата: клиент без графиков может пройти Verbal или эссе.
		measures := []string{}
		for _, part := range parts {
			if m, ok := mock.MeasureOf(part); ok && !slices.Contains(measures, string(m)) {
				measures = append(measures, string(m))
			}
		}
		needs, err := q.MockFormNeeds(tctx, db.MockFormNeedsParams{FormID: formID, Measures: measures})
		if err != nil {
			return fmt.Errorf("mock form needs: %w", err)
		}
		for _, t := range needs.QuestionTypes {
			if !slices.Contains(caps.Types, api.QuestionType(t)) {
				return unsupportedTraining()
			}
		}
		if (needs.Passage && !caps.Passage) || (needs.Figure && !caps.Figure) {
			return unsupportedTraining()
		}
		if err := dblock.Lock(tctx, q, dblock.MockAttempts, p.user.ID.String()); err != nil {
			return err
		}
		now := s.now()
		open, err := q.LockOpenMockAttempt(tctx, p.user.ID)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
		case err != nil:
			return fmt.Errorf("get open mock attempt: %w", err)
		default:
			started, err := q.ListMockParts(tctx, open.ID)
			if err != nil {
				return fmt.Errorf("list mock parts: %w", err)
			}
			untouched := !slices.ContainsFunc(started, func(mp db.MockPart) bool { return mp.StartedAt != nil })
			if open.FormID == formID && open.Scope == string(req.Scope) && untouched {
				a, err := lockMockAttempt(tctx, q, open.ID, p.user.ID, true)
				if err != nil {
					return err
				}
				out, err = mockAttemptView(tctx, q, a, now)
				return err
			}
			// У человека одна незаконченная попытка: новая бросает прежнюю (экран X1 спрашивает перед этим). Часть,
			// время которой уже вышло, сначала закрывается «по таймеру»: пройденная по времени мера сохраняет балл.
			a, err := lockMockAttempt(tctx, q, open.ID, p.user.ID, false)
			if err != nil {
				return err
			}
			if a, err = s.closeExpiredParts(tctx, q, a, now, 0); err != nil {
				return err
			}
			if _, err := s.finishMockAttempt(tctx, q, a, now, true); err != nil {
				return err
			}
		}
		row, err := q.CreateMockAttempt(tctx, db.CreateMockAttemptParams{UserID: p.user.ID, FormID: formID, Scope: string(req.Scope), StartedAt: now})
		if errors.Is(err, pgx.ErrNoRows) {
			// Форму закрыли между проверкой и созданием (сняли задание), или у экзамена нет действующих таблиц балла.
			return apperr.New(apperr.NotFound, "mock form is not open", nil)
		}
		if err != nil {
			return fmt.Errorf("create mock attempt: %w", err)
		}
		for i, part := range parts {
			var stage *mock.Stage
			if mock.First(part) {
				stage = new(mock.S1)
			}
			if err := q.CreateMockPart(tctx, db.CreateMockPartParams{
				AttemptID: row.ID, Part: part, Position: i, Stage: stage, TimeLimitSeconds: int(mock.TimeLimit(part) / time.Second),
			}); err != nil {
				return fmt.Errorf("create mock part: %w", err)
			}
		}
		a, err := lockMockAttempt(tctx, q, row.ID, p.user.ID, true)
		if err != nil {
			return err
		}
		out, err = mockAttemptView(tctx, q, a, now)
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("start mock attempt: %w", err)
	}
	return out, nil
}

// GetMockAttempt — своя попытка; часть, время которой давно вышло, закрывается («вышло время»).
func (s *Service) GetMockAttempt(ctx context.Context, params api.GetMockAttemptParams) (*api.MockAttempt, error) {
	return s.withMockAttempt(ctx, params.AttemptId, params.XTrainingCapabilities, func(ctx context.Context, q *db.Queries, a mockAttempt, now time.Time) (mockAttempt, error) {
		return s.closeExpiredParts(ctx, q, a, now, mockCloseGrace)
	})
}

// StartMockPart — запустить таймер следующей части.
func (s *Service) StartMockPart(ctx context.Context, params api.StartMockPartParams) (*api.MockAttempt, error) {
	part := mock.Part(params.Part)
	return s.withMockAttempt(ctx, params.AttemptId, params.XTrainingCapabilities, func(ctx context.Context, q *db.Queries, a mockAttempt, now time.Time) (mockAttempt, error) {
		a, err := s.closeExpiredParts(ctx, q, a, now, 0)
		if err != nil {
			return a, err
		}
		_, running, err := a.rules().Start(part)
		if err != nil {
			return a, mockRuleError(err)
		}
		if running {
			return a, nil // уже идёт — повтор старта ничего не меняет
		}
		target, _ := a.part(part)
		// Выдача вопросов — под разделяемой блокировкой содержимого, как старт тренировки: импорт не поменяет ключ
		// или текст задания между записью вопросов секции и ответом клиенту.
		if err := dblock.Share(ctx, q, dblock.QuestionContent, ""); err != nil {
			return a, err
		}
		deadline := now.Add(time.Duration(target.TimeLimitSeconds) * time.Second)
		started, err := q.StartMockPart(ctx, db.StartMockPartParams{AttemptID: a.row.ID, Part: target.Part, StartedAt: &now, Deadline: &deadline})
		if err != nil {
			return a, fmt.Errorf("start mock part: %w", err)
		}
		a = a.withPart(started)
		if measure, ok := mock.MeasureOf(part); ok {
			if target.Stage == nil {
				return a, fmt.Errorf("mock part %s has no stage before start", part)
			}
			n, err := q.CreateMockAnswers(ctx, db.CreateMockAnswersParams{
				AttemptID: a.row.ID, Part: target.Part, Measure: string(measure), Stage: string(*target.Stage),
			})
			if err != nil {
				return a, fmt.Errorf("create mock answers: %w", err)
			}
			if int(n) != mock.Questions(part) {
				return a, fmt.Errorf("mock form %s has %d questions for %s %s, want %d", a.row.FormID, n, measure, *target.Stage, mock.Questions(part))
			}
			return a.loadAnswers(ctx, q)
		}
		return a, nil
	})
}

// SubmitMockAnswers записывает ответы секции из очереди устройства; верность считает сервер.
func (s *Service) SubmitMockAnswers(ctx context.Context, req *api.MockAnswerBatch, params api.SubmitMockAnswersParams) error {
	part := mock.Part(params.Part)
	err := s.changeMockAttempt(ctx, params.AttemptId, params.XTrainingCapabilities, false, func(ctx context.Context, q *db.Queries, a mockAttempt, now time.Time) (mockAttempt, error) {
		// Часы устройства не держат часть открытой: через две минуты после дедлайна она закрыта и для ответов.
		a, err := s.closeExpiredParts(ctx, q, a, now, mockCloseGrace)
		if err != nil {
			return a, err
		}
		target, err := activeMockPart(a, part)
		if err != nil {
			return a, err
		}
		rows := a.answersOf(part)
		saved := make([]savedMockAnswer, 0, len(req.Answers))
		slot := make(map[int]int, len(req.Answers))
		for _, ans := range req.Answers {
			if ans.Position >= len(rows) {
				return a, apperr.Invalid(fmt.Sprintf("position %d is outside the section", ans.Position), nil)
			}
			// Часы — по поправке клиента к серверу, но не раньше старта и не позже, чем ответ дошёл. Точность —
			// микросекунды базы: ответы пачки сравниваются так же, как их сравнит UPDATE. UTC: момент уходит в базу
			// текстом JSON, а смещение больше ±15:59, которое принимает Go, Postgres не разберёт.
			answeredAt := clampTime(ans.AnsweredAt, *target.StartedAt, now).UTC().Truncate(time.Microsecond)
			if answeredAt.After(target.Deadline.Add(mockAnswerSlack)) {
				continue // после конца времени ответ не засчитывается, а очередь устройства не застревает
			}
			row := rows[ans.Position]
			question, err := questionKey(row.QuestionID, row.QuestionType, row.Body, row.Answer, row.QuestionNumericAnswer, row.Passage)
			if err != nil {
				return a, err
			}
			response := mockResponseOf(ans)
			correct, err := training.CheckResponse(question, response)
			if err != nil {
				if errors.Is(err, training.ErrBadAnswer) {
					return a, apperr.Invalid(fmt.Sprintf("answer at position %d", ans.Position), err)
				}
				return a, fmt.Errorf("check answer at position %d: %w", ans.Position, err)
			}
			var numeric []byte
			if n, ok := ans.NumericAnswer.Get(); ok {
				if numeric, err = encodeStoredNumeric(numericResponse(n)); err != nil {
					return a, err
				}
			}
			ids := ans.OptionIds
			if ids == nil {
				ids = []string{}
			}
			answer := savedMockAnswer{
				Position: ans.Position, OptionIDs: ids, NumericAnswer: numeric, SentenceID: optPtr(ans.SentenceId),
				Flagged: ans.Flagged, AnsweredAt: answeredAt, ElapsedMs: ans.ElapsedMs, Correct: correct,
			}
			// На позицию — один ответ, тот, что остался бы при записи по очереди: последний из самых поздних (более
			// ранний не записался бы поверх, равный — записался бы). Сохранённый с тем же временем UPDATE тоже заменит
			// (answered_at <=), как замена при записи по очереди.
			if i, ok := slot[ans.Position]; ok {
				if !answer.AnsweredAt.Before(saved[i].AnsweredAt) {
					saved[i] = answer
				}
				continue
			}
			slot[ans.Position] = len(saved)
			saved = append(saved, answer)
		}
		if len(saved) == 0 {
			return a, nil
		}
		answers, err := json.Marshal(saved)
		if err != nil {
			return a, fmt.Errorf("encode mock answers: %w", err)
		}
		if err := q.SaveMockAnswers(ctx, db.SaveMockAnswersParams{AttemptID: a.row.ID, Part: target.Part, Answers: answers}); err != nil {
			return a, fmt.Errorf("save mock answers: %w", err)
		}
		return a, nil
	})
	if err != nil {
		return fmt.Errorf("submit mock answers: %w", err)
	}
	return nil
}

// savedMockAnswer — ответ пачки для SaveMockAnswers (jsonb_to_recordset: имена полей — столбцы).
type savedMockAnswer struct {
	Position      int             `json:"position"`
	OptionIDs     []string        `json:"option_ids"`
	NumericAnswer json.RawMessage `json:"numeric_answer"`
	SentenceID    *string         `json:"sentence_id"`
	Flagged       bool            `json:"flagged"`
	AnsweredAt    time.Time       `json:"answered_at"`
	ElapsedMs     int             `json:"elapsed_ms"`
	Correct       bool            `json:"correct"`
}

// SaveMockEssay — автосохранение текста эссе; остаётся самый поздний по savedAt.
func (s *Service) SaveMockEssay(ctx context.Context, req *api.MockEssay, params api.SaveMockEssayParams) (api.SaveMockEssayRes, error) {
	var cond *precondition
	if v, ok := params.IfMatch.Get(); ok {
		c, err := parseIfMatch(v)
		if err != nil {
			return nil, err
		}
		cond = &c
	}
	// Текста на сервере ещё нет — версия 0 (договор MockEssayPart.revision).
	saved := api.EssaySaved{Revision: api.NewOptInt64(0)}
	err := s.changeMockAttempt(ctx, params.AttemptId, api.OptString{}, false, func(ctx context.Context, q *db.Queries, a mockAttempt, now time.Time) (mockAttempt, error) {
		a, err := s.closeExpiredParts(ctx, q, a, now, mockCloseGrace)
		if err != nil {
			return a, err
		}
		target, err := activeMockPart(a, mock.Essay)
		if err != nil {
			return a, err
		}
		if a.essay != nil {
			saved = api.EssaySaved{Revision: api.NewOptInt64(a.essay.Revision), SavedAt: api.NewOptDateTime(a.essay.SavedAt)}
		}
		savedAt := clampTime(req.SavedAt, *target.StartedAt, now)
		if savedAt.After(target.Deadline.Add(mockAnswerSlack)) {
			return a, nil // текст, набранный после конца времени, не засчитывается: ответ — с тем, что записано
		}
		row, err := saveMockEssay(ctx, q, cond, db.SaveMockEssayParams{AttemptID: a.row.ID, Body: req.Body, SavedAt: savedAt})
		switch {
		case errors.Is(err, pgx.ErrNoRows) && cond != nil:
			return a, essayRevisionConflict()
		case errors.Is(err, pgx.ErrNoRows):
			return a, nil // запоздавшее сохранение: свежее уже записано
		case err != nil:
			return a, fmt.Errorf("save mock essay: %w", err)
		}
		saved = api.EssaySaved{Revision: api.NewOptInt64(row.Revision), SavedAt: api.NewOptDateTime(row.SavedAt)}
		return a, nil
	})
	if err != nil {
		return nil, fmt.Errorf("save mock essay: %w", err)
	}
	// Без If-Match — 204, как до версий (SaveEssay).
	if cond == nil {
		return &api.SaveMockEssayNoContent{}, nil
	}
	return &saved, nil
}

// saveMockEssay — запись текста эссе пробника: без условия — по savedAt; с If-Match — поверх названной версии, а
// версия 0 — «текста на сервере ещё нет» (первое сохранение, если другое устройство не успело своё). Нет строки
// (pgx.ErrNoRows) — сохранение запоздало или версия разошлась.
func saveMockEssay(ctx context.Context, q *db.Queries, cond *precondition, p db.SaveMockEssayParams) (db.SaveMockEssayRow, error) {
	if cond == nil {
		return q.SaveMockEssay(ctx, p)
	}
	if cond.has(0) {
		row, err := q.CreateMockEssayIfAbsent(ctx, db.CreateMockEssayIfAbsentParams(p))
		if !errors.Is(err, pgx.ErrNoRows) {
			return db.SaveMockEssayRow(row), err
		}
	}
	row, err := q.SaveMockEssayIfMatch(ctx, db.SaveMockEssayIfMatchParams{
		Body: p.Body, SavedAt: p.SavedAt, AttemptID: p.AttemptID, Revisions: cond.match(),
	})
	return db.SaveMockEssayRow(row), err
}

// FinishMockPart закрывает часть; после первой секции меры выбирает вариант второй.
func (s *Service) FinishMockPart(ctx context.Context, req *api.MockPartFinish, params api.FinishMockPartParams) (*api.MockAttempt, error) {
	part := mock.Part(params.Part)
	return s.withMockAttempt(ctx, params.AttemptId, params.XTrainingCapabilities, func(ctx context.Context, q *db.Queries, a mockAttempt, now time.Time) (mockAttempt, error) {
		a, err := s.closeExpiredParts(ctx, q, a, now, mockCloseGrace)
		if err != nil {
			return a, err
		}
		c, done, err := a.rules().Finish(part, req.FinishedAt, req.TimedOut, now)
		if err != nil {
			return a, mockRuleError(err)
		}
		if done {
			return a, nil // повтор или часть уже закрыта по времени — та же попытка
		}
		target, _ := a.part(part)
		return s.closeMockPart(ctx, q, a, target, c.End, c.TimedOut)
	})
}

// AbandonMockAttempt — закончить досрочно. Идущая часть остаётся незакрытой: мера без обеих закрытых секций
// остаётся без балла, а пройденное до этого засчитывается.
func (s *Service) AbandonMockAttempt(ctx context.Context, params api.AbandonMockAttemptParams) (*api.MockAttempt, error) {
	return s.withMockAttempt(ctx, params.AttemptId, params.XTrainingCapabilities, func(ctx context.Context, q *db.Queries, a mockAttempt, now time.Time) (mockAttempt, error) {
		a, err := s.closeExpiredParts(ctx, q, a, now, 0)
		if err != nil || a.row.FinishedAt != nil {
			return a, err
		}
		return s.finishMockAttempt(ctx, q, a, now, true)
	})
}

// withMockAttempt — общий каркас изменений попытки: доступ, возможности клиента, транзакция с блокировкой
// попытки, ответ — попытка после изменения.
func (s *Service) withMockAttempt(ctx context.Context, id uuid.UUID, capsHeader api.OptString, change func(context.Context, *db.Queries, mockAttempt, time.Time) (mockAttempt, error)) (*api.MockAttempt, error) {
	var out *api.MockAttempt
	err := s.changeMockAttempt(ctx, id, capsHeader, true, func(ctx context.Context, q *db.Queries, a mockAttempt, now time.Time) (mockAttempt, error) {
		a, err := change(ctx, q, a, now)
		if err != nil {
			return a, err
		}
		out, err = mockAttemptView(ctx, q, a, now)
		return a, err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// changeMockAttempt — то же без вида попытки: ответы и автосохранение эссе его не отдают, и строить его — читать и
// собирать разборы всех вопросов на каждый ответ (ревью s2b п. 30).
func (s *Service) changeMockAttempt(ctx context.Context, id uuid.UUID, capsHeader api.OptString, withView bool, change func(context.Context, *db.Queries, mockAttempt, time.Time) (mockAttempt, error)) error {
	p, err := s.trainee(ctx)
	if err != nil {
		return err
	}
	var caps *trainingCapabilities
	if _, present := capsHeader.Get(); present {
		c, err := clientCapabilities(capsHeader)
		if err != nil {
			return err
		}
		caps = &c
	}
	err = s.inTx(ctx, func(tctx context.Context, q *db.Queries) error {
		a, err := lockMockAttempt(tctx, q, id, p.user.ID, withView)
		if err != nil {
			return err
		}
		if caps != nil {
			if err := caps.checkMock(a.answers); err != nil {
				return err
			}
		}
		a, err = change(tctx, q, a, s.now())
		if err != nil {
			return err
		}
		// И после изменения: старт части добавляет её вопросы, и клиент, который их не покажет, получает отказ, а
		// старт откатывается вместе с таймером.
		if caps != nil {
			return caps.checkMock(a.answers)
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("mock attempt: %w", err)
	}
	return nil
}

func (c trainingCapabilities) checkMock(rows []db.ListMockAnswerKeysRow) error {
	return c.checkForms(formsOfMockAnswers(rows))
}

// activeMockPart — часть, в которую сейчас можно отвечать.
func activeMockPart(a mockAttempt, part mock.Part) (db.MockPart, error) {
	if _, err := a.rules().Active(part); err != nil {
		return db.MockPart{}, mockRuleError(err)
	}
	target, _ := a.part(part)
	return target, nil
}

// closeExpiredParts закрывает идущую часть, если её время вышло раньше, чем now − grace.
func (s *Service) closeExpiredParts(ctx context.Context, q *db.Queries, a mockAttempt, now time.Time, grace time.Duration) (mockAttempt, error) {
	expired, ok := a.rules().Expired(now, grace)
	if !ok {
		return a, nil
	}
	target, _ := a.part(expired.Part)
	return s.closeMockPart(ctx, q, a, target, *target.Deadline, true)
}

// closeMockPart закрывает часть: после первой секции меры — маршрут второй, после последней части — конец попытки.
// Попытка под блокировкой не перечитывается: части и попытка обновляются строками из UPDATE … RETURNING.
func (s *Service) closeMockPart(ctx context.Context, q *db.Queries, a mockAttempt, target db.MockPart, end time.Time, timedOut bool) (mockAttempt, error) {
	finished, err := q.FinishMockPart(ctx, db.FinishMockPartParams{AttemptID: a.row.ID, Part: target.Part, FinishedAt: &end, TimedOut: timedOut})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return a, nil
	case err != nil:
		return a, fmt.Errorf("finish mock part: %w", err)
	}
	a = a.withPart(finished)
	part := target.Part
	if measure, ok := mock.MeasureOf(part); ok && mock.First(part) {
		correct := 0
		for _, r := range a.answersOf(part) {
			if r.Correct != nil && *r.Correct {
				correct++
			}
		}
		if _, has := a.part(mock.Second(part)); has {
			routed, err := q.SetMockPartStage(ctx, db.SetMockPartStageParams{
				AttemptID: a.row.ID, Part: mock.Second(part), Stage: new(mock.Route(measure, correct)),
			})
			switch {
			case err == nil:
				a = a.withPart(routed)
			case !errors.Is(err, pgx.ErrNoRows): // нет строки — маршрут уже выбран, он остаётся
				return a, fmt.Errorf("route second section: %w", err)
			}
		}
	}
	if a.rules().Last(target.Part) {
		return s.finishMockAttempt(ctx, q, a, end, false)
	}
	return a, nil
}

// finishMockAttempt заканчивает попытку и запоминает примерный балл для списка попыток и «Прогресса» — тем же
// оператором.
func (s *Service) finishMockAttempt(ctx context.Context, q *db.Queries, a mockAttempt, at time.Time, abandoned bool) (mockAttempt, error) {
	if a.row.FinishedAt != nil {
		return a, nil // закончена закрытием последней части по таймеру
	}
	measures, err := s.mockMeasures(ctx, q, a)
	if err != nil {
		return a, err
	}
	params := db.FinishMockAttemptParams{ID: a.row.ID, FinishedAt: &at, Abandoned: abandoned}
	for _, m := range measures {
		if m.Estimate == nil || m.Careless {
			continue
		}
		point, low, high := m.Estimate.Point, m.Estimate.Low, m.Estimate.High
		if m.Measure == training.Verbal {
			params.VerbalPoint, params.VerbalLow, params.VerbalHigh = &point, &low, &high
		} else {
			params.QuantPoint, params.QuantLow, params.QuantHigh = &point, &low, &high
		}
	}
	row, err := q.FinishMockAttempt(ctx, params)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return a, nil
	case err != nil:
		return a, fmt.Errorf("finish mock attempt: %w", err)
	}
	a.row = row
	return a, nil
}

// mockMeasures — итог мер охвата по закрытым секциям (docs/SCORING.md, §2–6).
func (s *Service) mockMeasures(ctx context.Context, q *db.Queries, a mockAttempt) ([]mock.MeasureResult, error) {
	scale, err := s.scales.load(a.row.Scale, func() (mock.Scale, error) { return loadScale(ctx, q, a.row.Scale) })
	if err != nil {
		return nil, err
	}
	var out []mock.MeasureResult
	for _, pair := range [][2]mock.Part{{mock.Verbal1, mock.Verbal2}, {mock.Quant1, mock.Quant2}} {
		first, ok := a.part(pair[0])
		if !ok {
			continue
		}
		measure, _ := mock.MeasureOf(pair[0])
		firstSection, err := mockSection(a, first)
		if err != nil {
			return nil, err
		}
		var secondSection *mock.Section
		if second, ok := a.part(pair[1]); ok && second.StartedAt != nil {
			sec, err := mockSection(a, second)
			if err != nil {
				return nil, err
			}
			secondSection = &sec
		}
		res, err := mock.Measure(measure, firstSection, secondSection, scale)
		if err != nil {
			return nil, fmt.Errorf("score %s: %w", measure, err)
		}
		out = append(out, res)
	}
	return out, nil
}

func mockSection(a mockAttempt, mp db.MockPart) (mock.Section, error) {
	sec := mock.Section{Finished: mp.FinishedAt != nil}
	if mp.Stage != nil {
		sec.Stage = *mp.Stage
	}
	for _, r := range a.answersOf(mp.Part) {
		given, err := storedResponse(r.OptionIds, r.NumericAnswer, r.SentenceID)
		if err != nil {
			return mock.Section{}, fmt.Errorf("%s position %d: %w", mp.Part, r.Position, err)
		}
		sec.Responses = append(sec.Responses, mock.Response{
			Answered:  given.Answered(),
			Correct:   r.Correct != nil && *r.Correct,
			OptionIDs: r.OptionIds,
			ElapsedMs: r.ElapsedMs,
		})
	}
	return sec, nil
}

func loadScale(ctx context.Context, q *db.Queries, id string) (mock.Scale, error) {
	row, err := q.GetScoreScale(ctx, id)
	if err != nil {
		return mock.Scale{}, fmt.Errorf("get score scale %s: %w", id, err)
	}
	rows, err := q.ListScoreConversions(ctx, id)
	if err != nil {
		return mock.Scale{}, fmt.Errorf("list score conversions: %w", err)
	}
	scale := mock.Scale{
		ID:        row.ID,
		HalfWidth: map[training.Section]int{training.Verbal: row.HalfWidthVerbal, training.Quant: row.HalfWidthQuant},
		Table:     map[training.Section]map[mock.Stage]map[int]int{},
	}
	for _, r := range rows {
		m, tier := training.Section(r.Measure), mock.Stage(r.Tier)
		if scale.Table[m] == nil {
			scale.Table[m] = map[mock.Stage]map[int]int{}
		}
		if scale.Table[m][tier] == nil {
			scale.Table[m][tier] = map[int]int{}
		}
		scale.Table[m][tier][r.Raw] = r.Scaled
	}
	return scale, nil
}

// GetMockResult — итог законченной попытки (макет X7).
func (s *Service) GetMockResult(ctx context.Context, params api.GetMockResultParams) (*api.MockResult, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	row, err := s.q.GetMockAttempt(qctx, db.GetMockAttemptParams{ID: params.AttemptId, UserID: p.user.ID})
	if err != nil {
		return nil, mockLookupError(err)
	}
	if row.MockAttempt.FinishedAt == nil {
		return nil, apperr.New(apperr.MockInProgress, "mock attempt is not finished", nil)
	}
	a, err := loadMockAttempt(qctx, s.q, row, false)
	if err != nil {
		return nil, err
	}
	measures, err := s.mockMeasures(qctx, s.q, a)
	if err != nil {
		return nil, err
	}
	edition, err := s.percentiles.load(a.row.PercentileEdition, func() (percentileEdition, error) {
		return loadPercentiles(qctx, s.q, a.row.PercentileEdition)
	})
	if err != nil {
		return nil, err
	}
	repeatedParts, err := s.q.MockRepeatedParts(qctx, db.MockRepeatedPartsParams{UserID: p.user.ID, FormID: a.row.FormID, StartedAt: a.row.StartedAt, ID: a.row.ID})
	if err != nil {
		return nil, fmt.Errorf("mock repeated parts: %w", err)
	}
	var repeated []training.Section
	for _, part := range repeatedParts {
		if m, ok := mock.MeasureOf(part); ok {
			repeated = append(repeated, m)
		}
	}
	out := &api.MockResult{
		AttemptId: a.row.ID, FormId: a.row.FormID, Title: a.title, Scope: api.MockScope(a.row.Scope), StartedAt: a.row.StartedAt,
		FinishedAt: *a.row.FinishedAt, DurationSeconds: mockDuration(a), Abandoned: a.row.Abandoned,
		Percentiles: api.MockPercentileEdition{ID: edition.table.Edition, WindowStart: edition.windowStart, WindowEnd: edition.windowEnd},
		Measures:    make([]api.MockMeasureResult, 0, len(measures)),
	}
	for _, m := range measures {
		r := api.MockMeasureResult{
			Measure: api.Section(m.Measure), Correct: m.Correct, Total: m.Total, Careless: m.Careless,
			Repeat: slices.Contains(repeated, m.Measure),
		}
		if m.Withheld != "" {
			r.Withheld = api.NewOptMockWithheld(api.MockWithheld(m.Withheld))
		}
		if e := m.Estimate; e != nil {
			score := api.MockScoreRange{Point: e.Point, Low: e.Low, High: e.High}
			if v, ok := edition.table.Percentile(m.Measure, e.Low); ok {
				score.PercentileLow = api.NewOptInt(percentileValue(v))
			}
			if v, ok := edition.table.Percentile(m.Measure, e.High); ok {
				score.PercentileHigh = api.NewOptInt(percentileValue(v))
			}
			r.Score = api.NewOptMockScoreRange(score)
		}
		out.Measures = append(out.Measures, r)
	}
	if essayPart, ok := a.part(mock.Essay); ok && essayPart.StartedAt != nil {
		words := 0
		if a.essay != nil {
			words = essay.CountWords(a.essay.Body)
		}
		res := api.MockEssayResult{Words: words}
		// Оценка эссе пробника — по кнопке на экране итога (evaluateMockEssay): она идёт в лимит.
		scored, err := s.q.GetMockEssayBand(qctx, db.GetMockEssayBandParams{MockAttemptID: &a.row.ID, UserID: p.user.ID})
		switch {
		case errors.Is(err, pgx.ErrNoRows):
		case err != nil:
			return nil, fmt.Errorf("mock essay band: %w", err)
		default:
			if band, ok := storedBand(scored.BandLow, scored.BandHigh, scored.Point); ok {
				res.EssayId = api.NewOptUUID(scored.ID)
				res.Band = api.NewOptEssayBand(band)
			}
		}
		out.Essay = api.NewOptMockEssayResult(res)
	}
	return out, nil
}

// percentileValue — пустая ячейка ETS отдаётся нулём: экран пишет «< 1».
func percentileValue(v *int) int {
	if v == nil {
		return 0
	}
	return *v
}

// percentileEdition — издание перцентилей ETS: окно сдававших для экрана и таблица (без active: он у версии меняется).
type percentileEdition struct {
	windowStart, windowEnd time.Time
	table                  mock.Percentiles
}

func loadPercentiles(ctx context.Context, q *db.Queries, id string) (percentileEdition, error) {
	row, err := q.GetPercentileEdition(ctx, id)
	if err != nil {
		return percentileEdition{}, fmt.Errorf("get percentile edition %s: %w", id, err)
	}
	rows, err := q.ListScorePercentiles(ctx, id)
	if err != nil {
		return percentileEdition{}, fmt.Errorf("list score percentiles: %w", err)
	}
	out := percentileEdition{
		windowStart: row.WindowStart.Time, windowEnd: row.WindowEnd.Time,
		table: mock.Percentiles{Edition: row.ID, Table: map[training.Section]map[int]*int{}},
	}
	for _, r := range rows {
		m := training.Section(r.Measure)
		if out.table.Table[m] == nil {
			out.table.Table[m] = map[int]*int{}
		}
		out.table.Table[m][r.Score] = r.Percentile
	}
	return out, nil
}

// mockDuration — время в частях без пауз между ними (mock.Attempt.Duration), в секундах.
func mockDuration(a mockAttempt) int { return int(a.rules().Duration() / time.Second) }

func mockResponseOf(a api.MockGivenAnswer) training.Response {
	out := training.Response{OptionIDs: a.OptionIds, SentenceID: a.SentenceId.Or("")}
	if v, ok := a.NumericAnswer.Get(); ok {
		r := numericResponse(v)
		out.Numeric = &r
	}
	return out
}

// mockAttemptView — попытка для клиента. Вопросы — только у начатых секций; ключ и разбор — только у закрытых. Вопросы
// с условием и разбором дочитываются здесь: изменения попытки их не читают (ревью s2b п. 30).
func mockAttemptView(ctx context.Context, q *db.Queries, a mockAttempt, now time.Time) (*api.MockAttempt, error) {
	items := a.items
	if !a.withView && slices.ContainsFunc(a.parts, func(mp db.MockPart) bool { return mp.StartedAt != nil }) {
		var err error
		if items, err = q.ListMockAnswers(ctx, a.row.ID); err != nil {
			return nil, fmt.Errorf("list mock answers: %w", err)
		}
	}
	out := &api.MockAttempt{
		ID: a.row.ID, FormId: a.row.FormID, Title: a.title, Scope: api.MockScope(a.row.Scope), StartedAt: a.row.StartedAt,
		Abandoned: a.row.Abandoned, ServerNow: now, Parts: make([]api.MockPart, 0, len(a.parts)),
	}
	if a.row.FinishedAt != nil {
		out.FinishedAt = api.NewOptDateTime(*a.row.FinishedAt)
	}
	rules := a.rules()
	for _, mp := range a.parts {
		part := mp.Part
		view := api.MockPart{
			Part: api.MockPartName(part), TimeLimitSeconds: mp.TimeLimitSeconds, Questions: mock.Questions(part), TimedOut: mp.TimedOut,
		}
		status := rules.Status(partState(mp))
		view.Status = api.MockPartStatus(status)
		closed := status == mock.PartFinished
		if mp.Stage != nil {
			view.Stage = api.NewOptMockStage(api.MockStage(*mp.Stage))
		}
		if mp.StartedAt != nil {
			view.StartedAt = api.NewOptDateTime(*mp.StartedAt)
			view.Deadline = api.NewOptDateTime(*mp.Deadline)
		}
		if mp.FinishedAt != nil {
			view.FinishedAt = api.NewOptDateTime(*mp.FinishedAt)
		}
		if part == mock.Essay && mp.StartedAt != nil {
			// Текста на сервере ещё нет — версия 0: If-Match "0" — «создать, если нет» (договор MockEssayPart.revision).
			part := api.MockEssayPart{Claim: a.row.EssayClaim, Instructions: a.row.EssayInstructions, Revision: api.NewOptInt64(0)}
			if a.essay != nil {
				part.Body = a.essay.Body
				part.SavedAt = api.NewOptDateTime(a.essay.SavedAt)
				part.Revision = api.NewOptInt64(a.essay.Revision)
			}
			view.Essay = api.NewOptMockEssayPart(part)
		}
		if mp.StartedAt != nil {
			rows := partRows(items, part, func(r db.ListMockAnswersRow) mock.Part { return r.Part })
			view.Items = make([]api.MockItem, 0, len(rows))
			for _, r := range rows {
				item, err := mockItem(r, closed)
				if err != nil {
					return nil, err
				}
				view.Items = append(view.Items, item)
			}
		}
		out.Parts = append(out.Parts, view)
	}
	return out, nil
}

func mockItem(r db.ListMockAnswersRow, reveal bool) (api.MockItem, error) {
	q, err := questionOf(r.Question, r.Passage, r.Figure)
	if err != nil {
		return api.MockItem{}, err
	}
	// У вопросов пробника своя схема договора, ссылок на теорию в ней нет: минуты статьи не нужны.
	full := apiQuestion(metaOf(r.Question, r.Topic, 0), q)
	item := api.MockItem{Position: r.Position, Question: api.ExamQuestion{
		ID: full.ID, QuestionType: full.QuestionType, Section: full.Section, Prompt: full.Prompt, Condition: full.Condition,
		QuantityA: full.QuantityA, QuantityB: full.QuantityB, Groups: full.Groups, SelectCount: full.SelectCount,
		NumericEntry: full.NumericEntry, Passage: full.Passage, Figure: full.Figure,
	}}
	if r.AnsweredAt != nil {
		a := api.MockGivenAnswer{Position: r.Position, OptionIds: r.OptionIds, Flagged: r.Flagged, AnsweredAt: *r.AnsweredAt}
		if r.ElapsedMs != nil {
			a.ElapsedMs = *r.ElapsedMs
		}
		if r.SentenceID != nil {
			a.SentenceId = api.NewOptString(*r.SentenceID)
		}
		if len(r.NumericAnswer) > 0 {
			n, err := decodeStoredNumeric(r.NumericAnswer)
			if err != nil {
				return api.MockItem{}, err
			}
			a.NumericAnswer = api.NewOptNumericAnswer(apiNumeric(n))
		}
		item.Answer = api.NewOptMockGivenAnswer(a)
	}
	if reveal {
		item.Review = api.NewOptMockReview(api.MockReview{
			TopicId: full.TopicId, TopicTitle: full.TopicTitle, Difficulty: full.Difficulty, Answer: full.Answer,
			NumericAnswer: full.NumericAnswer, Explanation: full.Explanation, Correct: r.Correct != nil && *r.Correct,
		})
	}
	return item, nil
}
