// Package content — статус контента в базе: задания, слова, статьи теории, темы эссе и формы пробника живут по одной
// схеме (CHECK status IN ('draft', 'approved', 'retired') в миграциях). Свой тип вместо строк: опечатка в статусе не
// собирается, а допустимые значения импорта проверяются в одном месте (ревью s1 качество п. 7). Столбцы status этих
// таблиц sqlc отдаёт этим типом (sqlc.yaml).
package content

import "fmt"

// Status — статус контента.
type Status string

const (
	// Draft — людям не виден, ждёт проверки Даши.
	Draft Status = "draft"
	// Approved — проверен и виден людям.
	Approved Status = "approved"
	// Retired — снят с показа; в прошлых тренировках остаётся.
	Retired Status = "retired"
)

// CheckImport — статус, с которым импорт кладёт контент: draft или approved. Снимают с показа отдельные команды.
func (s Status) CheckImport() error {
	if s != Draft && s != Approved {
		return fmt.Errorf("status %q: want draft or approved", string(s))
	}
	return nil
}

// ParseImport — статус импорта из флага --status.
func ParseImport(s string) (Status, error) {
	st := Status(s)
	if err := st.CheckImport(); err != nil {
		return "", err
	}
	return st, nil
}
