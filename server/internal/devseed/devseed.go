// Package devseed — набор заданий для разработки: локальный сервер, стенд, тесты (решение Даши 06.10.2026:
// набор свой и пробный, лежит в публичном git и в бой не идёт). В бой он не попадает:
// команда seed-dev отказывается работать с APP_ENV=production, а контент для людей приходит через админку
// после проверки Даши (AGENTS.md, «Контент заданий»). Задания свои, не из пособий ETS.
// Разбор и запись — общие с импортом пакета заданий (internal/questionset).
package devseed

import (
	"context"
	_ "embed"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/daryaleushkina/greprepapp/server/internal/questionset"
)

//go:embed questions.json
var raw []byte

// Load читает встроенный набор и проверяет каждое задание теми же правилами, что и контент из админки.
func Load() (questionset.Set, error) { return questionset.Parse(raw) }

// Apply записывает набор одной транзакцией; повторный запуск обновляет те же задания и делает каждое
// approved — в том числе снятые командой retire-dev-seed (questionset.Retire).
func Apply(ctx context.Context, pool *pgxpool.Pool, s questionset.Set) error {
	return questionset.Overwrite(ctx, pool, s, "approved")
}
