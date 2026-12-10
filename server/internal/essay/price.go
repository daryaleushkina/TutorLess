package essay

import (
	"encoding/json"
	"fmt"
	"math"
)

// Price — цена модели в долларах за миллион токенов (прайс Anthropic). Цена записи в кэш — у кэша на 5 минут (1,25
// входа), её и ставит SDK по умолчанию.
type Price struct {
	Input      float64
	CacheRead  float64
	CacheWrite float64
	Output     float64
}

// prices — модели оценки. Модели нет в таблице (подмена разработки) — цена нулевая; настоящую модель без цены
// конфиг не пустит (config.EssayScoring.Validate), иначе потолок трат молча не работал бы.
var prices = map[string]Price{
	// Claude Sonnet 5.5: $2 / $10 за миллион, чтение кэша $0,10, запись в кэш на 5 минут — 1,25 входа.
	"claude-sonnet-5-5": {Input: 2, CacheRead: 0.10, CacheWrite: 2.50, Output: 10},
}

// PriceOf — цена модели; ok = false — цены нет.
func PriceOf(model string) (Price, bool) {
	p, ok := prices[model]
	return p, ok
}

// Micros — цена расхода в миллионных долях доллара, с округлением вверх: потолок трат не должен недосчитывать.
// Доллар за миллион токенов — это ровно миллионная доля доллара за токен.
func (p Price) Micros(u Usage) int64 {
	return int64(math.Ceil(float64(u.InputTokens)*p.Input + float64(u.CacheReadTokens)*p.CacheRead +
		float64(u.CacheWriteTokens)*p.CacheWrite + float64(u.OutputTokens)*p.Output))
}

// inputOverheadTokens — входные токены сверх текста запроса: разметка сообщений и инструкция формата ответа, которую
// добавляет структурированный вывод, — с запасом.
const inputOverheadTokens = 2000

// Пределы ответа по вызовам: с запасом на размышление модели (оно входит в предел), но не больше — предел и есть
// потолок цены вызова (ревью s2b п. 2). У балла — прежний: он калиброван с ним; советам и абзацу хватает меньшего.
const (
	ScoreMaxTokens   = 8000
	TipsMaxTokens    = 4000
	RewriteMaxTokens = 2000
)

// ScoreReserve — худшая цена оценки этого текста: балл и до двух попыток советов. Столько потолок трат держит за идущей
// оценкой, пока её цена не известна, и столько стоит вызов, сорванный по сроку.
func (p Price) ScoreReserve(t Task, body, locale string) int64 {
	in := inputBound(ScorePrompt, ScoreMessage(t, body), scoreSchemaBytes) +
		2*inputBound(TipsPrompt, TipsMessage(t, body, locale), tipsSchemaBytes)
	return p.worst(in, ScoreMaxTokens+2*TipsMaxTokens)
}

// RewriteReserve — худшая цена проверки абзаца.
func (p Price) RewriteReserve(t Task, tip *Tip, before, after, locale string) int64 {
	return p.worst(inputBound(RewritePrompt, RewriteMessage(t, tip, before, after, locale), rewriteSchemaBytes), RewriteMaxTokens)
}

// inputBound — верхняя граница входных токенов вызова: токен — не меньше байта UTF-8 (словарь BPE строится по
// байтам), поэтому токенов не больше, чем байт в системном промпте, сообщении и схеме ответа, плюс разметка. Постоянная
// оценка («промпт и эссе — 8000») границей не была: 20 000 знаков редких символов или экранированных «&» — это больше
// (внешнее ревью).
func inputBound(system, user string, schemaBytes int) int {
	return len(system) + len(user) + schemaBytes + inputOverheadTokens
}

// worst — цена in входных и out выходных токенов, если весь вход оплачен по самой дорогой входной цене (запись в кэш
// дороже обычного входа).
func (p Price) worst(in, out int) int64 {
	if p.CacheWrite > p.Input {
		return p.Micros(Usage{CacheWriteTokens: in, OutputTokens: out})
	}
	return p.Micros(Usage{InputTokens: in, OutputTokens: out})
}

// Размер схем ответа в JSON: схема — часть входа вызова (inputBound).
var (
	scoreSchemaBytes   = jsonSize(scoreSchema)
	tipsSchemaBytes    = jsonSize(tipsSchema)
	rewriteSchemaBytes = jsonSize(rewriteSchema)
)

func jsonSize(v any) int {
	b, err := json.Marshal(v)
	if err != nil {
		panic(fmt.Sprintf("essay: answer schema is not JSON: %v", err)) // схемы — значения пакета, ошибка — ошибка кода
	}
	return len(b)
}
