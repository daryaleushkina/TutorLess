package content

// Usage — где показывается задание: в тренировках или только в пробнике (CHECK questions.usage в
// 00009_mock_exams.sql; sqlc отдаёт столбец этим типом). Задания пробника не попадают в подбор тренировок.
type Usage string

const (
	UsageTraining Usage = "training"
	UsageMock     Usage = "mock"
)

// Valid — место из допустимых.
func (u Usage) Valid() bool { return u == UsageTraining || u == UsageMock }
