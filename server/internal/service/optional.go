package service

// Необязательные поля договора (api.Opt*) и обратно: пустое значение — поле не задано. Одни помощники на весь сервис,
// а не по копии в каждом обработчике (ревью s2b п. 41).

import (
	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/training"
)

func optPtr(o api.OptString) *string {
	if v, ok := o.Get(); ok {
		return &v
	}
	return nil
}

func optAudioKey(v string) api.OptAudioKey {
	if v == "" {
		return api.OptAudioKey{}
	}
	return api.NewOptAudioKey(api.AudioKey(v))
}

func optString(v string) api.OptString {
	if v == "" {
		return api.OptString{}
	}
	return api.NewOptString(v)
}

// optMinutes — theoryMinutes в договоре: только у темы со статьёй.
func optMinutes(minutes int) api.OptInt {
	if minutes <= 0 {
		return api.OptInt{}
	}
	return api.NewOptInt(minutes)
}

func optText(t *training.Text) api.OptLocalizedText {
	if t == nil {
		return api.OptLocalizedText{}
	}
	return api.NewOptLocalizedText(apiText(*t))
}
