// Package apperr — ошибки, которые доходят до клиента: машинный код из договора (api/openapi.yaml, схема ErrorCode)
// и его HTTP-статус. Всё остальное клиент видит как internal, подробности — только в журнале.
package apperr

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"time"
)

// Code — машинный код ошибки. Клиент выбирает текст для человека по коду, а не по message. Список — схема ErrorCode
// договора; тест сверяет его с All.
type Code string

const (
	BadRequest           Code = "bad_request"
	Unauthorized         Code = "unauthorized"
	Forbidden            Code = "forbidden"
	NotFound             Code = "not_found"
	MethodNotAllowed     Code = "method_not_allowed"
	PayloadTooLarge      Code = "payload_too_large"
	UnsupportedMediaType Code = "unsupported_media_type"
	TooManyRequests      Code = "too_many_requests"
	InvalidInitData      Code = "invalid_init_data"
	InitDataExpired      Code = "init_data_expired"
	InvalidIDToken       Code = "invalid_id_token"
	ProviderUnavailable  Code = "provider_unavailable"
	// NoQuestions — под выбор конструктора нет ни одного проверенного задания.
	NoQuestions Code = "no_questions"
	// TrainingFinished — тренировка закончена, ответы больше не принимаются.
	TrainingFinished Code = "training_finished"
	// UnsupportedTraining — в тренировке есть форма, которую клиент не умеет показывать (X-Training-Capabilities).
	UnsupportedTraining Code = "unsupported_training"
	// ReportIDConflict — ключ жалобы уже принят с другим содержимым.
	ReportIDConflict Code = "report_id_conflict"
	// NoWords — для занятия словами нет ни одного слова: знакомые не подошли по сроку, новых с карточкой нет.
	NoWords Code = "no_words"
	// WordSessionFinished — занятие словами закончено, ответы больше не принимаются.
	WordSessionFinished Code = "word_session_finished"
	MockPartOrder       Code = "mock_part_order"
	MockPartFinished    Code = "mock_part_finished"
	MockFinished        Code = "mock_finished"
	MockInProgress      Code = "mock_in_progress"
	NoEssayTopics       Code = "no_essay_topics"
	EssayReadOnly       Code = "essay_read_only"
	EssayTooShort       Code = "essay_too_short"
	EssayMetaText       Code = "essay_meta_text"
	EssayLimitReached   Code = "essay_limit_reached"
	EssayNotScored      Code = "essay_not_scored"
	EssayEvalPending    Code = "essay_evaluation_pending"
	// У человека уже идут две оценки других эссе (#80): оценка этого не начата — окончательный отказ, а не «ждать».
	EssayEvalBusy      Code = "essay_evaluations_busy"
	EssayScoringOff    Code = "essay_scoring_unavailable"
	EssayScoringFailed Code = "essay_scoring_failed"
	// IdempotencyKeyReused — ключ Idempotency-Key уже занят запросом с другим телом: это не повтор, а ошибка клиента
	// (IETF draft-ietf-httpapi-idempotency-key-header — 422).
	IdempotencyKeyReused Code = "idempotency_key_reused"
	// NoActiveExam — запрос без exam (главная, конструктор), а экзамен аккаунта ещё не выбран: запрос верный, но
	// состояние аккаунта не даёт на него ответить — 409, а не 400.
	NoActiveExam Code = "no_active_exam"
	// EssayRevisionConflict — условная запись текста (If-Match) не совпала с версией на сервере: другое устройство
	// успело записать свою.
	EssayRevisionConflict Code = "essay_revision_conflict"
	// Unavailable — сервер временно не может ответить (база недоступна): повторить позже, это не поломка запроса.
	Unavailable Code = "unavailable"
	Internal    Code = "internal"
)

// statuses — HTTP-статус каждого кода. Код без статуса — ошибка программиста: Status отвечает 500.
var statuses = map[Code]int{
	BadRequest:            http.StatusBadRequest,
	Unauthorized:          http.StatusUnauthorized,
	Forbidden:             http.StatusForbidden,
	NotFound:              http.StatusNotFound,
	MethodNotAllowed:      http.StatusMethodNotAllowed,
	PayloadTooLarge:       http.StatusRequestEntityTooLarge,
	UnsupportedMediaType:  http.StatusUnsupportedMediaType,
	TooManyRequests:       http.StatusTooManyRequests,
	InvalidInitData:       http.StatusUnauthorized,
	InitDataExpired:       http.StatusUnauthorized,
	InvalidIDToken:        http.StatusUnauthorized,
	ProviderUnavailable:   http.StatusServiceUnavailable,
	NoQuestions:           http.StatusConflict,
	TrainingFinished:      http.StatusConflict,
	UnsupportedTraining:   http.StatusConflict,
	ReportIDConflict:      http.StatusConflict,
	NoWords:               http.StatusConflict,
	WordSessionFinished:   http.StatusConflict,
	NoActiveExam:          http.StatusConflict,
	MockPartOrder:         http.StatusConflict,
	MockPartFinished:      http.StatusConflict,
	MockFinished:          http.StatusConflict,
	MockInProgress:        http.StatusConflict,
	NoEssayTopics:         http.StatusConflict,
	EssayReadOnly:         http.StatusConflict,
	EssayTooShort:         http.StatusUnprocessableEntity,
	EssayMetaText:         http.StatusUnprocessableEntity,
	EssayLimitReached:     http.StatusForbidden,
	EssayNotScored:        http.StatusConflict,
	EssayEvalPending:      http.StatusConflict,
	EssayEvalBusy:         http.StatusConflict,
	EssayScoringOff:       http.StatusServiceUnavailable,
	EssayScoringFailed:    http.StatusBadGateway,
	IdempotencyKeyReused:  http.StatusUnprocessableEntity,
	EssayRevisionConflict: http.StatusPreconditionFailed,
	Unavailable:           http.StatusServiceUnavailable,
	Internal:              http.StatusInternalServerError,
}

// Status — HTTP-статус кода.
func (c Code) Status() int {
	if s, ok := statuses[c]; ok {
		return s
	}
	return http.StatusInternalServerError
}

// All — все коды по алфавиту: столько же, сколько в схеме ErrorCode договора.
func All() []Code {
	codes := make([]Code, 0, len(statuses))
	for c := range statuses {
		codes = append(codes, c)
	}
	slices.Sort(codes)
	return codes
}

// Error — ошибка с кодом для клиента и причиной для журнала.
type Error struct {
	Code Code
	// Message — коротко, для журнала и разработчика; на экран не идёт.
	Message string
	// RetryAfter — когда повторить (429, 503): заголовок Retry-After; 0 — без заголовка.
	RetryAfter time.Duration
	// Fragment — только у EssayMetaText: найденная служебная пометка, как её написал человек.
	Fragment string
	Err      error
}

func (e *Error) Error() string {
	if e.Err != nil {
		return fmt.Sprintf("%s: %s: %v", e.Code, e.Message, e.Err)
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

func (e *Error) Unwrap() error { return e.Err }

// Status — HTTP-статус ошибки, по её коду.
func (e *Error) Status() int { return e.Code.Status() }

// New — ошибка с кодом; err — причина для журнала (может быть nil).
func New(code Code, message string, err error) *Error {
	return &Error{Code: code, Message: message, Err: err}
}

func Unauthenticated(err error) *Error {
	return New(Unauthorized, "sign in required", err)
}

func Denied(message string) *Error {
	return New(Forbidden, message, nil)
}

func Invalid(message string, err error) *Error {
	return New(BadRequest, message, err)
}

func NotFoundError(message string) *Error {
	return New(NotFound, message, nil)
}

// As достаёт *Error из цепочки.
func As(err error) (*Error, bool) {
	var e *Error
	ok := errors.As(err, &e)
	return e, ok
}
