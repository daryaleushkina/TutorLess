-- name: ListWords :many
SELECT id, lemma, part_of_speech, rank FROM words
WHERE exam_id = sqlc.arg(exam_id) AND status = 'approved'
  AND starts_with(lower(lemma), sqlc.arg(prefix)::text)
  AND (rank, id) > (sqlc.arg(after_rank)::integer, sqlc.arg(after_id)::uuid)
ORDER BY rank, id LIMIT sqlc.arg(page_size)::integer;

-- Столбцы перечислены: audio_key (озвучка — в word_audio) эта сборка не читает, его удаляет следующая выкладка (#119).
-- name: GetWord :one
SELECT id, exam_id, lemma, rank, status, part_of_speech, ipa, senses, synonyms, antonyms, created_at, updated_at
FROM words WHERE id = sqlc.arg(id) AND exam_id = sqlc.arg(exam_id) AND status = 'approved';

-- name: ImportWord :execrows
INSERT INTO words (exam_id, lemma, rank, status)
VALUES (sqlc.arg(exam_id), sqlc.arg(lemma), sqlc.arg(rank), sqlc.arg(status))
ON CONFLICT (exam_id, lower(lemma)) DO UPDATE
SET rank = EXCLUDED.rank,
    status = CASE WHEN words.status = 'draft' THEN EXCLUDED.status ELSE words.status END,
    updated_at = now()
WHERE words.rank <> EXCLUDED.rank OR (words.status = 'draft' AND EXCLUDED.status = 'approved');

-- name: WordExamExists :one
SELECT EXISTS (SELECT 1 FROM exams WHERE id = $1);

-- Карточка из файла контента (greprep import-word-cards): слово уже есть в словаре, статус не меняется —
-- одобренная карточка не становится черновиком. Неизменившаяся строка не трогается: повтор не двигает
-- updated_at.
-- name: UpdateWordCard :execrows
UPDATE words
SET part_of_speech = sqlc.narg(part_of_speech)::text, ipa = sqlc.narg(ipa)::text, senses = sqlc.arg(senses)::jsonb,
    synonyms = sqlc.arg(synonyms)::text[], antonyms = sqlc.arg(antonyms)::text[], updated_at = now()
WHERE exam_id = sqlc.arg(exam_id) AND lower(lemma) = lower(sqlc.arg(lemma)::text)
  AND (part_of_speech IS DISTINCT FROM sqlc.narg(part_of_speech)::text OR ipa IS DISTINCT FROM sqlc.narg(ipa)::text
    OR senses <> sqlc.arg(senses)::jsonb OR synonyms <> sqlc.arg(synonyms)::text[] OR antonyms <> sqlc.arg(antonyms)::text[]);

-- Какие из lemma (в нижнем регистре) есть в словаре экзамена.
-- name: ExistingWordLemmas :many
SELECT lower(lemma)::text AS lemma FROM words
WHERE exam_id = sqlc.arg(exam_id) AND lower(lemma) = ANY (sqlc.arg(lemmas)::text[]);

-- Набор слов для разработки (greprep seed-dev): новое слово — одобренным с карточкой. Существующее получает
-- карточку и одобрение, только если карточки у него ещё нет и оно не снято: на стенде список слов уже
-- импортирован, а настоящую карточку, пришедшую импортом, набор разработки не затирает.
-- name: UpsertDevWord :execrows
INSERT INTO words (exam_id, lemma, rank, status, part_of_speech, senses, synonyms, antonyms)
VALUES (sqlc.arg(exam_id), sqlc.arg(lemma), sqlc.arg(rank), 'approved', sqlc.narg(part_of_speech),
        sqlc.arg(senses), sqlc.arg(synonyms), sqlc.arg(antonyms))
ON CONFLICT (exam_id, lower(lemma)) DO UPDATE
SET status = 'approved', part_of_speech = EXCLUDED.part_of_speech, senses = EXCLUDED.senses,
    synonyms = EXCLUDED.synonyms, antonyms = EXCLUDED.antonyms, updated_at = now()
WHERE jsonb_array_length(words.senses) = 0 AND words.status <> 'retired';
