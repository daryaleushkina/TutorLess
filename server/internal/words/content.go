// Package words — карточка словаря: её формат в файле контента и в базе, импорт и будущая админка.
package words

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"unicode/utf8"
)

// Sense — значение карточки так, как оно хранится в базе (words.senses) и лежит в файле контента. Свой тип, а не
// WordSense договора API: договор и хранение меняются раздельно, и поле, убранное из ответа API, не делает
// нечитаемым весь словарь (ревью 10.12.2026, s2b п. 23). Пустая строка — поля нет.
type Sense struct {
	Definition         string `json:"definition"`
	Translation        string `json:"translation"`
	Example            string `json:"example,omitempty"`
	ExampleTranslation string `json:"exampleTranslation,omitempty"`
	// PartOfSpeech — часть речи значения, когда она не та, что у слова; пусто — как у слова.
	PartOfSpeech string `json:"partOfSpeech,omitempty"`
}

// Пределы значения — те же, что у WordSense договора: хранимое должно отдаваться без обрезки.
const (
	maxSenses   = 100
	maxText     = 4096
	maxPartName = 128
)

// fileSense — значение в файле контента: у необязательных полей видно, были ли они в файле, — пустых строк и null там
// быть не должно.
type fileSense struct {
	Definition         string   `json:"definition"`
	Translation        string   `json:"translation"`
	Example            fileText `json:"example"`
	ExampleTranslation fileText `json:"exampleTranslation"`
	PartOfSpeech       fileText `json:"partOfSpeech"`
}

// fileText — необязательная строка файла: set — поле было, null — отказ (у указателя null неотличим от «нет поля»).
type fileText struct {
	set   bool
	value string
}

func (f *fileText) UnmarshalJSON(data []byte) error {
	if string(data) == "null" {
		return errors.New("null instead of a string")
	}
	if err := json.Unmarshal(data, &f.value); err != nil {
		return fmt.Errorf("decode text: %w", err)
	}
	f.set = true
	return nil
}

// ParseCardSenses — значения карточки из файла контента, ввод снаружи: неизвестные поля (в том числе ключи
// озвучки — их ставит сервер по таблице word_audio), null, пустые строки и хвост после массива — отказ.
func ParseCardSenses(data []byte) ([]Sense, error) {
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	var raw []fileSense
	if err := d.Decode(&raw); err != nil {
		return nil, fmt.Errorf("decode word senses: %w", err)
	}
	if raw == nil {
		return nil, errors.New("word senses must be an array")
	}
	if err := d.Decode(new(any)); !errors.Is(err, io.EOF) {
		return nil, errors.New("word senses contain trailing data")
	}
	out := make([]Sense, 0, len(raw))
	for i, r := range raw {
		s := Sense{Definition: r.Definition, Translation: r.Translation}
		for name, field := range map[string]struct {
			from fileText
			to   *string
		}{"example": {r.Example, &s.Example}, "exampleTranslation": {r.ExampleTranslation, &s.ExampleTranslation}, "partOfSpeech": {r.PartOfSpeech, &s.PartOfSpeech}} {
			if !field.from.set {
				continue
			}
			if field.from.value == "" {
				return nil, fmt.Errorf("word sense %d: %s is empty", i+1, name)
			}
			*field.to = field.from.value
		}
		out = append(out, s)
	}
	if err := validSenses(out); err != nil {
		return nil, err
	}
	return out, nil
}

// ReadSenses — значения, записанные в базу самим сервером. Поля, которых этот сервер не знает, пропускаются:
// карточку мог записать сервер новее, а потом выкладку откатили (tolerant reader). Смысл проверяется: испорченная
// карточка — ошибка сервера, а не занятие с пустыми вариантами.
func ReadSenses(data []byte) ([]Sense, error) {
	var senses []Sense
	if err := json.Unmarshal(data, &senses); err != nil {
		return nil, fmt.Errorf("decode stored word senses: %w", err)
	}
	if senses == nil {
		return nil, errors.New("stored word senses are not an array")
	}
	if err := validSenses(senses); err != nil {
		return nil, err
	}
	return senses, nil
}

func validSenses(senses []Sense) error {
	if len(senses) > maxSenses {
		return fmt.Errorf("word has %d meanings, at most %d", len(senses), maxSenses)
	}
	for i, s := range senses {
		for name, v := range map[string]string{"definition": s.Definition, "translation": s.Translation} {
			if n := utf8.RuneCountInString(v); n < 1 || n > maxText {
				return fmt.Errorf("word sense %d: %s must be 1–%d characters", i+1, name, maxText)
			}
		}
		for name, v := range map[string]string{"example": s.Example, "exampleTranslation": s.ExampleTranslation} {
			if utf8.RuneCountInString(v) > maxText {
				return fmt.Errorf("word sense %d: %s is longer than %d characters", i+1, name, maxText)
			}
		}
		if utf8.RuneCountInString(s.PartOfSpeech) > maxPartName {
			return fmt.Errorf("word sense %d: partOfSpeech is longer than %d characters", i+1, maxPartName)
		}
	}
	return nil
}
