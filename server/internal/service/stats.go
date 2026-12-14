package service

// Общее у главной и «Прогресса»: часовой пояс клиента и окно занятий. Даты в поясе — internal/localdate, снимок
// базы — db_tx.go.

import (
	"time"

	"github.com/google/uuid"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// clientZone — зона клиента из встроенной базы IANA Go. SQL получает готовые границы суток: пакет зон
// Postgres может не знать старые имена (например, Asia/Saigon) или содержать другие правила перевода часов.
func (s *Service) clientZone(name string) (*time.Location, error) {
	// Local — настройка процесса, а не зона клиента; пустое имя LoadLocation трактует как UTC.
	if name == "" || name == "Local" {
		return nil, apperr.Invalid("unknown time zone", nil)
	}
	zone, err := s.zones.get(name)
	if err != nil {
		return nil, apperr.Invalid("unknown time zone", err)
	}
	return zone, nil
}

// activityParams — дни и время занятий в окне [start, end) по правилам WeekStats: неделя главной и месяц
// календаря.
func activityParams(userID uuid.UUID, exam api.Exam, start, end time.Time, dayStarts []time.Time) db.GetActivityParams {
	return db.GetActivityParams{
		UserID: userID, ExamID: string(exam), DayStarts: dayStarts, WindowStart: start, WindowEnd: end,
		MaxGapSeconds: int(maxAnswerGap / time.Second),
	}
}
