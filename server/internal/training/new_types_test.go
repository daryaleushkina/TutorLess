package training

import (
	"errors"
	"testing"
)

func TestNumericRoundingNegativeMidpoint(t *testing.T) {
	p := 2
	q := Question{Type: NumericEntry, Body: Body{NumericEntry: &NumericSpec{Format: "number", DecimalPlaces: &p}}, NumericAnswer: &NumericResponse{Number: "-0.005"}}
	for value, want := range map[string]bool{"-0.01": true, "-0.0100": true, "0": false, "-0.005": false} {
		got, err := CheckResponse(q, Response{Numeric: &NumericResponse{Number: value}})
		if err != nil || got != want {
			t.Errorf("%s: got %v %v want %v", value, got, err, want)
		}
	}
}

// Ответ на ввод числа без поля или ключа в задании — ошибка повреждённого задания, а не паника.
func TestCheckResponseNumericWithoutKeyIsInvalid(t *testing.T) {
	answer := NumericResponse{Number: "1"}
	field := &NumericSpec{Format: "number"}
	for name, q := range map[string]Question{
		"no field": {Type: NumericEntry, NumericAnswer: &answer},
		"no key":   {Type: NumericEntry, Body: Body{NumericEntry: field}},
	} {
		if _, err := CheckResponse(q, Response{Numeric: &answer}); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: err = %v, want ErrInvalid", name, err)
		}
	}
}
