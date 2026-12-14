package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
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

// Виды готовых наборов. В договоре это открытая строка: клиент пропускает незнакомые виды.
const (
	presetLast  = "last"
	presetTimed = "timed"
)

// GetTrainingOptions — темы с числом заданий и готовые наборы для конструктора. Только типы, которые клиент
// умеет показывать: тип, добавленный на сервере позже, не ломает уже установленные версии.
func (s *Service) GetTrainingOptions(ctx context.Context, params api.GetTrainingOptionsParams) (*api.TrainingOptions, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	// Сначала заголовок — 400; потом экзамен аккаунта — 409 no_active_exam (как на главной).
	caps, err := clientCapabilities(params.XTrainingCapabilities)
	if err != nil {
		return nil, err
	}
	exam, err := requestExam(p, params.Exam)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	caps = caps.narrowed(params.Types)
	all, err := s.approvedCounts(qctx, exam)
	if err != nil {
		return nil, err
	}
	types := trainingTypes(caps.approvedRows(all), exam, caps.Types)
	availableTypes := make([]api.QuestionType, 0, len(types))
	for _, t := range types {
		availableTypes = append(availableTypes, t.QuestionType)
	}

	presets := []api.TrainingPreset{}
	last, hasLast, err := s.lastTraining(ctx, s.q, p.user.ID, exam, caps)
	if err != nil {
		return nil, err
	}
	timedSection := api.SectionVerbal
	// Набор конструктора — ещё и только из типов, по которым сейчас есть задания.
	if hasLast && supportsAll(availableTypes, last.Request.QuestionTypes) {
		presets = append(presets, api.TrainingPreset{Kind: presetLast, Request: last.Request})
		timedSection = last.Request.Section
	}
	if timed, ok := timedPreset(types, exam, timedSection); ok {
		presets = append(presets, timed)
	}
	return &api.TrainingOptions{Exam: api.NewOptExam(exam), Types: types, Presets: presets, MaxQuestions: training.MaxQuestions}, nil
}

func supportsAll(supported, types []api.QuestionType) bool {
	for _, t := range types {
		if !slices.Contains(supported, t) {
			return false
		}
	}
	return true
}

// trainingTypes — все поддержанные клиентом типы, даже пустые: конструктор показывает их с пометкой «скоро».
func trainingTypes(rows []db.CountApprovedQuestionsRow, exam api.Exam, supported []api.QuestionType) []api.TrainingType {
	types := []api.TrainingType{}
	type typeSection struct {
		typ     training.Type
		section api.Section
	}
	index := map[typeSection]int{}
	for t := range training.Types() {
		if training.ExamOf(t) != string(exam) || !slices.Contains(supported, api.QuestionType(t)) {
			continue
		}
		sections := []training.Section{training.SectionOf(t)}
		if t == training.MultipleChoice || t == training.MultipleChoiceMulti {
			for _, r := range rows {
				if r.QuestionType == string(t) && r.Section == string(training.Verbal) {
					sections = append(sections, training.Verbal)
					break
				}
			}
		}
		for _, sec := range sections {
			index[typeSection{t, api.Section(sec)}] = len(types)
			types = append(types, api.TrainingType{Section: api.Section(sec), QuestionType: api.QuestionType(t), PaceSeconds: training.PaceSeconds(sec), Topics: []api.TrainingTopic{}})
		}
	}
	for _, r := range rows {
		i, ok := index[typeSection{training.Type(r.QuestionType), api.Section(r.Section)}]
		if !ok {
			continue
		}
		topics := types[i].Topics
		if n := len(topics); n == 0 || topics[n-1].ID != r.TopicID {
			topics = append(topics, api.TrainingTopic{ID: r.TopicID, Title: api.LocalizedText{Ru: r.TitleRu, En: r.TitleEn}})
		}
		// Сложность темы приходит несколькими строками (с текстом и рисунком и без) — числа складываются.
		counts := &topics[len(topics)-1].Available
		switch r.Difficulty {
		case "easy":
			counts.Easy += r.Available
		case "medium":
			counts.Medium += r.Available
		case "hard":
			counts.Hard += r.Available
		}
		types[i].Topics = topics
	}
	return types
}

// timedPreset — «Проверка на время»: все типы раздела, где есть задания, как первая секция экзамена.
func timedPreset(types []api.TrainingType, exam api.Exam, section api.Section) (api.TrainingPreset, bool) {
	var qt []api.QuestionType
	for _, t := range types {
		if t.Section == section && len(t.Topics) > 0 {
			qt = append(qt, t.QuestionType)
		}
	}
	if qt == nil {
		return api.TrainingPreset{}, false
	}
	return api.TrainingPreset{Kind: presetTimed, Request: api.TrainingRequest{
		Exam: exam, Section: section, QuestionTypes: qt, TopicIds: []api.TopicId{}, Count: training.TimedCount, Mode: api.TrainingModeCheck,
	}}, true
}

// lastTraining — прошлая тренировка для «Как в прошлый раз» на главной и в конструкторе, одним правилом:
// ok=false — тренировок не было, в прошлой есть форма, которую клиент не покажет (caps уже сужены типами запроса
// клиента), или её запрос не разбирается по нынешнему договору. Последнее — не отказ экрана: набор пропадает,
// сбой — в журнал.
func (s *Service) lastTraining(ctx context.Context, q *db.Queries, userID uuid.UUID, exam api.Exam, caps trainingCapabilities) (api.LastTraining, bool, error) {
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	row, err := q.GetLastTraining(qctx, db.GetLastTrainingParams{
		UserID: userID, ExamID: string(exam), SupportedTypes: caps.strings(), WithPassage: caps.Passage, WithFigure: caps.Figure,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return api.LastTraining{}, false, nil
	}
	if err != nil {
		return api.LastTraining{}, false, fmt.Errorf("last training: %w", err)
	}
	if !row.Compatible {
		return api.LastTraining{}, false, nil
	}
	var request api.TrainingRequest
	if err := request.UnmarshalJSON(row.Request); err != nil {
		s.log.LogAttrs(ctx, slog.LevelError, "last training request", slog.String("error", err.Error()))
		return api.LastTraining{}, false, nil
	}
	if !supportsAll(caps.Types, request.QuestionTypes) {
		return api.LastTraining{}, false, nil
	}
	return api.LastTraining{Request: request, Size: row.Size}, true, nil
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
	for _, t := range req.QuestionTypes {
		if training.ExamOf(training.Type(t)) != string(req.Exam) || !training.FitsSection(training.Type(t), training.Section(req.Section)) {
			return nil, apperr.Invalid(fmt.Sprintf("question type %s is not in section %s", t, req.Section), nil)
		}
		types = append(types, string(t))
	}
	// Темы — множество. Нормализуем копию запроса, чтобы повтор клиента не превращался в 400 и не
	// попадал в пресет, а переданный вызывающим кодом запрос оставался неизменным.
	normalized := *req
	normalized.TopicIds = make([]api.TopicId, 0, len(req.TopicIds))
	seen := make(map[api.TopicId]struct{}, len(req.TopicIds))
	for _, id := range req.TopicIds {
		if _, exists := seen[id]; !exists {
			seen[id] = struct{}{}
			normalized.TopicIds = append(normalized.TopicIds, id)
		}
	}
	if req.TopicIds == nil {
		normalized.TopicIds = nil
	}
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
			Section: string(req.Section), QuestionTypes: types, TopicIds: topicIDs, Difficulty: difficulty,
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

// ReportQuestion — «Сообщить об ошибке» в задании.
func (s *Service) ReportQuestion(ctx context.Context, req *api.QuestionReport, params api.ReportQuestionParams) error {
	p, err := s.trainee(ctx)
	if err != nil {
		return err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	var trainingID *uuid.UUID
	if id, ok := req.TrainingId.Get(); ok {
		trainingID = &id
	}
	var reportID *uuid.UUID
	if id, ok := req.ReportId.Get(); ok {
		reportID = &id
	}
	report := db.InsertQuestionReportParams{
		UserID: &p.user.ID, QuestionID: params.QuestionId, TrainingID: trainingID,
		Kind: string(req.Kind), Text: optPtr(req.Text), ReportID: reportID,
	}
	key := db.GetQuestionReportParams{UserID: report.UserID, ReportID: reportID}
	if reportID != nil {
		// Ответ мог потеряться до снятия задания: принятую жалобу подтверждаем без новой проверки контента.
		stored, err := s.q.GetQuestionReport(qctx, key)
		if err == nil {
			return compareQuestionReport(stored, report)
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("get question report: %w", err)
		}
	}
	if id, ok := req.TrainingId.Get(); ok {
		if _, err := s.q.GetTraining(qctx, db.GetTrainingParams{ID: id, UserID: p.user.ID}); err != nil {
			return trainingLookupError(err)
		}
		// Привязка к тренировке — только если задание из неё: иначе в админке была бы ложная подсказка.
		in, err := s.q.TrainingHasQuestion(qctx, db.TrainingHasQuestionParams{TrainingID: id, QuestionID: params.QuestionId})
		if err != nil {
			return fmt.Errorf("check training question: %w", err)
		}
		if !in {
			return apperr.New(apperr.NotFound, "question is not in the training", nil)
		}
	}
	ok, err := s.q.QuestionReportable(qctx, db.QuestionReportableParams{QuestionID: params.QuestionId, UserID: p.user.ID})
	if err != nil {
		return fmt.Errorf("check question: %w", err)
	}
	if !ok {
		return apperr.New(apperr.NotFound, "question not found", nil)
	}
	inserted, err := s.q.InsertQuestionReport(qctx, report)
	if err != nil {
		return fmt.Errorf("insert question report: %w", err)
	}
	if inserted == 0 && reportID == nil {
		// Та же открытая жалоба без ключа уже есть — повтор принят, второй строки нет.
		return nil
	}
	if inserted == 0 {
		// ON CONFLICT дождался конкурирующей вставки. Отдельный SELECT видит её после commit;
		// CTE в том же SQL мог бы остаться со снимком базы до вставки и не найти запись.
		stored, err := s.q.GetQuestionReport(qctx, key)
		if err != nil {
			return fmt.Errorf("get concurrent question report: %w", err)
		}
		return compareQuestionReport(stored, report)
	}
	return nil
}

func compareQuestionReport(stored db.GetQuestionReportRow, report db.InsertQuestionReportParams) error {
	if stored.QuestionID != report.QuestionID || stored.Kind != report.Kind ||
		!sameOptional(stored.Text, report.Text) || !sameOptional(stored.TrainingID, report.TrainingID) {
		return apperr.New(apperr.ReportIDConflict, "reportId already used with different content", nil)
	}
	return nil
}

func sameOptional[T comparable](a, b *T) bool {
	return (a == nil && b == nil) || (a != nil && b != nil && *a == *b)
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

// questionKey — то, чем проверяется ответ: тип, условие, ключ и (у «выделить предложение») текст отрывка.
func questionKey(id uuid.UUID, questionType string, body []byte, answer []string, numeric, passage []byte) (training.Question, error) {
	q := training.Question{Type: training.Type(questionType), Answer: answer}
	if err := json.Unmarshal(body, &q.Body); err != nil {
		return training.Question{}, fmt.Errorf("decode question %s body: %w", id, err)
	}
	if len(numeric) > 0 {
		n, err := decodeStoredNumeric(numeric)
		if err != nil {
			return training.Question{}, err
		}
		q.NumericAnswer = &n
	}
	if len(passage) > 0 {
		if err := json.Unmarshal(passage, &q.Body.Passage); err != nil {
			return training.Question{}, fmt.Errorf("decode passage: %w", err)
		}
	}
	if err := training.ValidateNumericKey(q); err != nil {
		return training.Question{}, fmt.Errorf("question %s: %w", id, err)
	}
	return q, nil
}

// answerKeyOf — задание для проверки ответа: без рисунка и разбора, которые проверка не читает.
func answerKeyOf(r db.ListAnswerKeysRow) (training.Question, error) {
	return questionKey(r.QuestionID, r.QuestionType, r.Body, r.Answer, r.QuestionNumericAnswer, r.Passage)
}

// questionOf — задание в виде правил training, целиком (показ сессии и итога): хранимая строка questions, текст и
// рисунок. Тренировка и пробник читают строку sqlc.embed(q) — переходника между строками запросов нет, и новый
// столбец задания доходит до обоих сам.
func questionOf(sq db.Question, passage, figure []byte) (training.Question, error) {
	q, err := questionKey(sq.ID, sq.QuestionType, sq.Body, sq.Answer, sq.NumericAnswer, passage)
	if err != nil {
		return training.Question{}, err
	}
	if len(figure) > 0 {
		if err := json.Unmarshal(figure, &q.Body.Figure); err != nil {
			return training.Question{}, fmt.Errorf("decode figure: %w", err)
		}
	}
	if err := json.Unmarshal(sq.Explanation, &q.Explanation); err != nil {
		return training.Question{}, fmt.Errorf("decode question %s explanation: %w", sq.ID, err)
	}
	return q, nil
}

// metaOf — подпись задания: тема, раздел, сложность; theoryMinutes — статья теории темы (0 — нет или не нужна).
func metaOf(q db.Question, t db.Topic, theoryMinutes int) questionMeta {
	return questionMeta{
		ID: q.ID, Section: t.Section, TopicID: t.ID, TopicTitle: training.Text{Ru: t.TitleRu, En: t.TitleEn},
		Difficulty: q.Difficulty, TheoryMinutes: theoryMinutes,
	}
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

// questionMeta — то, что задание берёт не из своего содержимого: id, тему, сложность и минуты чтения одобренной
// статьи теории темы (0 — статьи нет). У задания тренировки это строка базы, у мини-проверки теории — статья
// (service/theory.go).
type questionMeta struct {
	ID            uuid.UUID
	Section       string
	TopicID       string
	TopicTitle    training.Text
	Difficulty    string
	TheoryMinutes int
}

// optMinutes — theoryMinutes в договоре: только у темы со статьёй.
func optMinutes(minutes int) api.OptInt {
	if minutes <= 0 {
		return api.OptInt{}
	}
	return api.NewOptInt(minutes)
}

// apiQuestion — задание в виде договора. Одно преобразование на задания тренировки и мини-проверки теории: клиент
// показывает и проверяет их одним экраном.
func apiQuestion(m questionMeta, q training.Question) api.Question {
	groups := make([]api.OptionGroup, 0, len(q.Body.Groups))
	for _, g := range q.Body.Groups {
		opts := make([]api.QuestionOption, 0, len(g.Options))
		for _, o := range g.Options {
			opts = append(opts, api.QuestionOption{ID: o.ID, Text: o.Text})
		}
		groups = append(groups, api.OptionGroup{Options: opts})
	}
	why := make([]api.OptionExplanation, 0, len(q.Explanation.Options))
	for _, o := range q.Explanation.Options {
		why = append(why, api.OptionExplanation{OptionId: o.OptionID, Text: api.LocalizedText{Ru: o.Text.Ru, En: o.Text.En}})
	}
	out := api.Question{
		ID: m.ID, QuestionType: api.QuestionType(q.Type), Section: api.Section(m.Section), TopicId: api.TopicId(m.TopicID),
		TopicTitle: api.LocalizedText{Ru: m.TopicTitle.Ru, En: m.TopicTitle.En}, Difficulty: api.Difficulty(m.Difficulty),
		Prompt: q.Body.Prompt, Groups: groups, SelectCount: q.Body.SelectCount, Answer: q.Answer,
		Explanation: api.Explanation{Solution: api.LocalizedText{Ru: q.Explanation.Solution.Ru, En: q.Explanation.Solution.En}, Options: why},
		HasTheory:   api.NewOptBool(m.TheoryMinutes > 0), TheoryMinutes: optMinutes(m.TheoryMinutes),
	}
	if q.NumericAnswer != nil {
		out.NumericAnswer = api.NewOptNumericAnswer(apiNumeric(*q.NumericAnswer))
	}
	if q.Body.NumericEntry != nil {
		n := api.NumericEntry{Format: api.NumericEntryFormat(q.Body.NumericEntry.Format)}
		if p := q.Body.NumericEntry.DecimalPlaces; p != nil {
			n.DecimalPlaces = api.NewOptInt(*p)
		}
		if u := q.Body.NumericEntry.UnitBefore; u != "" {
			n.UnitBefore = api.NewOptString(u)
		}
		if u := q.Body.NumericEntry.UnitAfter; u != "" {
			n.UnitAfter = api.NewOptString(u)
		}
		out.NumericEntry = api.NewOptNumericEntry(n)
	}
	if q.Body.Passage != nil {
		p := api.Passage{ID: q.Body.Passage.ID, Paragraphs: []api.PassageParagraph{}}
		for _, paragraph := range q.Body.Passage.Paragraphs {
			par := api.PassageParagraph{Sentences: []api.PassageSentence{}}
			for _, sentence := range paragraph.Sentences {
				par.Sentences = append(par.Sentences, api.PassageSentence{ID: sentence.ID, Text: sentence.Text})
			}
			p.Paragraphs = append(p.Paragraphs, par)
		}
		out.Passage = api.NewOptPassage(p)
	}
	if q.Body.Figure != nil {
		f := q.Body.Figure
		fig := api.DataFigure{ID: f.ID, Kind: api.DataFigureKind(f.Kind), Title: f.Title, XLabel: f.XLabel, YLabel: f.YLabel, Unit: f.Unit, Categories: f.Categories, Description: f.Description, Series: []api.DataSeries{}}
		for _, series := range f.Series {
			fig.Series = append(fig.Series, api.DataSeries{ID: series.ID, Label: series.Label, Values: series.Values})
		}
		out.Figure = api.NewOptDataFigure(fig)
	}

	if q.Body.Condition != "" {
		out.Condition = api.NewOptString(q.Body.Condition)
	}
	if q.Body.QuantityA != "" {
		out.QuantityA = api.NewOptString(q.Body.QuantityA)
	}
	if q.Body.QuantityB != "" {
		out.QuantityB = api.NewOptString(q.Body.QuantityB)
	}
	return out
}
