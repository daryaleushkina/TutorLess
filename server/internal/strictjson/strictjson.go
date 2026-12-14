// Package strictjson — строгий разбор одного значения JSON, один на все файлы контента, курсоры и ответ модели (ревью
// s2 качество п. 12): поле, которого нет в типе, — отказ; данные после значения (второй объект, лишняя «}» или «]») —
// отказ; ключ пишется ровно как в теге. Последнее encoding/json не проверяет: он сопоставляет ключи без учёта
// регистра, и «ID» молча лёг бы в поле `json:"id"`.
package strictjson

import (
	"bytes"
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
	return exactKeys(data, reflect.TypeOf(v))
}

var unmarshaler = reflect.TypeFor[json.Unmarshaler]()

// exactKeys — ключи объектов в data записаны ровно как имена полей t (теги json), на любой глубине. Тип со своим
// UnmarshalJSON, json.RawMessage и any разбирают себя сами — их не смотрим.
func exactKeys(data []byte, t reflect.Type) error {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if reflect.PointerTo(t).Implements(unmarshaler) {
		return nil
	}
	// Значение уже разобрано в t, поэтому здесь либо null, либо объект или массив нужной формы.
	if bytes.Equal(bytes.TrimSpace(data), []byte("null")) {
		return nil
	}
	switch t.Kind() {
	case reflect.Struct:
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(data, &obj); err != nil {
			return fmt.Errorf("decode object: %w", err)
		}
		fields := fieldsOf(t)
		for key, value := range obj {
			ft, ok := fields[key]
			if !ok {
				return fmt.Errorf("field %q is not spelled as in the format", key)
			}
			if err := exactKeys(value, ft); err != nil {
				return fmt.Errorf("%s: %w", key, err)
			}
		}
	case reflect.Slice, reflect.Array:
		if t.Elem().Kind() == reflect.Uint8 {
			return nil // []byte — строка base64
		}
		var items []json.RawMessage
		if err := json.Unmarshal(data, &items); err != nil {
			return fmt.Errorf("decode array: %w", err)
		}
		for i, item := range items {
			if err := exactKeys(item, t.Elem()); err != nil {
				return fmt.Errorf("[%d]: %w", i, err)
			}
		}
	case reflect.Map:
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(data, &obj); err != nil {
			return fmt.Errorf("decode object: %w", err)
		}
		for key, value := range obj {
			if err := exactKeys(value, t.Elem()); err != nil {
				return fmt.Errorf("%s: %w", key, err)
			}
		}
	default:
	}
	return nil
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
