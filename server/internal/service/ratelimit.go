package service

import (
	"time"

	"github.com/ogen-go/ogen/middleware"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/httpx"
)

// Ограничение частоты на аккаунт (ревью 10.12.2026). Без него один вошедший человек или украденная сессия
// забивали бы пул базы: записи без предела, тяжёлые подсчёты по всей истории на каждом открытии. Адресные
// пределы (app.go) защищают только открытые пути — вход и отчёты клиентов.
//
// Квоты с запасом: честный клиент до них не доходит. Самый плотный честный поток — отправка очереди ответов после
// работы без сети: она уходит пачками, по пачке на тренировку. Состояние — в памяти процесса: сервер один
// (tutorless@prod), перезапуск обнуляет квоты, и это безопасно — они защищают от потока, а не считают деньги
// (деньги — суточный предел оценок эссе, он в базе).
type rateGroup struct {
	name string
	// every — один запрос раз в every, подряд — до burst.
	every      time.Duration
	burst      int
	operations []string
}

// rateGroups — группы операций со своей квотой. Операция без группы ограничена только общим потолком «any».
var rateGroups = []rateGroup{
	// Создание: новая тренировка, занятие, попытка, эссе — строки в базе и подбор заданий.
	{"start", time.Minute / 30, 15, []string{
		"startTraining", "startWordSession", "startMockAttempt", "startMockPart", "startEssay", "learnWord",
	}},
	// Запись ответов и черновиков.
	{"write", time.Minute / 240, 120, []string{
		"submitTrainingAnswers", "finishTraining", "submitWordAnswers", "finishWordSession", "submitMockAnswers",
		"saveMockEssay", "finishMockPart", "abandonMockAttempt", "saveEssay", "setLocale", "setActiveExam",
		"signOutOtherSessions",
		// Вызовы модели: деньги и место ограничены в базе — суточный предел оценок, одна оценка за раз, предел
		// сбоев (service/essays.go); здесь — только как запись.
		"evaluateEssay", "rewriteEssayParagraph", "evaluateMockEssay",
	}},
	// Жалобы на задания: 30 в час, подряд — 20 (очередь без сети повторяет жалобу с тем же reportId разом).
	{"report", time.Hour / 30, 20, []string{"reportQuestion"}},
	// Чтения с подсчётами по всей истории человека.
	{"heavy", time.Minute / 120, 60, []string{
		"getHome", "getProgress", "getProgressCalendar", "getTrainingHistory", "getTrainingOptions",
		"getWordsToday", "listEssays", "getMockResult",
	}},
}

// anyGroup — общий потолок на все операции вошедшего человека.
var anyGroup = rateGroup{name: "any", every: time.Minute / 600, burst: 300}

// userLimits — квоты групп по id человека.
type userLimits struct {
	all     *httpx.Limiter
	byGroup map[string]*httpx.Limiter
	// groupOf — группа операции по её operationId договора.
	groupOf map[string]string
}

func newUserLimits() *userLimits {
	l := &userLimits{
		all:     httpx.NewLimiter(anyGroup.every, anyGroup.burst),
		byGroup: make(map[string]*httpx.Limiter, len(rateGroups)),
		groupOf: map[string]string{},
	}
	for _, g := range rateGroups {
		l.byGroup[g.name] = httpx.NewLimiter(g.every, g.burst)
		for _, op := range g.operations {
			l.groupOf[op] = g.name
		}
	}
	return l
}

// RateLimit — middleware ogen: идёт после проверки входа, поэтому знает человека. Без входа пропускает: открытые
// пути ограничены по адресу (app.go), закрытые ответят 401 сами.
func (s *Service) RateLimit(req middleware.Request, next middleware.Next) (middleware.Response, error) {
	p, err := principalFrom(req.Context)
	if err != nil {
		return next(req)
	}
	key := p.user.ID.String()
	if name, ok := s.limits.groupOf[req.OperationID]; ok {
		if ok, wait := s.limits.byGroup[name].Allow(key); !ok {
			return middleware.Response{}, &apperr.Error{Code: apperr.TooManyRequests, Message: "rate limit: " + name, RetryAfter: wait}
		}
	}
	if ok, wait := s.limits.all.Allow(key); !ok {
		return middleware.Response{}, &apperr.Error{Code: apperr.TooManyRequests, Message: "rate limit: any", RetryAfter: wait}
	}
	return next(req)
}
