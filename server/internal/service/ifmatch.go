package service

import (
	"slices"
	"strconv"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
)

// Условная запись текста эссе (ревью s2b п. 4, RFC 9110 §13.1.1). Entity-tag текста — его версия в кавычках ("7"):
// клиент получает revision в ответах и шлёт её в If-Match. Два устройства, которые правят одно эссе, больше не
// упорядочены по своим часам: запись поверх чужой версии — 412, и человек выбирает версию сам (решение Даши
// 10.12.2026).

// precondition — разобранный If-Match. any — «*»: подходит любая записанная версия. Иначе revisions — версии из
// сильных тегов; слабые (W/) и чужие теги при строгом сравнении не совпадают ни с чем, поэтому список может быть
// пустым — тогда условие не выполняется никогда.
type precondition struct {
	any       bool
	revisions []int64
}

// match — версии для запроса: nil — любая («*»), пустой — никакая.
func (p precondition) match() []int64 {
	if p.any {
		return nil
	}
	return p.revisions
}

// has — есть ли версия в условии («*» её не называет).
func (p precondition) has(revision int64) bool {
	return slices.Contains(p.revisions, revision)
}

// parseIfMatch — If-Match = "*" / #entity-tag; entity-tag = [ W/ ] DQUOTE *etagc DQUOTE. Запятая может стоять и внутри
// тега, поэтому разбор — по кавычкам, а не делением строки. Неверный синтаксис — 400: это ошибка клиента, и молча
// писать без условия нельзя.
func parseIfMatch(v string) (precondition, error) {
	bad := func() (precondition, error) {
		return precondition{}, apperr.Invalid(`If-Match: want "*" or entity tags like "7"`, nil)
	}
	ows := func(i int) int {
		for i < len(v) && (v[i] == ' ' || v[i] == '\t') {
			i++
		}
		return i
	}
	if i := ows(0); i < len(v) && v[i] == '*' {
		if ows(i+1) != len(v) {
			return bad()
		}
		return precondition{any: true}, nil
	}
	p := precondition{revisions: []int64{}}
	tags := 0
	for i := 0; ; {
		// Список RFC 9110 §5.6.1 допускает пустые элементы: «, , "7"».
		for i = ows(i); i < len(v) && v[i] == ','; i = ows(i + 1) {
		}
		if i == len(v) {
			break
		}
		weak := false
		if v[i] == 'W' && i+1 < len(v) && v[i+1] == '/' {
			weak, i = true, i+2
		}
		if i >= len(v) || v[i] != '"' {
			return bad()
		}
		end := i + 1
		for end < len(v) && v[end] != '"' {
			// etagc: видимые символы кроме кавычки и obs-text; управляющие и пробелы — не тег.
			if c := v[end]; c <= ' ' || c == 0x7f {
				return bad()
			}
			end++
		}
		if end == len(v) {
			return bad()
		}
		tags++
		if r, err := strconv.ParseInt(v[i+1:end], 10, 64); err == nil && r >= 0 && !weak {
			p.revisions = append(p.revisions, r)
		}
		i = ows(end + 1)
		if i < len(v) && v[i] != ',' {
			return bad()
		}
	}
	if tags == 0 {
		return bad()
	}
	return p, nil
}

// essayRevisionConflict — 412: текст на сервере уже другой версии.
func essayRevisionConflict() error {
	return apperr.New(apperr.EssayRevisionConflict, "the essay was changed on another device", nil)
}
