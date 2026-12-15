// Package mockform — форма пробника одним файлом JSON: пакет заданий (questionset) плюс блок mock с темой эссе
// и раскладкой — первая секция каждой меры и три варианта второй. Файлы форм живут в приватном репозитории
// контента (gre/mock/form-N.json), в базу их кладёт greprep import-mock-form.
package mockform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/content"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
	"github.com/daryaleushkina/greprepapp/server/internal/mock"
	"github.com/daryaleushkina/greprepapp/server/internal/questionset"
	"github.com/daryaleushkina/greprepapp/server/internal/strictjson"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

// Essay — тема Analyze an Issue: утверждение и инструкция ETS к нему.
type Essay struct {
	Claim        string `json:"claim"`
	Instructions string `json:"instructions"`
}

// Measure — раскладка меры: id заданий по порядку на экране.
type Measure struct {
	S1     []uuid.UUID `json:"s1"`
	Easy   []uuid.UUID `json:"easy"`
	Medium []uuid.UUID `json:"medium"`
	Hard   []uuid.UUID `json:"hard"`
}

func (m Measure) stages() []struct {
	stage mock.Stage
	ids   []uuid.UUID
	want  int
} {
	return []struct {
		stage mock.Stage
		ids   []uuid.UUID
		want  int
	}{{mock.S1, m.S1, 12}, {mock.Easy, m.Easy, 15}, {mock.Medium, m.Medium, 15}, {mock.Hard, m.Hard, 15}}
}

// Layout — блок mock файла формы.
type Layout struct {
	Form   string  `json:"form"`
	Exam   string  `json:"exam"`
	Title  string  `json:"title"`
	Order  int     `json:"position"`
	Essay  Essay   `json:"essay"`
	Verbal Measure `json:"verbal"`
	Quant  Measure `json:"quant"`
}

// Form — файл формы целиком.
type Form struct {
	Set    questionset.Set
	Layout Layout
}

// Parse разбирает файл формы: лишнее поле в блоке mock или в пакете — ошибка, а не молча выброшенный контент.
func Parse(data []byte) (Form, error) {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(data, &top); err != nil {
		return Form{}, fmt.Errorf("decode mock form: %w", err)
	}
	raw, ok := top["mock"]
	if !ok {
		return Form{}, errors.New("mock form: no mock block")
	}
	delete(top, "mock")
	var f Form
	if err := strictjson.Into(raw, &f.Layout); err != nil {
		return Form{}, fmt.Errorf("decode mock block: %w", err)
	}
	rest, err := json.Marshal(top)
	if err != nil {
		return Form{}, fmt.Errorf("encode question set: %w", err)
	}
	if f.Set, err = questionset.Parse(rest); err != nil {
		return Form{}, err
	}
	if err := Validate(f); err != nil {
		return Form{}, err
	}
	return f, nil
}

var formID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

// Validate проверяет форму целиком: пакет по правилам questionset, раскладку — по числу вопросов в каждом
// списке, без повторов, только задания пакета и каждое задание пакета ровно в одном месте, в разделе своей меры;
// вопросы одного текста или набора данных идут подряд, как на экзамене.
func Validate(f Form) error {
	var errs []error
	if err := questionset.Validate(f.Set); err != nil {
		errs = append(errs, err)
	}
	l := f.Layout
	if !formID.MatchString(l.Form) {
		errs = append(errs, fmt.Errorf("mock.form %q: lowercase letters, digits and dashes", l.Form))
	}
	if l.Exam != "gre" {
		errs = append(errs, fmt.Errorf("mock.exam %q: only gre has mock forms", l.Exam))
	}
	if n := utf8.RuneCountInString(l.Title); n < 1 || n > 100 || strings.TrimSpace(l.Title) != l.Title {
		errs = append(errs, errors.New("mock.title: 1–100 characters without outer spaces"))
	}
	if l.Order < 0 {
		errs = append(errs, errors.New("mock.position: not negative"))
	}
	if err := (essay.Topic{Claim: l.Essay.Claim, Instructions: l.Essay.Instructions}).ValidateOwn(); err != nil {
		errs = append(errs, fmt.Errorf("mock.essay: %w", err))
	}
	topics := map[string]training.Section{}
	for _, t := range f.Set.Topics {
		topics[t.ID] = t.Section
	}
	questions := map[uuid.UUID]questionset.Question{}
	for _, q := range f.Set.Questions {
		questions[q.ID] = q
	}
	placed := map[uuid.UUID]string{}
	for _, m := range []struct {
		name    training.Section
		measure Measure
	}{{training.Verbal, l.Verbal}, {training.Quant, l.Quant}} {
		for _, st := range m.measure.stages() {
			where := fmt.Sprintf("mock.%s.%s", m.name, st.stage)
			if len(st.ids) != st.want {
				errs = append(errs, fmt.Errorf("%s: %d questions, want %d", where, len(st.ids), st.want))
			}
			var groups []string
			for i, id := range st.ids {
				q, ok := questions[id]
				if !ok {
					errs = append(errs, fmt.Errorf("%s[%d]: question %s is not in the file", where, i, id))
					continue
				}
				if prev, dup := placed[id]; dup {
					errs = append(errs, fmt.Errorf("%s[%d]: question %s is already in %s", where, i, id, prev))
					continue
				}
				placed[id] = where
				if topics[q.Topic] != m.name {
					errs = append(errs, fmt.Errorf("%s[%d]: question %s is in another section", where, i, id))
				}
				group := q.PassageID
				if group == "" {
					group = q.FigureID
				}
				if group == "" {
					groups = append(groups, "")
					continue
				}
				if len(groups) > 0 && groups[len(groups)-1] != group && slices.Contains(groups, group) {
					errs = append(errs, fmt.Errorf("%s[%d]: questions on %s are not together", where, i, group))
				}
				groups = append(groups, group)
			}
		}
	}
	for _, q := range f.Set.Questions {
		if _, ok := placed[q.ID]; !ok {
			errs = append(errs, fmt.Errorf("question %s is not placed in the form", q.ID))
		}
	}
	return errors.Join(errs...)
}

// Apply записывает задания формы (место — пробник) и раскладку одной транзакцией. Статус — как у пакета: draft в
// бою до проверки, approved после неё; статус формы только повышается. Изменённая раскладка — новая версия
// (mock_form_layouts): уже созданные попытки её не видят, они помнят свою.
func Apply(ctx context.Context, pool *pgxpool.Pool, f Form, status content.Status) (questionset.Result, error) {
	if err := Validate(f); err != nil {
		return questionset.Result{}, err
	}
	l := f.Layout
	var res questionset.Result
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		var err error
		if res, err = questionset.ApplyTx(ctx, q, f.Set, questionset.Options{Status: status, Usage: content.UsageMock}); err != nil {
			return err
		}
		if status == content.Draft {
			if err := keepsPublished(ctx, q, l); err != nil {
				return err
			}
		}
		if _, err := q.UpsertMockForm(ctx, db.UpsertMockFormParams{
			ID: l.Form, ExamID: l.Exam, Title: l.Title, Position: l.Order, Status: status,
			EssayClaim: l.Essay.Claim, EssayInstructions: l.Essay.Instructions,
		}); err != nil {
			return fmt.Errorf("upsert mock form %s: %w", l.Form, err)
		}
		if err := q.DeleteMockFormItems(ctx, l.Form); err != nil {
			return fmt.Errorf("clear mock form %s layout: %w", l.Form, err)
		}
		for _, m := range []struct {
			name    training.Section
			measure Measure
		}{{training.Verbal, l.Verbal}, {training.Quant, l.Quant}} {
			for _, st := range m.measure.stages() {
				for i, id := range st.ids {
					if err := q.InsertMockFormItem(ctx, db.InsertMockFormItemParams{
						FormID: l.Form, Measure: string(m.name), Stage: string(st.stage), Position: i, QuestionID: id,
					}); err != nil {
						return fmt.Errorf("place question %s in mock form %s: %w", id, l.Form, err)
					}
				}
			}
		}
		if _, err := q.SnapshotMockFormLayout(ctx, l.Form); err != nil {
			return fmt.Errorf("version mock form %s layout: %w", l.Form, err)
		}
		return nil
	})
	if err != nil {
		return questionset.Result{}, fmt.Errorf("import mock form %s: %w", l.Form, err)
	}
	return res, nil
}

// SetStatus ставит форме статус как есть, в обход правила «только вверх из draft». Это для набора разработки:
// seed-dev возвращает снятую форму, retire-dev-seed снимает её со стенда. Возвращает, изменилась ли форма.
func SetStatus(ctx context.Context, pool *pgxpool.Pool, id string, status content.Status) (bool, error) {
	n, err := db.New(pool).SetMockFormStatus(ctx, db.SetMockFormStatusParams{ID: id, Status: status})
	if err != nil {
		return false, fmt.Errorf("set mock form %s status: %w", id, err)
	}
	return n > 0, nil
}

// keepsPublished — черновой импорт не меняет форму, которую люди уже видят: тема эссе и раскладка проверенной
// формы меняются только импортом approved после проверки на стенде (как задания, AGENTS.md «Контент заданий»).
// Иначе новые черновые задания попали бы в раскладку опубликованной формы мимо проверки.
func keepsPublished(ctx context.Context, q *db.Queries, l Layout) error {
	cur, err := q.GetMockForm(ctx, l.Form)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && cur.Status == content.Draft) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read mock form %s: %w", l.Form, err)
	}
	changed := cur.ExamID != l.Exam || cur.Title != l.Title || cur.Position != l.Order ||
		cur.EssayClaim != l.Essay.Claim || cur.EssayInstructions != l.Essay.Instructions
	items, err := q.ListMockFormItems(ctx, l.Form)
	if err != nil {
		return fmt.Errorf("read mock form %s layout: %w", l.Form, err)
	}
	want := map[string]uuid.UUID{}
	for _, m := range []struct {
		name    training.Section
		measure Measure
	}{{training.Verbal, l.Verbal}, {training.Quant, l.Quant}} {
		for _, st := range m.measure.stages() {
			for i, id := range st.ids {
				want[fmt.Sprintf("%s/%s/%d", m.name, st.stage, i)] = id
			}
		}
	}
	if len(items) != len(want) {
		changed = true
	}
	for _, it := range items {
		if want[fmt.Sprintf("%s/%s/%d", it.Measure, it.Stage, it.Position)] != it.QuestionID {
			changed = true
		}
	}
	if changed {
		return fmt.Errorf("mock form %s is %s and its essay or layout changed: import it with --status approved after review on stage", l.Form, cur.Status)
	}
	return nil
}
