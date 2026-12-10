package essay

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/anthropics/anthropic-sdk-go/v2/option"
)

// Anthropic — оценка через Claude API (официальный Go SDK). Одна модель на все три вызова: калибровка подогнана
// под неё. Резервной модели при отказе (fallbacks) нет намеренно: балл чужой модели калибровка не переводит,
// поэтому отказ — это «не удалось оценить, попробуйте позже», без списания из лимита.
type Anthropic struct {
	client anthropic.Client
	model  string
}

// NewAnthropic — клиент с ключом и адресом из окружения (config.EssayScoring). baseURL пуст — api.anthropic.com.
// Повторы (429, 5xx, обрыв) — два, внутри срока context вызова.
func NewAnthropic(apiKey, baseURL, model string, httpClient *http.Client) *Anthropic {
	opts := []option.RequestOption{option.WithAPIKey(apiKey), option.WithMaxRetries(2)}
	if baseURL != "" {
		opts = append(opts, option.WithBaseURL(baseURL))
	}
	if httpClient != nil {
		opts = append(opts, option.WithHTTPClient(httpClient))
	}
	return &Anthropic{client: anthropic.NewClient(opts...), model: model}
}

// Model — имя модели.
func (a *Anthropic) Model() string { return a.model }

// Схемы ответа. Без minimum/maximum и minItems: пределы проверяет Validate/CheckTips, а схема держит форму.
var (
	scoreSchema = object(map[string]any{
		"rationale": str(), "position": integer(), "development": integer(), "organization": integer(),
		"language": integer(), "score": integer(), "expected": map[string]any{"type": "number"},
	})
	tipsSchema = object(map[string]any{
		"tips": map[string]any{"type": "array", "items": object(map[string]any{
			"kind":  map[string]any{"type": "string", "enum": []string{TipArgument, TipCoherence, TipLanguage}},
			"title": str(), "quote": str(), "body": str(), "more": integer(),
		})},
	})
	rewriteSchema = object(map[string]any{
		"applied": map[string]any{"type": "string", "enum": []string{"yes", "partly", "no"}},
		"comment": str(),
	})
)

func object(props map[string]any) map[string]any {
	required := make([]string, 0, len(props))
	for k := range props {
		required = append(required, k)
	}
	return map[string]any{"type": "object", "properties": props, "required": required, "additionalProperties": false}
}

func str() map[string]any     { return map[string]any{"type": "string"} }
func integer() map[string]any { return map[string]any{"type": "integer"} }

// Score — балл по рубрике.
func (a *Anthropic) Score(ctx context.Context, t Task, body string) (ScoreResult, Usage, error) {
	var out ScoreResult
	u, err := a.call(ctx, ScorePrompt, ScoreMessage(t, body), scoreSchema, &out)
	if err != nil {
		return ScoreResult{}, u, err
	}
	return out, u, out.Validate()
}

// Tips — три совета; ответ, не прошедший CheckTips, запрашивается ещё раз (модель изредка правит цитату).
func (a *Anthropic) Tips(ctx context.Context, t Task, body, locale string) ([]Tip, Usage, error) {
	var total Usage
	var last error
	for range 2 {
		var out TipsAnswer
		u, err := a.call(ctx, TipsPrompt, TipsMessage(t, body, locale), tipsSchema, &out)
		total = total.Add(u)
		if err != nil {
			return nil, total, err
		}
		tips, err := CheckTips(body, out.Tips)
		if err == nil {
			return tips, total, nil
		}
		last = err
	}
	return nil, total, last
}

// Rewrite — комментарий к переписанному абзацу.
func (a *Anthropic) Rewrite(ctx context.Context, t Task, tip *Tip, before, after, locale string) (RewriteAnswer, Usage, error) {
	var out RewriteAnswer
	u, err := a.call(ctx, RewritePrompt, RewriteMessage(t, tip, before, after, locale), rewriteSchema, &out)
	if err != nil {
		return RewriteAnswer{}, u, err
	}
	return out, u, out.Validate()
}

// maxTokens — с запасом на размышление модели (оно входит в предел), но не больше: ответы короткие, а предел —
// потолок цены одного вызова (проверка безопасности 10.12.2026). Обрезанный ответ — неудача, лимит не тратит.
const maxTokens = 8000

// call — один запрос со структурированным ответом. Системный промпт помечен для кэша: у советов и проверки
// абзаца он одинаков для всех людей.
func (a *Anthropic) call(ctx context.Context, system, user string, schema map[string]any, out any) (Usage, error) {
	msg, err := a.client.Messages.New(ctx, anthropic.MessageNewParams{
		Model:     anthropic.Model(a.model),
		MaxTokens: maxTokens,
		System:    []anthropic.TextBlockParam{{Text: system, CacheControl: anthropic.NewCacheControlEphemeralParam()}},
		Messages:  []anthropic.MessageParam{anthropic.NewUserMessage(anthropic.NewTextBlock(user))},
		OutputConfig: anthropic.OutputConfigParam{
			Format: anthropic.JSONOutputFormatParam{Schema: schema},
		},
	})
	if err != nil {
		if apiErr, ok := errors.AsType[*anthropic.Error](err); ok {
			// 4xx кроме 429 — ошибка запроса или ключа: повтор не поможет, а сообщение нужно в журнале.
			return Usage{}, fmt.Errorf("%w: anthropic %d: %w", ErrUnavailable, apiErr.StatusCode, err)
		}
		return Usage{}, fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	u := Usage{
		InputTokens:  int(msg.Usage.InputTokens + msg.Usage.CacheReadInputTokens + msg.Usage.CacheCreationInputTokens),
		OutputTokens: int(msg.Usage.OutputTokens),
	}
	switch msg.StopReason {
	case anthropic.StopReasonEndTurn:
	case anthropic.StopReasonRefusal:
		return u, fmt.Errorf("%w: model refused", ErrUnavailable)
	default:
		return u, fmt.Errorf("%w: stop reason %s", ErrUnavailable, msg.StopReason)
	}
	var text []byte
	for _, block := range msg.Content {
		if b, ok := block.AsAny().(anthropic.TextBlock); ok {
			text = append(text, b.Text...)
		}
	}
	dec := json.NewDecoder(bytes.NewReader(text))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		return u, fmt.Errorf("%w: answer is not the expected JSON: %w", ErrUnavailable, err)
	}
	return u, nil
}
