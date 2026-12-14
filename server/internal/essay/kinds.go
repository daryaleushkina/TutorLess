package essay

// Kind — вид эссе (CHECK essays.kind в 00013; sqlc отдаёт столбец этим типом): тренировка правится и оценивается,
// эссе пробника — снятый для оценки текст попытки, только чтение.
type Kind string

const (
	KindTraining Kind = "training"
	KindMock     Kind = "mock"
)

// EvaluationKind — вид оценки (essay_evaluations.kind): балл с советами или проверка переписанного абзаца.
type EvaluationKind string

const (
	EvaluationScore   EvaluationKind = "score"
	EvaluationRewrite EvaluationKind = "rewrite"
)

// EvaluationStatus — состояние оценки (essay_evaluations.status): идёт, готова или не удалась.
type EvaluationStatus string

const (
	StatusPending EvaluationStatus = "pending"
	StatusDone    EvaluationStatus = "done"
	StatusFailed  EvaluationStatus = "failed"
)
