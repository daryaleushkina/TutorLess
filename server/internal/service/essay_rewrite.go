package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/daryaleushkina/greprepapp/server/internal/api"
	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
	"github.com/daryaleushkina/greprepapp/server/internal/essay"
)

// RewriteEssayParagraph — «было — стало» с комментарием, без нового балла (решение Даши 09.12.2026: идёт в лимит).
func (s *Service) RewriteEssayParagraph(ctx context.Context, req *api.EssayRewriteRequest, params api.RewriteEssayParagraphParams) (*api.EssayRewritten, error) {
	p, err := s.trainee(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.essayAdmit(ctx); err != nil {
		return nil, err
	}
	qctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	e, err := ownTrainingEssay(qctx, s.q, p.user.ID, params.EssayId)
	if err != nil {
		return nil, err
	}
	last, err := s.q.LatestEssayScore(qctx, e.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apperr.New(apperr.EssayNotScored, "score the essay first", nil)
	}
	if err != nil {
		return nil, fmt.Errorf("latest essay score: %w", err)
	}
	after := strings.TrimSpace(req.Text)
	paragraphs := essay.Paragraphs(e.Body)
	if req.Paragraph >= len(paragraphs) || after == "" || strings.Contains(after, "\n") {
		return nil, apperr.Invalid("no such paragraph, or the new text is not one paragraph", nil)
	}
	before := paragraphs[req.Paragraph]
	if err := metaCheck(after, before, e.Claim, e.Instructions); err != nil {
		return nil, err
	}
	// Новый текст эссе должен уложиться в предел: иначе оплаченная проверка не записалась бы (CHECK body ≤ 20000).
	if next, ok := essay.ReplaceParagraph(e.Body, req.Paragraph, after); !ok || utf8.RuneCountInString(next) > essay.MaxBody {
		return nil, apperr.Invalid("the essay would be longer than 20000 characters", nil)
	}
	// Тот же абзац — не правка: случайное нажатие не должно стоить оценки.
	if strings.Join(strings.Fields(after), " ") == strings.Join(strings.Fields(before), " ") {
		return nil, apperr.Invalid("the paragraph has not changed", nil)
	}
	var tip *essay.Tip
	if t, found, err := tipOfParagraph(last, before); err != nil {
		return nil, err
	} else if found {
		tip = &t
	}
	paragraph := req.Paragraph
	scorer := s.essays.scorer
	task := essay.Task{Claim: essay.ModelText(e.Claim), Instructions: essay.ModelText(e.Instructions), User: s.essays.caller(p.user)}
	modelBefore, modelAfter := essay.ModelText(before), essay.ModelText(after)
	// Копию эссе проверка абзаца не хранит: её никто не читает, а это треть таблицы и лишние личные данные (п. 14).
	run, _, err := s.reserveEssay(ctx, essayReservation{user: p.user, kind: essay.EvaluationRewrite, params: db.CreateEssayEvaluationParams{
		EssayID: e.ID, UserID: p.user.ID, Kind: essay.EvaluationRewrite, Model: scorer.Model(), PromptVersion: essay.RewritePromptVersion,
		Locale: string(p.user.Locale), EssayBody: "", Paragraph: &paragraph, BeforeText: &before, AfterText: &after,
		IgnoredFragments: []string{},
		ReserveMicros:    s.essays.price.RewriteReserve(task, tip, modelBefore, modelAfter, string(p.user.Locale)),
	}})
	if err != nil {
		return nil, err
	}
	release, err := s.essaySlot(ctx, run)
	if err != nil {
		return nil, err
	}
	res, err := runEssayEvaluation(ctx, s, run, release,
		func(ctx context.Context) (essay.RewriteAnswer, essay.Usage, error) {
			answer, usage, err := scorer.Rewrite(ctx, task, tip, modelBefore, modelAfter, string(p.user.Locale))
			if err != nil {
				return answer, usage, fmt.Errorf("rewrite: %w", err)
			}
			return answer, usage, nil
		},
		func(ctx context.Context, answer essay.RewriteAnswer, usage essay.Usage) (essayRewritten, error) {
			return s.finishRewrite(ctx, run.id, e, paragraph, before, after, answer, usage)
		})
	if err != nil {
		return nil, err
	}
	rw, err := apiRewrite(res.row)
	if err != nil {
		return nil, err
	}
	qctx2, cancel2 := context.WithTimeout(ctx, dbTimeout)
	defer cancel2()
	quota, err := s.essayQuota(qctx2, s.q, p.user, s.now())
	if err != nil {
		return nil, err
	}
	return &api.EssayRewritten{Rewrite: rw, Body: res.body, Revision: api.NewOptInt64(res.revision), Quota: quota}, nil
}

// tipOfParagraph — совет оценки к переписываемому абзацу. Ищется по тексту, а не по номеру: номер совета — абзац
// текста оценки, а номер в запросе — абзац текущего текста, и после правки эссе они расходятся (ревью s2b п. 11).
// Сначала — абзац текста оценки, равный переписываемому; иначе — совет, чья цитата есть в переписываемом абзаце.
// Нет совета (found = false) — модель получает «Tip: none».
func tipOfParagraph(last db.EssayEvaluation, paragraph string) (tip essay.Tip, found bool, err error) {
	var tips []essay.Tip
	if err := json.Unmarshal(last.Tips, &tips); err != nil {
		return essay.Tip{}, false, fmt.Errorf("stored essay tips: %w", err)
	}
	// Текст оценки — тот, что видела модель (essay.ModelText): абзац сверяется в том же виде.
	paragraph = essay.ModelText(paragraph)
	if at := essay.FindParagraph(last.EssayBody, -1, paragraph); at >= 0 {
		for _, t := range tips {
			if t.Paragraph == at {
				return t, true, nil
			}
		}
	}
	for _, t := range tips {
		if essay.QuoteIn(t.Quote, paragraph) {
			return t, true, nil
		}
	}
	return essay.Tip{}, false, nil
}

// essayRewritten — записанная проверка абзаца, текст эссе с новым абзацем и его версия.
type essayRewritten struct {
	row      db.EssayEvaluation
	body     string
	revision int64
}

// finishRewrite — проверка записана, абзац заменён в тексте эссе; одной транзакцией, чтобы «было — стало» и
// текст не разошлись.
func (s *Service) finishRewrite(ctx context.Context, id uuid.UUID, e db.Essay, paragraph int, before, after string, answer essay.RewriteAnswer, usage essay.Usage) (essayRewritten, error) {
	var out essayRewritten
	err := s.inTx(context.WithoutCancel(ctx), func(tctx context.Context, q *db.Queries) error {
		cur, err := q.LockEssay(tctx, db.LockEssayParams{ID: e.ID, UserID: e.UserID})
		if err != nil {
			return fmt.Errorf("lock essay: %w", err)
		}
		// Текст мог измениться, пока шёл вызов (автосохранение с другого устройства): заменяем тот же абзац, а не
		// абзац с тем же номером — вставленное вступление сдвинуло бы номер и правка затёрла бы чужой абзац. Нет его
		// больше или он не один — текст не трогаем, «было — стало» всё равно записано.
		body, ok, target := cur.Body, false, essay.FindParagraph(cur.Body, paragraph, before)
		revision := cur.Revision
		// Абзац уехал за последний номер, который хранит проверка (CHECK 0–199, как в договоре): текст не трогаем,
		// иначе запись итога упала бы, а оплаченная проверка пропала (ревью s2b п. 1).
		if target >= 0 && target <= essay.MaxParagraph {
			// Под блокировкой — снова предел длины: другое устройство могло удлинить текст за время вызова.
			if next, replaced := essay.ReplaceParagraph(cur.Body, target, after); replaced && utf8.RuneCountInString(next) <= essay.MaxBody {
				body, ok = next, true
			}
		}
		// В проверке — номер абзаца там, где он теперь: «было — стало» показывается у него.
		stored := paragraph
		if ok {
			stored = target
		}
		now := s.now()
		comment, applied := strings.TrimSpace(answer.Comment), answer.Applied
		in, cacheRead, cacheWrite, outTokens := usage.InputTokens, usage.CacheReadTokens, usage.CacheWriteTokens, usage.OutputTokens
		row, err := q.FinishEssayRewrite(tctx, db.FinishEssayRewriteParams{
			Paragraph: &stored, Comment: &comment, Applied: &applied, InputTokens: &in, CacheReadTokens: &cacheRead,
			CacheWriteTokens: &cacheWrite, OutputTokens: &outTokens, CostMicros: s.essays.price.Micros(usage),
			FinishedAt: &now, ID: id,
		})
		if err != nil {
			return fmt.Errorf("finish essay rewrite: %w", err)
		}
		if ok {
			// Отметка только растёт: сохранения идут по часам устройства, и спешащие часы ставят их позже «сейчас»
			// сервера — с меньшей отметкой запоздавшее автосохранение старого текста затёрло бы проверенный абзац.
			saved := now.Truncate(time.Second)
			if !cur.SavedAt.Before(saved) {
				saved = cur.SavedAt.Truncate(time.Second).Add(time.Second)
			}
			rev, err := q.SetEssayBody(tctx, db.SetEssayBodyParams{Body: body, Words: new(essay.CountWords(body)), SavedAt: saved, ID: e.ID})
			if err != nil {
				return fmt.Errorf("set essay body: %w", err)
			}
			revision = rev
		}
		out.row, out.body, out.revision = row, body, revision
		return nil
	})
	if err != nil {
		return out, fmt.Errorf("finish essay rewrite: %w", err)
	}
	return out, nil
}
