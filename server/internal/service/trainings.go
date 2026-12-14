package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/questionset"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// canTrain — можно ли человеку открывать тренировки. Платный контент не покидает сервер без проверки прав
// (AGENTS.md); пока идёт бета, тренировки открыты всем вошедшим (решение Даши 06.10.2026). Проверка
// подписки встанет сюда, а не в каждый обработчик. Незнакомая роль — отказ: новая роль не получает доступ
// молча.
func canTrain(u db.User) bool {
	return u.Role == api.RoleUser || u.Role == api.RoleAdmin
}

func (s *Service) trainee(ctx context.Context) (principal, error) {
	p, err := principalFrom(ctx)
	if err != nil {
		return principal{}, err
	}
	if !canTrain(p.user) {
		return principal{}, apperr.Denied("trainings are not available")
	}
	return p, nil
}

// StartTraining подбирает задания и отдаёт сессию целиком, чтобы она дожила без сети.
func (s *Service) StartTraining(ctx context.Context, req *api.TrainingRequest, params api.StartTrainingParams) (*api.TrainingSession, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	if !supportsAll(caps.Types, req.QuestionTypes) {
		return nil, apperr.Invalid("unsupported question type", nil)
	}
	types := make([]string, 0, len(req.QuestionTypes))
	domainTypes := make([]training.Type, 0, len(req.QuestionTypes))
	for _, t := range req.QuestionTypes {
		types = append(types, string(t))
		domainTypes = append(domainTypes, training.Type(t))
	}
	if err := training.CheckSelection(string(req.Exam), training.Section(req.Section), domainTypes); err != nil {
		return nil, apperr.Invalid(err.Error(), nil)
	}
	// Темы — множество; нормализуется копия запроса: повтор клиента не становится 400 и не попадает в пресет, а запрос
	// вызывающего кода остаётся неизменным.
	normalized := *req
	normalized.TopicIds = training.NormalizeTopics(req.TopicIds)
	req = &normalized
	request, err := req.MarshalJSON()
	if err != nil {
		return nil, fmt.Errorf("encode training request: %w", err)
	}
	// Отпечаток — присланное тело и возможности клиента: подбор зависит от них обоих.
	idem, err := newIdempotency(ctx, opStartTraining, params.IdempotencyKey, caps.canonical())
	if err != nil {
		return nil, err
	}
	var difficulty *string
	if d, ok := req.Difficulty.Get(); ok {
		v := string(d)
		difficulty = &v
	}
	topicIDs := make([]string, 0, len(req.TopicIds))
	for _, id := range req.TopicIds {
		topicIDs = append(topicIDs, string(id))
	}

	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	var session *api.TrainingSession
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		// Подбор, строки тренировки и условия заданий — под разделяемой блокировкой содержимого: импорт пакета
		// не поменяет ключ задания между подбором и выдачей, а начатый импорт тренировка дождётся.
		if err := questionset.ShareContentLock(tctx, q); err != nil {
			return err
		}
		// Повтор старта с тем же ключом — уже начатая тренировка, как её отдаёт чтение: новый подбор оставил бы
		// сироту, чьи задания ушли бы в «виденные».
		id, replay, err := idem.claim(tctx, q, p.user.ID)
		// После блокировки и ключа: ни ожидание импорта, ни ожидание параллельного повтора не съедают время
		// «Проверки». Тот же момент — начало новой тренировки и serverNow ответа (на повторе — момент ответа), так что
		// поправка часов клиента не включает задержку между записью и ответом.
		now := s.now()
		if err != nil {
			return err
		}
		if replay {
			session, err = trainingView(tctx, q, p.user.ID, id, caps, now)
			return err
		}
		valid, err := q.TrainingSelectionValid(tctx, db.TrainingSelectionValidParams{
			ExamID: string(req.Exam), Section: string(req.Section), TopicIds: topicIDs,
		})
		if err != nil {
			return fmt.Errorf("check training selection: %w", err)
		}
		if !valid {
			return apperr.Invalid("section or topics do not belong to exam", nil)
		}
		ids, err := q.PickQuestions(tctx, db.PickQuestionsParams{
			ExamID:  string(req.Exam),
			Section: training.Section(req.Section), QuestionTypes: types, TopicIds: topicIDs, Difficulty: difficulty,
			WithPassage: caps.Passage, WithFigure: caps.Figure,
			UserID: p.user.ID, MaxCount: req.Count, MistakesOnly: req.Source.Or(api.TrainingSourceCatalog) == api.TrainingSourceMistakes,
		})
		if err != nil {
			return fmt.Errorf("pick questions: %w", err)
		}
		if len(ids) == 0 {
			return apperr.New(apperr.NoQuestions, "no approved questions match", nil)
		}
		var limit *int
		if req.Mode == api.TrainingModeCheck {
			v := training.TimeLimitSeconds(training.Section(req.Section), len(ids))
			limit = &v
		}
		tr, err := q.CreateTraining(tctx, db.CreateTrainingParams{
			ExamID: string(req.Exam),
			UserID: p.user.ID, Mode: string(req.Mode), Section: string(req.Section), QuestionTypes: types,
			Request: request, TimeLimitSeconds: limit, StartedAt: now,
		})
		if err != nil {
			return fmt.Errorf("create training: %w", err)
		}
		if err := idem.complete(tctx, q, p.user.ID, tr.ID); err != nil {
			return err
		}
		if err := q.CreateTrainingItems(tctx, db.CreateTrainingItemsParams{TrainingID: tr.ID, QuestionIds: ids}); err != nil {
			return fmt.Errorf("create training items: %w", err)
		}
		rows, err := q.ListTrainingItems(tctx, tr.ID)
		if err != nil {
			return fmt.Errorf("list training items: %w", err)
		}
		session, err = sessionOf(tr, rows, now)
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("start training: %w", err)
	}
	return session, nil
}

// GetTraining — своя тренировка с ответами, которые уже дошли.
func (s *Service) GetTraining(ctx context.Context, params api.GetTrainingParams) (*api.TrainingSession, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	return trainingView(qctx, s.q, p.user.ID, params.TrainingId, caps, s.now())
}

// trainingView — тренировка человека с ответами, которые уже дошли: одно правило для чтения и повтора старта.
// Форма, которую клиент не покажет, — 409 unsupported_training, а не обрезанная сессия. now — часы сервера для serverNow.
func trainingView(ctx context.Context, q *db.Queries, userID, id uuid.UUID, caps trainingCapabilities, now time.Time) (*api.TrainingSession, error) {
	tr, err := q.GetTraining(ctx, db.GetTrainingParams{ID: id, UserID: userID})
	if err != nil {
		return nil, trainingLookupError(err)
	}
	rows, err := q.ListTrainingItems(ctx, tr.ID)
	if err != nil {
		return nil, fmt.Errorf("list training items: %w", err)
	}
	if err := caps.checkSession(tr, formsOfItems(rows)); err != nil {
		return nil, err
	}
	return sessionOf(tr, rows, now)
}

// trainingLookupError — чужая тренировка неотличима от несуществующей.
func trainingLookupError(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return apperr.New(apperr.NotFound, "training not found", nil)
	}
	return fmt.Errorf("get training: %w", err)
}

// SubmitTrainingAnswers записывает ответы из очереди устройства; верность считает сервер.
func (s *Service) SubmitTrainingAnswers(ctx context.Context, req *api.AnswerBatch, params api.SubmitTrainingAnswersParams) error {
	p, err := s.trainee(ctx)
	if err != nil {
		return err
	}
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return err
	}
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		// Замок сводок — раньше строки тренировки: триггер ответа берёт его, держа строку, а пересборка сводок,
		// держа его, правит границы тренировки (ShareAnswerRollups).
		if err := q.ShareAnswerRollups(tctx); err != nil {
			return fmt.Errorf("share answer rollups: %w", err)
		}
		tr, err := q.LockTraining(tctx, db.LockTrainingParams{ID: params.TrainingId, UserID: p.user.ID})
		if err != nil {
			return trainingLookupError(err)
		}
		if tr.FinishedAt != nil {
			return apperr.New(apperr.TrainingFinished, "training is finished", nil)
		}
		positions := make([]int, 0, len(req.Answers))
		for _, a := range req.Answers {
			positions = append(positions, a.Position)
		}
		keys, err := q.ListAnswerKeys(tctx, db.ListAnswerKeysParams{TrainingID: tr.ID, Positions: positions})
		if err != nil {
			return fmt.Errorf("list answer keys: %w", err)
		}
		if err := caps.checkSession(tr, formsOfKeys(keys)); err != nil {
			return err
		}
		practice := tr.Mode == string(api.TrainingModePractice)
		saved := make([]savedAnswer, 0, len(req.Answers))
		slot := make(map[int]int, len(req.Answers)) // позиция → её ответ в saved
		for _, a := range req.Answers {
			if a.Position >= len(keys) {
				return apperr.Invalid(fmt.Sprintf("position %d is outside the training", a.Position), nil)
			}
			question, err := answerKeyOf(keys[a.Position])
			if err != nil {
				return err
			}
			response := responseOf(a)
			correct, err := training.CheckResponse(question, response)
			if err != nil {
				if errors.Is(err, training.ErrBadAnswer) {
					return apperr.Invalid(fmt.Sprintf("answer at position %d", a.Position), err)
				}
				return fmt.Errorf("check answer at position %d: %w", a.Position, err)
			}
			// Пустой ответ без «Не знаю» (отметка «вернуться» без выбора, снятый выбор) — не ответ: верность не
			// ставится, и подсчёты (главная, прогресс, история, source=mistakes) не считают его ни ответом, ни
			// ошибкой — «без ответа» отдельное состояние, как в итоге. answered_at остаётся: по нему
			// SaveTrainingAnswers держит порядок ответов, пришедших не по порядку, и по нему считается активность.
			verdict := &correct
			if !response.DontKnow && !response.Answered() {
				verdict = nil
			}
			ids := a.OptionIds
			if ids == nil {
				ids = []string{}
			}
			// Время ответа — по часам устройства (отвечали без сети), но не раньше начала и не позже, чем ответ
			// дошёл: иначе ответ из «будущего» навсегда закрыл бы вопрос для следующих ответов «Проверки».
			var numeric json.RawMessage
			if n, ok := a.NumericAnswer.Get(); ok {
				if numeric, err = encodeStoredNumeric(numericResponse(n)); err != nil {
					return err
				}
			}
			// Срок «Проверки» здесь не проверяется: таймер и answeredAt — часы устройства, отсчёт идёт с получения
			// сессии, а не со startedAt сервера, поэтому задержка старта и сдвиг часов отбросили бы честные ответы
			// последних секунд. Ввод закрывает таймер клиента; подделанный клиент подделал бы и answeredAt (ревью
			// 10.12.2026, находка отклонена после обзора). Точность — микросекунды базы: ответы сравниваются так же,
			// как их сравнит UPDATE.
			answer := savedAnswer{
				Position: a.Position, OptionIDs: ids, NumericAnswer: numeric, SentenceID: optPtr(a.SentenceId),
				DontKnow: a.DontKnow, Flagged: a.Flagged, ElapsedMs: a.ElapsedMs, Correct: verdict,
				AnsweredAt: clampTime(a.AnsweredAt, tr.StartedAt, s.now()).Truncate(time.Microsecond),
			}
			// На позицию — один ответ, тот, что остался бы при записи по очереди: в «Практике» первый, в «Проверке» —
			// последний из самых поздних (более ранний не записался бы поверх, равный — записался бы).
			if i, ok := slot[a.Position]; ok {
				if !practice && !answer.AnsweredAt.Before(saved[i].AnsweredAt) {
					saved[i] = answer
				}
				continue
			}
			slot[a.Position] = len(saved)
			saved = append(saved, answer)
		}
		answers, err := json.Marshal(saved)
		if err != nil {
			return fmt.Errorf("encode answers: %w", err)
		}
		if err := q.SaveTrainingAnswers(tctx, db.SaveTrainingAnswersParams{TrainingID: tr.ID, KeepFirst: practice, Answers: answers}); err != nil {
			return fmt.Errorf("save answers: %w", err)
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("submit answers: %w", err)
	}
	return nil
}

// FinishTraining закрывает тренировку и считает итог; повторный вызов отдаёт тот же итог.
func (s *Service) FinishTraining(ctx context.Context, req *api.TrainingFinish, params api.FinishTrainingParams) (*api.TrainingSummary, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	var summary *api.TrainingSummary
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		tr, err := q.LockTraining(tctx, db.LockTrainingParams{ID: params.TrainingId, UserID: p.user.ID})
		if err != nil {
			return trainingLookupError(err)
		}
		if tr.FinishedAt == nil {
			// Конец — по часам устройства (тренировку могли закончить без сети), но не раньше начала и не
			// позже, чем запрос дошёл: часы устройства могут врать.
			end := clampTime(req.FinishedAt, tr.StartedAt, s.now())
			timedOut := training.TimedOut(training.Mode(tr.Mode), req.TimedOut)
			if err := q.FinishTraining(tctx, db.FinishTrainingParams{ID: tr.ID, FinishedAt: &end, TimedOut: timedOut}); err != nil {
				return fmt.Errorf("save training end: %w", err)
			}
			tr.FinishedAt, tr.TimedOut = &end, timedOut
		}
		rows, err := q.ListTrainingItems(tctx, tr.ID)
		if err != nil {
			return fmt.Errorf("list training items: %w", err)
		}
		if err := caps.checkSession(tr, formsOfItems(rows)); err != nil {
			return err
		}
		summary, err = summaryOf(tr, rows)
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("finish training: %w", err)
	}
	return summary, nil
}

func clampTime(t, lo, hi time.Time) time.Time {
	if t.Before(lo) {
		return lo
	}
	if t.After(hi) {
		return hi
	}
	return t
}

func summaryOf(tr db.Training, rows []db.ListTrainingItemsRow) (*api.TrainingSummary, error) {
	results := make([]training.Result, 0, len(rows))
	theory := map[string]int{}
	for _, r := range rows {
		theory[r.Topic.ID] = r.TheoryMinutes
		given, err := storedResponse(r.OptionIds, r.NumericAnswer, r.SentenceID)
		if err != nil {
			return nil, fmt.Errorf("position %d: %w", r.Position, err)
		}
		results = append(results, training.Result{
			Position: r.Position,
			TopicID:  r.Topic.ID,
			Title:    training.Text{Ru: r.Topic.TitleRu, En: r.Topic.TitleEn},
			Answered: given.Answered(),
			DontKnow: r.DontKnow,
			Correct:  r.Correct != nil && *r.Correct,
		})
	}
	sum := training.Summarize(results, tr.TimedOut)
	review := make([]api.TopicToReview, 0, len(sum.Review))
	for _, t := range sum.Review {
		review = append(review, api.TopicToReview{
			TopicId: api.TopicId(t.TopicID), Title: api.LocalizedText{Ru: t.Title.Ru, En: t.Title.En}, Mistakes: t.Mistakes, Positions: t.Positions,
			HasTheory: api.NewOptBool(theory[t.TopicID] > 0), TheoryMinutes: optMinutes(theory[t.TopicID]),
		})
	}
	return &api.TrainingSummary{
		Correct: sum.Correct, Total: sum.Total, Unanswered: sum.Unanswered,
		DurationSeconds: training.DurationSeconds(tr.StartedAt, *tr.FinishedAt, tr.TimeLimitSeconds), Review: review,
	}, nil
}

// savedAnswer — ответ пачки для SaveTrainingAnswers (jsonb_to_recordset: имена полей — столбцы).
type savedAnswer struct {
	Position      int             `json:"position"`
	OptionIDs     []string        `json:"option_ids"`
	NumericAnswer json.RawMessage `json:"numeric_answer"`
	SentenceID    *string         `json:"sentence_id"`
	DontKnow      bool            `json:"dont_know"`
	Flagged       bool            `json:"flagged"`
	AnsweredAt    time.Time       `json:"answered_at"`
	ElapsedMs     int             `json:"elapsed_ms"`
	Correct       *bool           `json:"correct"`
}

// sessionOf — сессия для клиента; now — часы сервера в момент ответа (serverNow): по ним устройство считает таймер
// «Проверки», а не по своим часам.
func sessionOf(tr db.Training, rows []db.ListTrainingItemsRow, now time.Time) (*api.TrainingSession, error) {
	items := make([]api.TrainingItem, 0, len(rows))
	for _, r := range rows {
		q, err := questionOf(r.Question, r.Passage, r.Figure)
		if err != nil {
			return nil, err
		}
		item := api.TrainingItem{Position: r.Position, Question: apiQuestion(metaOf(r.Question, r.Topic, r.TheoryMinutes), q)}
		if r.AnsweredAt != nil {
			a := api.GivenAnswer{
				Position: r.Position, OptionIds: r.OptionIds, DontKnow: r.DontKnow, Flagged: r.Flagged,
				AnsweredAt: *r.AnsweredAt,
			}
			if r.ElapsedMs != nil {
				a.ElapsedMs = *r.ElapsedMs
			}
			if r.SentenceID != nil {
				a.SentenceId = api.NewOptString(*r.SentenceID)
			}

			if len(r.NumericAnswer) > 0 {
				n, err := decodeStoredNumeric(r.NumericAnswer)
				if err != nil {
					return nil, err
				}
				a.NumericAnswer = api.NewOptNumericAnswer(apiNumeric(n))
			}

			item.Answer = api.NewOptGivenAnswer(a)
		}
		if r.Correct != nil {
			item.Correct = api.NewOptBool(*r.Correct)
		}
		items = append(items, item)
	}
	types := make([]api.QuestionType, 0, len(tr.QuestionTypes))
	for _, t := range tr.QuestionTypes {
		types = append(types, api.QuestionType(t))
	}
	out := &api.TrainingSession{
		Exam: api.NewOptExam(api.Exam(tr.ExamID)),
		ID:   tr.ID, Mode: api.TrainingMode(tr.Mode), Section: api.Section(tr.Section), QuestionTypes: types,
		StartedAt: tr.StartedAt, ServerNow: api.NewOptDateTime(now), Items: items,
	}
	if tr.TimeLimitSeconds != nil {
		out.TimeLimitSeconds = api.NewOptInt(*tr.TimeLimitSeconds)
	}
	if tr.FinishedAt != nil {
		out.FinishedAt = api.NewOptDateTime(*tr.FinishedAt)
		// Устройство, открывающее сессию из истории, считает итог по той же причине конца, что и здесь.
		out.TimedOut = api.NewOptBool(tr.TimedOut)
	}
	return out, nil
}
