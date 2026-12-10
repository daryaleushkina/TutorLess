package essay

import "math"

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

// Худший расход одного вызова: вход — промпт и эссе на 20 000 знаков с запасом, выход — предел max_tokens вызова.
const callInputTokens = 8000

// Пределы ответа по вызовам: с запасом на размышление модели (оно входит в предел), но не больше — предел и есть
// потолок цены вызова (ревью s2b п. 2). У балла — прежний: он калиброван с ним; советам и абзацу хватает меньшего.
const (
	ScoreMaxTokens   = 8000
	TipsMaxTokens    = 4000
	RewriteMaxTokens = 2000
)

// ReserveMicros — худшая цена оценки вида kind («score» — балл и до двух попыток советов, «rewrite» — абзац): столько
// потолок трат держит за идущей оценкой, пока её цена не известна.
func (p Price) ReserveMicros(kind string) int64 {
	if kind == "rewrite" {
		return p.Micros(Usage{InputTokens: callInputTokens, OutputTokens: RewriteMaxTokens})
	}
	return p.Micros(Usage{InputTokens: 3 * callInputTokens, OutputTokens: ScoreMaxTokens + 2*TipsMaxTokens})
}
