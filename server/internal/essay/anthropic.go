package essay

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"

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

// object — схема объекта; required — по алфавиту: порядок обхода map случаен, а тело запроса и закэшированная
// провайдером схема должны быть одинаковыми от запуска к запуску (ревью s2b п. 19).
func object(props map[string]any) map[string]any {
	required := slices.Sorted(maps.Keys(props))
	return map[string]any{"type": "object", "properties": props, "required": required, "additionalProperties": false}
}

func str() map[string]any     { return map[string]any{"type": "string"} }
func integer() map[string]any { return map[string]any{"type": "integer"} }

// Score — балл по рубрике.
func (a *Anthropic) Score(ctx context.Context, t Task, body string) (ScoreResult, Usage, error) {
	var out ScoreResult
	// Effort балла — по умолчанию модели: калибровка v1 подогнана с ним.
	u, err := a.call(ctx, callParams{system: ScorePrompt, user: ScoreMessage(t, body), schema: scoreSchema, maxTokens: ScoreMaxTokens, caller: t.User}, &out)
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
		u, err := a.call(ctx, callParams{
			system: TipsPrompt, user: TipsMessage(t, body, locale), schema: tipsSchema, maxTokens: TipsMaxTokens,
			effort: anthropic.OutputConfigEffortMedium, caller: t.User,
		}, &out)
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
	u, err := a.call(ctx, callParams{
		system: RewritePrompt, user: RewriteMessage(t, tip, before, after, locale), schema: rewriteSchema,
		maxTokens: RewriteMaxTokens, effort: anthropic.OutputConfigEffortMedium, caller: t.User,
	}, &out)
	if err != nil {
		return RewriteAnswer{}, u, err
	}
	return out, u, out.Validate()
}

// callParams — один вызов модели. effort пусто — по умолчанию модели. Пределы ответа — essay.*MaxTokens: потолок
// цены вызова; обрезанный ответ — неудача.
type callParams struct {
	system, user string
	schema       map[string]any
	maxTokens    int64
	effort       anthropic.OutputConfigEffort
	caller       string
}

// call — один запрос со структурированным ответом. Системный промпт помечен для кэша: он одинаков для всех людей
// (у советов и абзаца он пока короче минимума кэша — пометка ничего не стоит и заработает, когда промпт вырастет).
func (a *Anthropic) call(ctx context.Context, c callParams, out any) (Usage, error) {
	params := anthropic.MessageNewParams{
		Model:     anthropic.Model(a.model),
		MaxTokens: c.maxTokens,
		System:    []anthropic.TextBlockParam{{Text: c.system, CacheControl: anthropic.NewCacheControlEphemeralParam()}},
		Messages:  []anthropic.MessageParam{anthropic.NewUserMessage(anthropic.NewTextBlock(c.user))},
		OutputConfig: anthropic.OutputConfigParam{
			Effort: c.effort,
			Format: anthropic.JSONOutputFormatParam{Schema: c.schema},
		},
	}
	if c.caller != "" {
		params.Metadata = anthropic.MetadataParam{UserID: anthropic.String(c.caller)}
	}
	msg, err := a.client.Messages.New(ctx, params)
	if err != nil {
		// Ответа модели нет: сеть, срок, 429 и 5xx (их SDK уже повторил) или запрос не принят (4xx — ошибка запроса или
		// ключа, повтор не поможет). Для человека это одно: провайдер недоступен, неудача не его.
		if apiErr, ok := errors.AsType[*anthropic.Error](err); ok {
			return Usage{}, fmt.Errorf("%w: anthropic %d: %w", ErrUnavailable, apiErr.StatusCode, err)
		}
		return Usage{}, fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	u := Usage{
		InputTokens: int(msg.Usage.InputTokens), CacheReadTokens: int(msg.Usage.CacheReadInputTokens),
		CacheWriteTokens: int(msg.Usage.CacheCreationInputTokens), OutputTokens: int(msg.Usage.OutputTokens),
	}
	switch msg.StopReason {
	case anthropic.StopReasonEndTurn:
	case anthropic.StopReasonRefusal:
		return u, fmt.Errorf("%w: model refused", ErrBadAnswer)
	default:
		return u, fmt.Errorf("%w: stop reason %s", ErrBadAnswer, msg.StopReason)
	}
	var text []byte
	blocks := 0
	for _, block := range msg.Content {
		if b, ok := block.AsAny().(anthropic.TextBlock); ok {
			text = append(text, b.Text...)
			blocks++
		}
	}
	if blocks != 1 {
		return u, fmt.Errorf("%w: %d text blocks, want one", ErrBadAnswer, blocks)
	}
	dec := json.NewDecoder(bytes.NewReader(text))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		return u, fmt.Errorf("%w: answer is not the expected JSON: %w", ErrBadAnswer, err)
	}
	// Второй объект или текст после JSON — испорченный ответ, а не «первый объект» (ревью s2b п. 13).
	if err := dec.Decode(new(any)); !errors.Is(err, io.EOF) {
		return u, fmt.Errorf("%w: data after the JSON answer", ErrBadAnswer)
	}
	return u, nil
}
