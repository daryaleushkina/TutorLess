// Package dblock — рекомендательные блокировки транзакций одним реестром (ревью s2 качество п. 11). Двухключевая
// форма Postgres (пространство, ключ): совпасть могут только ключи одного пространства, и тогда это одна и та же
// очередь, а не случайная связь старта пробника с импортом тем эссе. Блокировка держится до конца транзакции.
//
// Порядок взятия — сверху вниз, иначе взаимная блокировка:
//  1. AnswerRollups (73001) — первым оператором транзакции, которая захватит строку тренировки или занятия и запишет
//     ответы (db.ShareAnswerRollups): её же берут триггеры сводок, держа строку (миграция 00020).
//  2. QuestionContent, затем TheoryImport: импорт пакета заданий берёт обе, импорт теории — только TheoryImport.
//  3. Essays (человек), затем EssayBudget: резерв оценки эссе.
//
// Пространства 73001 и 73002 заняты функциями сводок статистики в миграции 00020 (lock_answer_rollups и
// answer_rollups_user_lock) и берутся из SQL; новые сюда не ставить.
package dblock

import (
	"context"
	"fmt"

	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// Space — пространство ключей блокировки.
type Space int32

const (
	// QuestionContent (ключ "") — содержимое заданий: импорт пакета и seed-dev исключительно, подбор заданий старта
	// тренировки и пробника разделяемо. Старты не мешают друг другу, импорт ждёт идущие старты и проверяет «уже в
	// тренировках» после них, новые старты ждут импорт и подбирают уже новое. Блокировки строк (FOR SHARE в подборе,
	// FOR UPDATE в импорте) брались бы в разном порядке — подбор идёт по random() — и давали бы взаимную блокировку.
	QuestionContent Space = 1
	// TheoryImport ("") — импорты теории по очереди; импорт пакета берёт её после QuestionContent, чтобы id мини-проверок
	// и заданий сверялись под одной блокировкой.
	TheoryImport Space = 2
	// RecallImport (экзамен) — импорты заданий со слов сдававших одного экзамена: иначе каждый удалит «лишнее», не видя
	// записей другого.
	RecallImport Space = 3
	// EssayTopicsImport ("") — импорты своих тем эссе по очереди.
	EssayTopicsImport Space = 4
	// MockAttempts (человек) — двойное «Start» пробника не создаёт две попытки.
	MockAttempts Space = 5
	// Essays (человек) — резерв оценки эссе: две вкладки не потратят одну оценку дважды. Строку users не блокирует:
	// FOR UPDATE на ней ждал бы любую вставку со ссылкой на человека — вход, занятие словами (ревью s2b п. 35).
	Essays Space = 6
	// EssayBudget ("") — общий потолок трат эссе: две оценки разом не проскочат вдвоём последний доллар.
	EssayBudget Space = 7
)

// Lock — исключительная блокировка ключа key в пространстве s до конца транзакции q.
func Lock(ctx context.Context, q *db.Queries, s Space, key string) error {
	if err := legacy(ctx, q, s, key, false); err != nil {
		return err
	}
	if err := q.AdvisoryXactLock(ctx, db.AdvisoryXactLockParams{Space: int(s), Key: key}); err != nil {
		return fmt.Errorf("lock %d/%q: %w", s, key, err)
	}
	return nil
}

// Share — разделяемая блокировка: разделяемые не ждут друг друга, исключительная ждёт их всех.
func Share(ctx context.Context, q *db.Queries, s Space, key string) error {
	if err := legacy(ctx, q, s, key, true); err != nil {
		return err
	}
	if err := q.AdvisoryXactLockShared(ctx, db.AdvisoryXactLockSharedParams{Space: int(s), Key: key}); err != nil {
		return fmt.Errorf("share lock %d/%q: %w", s, key, err)
	}
	return nil
}

// legacyContentKey — одноключевой замок содержимого заданий прежней версии («tutor» в ASCII).
const legacyContentKey int64 = 0x7475746f72

// legacy — тот же замок в виде прежней версии сервера, до нового и всегда первым (порядок одинаков у всех новых
// процессов, а старый берёт только его). При выкладке blue-green старый процесс ещё отвечает: без этого резерв оценки
// эссе или старт пробника на старой и новой версии не встали бы в одну очередь (лимит оценок на человека). Переходное:
// убрать вместе с запросами Legacy* после того, как прежняя версия сойдёт с боя (#119).
func legacy(ctx context.Context, q *db.Queries, s Space, key string, shared bool) error {
	var err error
	switch s {
	case QuestionContent:
		if shared {
			err = q.LegacyXactLockKeyShared(ctx, legacyContentKey)
		} else {
			err = q.LegacyXactLockKey(ctx, legacyContentKey)
		}
	case TheoryImport:
		err = q.LegacyXactLockHashtext(ctx, "theory_articles")
	case RecallImport:
		err = q.LegacyXactLockHashtext(ctx, "exam_recalls:"+key)
	case EssayTopicsImport:
		err = q.LegacyXactLockHashtext(ctx, "essay_topics_import")
	case MockAttempts:
		err = q.LegacyXactLockHashtextExtended(ctx, "mock-attempts:"+key)
	case Essays:
		err = q.LegacyXactLockHashtextExtended(ctx, "essays:"+key)
	case EssayBudget:
		err = q.LegacyXactLockHashtextExtended(ctx, "essay-budget")
	default:
	}
	if err != nil {
		return fmt.Errorf("lock %d/%q the old way: %w", s, key, err)
	}
	return nil
}
