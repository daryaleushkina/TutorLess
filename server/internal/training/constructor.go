package training

import "fmt"

// sections — разделы GRE в порядке экзамена.
var sections = []Section{Verbal, Quant}

// ConstructorSections — разделы конструктора, где показан тип: первым свой раздел, всегда (без заданий — с пометкой
// «скоро»), за ним чужой, куда тип допускается (FitsSection: несколько вариантов в Verbal — вопросы к тексту), — только
// если там есть задания этого типа.
func ConstructorSections(t Type, hasQuestions func(Section) bool) []Section {
	home := SectionOf(t)
	if home == "" {
		return nil
	}
	out := []Section{home}
	for _, s := range sections {
		if s != home && FitsSection(t, s) && hasQuestions(s) {
			out = append(out, s)
		}
	}
	return out
}

// CheckSelection — типы запроса тренировки из его экзамена и раздела.
func CheckSelection(exam string, section Section, types []Type) error {
	for _, t := range types {
		if ExamOf(t) != exam || !FitsSection(t, section) {
			return fmt.Errorf("question type %s is not in section %s", t, section)
		}
	}
	return nil
}

// NormalizeTopics — темы запроса как множество: повтор убран, порядок — первого появления. nil остаётся nil (темы не
// заданы — все), пустой список — пустым: повтор темы у клиента не становится ни отказом, ни другим запросом.
func NormalizeTopics[T ~string](ids []T) []T {
	if ids == nil {
		return nil
	}
	out := make([]T, 0, len(ids))
	seen := make(map[T]struct{}, len(ids))
	for _, id := range ids {
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			out = append(out, id)
		}
	}
	return out
}
