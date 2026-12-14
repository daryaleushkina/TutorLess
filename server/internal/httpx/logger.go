package httpx

import (
	"context"
	"fmt"
	"log/slog"
)

// Logger — тот же журнал, но каждая запись внутри запроса сама несёт его id (поле request_id из FromContext) и, когда
// человек уже вошёл, его id (user_id, ставит SetUser): вызовам не нужно помнить о них, и ни одна строка запроса не
// остаётся без id (ревью s2b п. 21). Запись вне запроса (контекст
// без сведений о запросе) не меняется. Повторная обёртка не дублирует поле, поэтому её можно звать в каждой
// точке сборки.
func Logger(l *slog.Logger) *slog.Logger {
	if _, ok := l.Handler().(requestIDHandler); ok {
		return l
	}
	return slog.New(requestIDHandler{l.Handler()})
}

// requestIDHandler дописывает request_id при записи, а не при создании журнала: журнал один на весь сервер,
// а id свой у каждого запроса и известен только из контекста вызова. Поле ложится на уровень записи: внутри
// WithGroup оно оказалось бы в группе (групп в журнале сервера нет).
type requestIDHandler struct{ slog.Handler }

func (h requestIDHandler) Handle(ctx context.Context, r slog.Record) error {
	if i, ok := ctx.Value(infoKey{}).(*Info); ok && i.ID != "" {
		// id — первым полем записи, как его писали вызовы до обёртки: по нему строки запроса и ищут.
		out := slog.NewRecord(r.Time, r.Level, r.Message, r.PC)
		out.AddAttrs(slog.String("request_id", i.ID))
		if user := i.user(); user != "" {
			out.AddAttrs(slog.String("user_id", user))
		}
		r.Attrs(func(a slog.Attr) bool {
			out.AddAttrs(a)
			return true
		})
		r = out
	}
	if err := h.Handler.Handle(ctx, r); err != nil {
		return fmt.Errorf("log record: %w", err)
	}
	return nil
}

func (h requestIDHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return requestIDHandler{h.Handler.WithAttrs(attrs)}
}

func (h requestIDHandler) WithGroup(name string) slog.Handler {
	return requestIDHandler{h.Handler.WithGroup(name)}
}
