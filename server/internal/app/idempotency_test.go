package app

import (
	"context"
	"fmt"
	"net/http"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// startCase — операция старта, которая принимает Idempotency-Key: тренировка, эссе, занятие словами.
type startCase struct {
	name string
	// path — POST старта; тот же путь с id созданного — его чтение (GET).
	path string
	// table — где лежит созданное (по user_id).
	table string
	// body — запрос старта; other — другой запрос.
	body, other map[string]any
	// reworded — тот же смысл в других байтах: порядок полей, пробелы, значение по умолчанию явно. Отпечаток — от
	// присланных байтов (черновик IETF), поэтому это другой запрос: 422.
	reworded string
	// failure — код отказа, пока нечего выдать: на пустой базе старт падает, и ключ не должен остаться занятым.
	failure string
	// prepare — содержимое, из которого старт собирает ресурс.
	prepare func(t *testing.T, e *env)
	// drain — снять всё содержимое: новый подбор теперь отказал бы, повтор по ключу — нет.
	drain func(t *testing.T, e *env)
}

var startCases = []startCase{
	{
		name: "training", path: "/api/trainings", table: "trainings",
		body:     practice("verbal", 3, "text_completion"),
		reworded: `{"mode": "practice", "count": 3, "questionTypes": ["text_completion"], "section": "verbal", "exam": "gre"}`,
		other:    practice("verbal", 2, "text_completion"),
		failure:  "no_questions",
		prepare:  func(t *testing.T, e *env) { e.seed(t) },
		drain:    func(t *testing.T, e *env) { e.exec(t, `UPDATE questions SET status = 'retired'`) },
	},
	{
		name: "essay", path: "/api/essays", table: "essays",
		body:     map[string]any{"random": true, "timed": true},
		reworded: `{ "timed": true, "random": true }`,
		other:    map[string]any{"random": true, "timed": false},
		failure:  "no_essay_topics",
		prepare: func(t *testing.T, e *env) {
			e.exec(t, `INSERT INTO essay_topics (id, exam_id, claim, instructions, position, status) VALUES
				('cars', 'gre', 'A city that closes its center to cars becomes a better place to live.', 'Write a response.', 0, 'approved'),
				('experts', 'gre', 'Discoveries come from outsiders.', 'Write a response.', 1, 'approved')`)
		},
		drain: func(t *testing.T, e *env) { e.exec(t, `UPDATE essay_topics SET status = 'retired'`) },
	},
	{
		name: "word session", path: "/api/words/sessions", table: "word_sessions",
		// sound и microphone по умолчанию false: запрос без них и с явным false — один и тот же.
		body:     map[string]any{"exam": "gre"},
		reworded: `{"microphone": false, "sound": false, "exam": "gre"}`,
		other:    map[string]any{"exam": "gre", "sound": true},
		failure:  "no_words",
		prepare:  func(t *testing.T, e *env) { e.seedWords(t) },
		drain:    func(t *testing.T, e *env) { e.exec(t, `UPDATE words SET status = 'retired'`) },
	},
}

// start — POST старта; body — объект или JSON строкой как есть.
func (c startCase) start(t *testing.T, e *env, token, key string, body any) resp {
	t.Helper()
	cl := call{method: "POST", path: c.path, bearer: token, body: body}
	if raw, ok := body.(string); ok {
		cl = call{method: "POST", path: c.path, bearer: token, rawBody: raw}
	}
	if key != "" {
		cl.header = map[string]string{"Idempotency-Key": key}
	}
	return e.do(t, cl)
}

// created — id ресурса из ответа 201.
func (c startCase) created(t *testing.T, r resp) string {
	t.Helper()
	id, _ := r.body["id"].(string)
	if r.status != http.StatusCreated || id == "" {
		t.Fatalf("start %s: %d %s", c.name, r.status, r.raw)
	}
	return id
}

func (c startCase) count(t *testing.T, e *env, userID string) int {
	t.Helper()
	var n int
	// table — из startCases, не из ввода.
	if err := e.pool.QueryRow(t.Context(), fmt.Sprintf(`SELECT count(*) FROM %s WHERE user_id = $1`, c.table), userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// Повтор с тем же ключом и тем же запросом не создаёт второго ресурса и отдаёт уже созданный так же, как его чтение, —
// даже когда новый подбор уже невозможен. Тот же ключ с другим запросом — 422.
func TestIdempotentStartRetry(t *testing.T) {
	t.Parallel()
	for _, c := range startCases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t, nil)
			c.prepare(t, e)
			token, userID := e.devSignIn(t, "retry", "")
			key := uuid.NewString()

			id := c.created(t, c.start(t, e, token, key, c.body))
			c.drain(t, e)
			replay := c.start(t, e, token, key, c.body)
			if got := c.created(t, replay); got != id {
				t.Fatalf("replay created %s, want the first %s", got, id)
			}
			read := e.do(t, call{method: "GET", path: c.path + "/" + id, bearer: token})
			// serverNow — часы сервера в момент ответа (договор): у повтора и чтения свои, остальное совпадает. Запросы,
			// попавшие в разные секунды, иначе роняли тест.
			delete(replay.body, "serverNow")
			delete(read.body, "serverNow")
			if read.status != http.StatusOK || !reflect.DeepEqual(replay.body, read.body) {
				t.Fatalf("replay differs from read:\nreplay %s\nread %d %s", replay.raw, read.status, read.raw)
			}
			wantError(t, c.start(t, e, token, key, c.other), http.StatusUnprocessableEntity, "idempotency_key_reused")
			wantError(t, c.start(t, e, token, key, c.reworded), http.StatusUnprocessableEntity, "idempotency_key_reused")
			if n := c.count(t, e, userID); n != 1 {
				t.Fatalf("%s rows = %d, want 1", c.table, n)
			}
			var resource string
			if err := e.pool.QueryRow(t.Context(), `SELECT resource_id::text FROM idempotency_keys WHERE key = $1`, key).Scan(&resource); err != nil || resource != id {
				t.Fatalf("key row resource = %q, %v; want %s", resource, err, id)
			}
		})
	}
}

// Тренировка по ключу — то же, что её чтение сейчас: ответ, дошедший после старта, в ней уже есть. В отпечатке —
// и возможности клиента: тот же ключ и тело с другим X-Training-Capabilities — другой запрос (подбор от них зависит).
func TestIdempotentTrainingReplay(t *testing.T) {
	t.Parallel()
	e := newEnv(t, nil)
	e.seed(t)
	token, _ := e.devSignIn(t, "answers", "")
	c := startCases[0]
	key := uuid.NewString()
	body := func(topics ...string) map[string]any {
		b := practice("verbal", 3, "text_completion")
		b["topicIds"] = topics
		return b
	}
	first := c.start(t, e, token, key, body("contrast-signals", "contrast-signals"))
	id := c.created(t, first)
	q := question(t, items(t, first.body)[0])
	if r := e.submit(t, token, id, answer(0, []string{wrongOption(t, q)}, time.Now())); r.status != http.StatusNoContent {
		t.Fatalf("submit: %d %s", r.status, r.raw)
	}
	replay := c.start(t, e, token, key, body("contrast-signals", "contrast-signals"))
	if c.created(t, replay) != id || items(t, replay.body)[0]["answer"] == nil {
		t.Fatalf("replay without the answer: %s", replay.raw)
	}
	wantError(t, c.start(t, e, token, key, body("cause-effect")), http.StatusUnprocessableEntity, "idempotency_key_reused")
	narrower := e.do(t, call{
		method: "POST", path: c.path, bearer: token, body: body("contrast-signals", "contrast-signals"),
		header: map[string]string{"Idempotency-Key": key, "X-Training-Capabilities": "text_completion"},
	})
	wantError(t, narrower, http.StatusUnprocessableEntity, "idempotency_key_reused")
}

// Отказ старта ключ не занимает: тот же ключ после появления содержимого создаёт ресурс.
func TestIdempotentStartFailureFreesTheKey(t *testing.T) {
	t.Parallel()
	for _, c := range startCases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t, nil)
			token, userID := e.devSignIn(t, "failure", "")
			key := uuid.NewString()
			wantError(t, c.start(t, e, token, key, c.body), http.StatusConflict, c.failure)
			c.prepare(t, e)
			id := c.created(t, c.start(t, e, token, key, c.body))
			if again := c.created(t, c.start(t, e, token, key, c.body)); again != id {
				t.Fatalf("replay after a failed start created %s, want %s", again, id)
			}
			if n := c.count(t, e, userID); n != 1 {
				t.Fatalf("%s rows = %d, want 1", c.table, n)
			}
		})
	}
}

// Одновременные запросы с одним ключом — один ресурс, у всех тот же id: вторые ждут первый на ключе. Пересечение
// не случайное: тест держит строку человека FOR UPDATE, вставка ключа (внешний ключ на users) ждёт её у всех
// запросов, и замок отпускается, только когда на нём стоят хотя бы двое — они доходят до ключа одновременно.
func TestIdempotentStartConcurrent(t *testing.T) {
	t.Parallel()
	for _, c := range startCases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t, nil)
			c.prepare(t, e)
			token, userID := e.devSignIn(t, "concurrent", "")
			key := uuid.NewString()
			ctx := t.Context()
			// Замок и наблюдение — своими соединениями, мимо пула сервера: его соединения займут ждущие запросы.
			holder, watcher := e.conn(t), e.conn(t)
			hold, err := holder.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := hold.Exec(ctx, `SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, userID); err != nil {
				t.Fatal(err)
			}
			results := make([]resp, 12)
			var wg sync.WaitGroup
			for i := range results {
				wg.Go(func() { results[i] = c.start(t, e, token, key, c.body) })
			}
			waitForLockWaiters(t, watcher, 2)
			if err := hold.Rollback(ctx); err != nil {
				t.Fatal(err)
			}
			wg.Wait()
			id := c.created(t, results[0])
			for _, r := range results[1:] {
				if got := c.created(t, r); got != id {
					t.Fatalf("concurrent start created %s and %s", id, got)
				}
			}
			if n := c.count(t, e, userID); n != 1 {
				t.Fatalf("%s rows = %d, want 1", c.table, n)
			}
		})
	}
}

// Ключ принадлежит человеку: тот же ключ у другого — его собственный старт, в том числе с другим запросом; чужой
// ресурс не отдаётся.
func TestIdempotencyKeysArePerUser(t *testing.T) {
	t.Parallel()
	for _, c := range startCases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t, nil)
			c.prepare(t, e)
			first, firstID := e.devSignIn(t, "first", "")
			second, secondID := e.devSignIn(t, "second", "")
			key := uuid.NewString()
			mine := c.created(t, c.start(t, e, first, key, c.body))
			theirs := c.created(t, c.start(t, e, second, key, c.other))
			if mine == theirs {
				t.Fatalf("another user got the same %s %s", c.name, mine)
			}
			// Каждый повтором получает своё.
			if again := c.created(t, c.start(t, e, first, key, c.body)); again != mine {
				t.Fatalf("first user's replay: %s, want %s", again, mine)
			}
			if again := c.created(t, c.start(t, e, second, key, c.other)); again != theirs {
				t.Fatalf("second user's replay: %s, want %s", again, theirs)
			}
			if c.count(t, e, firstID) != 1 || c.count(t, e, secondID) != 1 {
				t.Fatalf("%s rows: %d and %d, want 1 each", c.table, c.count(t, e, firstID), c.count(t, e, secondID))
			}
		})
	}
}

// Без ключа — как раньше: каждый запрос создаёт новый ресурс. Не UUID — 400 до старта.
func TestStartWithoutIdempotencyKey(t *testing.T) {
	t.Parallel()
	for _, c := range startCases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t, nil)
			c.prepare(t, e)
			token, userID := e.devSignIn(t, "plain", "")
			a := c.created(t, c.start(t, e, token, "", c.body))
			b := c.created(t, c.start(t, e, token, "", c.body))
			if a == b || c.count(t, e, userID) != 2 {
				t.Fatalf("without a key: %s and %s, %d rows", a, b, c.count(t, e, userID))
			}
			wantError(t, c.start(t, e, token, "not-a-uuid", c.body), http.StatusBadRequest, "bad_request")
			// Нулевой UUID — ошибка клиента «один ключ на всё»: отказ, а не сутки чужого первого ресурса.
			wantError(t, c.start(t, e, token, uuid.Nil.String(), c.body), http.StatusBadRequest, "bad_request")
			if n := c.count(t, e, userID); n != 2 {
				t.Fatalf("%s rows after a bad key = %d, want 2", c.table, n)
			}
		})
	}
}

// conn — отдельное соединение с базой теста, вне пула сервера; закрывается после теста.
func (e *env) conn(t *testing.T) *pgx.Conn {
	t.Helper()
	c, err := pgx.ConnectConfig(t.Context(), e.pool.Config().ConnConfig.Copy())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close(context.WithoutCancel(t.Context())) }) // контекст теста к t.Cleanup уже отменён
	return c
}

// waitForLockWaiters — ждёт, пока в базе теста хотя бы n запросов стоят на замке строки (не на пуле соединений).
func waitForLockWaiters(t *testing.T, watcher *pgx.Conn, n int) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		var waiting int
		err := watcher.QueryRow(t.Context(), `SELECT count(*) FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock'`).Scan(&waiting)
		if err != nil {
			t.Fatal(err)
		}
		if waiting >= n {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d requests waiting on the user row, want %d", waiting, n)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
