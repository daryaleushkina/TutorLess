package service

import (
	"bytes"
	"context"
	cryptorand "crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/wordaudio"
	"github.com/daryaleushkina/greprepapp/server/internal/wordlearn"
	"github.com/daryaleushkina/greprepapp/server/internal/words"
)

// wordPoolSize — сколько других слов экзамена берётся для лишних вариантов: хватает на три варианта той же
// части речи у каждого из десяти слов, а читать весь словарь на каждый старт не нужно.
const wordPoolSize = 120

// GetWordsToday — счётчики для блока «N слов на сегодня» (W1).
func (s *Service) GetWordsToday(ctx context.Context, params api.GetWordsTodayParams) (*api.WordsToday, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	zone, _, err := s.wordZone(params.Tz)
	if err != nil {
		return nil, err
	}
	today := wordDate(wordlearn.DayOf(s.now(), zone))
	row, err := s.q.GetWordsToday(qctx, db.GetWordsTodayParams{UserID: p.user.ID, ExamID: string(params.Exam), Today: today})
	if err != nil {
		return nil, fmt.Errorf("words today: %w", err)
	}
	return &api.WordsToday{Due: row.Due, NewAvailable: row.NewAvailable, Queued: row.Queued}, nil
}

// LearnWord — «Учить» на карточке: слово первым среди новых.
func (s *Service) LearnWord(ctx context.Context, params api.LearnWordParams) error {
	p, err := s.trainee(ctx)
	if err != nil {
		return err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	// Тот же поиск, что у карточки: неодобренное и чужого экзамена не находится.
	word, err := s.q.GetWord(qctx, db.GetWordParams{ID: params.WordId, ExamID: string(params.Exam)})
	if errors.Is(err, pgx.ErrNoRows) {
		return apperr.New(apperr.NotFound, "word not found", nil)
	} else if err != nil {
		return fmt.Errorf("get word to learn: %w", err)
	}
	// Слово без карточки в занятие не попадёт, пока её не импортируют: «придёт в следующем занятии» было бы неправдой.
	senses, err := words.ReadSenses(word.Senses)
	if err != nil {
		return fmt.Errorf("word %s: %w", word.ID, err)
	}
	if len(senses) == 0 {
		return apperr.New(apperr.NoWords, "word has no card yet", nil)
	}
	err = s.q.QueueWord(qctx, db.QueueWordParams{UserID: p.user.ID, WordID: params.WordId, ExamID: string(params.Exam), At: s.now()})
	if err != nil {
		return fmt.Errorf("queue word: %w", err)
	}
	return nil
}

// cryptoRandom — случайность занятия из crypto/rand: занятия разных людей не повторяют друг друга, общий
// генератор не нужен под мьютексом. Чисел на занятие — сотни, скорость не важна.
type cryptoRandom struct{}

var _ wordlearn.Random = cryptoRandom{}

func (cryptoRandom) IntN(n int) int {
	v, err := cryptorand.Int(cryptorand.Reader, big.NewInt(int64(n)))
	if err != nil {
		// С Go 1.24 crypto/rand.Reader не возвращает ошибок: без источника случайности ОС процесс падает сам.
		panic(fmt.Sprintf("crypto/rand: %v", err))
	}
	return int(v.Int64())
}

// Shuffle — тасование Фишера — Йетса.
func (r cryptoRandom) Shuffle(n int, swap func(i, j int)) {
	for i := n - 1; i > 0; i-- {
		swap(i, r.IntN(i+1))
	}
}

func (r cryptoRandom) Perm(n int) []int {
	p := make([]int, n)
	for i := range p {
		p[i] = i
	}
	r.Shuffle(n, func(i, j int) { p[i], p[j] = p[j], p[i] })
	return p
}

// wordZone — зона клиента для местного дня «Учить слова»; без неё — UTC (клиенты, выпущенные до зоны). name —
// имя для записи в занятие.
func (s *Service) wordZone(tz api.OptString) (zone *time.Location, name string, err error) {
	name, ok := tz.Get()
	if !ok {
		return time.UTC, "UTC", nil
	}
	zone, err = s.clientZone(name)
	if err != nil {
		return nil, "", err
	}
	return zone, name, nil
}

// sessionZone — зона, в которой начато занятие. Её проверил старт; не загрузилась теперь (из базы зон убрали
// имя) — UTC с записью в журнал, а не ошибка: занятие должно закончиться.
func (s *Service) sessionZone(ctx context.Context, ws db.WordSession) *time.Location {
	zone, err := s.zones.get(ws.TimeZone)
	if err != nil {
		s.log.WarnContext(ctx, "word session zone", slog.String("session", ws.ID.String()), slog.String("zone", ws.TimeZone), slog.String("error", err.Error()))
		return time.UTC
	}
	return zone
}

// wordDate — местный день (полночь UTC даты) как date Postgres.
func wordDate(day time.Time) pgtype.Date {
	return pgtype.Date{Time: day, Valid: true}
}

// StartWordSession собирает занятие и отдаёт его целиком, чтобы оно дожило без сети.
func (s *Service) StartWordSession(ctx context.Context, req *api.WordSessionRequest, params api.StartWordSessionParams) (*api.WordSession, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	idem, err := newIdempotency(ctx, opStartWordSession, params.IdempotencyKey)
	if err != nil {
		return nil, err
	}
	zone, zoneName, err := s.wordZone(params.Tz)
	if err != nil {
		return nil, err
	}
	exam := string(req.Exam)
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	var session *api.WordSession
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		// Повтор с тем же ключом — уже начатое занятие, как его отдаёт чтение: новое заново отметило бы новые слова
		// начатыми и оставило бы сироту.
		if id, replay, err := idem.claim(tctx, q, p.user.ID); err != nil {
			return err
		} else if replay {
			session, err = wordSessionView(tctx, q, p.user.ID, id)
			return err
		}
		now := s.now()
		dueRows, err := q.ListDueWords(tctx, db.ListDueWordsParams{
			UserID: p.user.ID, ExamID: exam, Today: wordDate(wordlearn.DayOf(now, zone)), MaxCount: wordlearn.MaxFamiliar,
		})
		if err != nil {
			return fmt.Errorf("list due words: %w", err)
		}
		newRows, err := newWords(tctx, q, p.user.ID, exam)
		if err != nil {
			return err
		}
		if len(dueRows)+len(newRows) == 0 {
			return apperr.New(apperr.NoWords, "no words to learn", nil)
		}
		poolRows, err := q.ListWordPool(tctx, db.ListWordPoolParams{ExamID: exam, PoolSize: wordPoolSize})
		if err != nil {
			return fmt.Errorf("list word pool: %w", err)
		}
		familiar, err := mapCards(dueRows, func(r db.ListDueWordsRow) wordRow { return wordRow(r) })
		if err != nil {
			return err
		}
		news, err := mapCards(newRows, func(r wordRow) wordRow { return r })
		if err != nil {
			return err
		}
		pool, err := mapCards(poolRows, func(r db.ListWordPoolRow) wordRow { return wordRow(r) })
		if err != nil {
			return err
		}
		// Озвучка — до сборки шагов: диктант получает только озвученное слово.
		ids := make([]uuid.UUID, 0, len(news)+len(familiar))
		for _, c := range slices.Concat(news, familiar) {
			ids = append(ids, c.ID)
		}
		keys, err := wordaudio.Load(tctx, q, ids)
		if err != nil {
			return err
		}
		for _, group := range [][]wordlearn.Card{news, familiar} {
			for i := range group {
				voiceCard(&group[i], keys)
			}
		}
		opts := wordlearn.Options{Sound: req.Sound.Or(false), Microphone: req.Microphone.Or(false)}
		cards, steps := wordlearn.Build(news, familiar, pool, cryptoRandom{}, opts)
		wordsJSON, err := json.Marshal(cards)
		if err != nil {
			return fmt.Errorf("encode session words: %w", err)
		}
		stepsJSON, err := json.Marshal(steps)
		if err != nil {
			return fmt.Errorf("encode session steps: %w", err)
		}
		ws, err := q.CreateWordSession(tctx, db.CreateWordSessionParams{
			UserID: p.user.ID, ExamID: exam, StartedAt: now, TimeZone: zoneName, Format: wordSessionFormat, Words: wordsJSON, Steps: stepsJSON,
		})
		if err != nil {
			return fmt.Errorf("create word session: %w", err)
		}
		if err := idem.complete(tctx, q, p.user.ID, ws.ID); err != nil {
			return err
		}
		newIDs := make([]uuid.UUID, 0, len(news))
		for _, c := range news {
			newIDs = append(newIDs, c.ID)
		}
		if err := q.IntroduceWords(tctx, db.IntroduceWordsParams{UserID: p.user.ID, At: now, WordIds: newIDs}); err != nil {
			return fmt.Errorf("introduce words: %w", err)
		}
		session, err = wordSessionOf(ws, cards, steps, nil, nil)
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("start word session: %w", err)
	}
	return session, nil
}

// GetWordSession — своё занятие с попытками, которые уже дошли.
func (s *Service) GetWordSession(ctx context.Context, params api.GetWordSessionParams) (*api.WordSession, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	return wordSessionView(qctx, s.q, p.user.ID, params.SessionId)
}

// wordSessionView — занятие человека с попытками, которые уже дошли: одно правило для чтения и повтора старта.
func wordSessionView(ctx context.Context, q *db.Queries, userID, id uuid.UUID) (*api.WordSession, error) {
	ws, err := q.GetWordSession(ctx, db.GetWordSessionParams{ID: id, UserID: userID})
	if err != nil {
		return nil, wordSessionLookupError(err)
	}
	cards, steps, err := decodeWordSession(ws)
	if errors.Is(err, errWordSnapshotTrimmed) {
		// Занятие закончено давно, снимок стёрт: устройству, которое его не знает, оно уже не нужно.
		return nil, apperr.New(apperr.NotFound, "word session is too old", nil)
	}
	if err != nil {
		return nil, err
	}
	answers, err := q.ListWordSessionAnswers(ctx, ws.ID)
	if err != nil {
		return nil, fmt.Errorf("list word answers: %w", err)
	}
	known, err := q.ListWordSessionKnown(ctx, ws.ID)
	if err != nil {
		return nil, fmt.Errorf("list known words: %w", err)
	}
	return wordSessionOf(ws, cards, steps, answers, known)
}

// SubmitWordAnswers записывает попытки из очереди устройства; верность считает сервер.
func (s *Service) SubmitWordAnswers(ctx context.Context, req *api.WordAnswerBatch, params api.SubmitWordAnswersParams) error {
	p, err := s.trainee(ctx)
	if err != nil {
		return err
	}
	if len(req.Answers) == 0 && len(req.Known) == 0 {
		return apperr.Invalid("empty answer batch", nil)
	}
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		// Замок сводок — раньше строки занятия, как у ответов тренировки (ShareAnswerRollups).
		if err := q.ShareAnswerRollups(tctx); err != nil {
			return fmt.Errorf("share answer rollups: %w", err)
		}
		ws, err := q.LockWordSession(tctx, db.LockWordSessionParams{ID: params.SessionId, UserID: p.user.ID})
		if err != nil {
			return wordSessionLookupError(err)
		}
		cards, steps, err := decodeWordSession(ws)
		if errors.Is(err, errWordSnapshotTrimmed) {
			// Без снимка отметку «Уже знаю» не проверить, а занятие закончено давно.
			return apperr.New(apperr.WordSessionFinished, "word session is finished", nil)
		}
		if err != nil {
			return err
		}
		// «Уже знаю» — решение человека о слове, а не ответ занятия: отметка из очереди устройства принимается и после
		// конца (занятие могли закончить на другом устройстве), иначе слово молча осталось бы в изучении. Итог занятия
		// она уже не меняет. Ответы после конца — 409.
		if ws.FinishedAt != nil && (len(req.Answers) > 0 || len(req.Known) == 0) {
			return apperr.New(apperr.WordSessionFinished, "word session is finished", nil)
		}
		now := s.now()
		if err := saveKnownMarks(tctx, q, p.user.ID, ws, cards, req.Known, now); err != nil {
			return err
		}
		saves := make([]db.SaveWordAnswerParams, 0, len(req.Answers))
		for _, a := range req.Answers {
			if a.Position >= len(steps) {
				return apperr.Invalid(fmt.Sprintf("position %d is outside the session", a.Position), nil)
			}
			verdict, err := wordlearn.Check(steps[a.Position], a.Value)
			if errors.Is(err, wordlearn.ErrBadAnswer) {
				return apperr.Invalid(fmt.Sprintf("answer at position %d", a.Position), err)
			}
			if err != nil {
				return fmt.Errorf("check answer at position %d: %w", a.Position, err)
			}
			// Время ответа — по часам устройства (отвечали без сети), но не раньше начала и не позже, чем ответ
			// дошёл: ответ из «будущего» исказил бы минуты дня и навсегда закрыл попытку для замены.
			saves = append(saves, db.SaveWordAnswerParams{
				SessionID: ws.ID, Position: a.Position, Attempt: a.Attempt, Value: a.Value,
				Correct: verdict == wordlearn.Correct, Almost: verdict == wordlearn.Almost, Hinted: a.Hinted.Or(false),
				AnsweredAt: clampTime(a.AnsweredAt, ws.StartedAt, now),
			})
		}
		// Пачка проверена целиком до записи: неверный ответ отклоняет её всю. Запись — одним кругом к базе.
		return batchError("save word answer", q.SaveWordAnswer(tctx, saves).Exec)
	})
	if err != nil {
		return fmt.Errorf("submit word answers: %w", err)
	}
	return nil
}

// saveKnownMarks — «Уже знаю» из пачки: только новые слова этого занятия (знакомство есть только у них). Отметка
// ложится и в занятие (другое устройство пропустит шаги слова), и человеку — слово убирается из изучения сразу,
// даже если занятие бросят (решение Даши 07.12.2026).
func saveKnownMarks(ctx context.Context, q *db.Queries, userID uuid.UUID, ws db.WordSession, cards []wordlearn.Card, marks []api.WordKnownMark, now time.Time) error {
	// Тот же порядок блокировок строк user_words, что у завершения занятия, — по id слова.
	marks = slices.Clone(marks)
	slices.SortFunc(marks, func(a, b api.WordKnownMark) int { return bytes.Compare(a.WordId[:], b.WordId[:]) })
	for _, m := range marks {
		i := slices.IndexFunc(cards, func(c wordlearn.Card) bool { return c.ID == m.WordId })
		if i < 0 || !cards[i].New {
			return apperr.Invalid(fmt.Sprintf("word %s is not a new word of this session", m.WordId), nil)
		}
		at := clampTime(m.MarkedAt, ws.StartedAt, now)
		// Поздняя отметка (занятие уже закончено) убирает слово у человека, но в занятие не пишется: его итог закреплён
		// первым finish, и повтор finish должен отдать тот же итог.
		if ws.FinishedAt == nil {
			if err := q.SaveWordSessionKnown(ctx, db.SaveWordSessionKnownParams{SessionID: ws.ID, WordID: m.WordId, MarkedAt: at}); err != nil {
				return fmt.Errorf("save known mark: %w", err)
			}
		}
		if err := q.MarkUserWordKnown(ctx, db.MarkUserWordKnownParams{UserID: userID, WordID: m.WordId, ExamID: ws.ExamID, MarkedAt: at}); err != nil {
			return fmt.Errorf("mark word known: %w", err)
		}
	}
	return nil
}

// FinishWordSession закрывает занятие и ставит оценки FSRS; повторный вызов отдаёт тот же итог без новых оценок.
func (s *Service) FinishWordSession(ctx context.Context, req *api.WordSessionFinish, params api.FinishWordSessionParams) (*api.WordSessionSummary, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	tctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	var summary *api.WordSessionSummary
	err = pgx.BeginFunc(tctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		ws, err := q.LockWordSession(tctx, db.LockWordSessionParams{ID: params.SessionId, UserID: p.user.ID})
		if err != nil {
			return wordSessionLookupError(err)
		}
		// Повтор конца: итог закреплён первым концом и хранится, снимок для него не нужен (его могли уже стереть).
		if ws.FinishedAt != nil && ws.Summary != nil {
			summary, err = readWordSummary(ws)
			return err
		}
		cards, steps, err := decodeWordSession(ws)
		if err != nil {
			return err
		}
		rows, err := q.ListWordSessionAnswers(tctx, ws.ID)
		if err != nil {
			return fmt.Errorf("list word answers: %w", err)
		}
		answers := learnAnswers(rows)
		knownRows, err := q.ListWordSessionKnown(tctx, ws.ID)
		if err != nil {
			return fmt.Errorf("list known words: %w", err)
		}
		known := make(map[uuid.UUID]bool, len(knownRows))
		for _, k := range knownRows {
			known[k.WordID] = true
		}
		results := wordlearn.Results(cards, steps, answers, known)
		if ws.FinishedAt != nil {
			// Закончено до 00018, итога в базе нет: считается заново, как раньше.
			summary = wordSummaryOf(ws, cards, results, answers)
			return nil
		}
		// Конец — по часам устройства (занятие могли закончить без сети), в пределах от начала до «сейчас».
		end := clampTime(req.FinishedAt, ws.StartedAt, s.now())
		// Строки слов блокируются по порядку id, а не показа: два занятия с общими словами, законченные разом, иначе
		// могли бы взять блокировки навстречу друг другу и упасть взаимной блокировкой.
		byID := slices.Clone(cards)
		slices.SortFunc(byID, func(a, b wordlearn.Card) int { return bytes.Compare(a.ID[:], b.ID[:]) })
		knownNow, err := reviewWords(tctx, q, p.user.ID, ws.ExamID, byID, results, end, s.sessionZone(ctx, ws))
		if err != nil {
			return err
		}
		for _, id := range knownNow {
			// Итог закрепляется в занятии: повторный finish отдаёт тот же known, а не learned/again.
			if err := q.SaveWordSessionKnown(tctx, db.SaveWordSessionKnownParams{SessionID: ws.ID, WordID: id, MarkedAt: end}); err != nil {
				return fmt.Errorf("save known result: %w", err)
			}
			results[id] = wordlearn.Known
		}
		summary = wordSummaryOf(ws, cards, results, answers)
		raw, err := json.Marshal(storedWordSummaryOf(summary))
		if err != nil {
			return fmt.Errorf("encode word summary: %w", err)
		}
		if err := q.FinishWordSession(tctx, db.FinishWordSessionParams{ID: ws.ID, FinishedAt: &end, Summary: raw}); err != nil {
			return fmt.Errorf("finish word session: %w", err)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("finish word session: %w", err)
	}
	return summary, nil
}

// reviewWords — оценки слов занятия в расписании FSRS (Learned — Good, Again — Again), cards — по порядку id. Строки
// слов блокируются одним запросом: другое устройство, закончившее занятие с теми же словами одновременно, повторит
// своё повторение после этого, а не поверх него. Оценки пишутся одним пакетом (ревью s2b п. 26).
//
// Слово, убранное «Уже знаю» в другом занятии (брошенное занятие оставляет новые слова новыми, и следующее берёт их
// снова), не оценивается: отметка человека главнее ответов старого занятия. Такие слова — в known.
func reviewWords(ctx context.Context, q *db.Queries, userID uuid.UUID, exam string, cards []wordlearn.Card, results map[uuid.UUID]wordlearn.Result, at time.Time, zone *time.Location) (known []uuid.UUID, err error) {
	ids := make([]uuid.UUID, 0, len(cards))
	for _, c := range cards {
		if r := results[c.ID]; r == wordlearn.Learned || r == wordlearn.Again {
			ids = append(ids, c.ID)
		}
	}
	if len(ids) == 0 {
		return nil, nil
	}
	rows, err := q.LockUserWords(ctx, db.LockUserWordsParams{UserID: userID, WordIds: ids})
	if err != nil {
		return nil, fmt.Errorf("lock user words: %w", err)
	}
	byID := make(map[uuid.UUID]db.UserWord, len(rows))
	for _, r := range rows {
		byID[r.WordID] = r
	}
	saves := make([]db.SaveUserWordReviewParams, 0, len(ids))
	for _, id := range ids {
		memory := wordlearn.Memory{State: wordlearn.StateNew}
		if row, ok := byID[id]; ok {
			if row.KnownAt != nil {
				known = append(known, id)
				continue
			}
			memory = memoryOf(row)
		}
		next, err := wordlearn.Review(memory, results[id] == wordlearn.Learned, at, zone, id)
		if err != nil {
			return nil, fmt.Errorf("review word %s: %w", id, err)
		}
		saves = append(saves, db.SaveUserWordReviewParams{
			UserID: userID, WordID: id, ExamID: exam, State: string(next.State),
			Stability: &next.Stability, Difficulty: &next.Difficulty, DueOn: wordDate(next.DueOn),
			Reps: next.Reps, Lapses: next.Lapses, LastReviewAt: &next.LastReviewAt,
		})
	}
	if err := batchError("save word review", q.SaveUserWordReview(ctx, saves).Exec); err != nil {
		return nil, err
	}
	return known, nil
}

// batchError — первая ошибка пакета запросов (pgx.Batch) с номером строки; пакет закрывается в любом случае.
func batchError(name string, exec func(func(int, error))) error {
	var first error
	exec(func(i int, err error) {
		if err != nil && first == nil {
			first = fmt.Errorf("%s %d: %w", name, i, err)
		}
	})
	return first
}

func memoryOf(row db.UserWord) wordlearn.Memory {
	m := wordlearn.Memory{State: wordlearn.State(row.State), Reps: row.Reps, Lapses: row.Lapses}
	if row.Stability != nil {
		m.Stability = *row.Stability
	}
	if row.Difficulty != nil {
		m.Difficulty = *row.Difficulty
	}
	if row.DueOn.Valid {
		m.DueOn = row.DueOn.Time
	}
	if row.LastReviewAt != nil {
		m.LastReviewAt = *row.LastReviewAt
	}
	return m
}

// wordSessionLookupError — чужое занятие неотличимо от несуществующего.
func wordSessionLookupError(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return apperr.New(apperr.NotFound, "word session not found", nil)
	}
	return fmt.Errorf("get word session: %w", err)
}

// wordRow — общие поля строк словаря из запросов состава занятия.
type wordRow struct {
	ID           uuid.UUID
	Lemma        string
	PartOfSpeech *string
	Ipa          *string
	Senses       []byte
	Synonyms     []string
	Antonyms     []string
}

func mapCards[T any](rows []T, field func(T) wordRow) ([]wordlearn.Card, error) {
	out := make([]wordlearn.Card, 0, len(rows))
	for _, r := range rows {
		c, err := cardOf(field(r))
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, nil
}

// newWords — новые слова занятия: сначала добавленные «Учить» по времени добавления, потом не начатые по рейтингу,
// без повторов (добавленное слово не начато и есть в обоих списках). Два запроса по своим индексам вместо одного
// соединения всего словаря со словами человека (ревью s2b п. 24).
func newWords(ctx context.Context, q *db.Queries, userID uuid.UUID, exam string) ([]wordRow, error) {
	queued, err := q.ListQueuedWords(ctx, db.ListQueuedWordsParams{UserID: userID, ExamID: exam, MaxCount: wordlearn.MaxNew})
	if err != nil {
		return nil, fmt.Errorf("list queued words: %w", err)
	}
	out := make([]wordRow, 0, wordlearn.MaxNew)
	seen := make(map[uuid.UUID]bool, wordlearn.MaxNew)
	for _, r := range queued {
		out = append(out, wordRow(r))
		seen[r.ID] = true
	}
	if len(out) == wordlearn.MaxNew {
		return out, nil
	}
	// Запас на добавленные: они не начаты и могут стоять в начале рейтинга.
	unstarted, err := q.ListUnstartedWords(ctx, db.ListUnstartedWordsParams{UserID: userID, ExamID: exam, MaxCount: wordlearn.MaxNew + len(queued)})
	if err != nil {
		return nil, fmt.Errorf("list unstarted words: %w", err)
	}
	for _, r := range unstarted {
		if len(out) == wordlearn.MaxNew {
			break
		}
		if !seen[r.ID] {
			out = append(out, wordRow(r))
			seen[r.ID] = true
		}
	}
	return out, nil
}

// cardOf проверяет карточку из базы тем же разбором, что карточку словаря: испорченная — 500, а не занятие с
// пустыми вариантами.
func cardOf(r wordRow) (wordlearn.Card, error) {
	senses, err := words.ReadSenses(r.Senses)
	if err != nil {
		return wordlearn.Card{}, fmt.Errorf("word %s: %w", r.ID, err)
	}
	if len(senses) == 0 {
		return wordlearn.Card{}, fmt.Errorf("word %s has no meanings", r.ID)
	}
	c := wordlearn.Card{ID: r.ID, Lemma: r.Lemma, Synonyms: r.Synonyms, Antonyms: r.Antonyms}
	if r.PartOfSpeech != nil {
		c.PartOfSpeech = *r.PartOfSpeech
	}
	if r.Ipa != nil {
		c.IPA = *r.Ipa
	}
	// Ключи озвучки ставит voiceCard по таблице word_audio, а не столбец words.audio_key: озвучка привязана к
	// тексту, и правка карточки не должна оставить слово со старым звуком.
	for _, s := range senses {
		c.Senses = append(c.Senses, wordlearn.Sense{
			Definition: s.Definition, Translation: s.Translation, Example: s.Example, ExampleTranslation: s.ExampleTranslation,
			PartOfSpeech: s.PartOfSpeech,
		})
	}
	return c, nil
}

// WordSnapshotRetention — сколько хранится снимок (карточки и шаги) законченного занятия; итог и ответы остаются
// (ревью s2b п. 27). Стирает уборщик сервера (internal/maintenance).
const WordSnapshotRetention = 90 * 24 * time.Hour

// errWordSnapshotTrimmed — снимок законченного занятия стёрт уборщиком.
var errWordSnapshotTrimmed = errors.New("word session snapshot is trimmed")

// wordSessionFormat — формат снимка занятия, который пишет и читает этот сервер. Новое поле номер не меняет: снимок
// читается терпимо (поле сервера новее после отката выкладки пропускается). Номер растёт только у несовместимой
// правки — убранного или переименованного поля, другого смысла (ревью s2b п. 23).
const wordSessionFormat = 1

// decodeWordSession — снимок карточек и шаги из строки занятия; повреждённое содержимое — ошибка сервера.
func decodeWordSession(ws db.WordSession) ([]wordlearn.Card, []wordlearn.Step, error) {
	if ws.Words == nil {
		return nil, nil, errWordSnapshotTrimmed
	}
	if ws.Format > wordSessionFormat {
		return nil, nil, fmt.Errorf("word session %s has format %d, this server reads up to %d", ws.ID, ws.Format, wordSessionFormat)
	}
	var cards []wordlearn.Card
	var steps []wordlearn.Step
	for _, part := range []struct {
		name string
		raw  []byte
		into any
	}{{"words", ws.Words, &cards}, {"steps", ws.Steps, &steps}} {
		if err := json.Unmarshal(part.raw, part.into); err != nil {
			return nil, nil, fmt.Errorf("decode word session %s %s: %w", ws.ID, part.name, err)
		}
	}
	for i, s := range steps {
		if s.Position != i || !slices.ContainsFunc(cards, func(c wordlearn.Card) bool { return c.ID == s.WordID }) {
			return nil, nil, fmt.Errorf("word session %s: step %d does not match the session", ws.ID, i)
		}
	}
	return cards, steps, nil
}

func learnAnswers(rows []db.ListWordSessionAnswersRow) []wordlearn.Answer {
	out := make([]wordlearn.Answer, 0, len(rows))
	for _, r := range rows {
		out = append(out, wordlearn.Answer{
			Position: r.Position, Attempt: r.Attempt, Value: r.Value, Verdict: verdictOf(r.Correct, r.Almost),
			Hinted: r.Hinted, AnsweredAt: r.AnsweredAt,
		})
	}
	return out
}

func verdictOf(correct, almost bool) wordlearn.Verdict {
	switch {
	case correct:
		return wordlearn.Correct
	case almost:
		return wordlearn.Almost
	}
	return wordlearn.Wrong
}

func wordSessionOf(ws db.WordSession, cards []wordlearn.Card, steps []wordlearn.Step, answers []db.ListWordSessionAnswersRow, known []db.ListWordSessionKnownRow) (*api.WordSession, error) {
	out := &api.WordSession{
		ID: ws.ID, Exam: api.Exam(ws.ExamID), StartedAt: ws.StartedAt,
		Words: make([]api.WordCard, 0, len(cards)), Steps: make([]api.WordStep, 0, len(steps)),
		Answers: make([]api.WordAnswerResult, 0, len(answers)), Known: make([]api.WordKnownMark, 0, len(known)),
	}
	if ws.FinishedAt != nil {
		out.FinishedAt = api.NewOptDateTime(*ws.FinishedAt)
	}
	for _, c := range cards {
		out.Words = append(out.Words, apiWordCard(c))
		// Отметки — в порядке слов занятия, чтобы ответ не зависел от порядка строк в базе.
		if i := slices.IndexFunc(known, func(k db.ListWordSessionKnownRow) bool { return k.WordID == c.ID }); i >= 0 {
			out.Known = append(out.Known, api.WordKnownMark{WordId: c.ID, MarkedAt: known[i].MarkedAt})
		}
	}
	for _, s := range steps {
		out.Steps = append(out.Steps, apiWordStep(s))
	}
	for _, a := range answers {
		out.Answers = append(out.Answers, api.WordAnswerResult{
			Position: a.Position, Attempt: a.Attempt, Value: a.Value, Hinted: a.Hinted, AnsweredAt: a.AnsweredAt,
			Verdict: api.WordVerdict(verdictOf(a.Correct, a.Almost)),
		})
	}
	if err := out.Validate(); err != nil {
		return nil, fmt.Errorf("invalid word session %s in storage: %w", ws.ID, err)
	}
	return out, nil
}

// voiceCard ставит снимку карточки ключи озвучки слова, определений и примеров.
func voiceCard(c *wordlearn.Card, keys wordaudio.Keys) {
	c.AudioKey = keys.For(c.ID, c.Lemma)
	for i := range c.Senses {
		c.Senses[i].DefinitionAudioKey = keys.For(c.ID, c.Senses[i].Definition)
		c.Senses[i].ExampleAudioKey = keys.For(c.ID, c.Senses[i].Example)
	}
}

func apiWordCard(c wordlearn.Card) api.WordCard {
	senses := make([]api.WordSense, 0, len(c.Senses))
	for _, s := range c.Senses {
		sense := api.WordSense{Definition: s.Definition, Translation: s.Translation}
		if s.Example != "" {
			sense.Example = api.NewOptString(s.Example)
		}
		if s.ExampleTranslation != "" {
			sense.ExampleTranslation = api.NewOptString(s.ExampleTranslation)
		}
		sense.PartOfSpeech = optString(s.PartOfSpeech)
		sense.DefinitionAudioKey = optAudioKey(s.DefinitionAudioKey)
		sense.ExampleAudioKey = optAudioKey(s.ExampleAudioKey)
		senses = append(senses, sense)
	}
	out := api.WordCard{
		ID: c.ID, Lemma: c.Lemma, PartOfSpeech: optString(c.PartOfSpeech), Ipa: optString(c.IPA), AudioKey: optAudioKey(c.AudioKey),
		Senses: senses, Synonyms: nonNil(c.Synonyms), Antonyms: nonNil(c.Antonyms), IsNew: c.New,
	}
	return out
}

func apiWordStep(s wordlearn.Step) api.WordStep {
	out := api.WordStep{
		Position: s.Position, WordId: s.WordID, Kind: api.WordStepKind(s.Kind),
		Prompt: optString(s.Prompt), GapSentence: optString(s.GapSentence),
		Options: s.Options, Letters: s.Letters, Accepted: s.Accepted, Tiles: s.Tiles, TileOrder: s.TileOrder,
	}
	if s.Sense != nil {
		out.Sense = api.NewOptInt(*s.Sense)
	}
	if s.AnswerIndex != nil {
		out.AnswerIndex = api.NewOptInt(*s.AnswerIndex)
	}
	return out
}

// storedWordSummary — итог занятия в базе (word_sessions.summary): свой тип, а не WordSessionSummary договора, чтобы
// договор и хранение менялись раздельно; читается терпимо к полям сервера новее (ревью s2b пп. 23, 27).
type storedWordSummary struct {
	Words           []storedWordResult `json:"words"`
	NewCount        int                `json:"newCount"`
	ReviewedCount   int                `json:"reviewedCount"`
	DurationSeconds int                `json:"durationSeconds"`
}

type storedWordResult struct {
	WordID      uuid.UUID `json:"wordId"`
	Lemma       string    `json:"lemma"`
	Translation string    `json:"translation"`
	Result      string    `json:"result"`
}

func storedWordSummaryOf(s *api.WordSessionSummary) storedWordSummary {
	out := storedWordSummary{NewCount: s.NewCount, ReviewedCount: s.ReviewedCount, DurationSeconds: s.DurationSeconds}
	for _, w := range s.Words {
		out.Words = append(out.Words, storedWordResult{WordID: w.WordId, Lemma: w.Lemma, Translation: w.Translation, Result: string(w.Result)})
	}
	return out
}

// readWordSummary — итог, сохранённый первым концом; испорченный — ошибка сервера.
func readWordSummary(ws db.WordSession) (*api.WordSessionSummary, error) {
	var stored storedWordSummary
	if err := json.Unmarshal(ws.Summary, &stored); err != nil {
		return nil, fmt.Errorf("decode word session %s summary: %w", ws.ID, err)
	}
	out := &api.WordSessionSummary{
		Words: make([]api.WordResult, 0, len(stored.Words)), NewCount: stored.NewCount, ReviewedCount: stored.ReviewedCount,
		DurationSeconds: stored.DurationSeconds,
	}
	for _, w := range stored.Words {
		out.Words = append(out.Words, api.WordResult{WordId: w.WordID, Lemma: w.Lemma, Translation: w.Translation, Result: api.WordResultResult(w.Result)})
	}
	if err := out.Validate(); err != nil {
		return nil, fmt.Errorf("invalid word session %s summary in storage: %w", ws.ID, err)
	}
	return out, nil
}

func wordSummaryOf(ws db.WordSession, cards []wordlearn.Card, results map[uuid.UUID]wordlearn.Result, answers []wordlearn.Answer) *api.WordSessionSummary {
	out := &api.WordSessionSummary{
		Words:           make([]api.WordResult, 0, len(cards)),
		DurationSeconds: wordlearn.ActiveSeconds(ws.StartedAt, answers, maxAnswerGap),
	}
	for _, c := range cards {
		r := results[c.ID]
		out.Words = append(out.Words, api.WordResult{WordId: c.ID, Lemma: c.Lemma, Translation: c.Senses[0].Translation, Result: api.WordResultResult(r)})
		switch {
		case r == wordlearn.Unfinished || r == wordlearn.Known:
		case c.New:
			out.NewCount++
		default:
			out.ReviewedCount++
		}
	}
	return out
}

func optAudioKey(v string) api.OptAudioKey {
	if v == "" {
		return api.OptAudioKey{}
	}
	return api.NewOptAudioKey(api.AudioKey(v))
}

func optString(v string) api.OptString {
	if v == "" {
		return api.OptString{}
	}
	return api.NewOptString(v)
}

func nonNil(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}
