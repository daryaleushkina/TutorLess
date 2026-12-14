// Package questionset — набор заданий одним файлом JSON (темы, тексты, рисунки, задания): разбор с теми же
// проверками, что у контента из админки, и запись в базу одной транзакцией. Им пользуются набор для разработки
// (internal/devseed, greprep seed-dev) и пакет из приватного репозитория контента (greprep import-questions):
// формат один, поэтому пакет проверяется ровно теми правилами, которые уже держит набор разработки.
package questionset

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/daryaleushkina/greprepapp/server/internal/content"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// Topic — тема заданий.
type Topic struct {
	ID       string        `json:"id"`
	Exam     string        `json:"exam"`
	Section  string        `json:"section"`
	Title    training.Text `json:"title"`
	Position int           `json:"position"`
}

// Question — задание набора. Общий текст и рисунок — ссылкой на passages и figures, а не внутри body.
type Question struct {
	ID            uuid.UUID                 `json:"id"`
	Type          training.Type             `json:"type"`
	Topic         string                    `json:"topic"`
	Difficulty    string                    `json:"difficulty"`
	Body          training.Body             `json:"body"`
	Answer        []string                  `json:"answer"`
	Explanation   training.Explanation      `json:"explanation"`
	NumericAnswer *training.NumericResponse `json:"numericAnswer,omitempty"`
	PassageID     string                    `json:"passageId,omitempty"`
	FigureID      string                    `json:"figureId,omitempty"`
}

// Set — весь набор.
type Set struct {
	Topics    []Topic            `json:"topics"`
	Passages  []training.Passage `json:"passages"`
	Figures   []training.Figure  `json:"figures"`
	Questions []Question         `json:"questions"`
}

// Parse разбирает файл набора: лишнее поле или данные после объекта — ошибка, а не молча выброшенный контент.
func Parse(data []byte) (Set, error) {
	var s Set
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&s); err != nil {
		return Set{}, fmt.Errorf("decode question set: %w", err)
	}
	if err := dec.Decode(new(any)); !errors.Is(err, io.EOF) {
		return Set{}, errors.New("question set contains trailing data")
	}
	if err := Validate(s); err != nil {
		return Set{}, err
	}
	return s, nil
}

// Validate проверяет набор целиком: темы и материалы без повторов, каждое задание — в разделе своей темы и
// собрано по правилам своего типа (training.Validate, включая формулы).
func Validate(s Set) error {
	if len(s.Questions) == 0 {
		return errors.New("question set has no questions")
	}
	sections := map[string]string{}
	exams := map[string]string{}
	// Неиспользуемые темы допустимы: пакет объявляет все темы раздела, а задания есть не у каждой.
	for _, t := range s.Topics {
		if t.ID == "" || t.Exam == "" || t.Title.Ru == "" || t.Title.En == "" {
			return fmt.Errorf("topic %q: id, exam and both titles are required", t.ID)
		}
		if sec := training.Section(t.Section); sec != training.Verbal && sec != training.Quant {
			return fmt.Errorf("topic %s: section %q", t.ID, t.Section)
		}
		if _, ok := exams[t.ID]; ok {
			return fmt.Errorf("duplicate topic %s", t.ID)
		}
		sections[t.ID] = t.Section
		exams[t.ID] = t.Exam
	}

	passages := map[string]training.Passage{}
	for _, p := range s.Passages {
		if err := training.ValidatePassage(p); err != nil {
			return err
		}
		if _, ok := passages[p.ID]; ok {
			return fmt.Errorf("duplicate passage %s", p.ID)
		}
		passages[p.ID] = p
	}
	figures := map[string]training.Figure{}
	for _, f := range s.Figures {
		if err := training.ValidateFigure(f); err != nil {
			return err
		}
		if _, ok := figures[f.ID]; ok {
			return fmt.Errorf("duplicate figure %s", f.ID)
		}
		figures[f.ID] = f
	}
	// Повтор id в одном файле при записи молча оставил бы последнее задание, а нулевой id — задание без
	// «id» в файле: оба — ошибка составителя.
	ids := map[uuid.UUID]bool{}
	for _, q := range s.Questions {
		if err := training.ContentID("question", q.ID); err != nil {
			return err
		}
		if ids[q.ID] {
			return fmt.Errorf("duplicate question %s", q.ID)
		}
		ids[q.ID] = true
		if exams[q.Topic] != training.ExamOf(q.Type) || !training.FitsSection(q.Type, training.Section(sections[q.Topic])) {
			return fmt.Errorf("question %s: topic %q is not in the section of %s", q.ID, q.Topic, q.Type)
		}
		switch q.Difficulty {
		case "easy", "medium", "hard":
		default:
			return fmt.Errorf("question %s: difficulty %q", q.ID, q.Difficulty)
		}
		body := q.Body
		if body.Passage != nil || body.Figure != nil {
			return fmt.Errorf("question %s: materials must use shared ids", q.ID)
		}
		if q.PassageID != "" {
			p, ok := passages[q.PassageID]
			if !ok {
				return fmt.Errorf("question %s: unknown passage %s", q.ID, q.PassageID)
			}
			body.Passage = &p
		}
		if q.FigureID != "" {
			f, ok := figures[q.FigureID]
			if !ok {
				return fmt.Errorf("question %s: unknown figure %s", q.ID, q.FigureID)
			}
			body.Figure = &f
		}
		if (body.Passage != nil && sections[q.Topic] != "verbal") || (body.Figure != nil && sections[q.Topic] != "quant") || (sections[q.Topic] == "verbal" && (q.Type == training.MultipleChoice || q.Type == training.MultipleChoiceMulti) && body.Passage == nil) {
			return fmt.Errorf("question %s: materials do not fit question section", q.ID)
		}
		err := training.Validate(training.Question{Type: q.Type, Body: body, Answer: q.Answer, NumericAnswer: q.NumericAnswer, Explanation: q.Explanation})
		if err != nil {
			return fmt.Errorf("question %s: %w", q.ID, err)
		}
	}
	return nil
}

// contentLockKey — ключ транзакционной рекомендательной блокировки содержимого заданий: импорт пакета и
// seed-dev берут её исключительно, старт тренировки — разделяемо (ShareContentLock). Старты не мешают друг
// другу, импорт ждёт идущие старты и проверяет «уже в тренировках» после них, новые старты ждут импорт и
// подбирают уже новое. Блокировки строк (FOR SHARE в подборе, FOR UPDATE в импорте) брались бы в разном
// порядке — подбор идёт по random() — и давали бы взаимную блокировку, а FOR SHARE на каждом старте писал бы
// в заголовки строк ради редкой ручной команды. Число — «tutor» в ASCII; любое, лишь бы не ключ миграций
// goose (4097083626).
const contentLockKey int64 = 0x7475746f72

// ShareContentLock — первый оператор транзакции, которая подбирает задания и записывает тренировку
// (StartTraining): до её конца импорт пакета не начнётся, а начатый импорт она дождётся.
func ShareContentLock(ctx context.Context, q *db.Queries) error {
	if err := q.ShareQuestionContent(ctx, contentLockKey); err != nil {
		return fmt.Errorf("share question content lock: %w", err)
	}
	return nil
}

// Result — что сделал импорт; точный повтор — все счётчики 0.
type Result struct {
	// Changed — сколько заданий добавлено или изменено.
	Changed int64
	// Topics — сколько тем добавлено, переименовано или передвинуто.
	Topics int64
	// Materials — сколько общих текстов и рисунков добавлено или изменено: правка текста меняет все задания на
	// нём, а Changed её не видит.
	Materials int64
	// KeptTopics — темы, которые черновой импорт оставил как в базе: в пакете у них другое название или место,
	// а их задания люди уже видят. Переименовать — одобренным импортом после проверки на стенде.
	KeptTopics []string
}

// Apply записывает пакет одной транзакцией. Ошибка проверки или записи оставляет базу как была. Правила — от того, что видят люди:
// ListTrainingItems показывает задание, текст, рисунок и тему по живым строкам без учёта статуса, поэтому
// правка на месте видна и в начатых, и в прошлых тренировках.
//
//   - status draft (бой): ничего видимого людям не меняется. Новое — черновиком, черновики обновляются;
//     изменённое одобренное или снятое задание, изменённый текст или рисунок под таким заданием — отказ
//     всего пакета; тема с такими заданиями и другим названием или местом остаётся как в базе (KeptTopics).
//   - status approved (стенд, или бой после проверки Даши на стенде): черновики пакета становятся
//     одобренными, содержимое обновляется; текст или рисунок под одобренным или снятым заданием не из этого
//     пакета — отказ: его с новым материалом никто не проверял.
//   - В обоих режимах задание из тренировок и материалы под ним не меняются никогда: ответы проверены по
//     прежнему ключу. Исправление — новым заданием с новым id, старое снимается (RetireByID).
//   - Статус только повышается из draft в approved: approved и retired остаются. Тема не меняет раздел и экзамен.
//   - Задание с id мини-проверки статьи теории (любого статуса) — отказ всего пакета (theoryChecks).
//
// Импорт держит исключительную блокировку содержимого всю транзакцию, и старт тренировки ждёт его не дольше
// своего срока (service.dbTimeout, 5 с). Замер 07.12.2026 на локальном Postgres: пакет из 500 заданий целиком,
// с разбором файла, — 0,4 с, из 2000 — 1,3 с; пакеты у нас — 100–500 заданий.
func Apply(ctx context.Context, pool *pgxpool.Pool, s Set, status content.Status) (Result, error) {
	return ApplyWith(ctx, pool, s, status, UsageTraining, nil)
}

// Где живёт задание: в тренировках или в пробнике. Задания пробника в тренировки не попадают (решение Даши
// 07.12.2026), и импорт не переносит задание из одного в другое: иначе знакомые по тренировкам вопросы оказались
// бы в пробнике или наоборот.
const (
	UsageTraining = "training"
	UsageMock     = "mock"
)

// ApplyWith — Apply с местом заданий и шагом after в той же транзакции после заданий (раскладка формы
// пробника): ошибка шага отменяет и задания.
func ApplyWith(ctx context.Context, pool *pgxpool.Pool, s Set, status content.Status, usage string, after func(context.Context, *db.Queries) error) (Result, error) {
	if err := status.CheckImport(); err != nil {
		return Result{}, err
	}
	if usage != UsageTraining && usage != UsageMock {
		return Result{}, errors.New("usage must be training or mock")
	}
	// Проверка и здесь, а не только в Parse: набор, собранный в коде, тоже не пройдёт в базу непроверенным.
	if err := Validate(s); err != nil {
		return Result{}, err
	}
	var res Result
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		im := &importer{q: db.New(tx), status: status, usage: usage, pack: map[uuid.UUID]bool{}}
		// До проверок: иначе тренировка, начатая между проверкой и записью, получила бы изменённый ключ.
		if err := im.q.LockQuestionContent(ctx, contentLockKey); err != nil {
			return fmt.Errorf("lock question content: %w", err)
		}
		// И блокировка импорта теории: под ней импорт теории сверяет id мини-проверок с заданиями, а здесь — задания с
		// мини-проверками; без неё одновременные статья с проверкой X и пакет с заданием X не увидели бы друг друга.
		// Порядок всегда «содержимое заданий, затем теория»: импорт теории блокировку содержимого не берёт.
		if err := im.q.LockTheoryImport(ctx); err != nil {
			return fmt.Errorf("lock theory import: %w", err)
		}
		if err := theoryChecks(ctx, im.q, s); err != nil {
			return err
		}
		for _, item := range s.Questions {
			im.pack[item.ID] = true
		}
		for _, t := range s.Topics {
			n, err := im.topic(ctx, t)
			if err != nil {
				return err
			}
			res.Topics += n
		}
		for _, p := range s.Passages {
			n, err := im.passage(ctx, p)
			if err != nil {
				return err
			}
			res.Materials += n
		}
		for _, f := range s.Figures {
			n, err := im.figure(ctx, f)
			if err != nil {
				return err
			}
			res.Materials += n
		}
		for _, item := range s.Questions {
			n, err := im.question(ctx, item)
			if err != nil {
				return err
			}
			res.Changed += n
		}
		res.KeptTopics = im.kept
		if after != nil {
			return after(ctx, im.q)
		}
		return nil
	})
	if err != nil {
		return Result{}, fmt.Errorf("import question set: %w", err)
	}
	return res, nil
}

// theoryChecks — id задания не совпадает с id мини-проверки статьи теории любого статуса (обзор 07.12.2026): по id
// клиент держит ответ на проверку, а жалоба идёт по id задания, и общий id смешал бы их. Обратную сторону — проверку
// с id задания — отклоняет импорт теории (theory.checkIDs).
func theoryChecks(ctx context.Context, q *db.Queries, s Set) error {
	ids := make([]string, 0, len(s.Questions))
	for _, item := range s.Questions {
		ids = append(ids, item.ID.String())
	}
	rows, err := q.TheoryChecksWithIDs(ctx, ids)
	if err != nil {
		return fmt.Errorf("read theory checks with question ids: %w", err)
	}
	if len(rows) > 0 {
		return fmt.Errorf("question %s has the id of a check in the theory of %s: give the question its own id", rows[0].CheckID, rows[0].TopicID)
	}
	return nil
}

// importer — одна транзакция Apply: какой статус у импорта, какие задания есть в пакете и какие темы черновой
// импорт оставил как были.
type importer struct {
	q      *db.Queries
	status content.Status
	usage  string
	pack   map[uuid.UUID]bool
	kept   []string
}

// againOnStage — что делать с правкой, которую нельзя загрузить черновиком.
const againOnStage = "review the pack on stage and import it with --status approved"

// topic записывает тему и возвращает 1, если добавила или изменила её.
func (im *importer) topic(ctx context.Context, t Topic) (int64, error) {
	cur, err := im.q.GetTopic(ctx, t.ID)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return 0, fmt.Errorf("read topic %s: %w", t.ID, err)
	case cur.ExamID != t.Exam || cur.Section != t.Section:
		return 0, moved(cur, t, "the pack")
	case cur.TitleRu == t.Title.Ru && cur.TitleEn == t.Title.En && cur.Position == t.Position:
		return 0, nil
	// В одобренном импорте тема переименовывается, даже если у неё есть одобренные задания не из пакета: темы
	// общие для всех пакетов, их названия Даша видит и проверяет на стенде вместе с пакетом, а запрет требовал
	// бы класть в каждый пакет все задания темы.
	case im.status == content.Draft:
		shown, err := im.q.TopicHasShownQuestions(ctx, t.ID)
		if err != nil {
			return 0, fmt.Errorf("read questions of topic %s: %w", t.ID, err)
		}
		if shown {
			// Не отказ: старый пакет со старым названием темы должен ложиться черновиком, а видимое он и так
			// не меняет. Тема остаётся как в базе, команда предупреждает (KeptTopics).
			im.kept = append(im.kept, t.ID)
			return 0, nil
		}
	}
	err = im.q.UpsertTopic(ctx, db.UpsertTopicParams{
		ID: t.ID, ExamID: t.Exam, Section: t.Section, TitleRu: t.Title.Ru, TitleEn: t.Title.En, Position: t.Position,
	})
	if err != nil {
		return 0, fmt.Errorf("write topic %s: %w", t.ID, err)
	}
	return 1, nil
}

// moved — отказ записать тему в другой раздел или экзамен: её задания, уже лежащие в базе, собрались бы в
// конструкторе не в своём разделе, а прошлые тренировки показали бы задания под чужим разделом.
func moved(cur db.Topic, t Topic, who string) error {
	return fmt.Errorf("topic %s is in %s %s, %s puts it in %s %s: a topic never changes its section", t.ID, cur.ExamID, cur.Section, who, t.Exam, t.Section)
}

// passage записывает общий текст и возвращает 1, если добавил или изменил его.
func (im *importer) passage(ctx context.Context, p training.Passage) (int64, error) {
	body, err := json.Marshal(p)
	if err != nil {
		return 0, fmt.Errorf("encode passage %s: %w", p.ID, err)
	}
	updated, err := im.q.UpdatePassageIfChanged(ctx, db.UpdatePassageIfChangedParams{ID: p.ID, Body: body})
	if err != nil {
		return 0, fmt.Errorf("update passage %s: %w", p.ID, err)
	}
	if updated > 0 {
		if err := im.edited(ctx, "passage", p.ID, db.MaterialQuestionsParams{PassageID: &p.ID}); err != nil {
			return 0, err
		}
	}
	inserted, err := im.q.InsertPassageIfMissing(ctx, db.InsertPassageIfMissingParams{ID: p.ID, Body: body})
	if err != nil {
		return 0, fmt.Errorf("insert passage %s: %w", p.ID, err)
	}
	return updated + inserted, nil
}

// figure записывает рисунок и возвращает 1, если добавил или изменил его.
func (im *importer) figure(ctx context.Context, f training.Figure) (int64, error) {
	body, err := json.Marshal(f)
	if err != nil {
		return 0, fmt.Errorf("encode figure %s: %w", f.ID, err)
	}
	updated, err := im.q.UpdateFigureIfChanged(ctx, db.UpdateFigureIfChangedParams{ID: f.ID, Body: body})
	if err != nil {
		return 0, fmt.Errorf("update figure %s: %w", f.ID, err)
	}
	if updated > 0 {
		if err := im.edited(ctx, "figure", f.ID, db.MaterialQuestionsParams{FigureID: &f.ID}); err != nil {
			return 0, err
		}
	}
	inserted, err := im.q.InsertFigureIfMissing(ctx, db.InsertFigureIfMissingParams{ID: f.ID, Body: body})
	if err != nil {
		return 0, fmt.Errorf("insert figure %s: %w", f.ID, err)
	}
	return updated + inserted, nil
}

// edited решает, можно ли оставить правку общего текста или рисунка: отказ откатит её вместе со всем пакетом.
func (im *importer) edited(ctx context.Context, kind, id string, on db.MaterialQuestionsParams) error {
	rows, err := im.q.MaterialQuestions(ctx, on)
	if err != nil {
		return fmt.Errorf("read questions on %s %s: %w", kind, id, err)
	}
	for _, r := range rows {
		switch {
		case r.Used:
			return fmt.Errorf("%s %s changed, but question %s on it is already shown to people (trainings or mock attempts): give the corrected %s a new id and retire the questions on the old one", kind, id, r.ID, kind)
		case r.Status == content.Draft:
		// Снятое и ни разу не выданное задание не видит никто, и импорт его не вернёт: статус retired остаётся.
		// Так исправленный текст ложится вместе с новой версией задания, а старая, снятая до выдачи, не мешает.
		case r.Status == content.Retired:
		case im.status == content.Draft:
			return fmt.Errorf("%s %s changed, but %s question %s uses it: %s", kind, id, r.Status, r.ID, againOnStage)
		case !im.pack[r.ID]:
			return fmt.Errorf("%s %s changed, but %s question %s on it is not in this pack: nobody reviewed it with the new %s", kind, id, r.Status, r.ID, kind)
		}
	}
	return nil
}

func (im *importer) question(ctx context.Context, item Question) (int64, error) {
	row, err := questionRow(item, im.status)
	if err != nil {
		return 0, err
	}
	state, err := im.q.QuestionImportState(ctx, db.QuestionImportStateParams{
		ID: row.ID, QuestionType: row.QuestionType, TopicID: row.TopicID, Difficulty: row.Difficulty, Body: row.Body,
		Answer: row.Answer, Explanation: row.Explanation, NumericAnswer: row.NumericAnswer, PassageID: row.PassageID, FigureID: row.FigureID,
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return 0, fmt.Errorf("read question %s: %w", item.ID, err)
	case state.Usage != im.usage:
		return 0, fmt.Errorf("question %s belongs to %s, not %s: an id moves neither from trainings to a mock form nor back", item.ID, state.Usage, im.usage)
	case !state.Changed:
	case state.Used:
		return 0, fmt.Errorf("question %s is already shown to people (trainings or mock attempts): give the corrected version a new id and retire the old one", item.ID)
	case state.Status != content.Draft && im.status == content.Draft:
		return 0, fmt.Errorf("question %s is %s and its content changed: %s", item.ID, state.Status, againOnStage)
	}
	n, err := im.q.ImportQuestion(ctx, db.ImportQuestionParams{
		ID: row.ID, QuestionType: row.QuestionType, TopicID: row.TopicID, Difficulty: row.Difficulty, Status: row.Status,
		Body: row.Body, Answer: row.Answer, Explanation: row.Explanation, NumericAnswer: row.NumericAnswer,
		PassageID: row.PassageID, FigureID: row.FigureID, Usage: im.usage,
	})
	if err != nil {
		return 0, fmt.Errorf("import question %s: %w", item.ID, err)
	}
	return n, nil
}

// Overwrite записывает набор разработки: каждое задание получает ровно status, в том числе снятое, а темы,
// тексты и рисунки — содержимое из файла. Так seed-dev возвращает задания, снятые retire-dev-seed. Для
// пакетов из репозитория контента — только Apply.
func Overwrite(ctx context.Context, pool *pgxpool.Pool, s Set, status content.Status) error {
	if err := status.CheckImport(); err != nil {
		return err
	}
	if err := Validate(s); err != nil {
		return err
	}
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		// Как у импорта: seed-dev тоже переписывает содержимое заданий.
		if err := q.LockQuestionContent(ctx, contentLockKey); err != nil {
			return fmt.Errorf("lock question content: %w", err)
		}
		for _, t := range s.Topics {
			// Как у импорта: тема не меняет раздел. Иначе seed-dev на стенде молча перенёс бы тему пакета с тем же
			// id в раздел набора разработки, и задания пакета выпали бы из конструктора.
			cur, err := q.GetTopic(ctx, t.ID)
			switch {
			case errors.Is(err, pgx.ErrNoRows):
			case err != nil:
				return fmt.Errorf("read topic %s: %w", t.ID, err)
			case cur.ExamID != t.Exam || cur.Section != t.Section:
				return moved(cur, t, "the set")
			}
			err = q.UpsertTopic(ctx, db.UpsertTopicParams{
				ID: t.ID, ExamID: t.Exam, Section: t.Section, TitleRu: t.Title.Ru, TitleEn: t.Title.En, Position: t.Position,
			})
			if err != nil {
				return fmt.Errorf("upsert topic %s: %w", t.ID, err)
			}
		}
		for _, p := range s.Passages {
			body, err := json.Marshal(p)
			if err != nil {
				return fmt.Errorf("encode passage %s: %w", p.ID, err)
			}
			if err := q.UpsertPassage(ctx, db.UpsertPassageParams{ID: p.ID, Body: body}); err != nil {
				return fmt.Errorf("upsert passage %s: %w", p.ID, err)
			}
		}
		for _, f := range s.Figures {
			body, err := json.Marshal(f)
			if err != nil {
				return fmt.Errorf("encode figure %s: %w", f.ID, err)
			}
			if err := q.UpsertFigure(ctx, db.UpsertFigureParams{ID: f.ID, Body: body}); err != nil {
				return fmt.Errorf("upsert figure %s: %w", f.ID, err)
			}
		}
		for _, item := range s.Questions {
			row, err := questionRow(item, status)
			if err != nil {
				return err
			}
			if err := q.UpsertQuestion(ctx, row); err != nil {
				return fmt.Errorf("upsert question %s: %w", item.ID, err)
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("write question set: %w", err)
	}
	return nil
}

// Retire снимает задания набора с показа (статус retired) и возвращает, сколько заданий снято сейчас; заданий
// набора, которых нет в базе, не замечает (retire-dev-seed там, где набора разработки нет). Темы, тексты и
// рисунки остаются: конструктор показывает только темы с одобренными заданиями, а прошлые тренировки и жалобы
// ссылаются на задания.
func Retire(ctx context.Context, pool *pgxpool.Pool, s Set) (int64, error) {
	ids := make([]uuid.UUID, 0, len(s.Questions))
	for _, q := range s.Questions {
		ids = append(ids, q.ID)
	}
	n, err := db.New(pool).RetireQuestions(ctx, ids)
	if err != nil {
		return 0, fmt.Errorf("retire questions: %w", err)
	}
	return n, nil
}

// RetireByID снимает с показа названные задания (greprep retire-questions): так уходит старая версия
// исправленного задания. Неизвестный id — ошибка без изменений; уже снятое — не изменение.
func RetireByID(ctx context.Context, pool *pgxpool.Pool, ids []uuid.UUID) (int64, error) {
	if len(ids) == 0 {
		return 0, errors.New("no questions to retire")
	}
	var n int64
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		missing, err := q.MissingQuestions(ctx, ids)
		if err != nil {
			return fmt.Errorf("find questions: %w", err)
		}
		if len(missing) > 0 {
			return fmt.Errorf("unknown questions: %v", missing)
		}
		n, err = q.RetireQuestions(ctx, ids)
		if err != nil {
			return fmt.Errorf("retire questions: %w", err)
		}
		return nil
	})
	if err != nil {
		return 0, fmt.Errorf("retire questions by id: %w", err)
	}
	return n, nil
}

// SharedIDs — id текстов, рисунков и заданий, которые есть в обоих наборах. Пакет не должен делить их с набором
// разработки: seed-dev на стенде переписал бы материалы пакета своими. Темы здесь не сравниваются: у контента
// естественные id тем (geometry и т. п.), и повтор seed-dev на стенде самое большее перепишет название темы.
// Раздел и экзамен общей темы сверяет MovedTopics.
func SharedIDs(a, b Set) []string {
	inB := map[string]bool{}
	for _, k := range keys(b) {
		inB[k] = true
	}
	var shared []string
	for _, k := range keys(a) {
		if inB[k] {
			shared = append(shared, k)
		}
	}
	return shared
}

// MovedTopics — темы с общим id, которые наборы кладут в разные разделы или экзамены, в виде
// «id: экзамен раздел / экзамен раздел». Импорт пакета на чистый стенд такую тему принял бы, а следующий
// seed-dev отказал бы (тема не меняет раздел) — поэтому пакет с ней не проходит сразу.
func MovedTopics(a, b Set) []string {
	inB := map[string]Topic{}
	for _, t := range b.Topics {
		inB[t.ID] = t
	}
	var out []string
	for _, t := range a.Topics {
		if o, ok := inB[t.ID]; ok && (o.Exam != t.Exam || o.Section != t.Section) {
			out = append(out, fmt.Sprintf("%s: %s %s / %s %s", t.ID, t.Exam, t.Section, o.Exam, o.Section))
		}
	}
	return out
}

// keys — id текстов, рисунков и заданий с видом: у текста и рисунка id могут совпасть, и это не пересечение.
func keys(s Set) []string {
	out := make([]string, 0, len(s.Passages)+len(s.Figures)+len(s.Questions))
	for _, p := range s.Passages {
		out = append(out, "passage "+p.ID)
	}
	for _, f := range s.Figures {
		out = append(out, "figure "+f.ID)
	}
	for _, q := range s.Questions {
		out = append(out, "question "+q.ID.String())
	}
	return out
}

func questionRow(item Question, status content.Status) (db.UpsertQuestionParams, error) {
	body, err := json.Marshal(item.Body)
	if err != nil {
		return db.UpsertQuestionParams{}, fmt.Errorf("encode body %s: %w", item.ID, err)
	}
	expl, err := json.Marshal(item.Explanation)
	if err != nil {
		return db.UpsertQuestionParams{}, fmt.Errorf("encode explanation %s: %w", item.ID, err)
	}
	var numeric []byte
	if item.NumericAnswer != nil {
		numeric, err = json.Marshal(item.NumericAnswer)
		if err != nil {
			return db.UpsertQuestionParams{}, fmt.Errorf("encode numeric key %s: %w", item.ID, err)
		}
	}
	var passageID, figureID *string
	if item.PassageID != "" {
		passageID = &item.PassageID
	}
	if item.FigureID != "" {
		figureID = &item.FigureID
	}
	// У ввода числа ключ — numericAnswer, и поля answer в файле может не быть; столбец — NOT NULL.
	answer := item.Answer
	if answer == nil {
		answer = []string{}
	}
	return db.UpsertQuestionParams{
		ID: item.ID, QuestionType: string(item.Type), TopicID: item.Topic, Difficulty: item.Difficulty,
		Status: status, Body: body, Answer: answer, Explanation: expl,
		NumericAnswer: numeric, PassageID: passageID, FigureID: figureID,
	}, nil
}
