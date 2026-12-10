package apperr

import "slices"

// All — все коды по алфавиту: столько же, сколько в схеме ErrorCode договора. Нужна только тесту договора, поэтому
// живёт в тестовой сборке: в коде сервера её никто не зовёт (deadcode в гейте).
func All() []Code {
	codes := make([]Code, 0, len(statuses))
	for c := range statuses {
		codes = append(codes, c)
	}
	slices.Sort(codes)
	return codes
}
