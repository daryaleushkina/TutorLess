package httpx

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"
)

// logLines — строки JSON-журнала по одной на запись.
func logLines(t *testing.T, raw string) []map[string]any {
	t.Helper()
	var out []map[string]any
	for line := range strings.Lines(raw) {
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("log line is not JSON: %v\n%s", err, line)
		}
		out = append(out, m)
	}
	return out
}

func TestLoggerAddsRequestID(t *testing.T) {
	t.Parallel()
	var buf strings.Builder
	log := Logger(slog.New(slog.NewJSONHandler(&buf, nil)))
	ctx := WithInfo(t.Context(), &Info{ID: "req-1"})
	log.LogAttrs(ctx, slog.LevelWarn, "in request", slog.String("error", "boom"))
	// id — первым полем записи, сразу за сообщением, как его писали вызовы до обёртки.
	if !strings.Contains(buf.String(), `"msg":"in request","request_id":"req-1","error":"boom"`) {
		t.Fatalf("log line = %s", buf.String())
	}
}

// Вошедший человек — в каждой строке запроса, без ручного поля у вызова.
func TestLoggerAddsUser(t *testing.T) {
	t.Parallel()
	var buf strings.Builder
	log := Logger(slog.New(slog.NewJSONHandler(&buf, nil)))
	info := &Info{ID: "req-4"}
	ctx := WithInfo(t.Context(), info)
	log.InfoContext(ctx, "before sign-in")
	info.SetUser("user-7")
	log.InfoContext(ctx, "after sign-in")
	lines := logLines(t, buf.String())
	if _, ok := lines[0]["user_id"]; ok || lines[1]["user_id"] != "user-7" {
		t.Fatalf("log lines = %s", buf.String())
	}
}

func TestLoggerOutsideRequest(t *testing.T) {
	t.Parallel()
	var buf strings.Builder
	log := Logger(slog.New(slog.NewJSONHandler(&buf, nil)))
	log.LogAttrs(t.Context(), slog.LevelInfo, "no request")
	// Сведения о запросе без id (обработчик без обвязки HTTP) — тоже не запрос: пустой id в журнале — шум.
	log.LogAttrs(WithInfo(t.Context(), &Info{}), slog.LevelInfo, "empty id")
	log.Info("no context")
	lines := logLines(t, buf.String())
	if len(lines) != 3 {
		t.Fatalf("want 3 lines, got %s", buf.String())
	}
	for _, line := range lines {
		if _, ok := line["request_id"]; ok {
			t.Fatalf("request_id outside a request: %v", line)
		}
	}
}

func TestLoggerWrapsOnce(t *testing.T) {
	t.Parallel()
	var buf strings.Builder
	once := Logger(slog.New(slog.NewJSONHandler(&buf, nil)))
	if twice := Logger(once); twice != once {
		t.Fatal("a wrapped logger is wrapped again")
	}
	once.With(slog.String("k", "v")).InfoContext(WithInfo(t.Context(), &Info{ID: "req-2"}), "with attrs")
	if n := strings.Count(buf.String(), `"request_id"`); n != 1 || !strings.Contains(buf.String(), `"msg":"with attrs","k":"v","request_id":"req-2"`) {
		t.Fatalf("log line = %s", buf.String())
	}
}

func TestLoggerKeepsGroups(t *testing.T) {
	t.Parallel()
	var buf strings.Builder
	log := Logger(slog.New(slog.NewJSONHandler(&buf, nil))).WithGroup("g")
	log.LogAttrs(WithInfo(t.Context(), &Info{ID: "req-3"}), slog.LevelInfo, "grouped", slog.Int("n", 1))
	lines := logLines(t, buf.String())
	group, ok := lines[0]["g"].(map[string]any)
	if !ok || group["request_id"] != "req-3" || group["n"] != float64(1) {
		t.Fatalf("log line = %s", buf.String())
	}
}

var errSink = errors.New("sink is full")

type failingHandler struct{ slog.Handler }

func (failingHandler) Handle(context.Context, slog.Record) error { return errSink }

func TestLoggerReturnsHandlerError(t *testing.T) {
	t.Parallel()
	h := Logger(slog.New(failingHandler{slog.DiscardHandler})).Handler()
	err := h.Handle(WithInfo(t.Context(), &Info{ID: "req-4"}), slog.NewRecord(time.Now(), slog.LevelInfo, "lost", 0))
	if !errors.Is(err, errSink) {
		t.Fatalf("err = %v, want the handler's error", err)
	}
}
