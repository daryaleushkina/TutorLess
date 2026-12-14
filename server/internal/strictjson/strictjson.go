// Package strictjson — строгий разбор одного значения JSON, один на все файлы контента, курсоры и ответ модели (ревью
// s2 качество п. 12): поле, которого нет в типе, — отказ; данные после значения (второй объект, лишняя «}» или «]») —
// отказ; ключ пишется ровно как в теге. Последнее encoding/json не проверяет: он сопоставляет ключи без учёта
// регистра, и «ID» молча лёг бы в поле `json:"id"`.
package strictjson

import (
	"bytes"
	"encoding"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"strings"
)

// Decode разбирает data в новое значение T.
func Decode[T any](data []byte) (T, error) {
	var v T
	if err := Into(data, &v); err != nil {
		var zero T
		return zero, err
	}
	return v, nil
}

// Into разбирает data в v (указатель), как Decode.
func Into(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("decode: %w", err)
	}
	// Token, а не More: More не видит лишних «]» и «}» после значения.
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return errors.New("trailing data after the JSON value")
	}
	if !hasKeys(reflect.TypeOf(v)) {
		return nil // []json.RawMessage и подобное: ключи проверит разбор каждого элемента
	}
	keys := json.NewDecoder(bytes.NewReader(data))
	keys.UseNumber()
	return exactKeys(keys, reflect.TypeOf(v))
}

var (
	unmarshaler     = reflect.TypeFor[json.Unmarshaler]()
	textUnmarshaler = reflect.TypeFor[encoding.TextUnmarshaler]()
)

// hasKeys — есть ли в типе ключи для проверки: структура где-то внутри.
func hasKeys(t reflect.Type) bool {
	t = checked(t)
	if t == nil {
		return false
	}
	switch t.Kind() {
	case reflect.Struct:
		return true
	case reflect.Slice, reflect.Array, reflect.Map:
		return hasKeys(t.Elem())
	default:
		return false
	}
}

// exactKeys проходит значение по токенам: ключ объекта записан ровно как имя поля t (тег json) и не повторяется — на
// любой глубине. Повтор отклоняется, а не сливается: encoding/json объединил бы поля двух одноимённых объектов, и ключ
// в чужом регистре в первом из них проверка не увидела бы. Тип со своим UnmarshalJSON, json.RawMessage и any разбирают
// себя сами — внутрь них проверка не заходит (t == nil).
func exactKeys(dec *json.Decoder, t reflect.Type) error {
	t = checked(t)
	tok, err := dec.Token()
	if err != nil {
		return fmt.Errorf("read JSON: %w", err)
	}
	switch tok {
	case json.Delim('{'):
		var fields map[string]reflect.Type
		if t != nil && t.Kind() == reflect.Struct {
			fields = fieldsOf(t)
		}
		seen := map[string]bool{}
		for dec.More() {
			keyTok, err := dec.Token()
			if err != nil {
				return fmt.Errorf("read JSON: %w", err)
			}
			key, _ := keyTok.(string) // ключ объекта — всегда строка
			var value reflect.Type
			if t != nil {
				if seen[key] {
					return fmt.Errorf("field %q repeats", key)
				}
				seen[key] = true
				switch t.Kind() {
				case reflect.Struct:
					ft, ok := fields[key]
					if !ok {
						return fmt.Errorf("field %q is not spelled as in the format", key)
					}
					value = ft
				case reflect.Map:
					value = t.Elem()
				default:
				}
			}
			if err := exactKeys(dec, value); err != nil {
				return fmt.Errorf("%s: %w", key, err)
			}
		}
		if _, err := dec.Token(); err != nil {
			return fmt.Errorf("read JSON: %w", err)
		}
	case json.Delim('['):
		var elem reflect.Type
		if t != nil && (t.Kind() == reflect.Slice || t.Kind() == reflect.Array) {
			elem = t.Elem()
		}
		for i := 0; dec.More(); i++ {
			if err := exactKeys(dec, elem); err != nil {
				return fmt.Errorf("[%d]: %w", i, err)
			}
		}
		if _, err := dec.Token(); err != nil {
			return fmt.Errorf("read JSON: %w", err)
		}
	default:
	}
	return nil
}

// checked — тип, ключи которого проверяются: без указателей; nil — внутрь не заходить (свой UnmarshalJSON или
// UnmarshalText, json.RawMessage и прочие []byte, any).
func checked(t reflect.Type) reflect.Type {
	if t == nil {
		return nil
	}
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch {
	case reflect.PointerTo(t).Implements(unmarshaler), reflect.PointerTo(t).Implements(textUnmarshaler), t.Kind() == reflect.Interface:
		return nil
	case t.Kind() == reflect.Slice && t.Elem().Kind() == reflect.Uint8:
		return nil
	default:
		return t
	}
}

// fieldsOf — имена полей структуры в JSON и их типы, с полями встроенных структур без тега, как их видит encoding/json.
func fieldsOf(t reflect.Type) map[string]reflect.Type {
	out := map[string]reflect.Type{}
	for f := range t.Fields() {
		tag := f.Tag.Get("json")
		if tag == "-" {
			continue
		}
		name, _, _ := strings.Cut(tag, ",")
		ft := f.Type
		if f.Anonymous && name == "" {
			inner := ft
			if inner.Kind() == reflect.Pointer {
				inner = inner.Elem()
			}
			if inner.Kind() == reflect.Struct {
				for k, v := range fieldsOf(inner) {
					if _, own := out[k]; !own {
						out[k] = v
					}
				}
				continue
			}
		}
		if !f.IsExported() {
			continue
		}
		if name == "" {
			name = f.Name
		}
		out[name] = ft
	}
	return out
}
