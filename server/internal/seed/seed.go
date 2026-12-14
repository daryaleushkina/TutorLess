// Package seed — общая часть наполнения базы для разработки: задания набора, форма пробника, статьи-образцы теории и
// свои темы эссе, все одобренными. Им наполняют базу seed-dev и стенд e2e (ревью s1 качество п. 16): новый вид
// контента для разработки добавляется здесь, и стенд не отстаёт от seed-dev. Словарь у каждого свой (seed-dev —
// настоящие карточки devseed.LoadWords, стенд — выдуманные слова сквозных тестов), поэтому его здесь нет.
package seed

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/content"
	"github.com/daryaleushkina/greprepapp/server/internal/devseed"
	"github.com/daryaleushkina/greprepapp/server/internal/essaytopics"
	"github.com/daryaleushkina/greprepapp/server/internal/theory"
)

// Summary — что записал Seed (для журнала).
type Summary struct {
	Topics, Questions   int
	MockForm            string
	Theory, EssayTopics int
}

// Seed записывает общую часть набора для разработки. Каждый шаг идемпотентен: повтор обновляет те же записи.
func Seed(ctx context.Context, pool *pgxpool.Pool) (Summary, error) {
	set, err := devseed.Load()
	if err != nil {
		return Summary{}, fmt.Errorf("dev questions: %w", err)
	}
	if err := devseed.Apply(ctx, pool, set); err != nil {
		return Summary{}, fmt.Errorf("dev questions: %w", err)
	}
	form, err := devseed.LoadMockForm()
	if err != nil {
		return Summary{}, fmt.Errorf("dev mock form: %w", err)
	}
	if err := devseed.ApplyMockForm(ctx, pool, form); err != nil {
		return Summary{}, fmt.Errorf("dev mock form: %w", err)
	}
	// Статьи-образцы теории (две свои, темы набора): гейт Apple заполняет сервер только seed-dev, а сценарии
	// «разбор → теория → Потренировать» ждут статью у contrast-signals и geometry.
	sample, err := theory.Parse(theory.Sample)
	if err != nil {
		return Summary{}, fmt.Errorf("dev theory: %w", err)
	}
	if _, err := theory.Apply(ctx, pool, sample, content.Approved); err != nil {
		return Summary{}, fmt.Errorf("dev theory: %w", err)
	}
	// Свои темы эссе (пять образцов): экран тем X8 и сценарии приложений ждут одобренные темы.
	topics, err := essaytopics.Parse(essaytopics.Sample)
	if err != nil {
		return Summary{}, fmt.Errorf("dev essay topics: %w", err)
	}
	if _, err := essaytopics.Apply(ctx, pool, topics, content.Approved); err != nil {
		return Summary{}, fmt.Errorf("dev essay topics: %w", err)
	}
	return Summary{
		Topics: len(set.Topics), Questions: len(set.Questions), MockForm: form.Layout.Form,
		Theory: len(sample.Articles), EssayTopics: len(topics.Topics),
	}, nil
}
