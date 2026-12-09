-- Звук «Учить слова» (миграция 00011): озвучка текстов карточек, ключ наружу — sha256 файла.

-- Импорт озвучки (greprep import-word-audio): тот же текст с тем же файлом — не изменение, повтор не двигает
-- updated_at.
-- name: UpsertWordAudio :execrows
INSERT INTO word_audio (word_id, text_sha, audio_sha, voice, data)
VALUES (sqlc.arg(word_id), sqlc.arg(text_sha), sqlc.arg(audio_sha), sqlc.arg(voice), sqlc.arg(data))
ON CONFLICT (word_id, text_sha) DO UPDATE
SET audio_sha = EXCLUDED.audio_sha, voice = EXCLUDED.voice, data = EXCLUDED.data, updated_at = now()
WHERE word_audio.audio_sha <> EXCLUDED.audio_sha OR word_audio.voice <> EXCLUDED.voice;

-- Ключи озвучки слов карточек — без самих файлов: data лежит в TOAST и не читается.
-- name: ListWordAudioKeys :many
SELECT word_id, text_sha, audio_sha FROM word_audio
WHERE word_id = ANY (sqlc.arg(word_ids)::uuid[]);

-- Файл по ключу — только у одобренного слова экзамена: черновик словаря наружу не уходит.
-- name: GetWordAudio :one
SELECT a.data FROM word_audio a JOIN words w ON w.id = a.word_id
WHERE a.audio_sha = sqlc.arg(audio_sha) AND w.exam_id = sqlc.arg(exam_id) AND w.status = 'approved'
LIMIT 1;

-- Слова экзамена с карточками для сверки озвучки: id и тексты, которые озвучиваются.
-- name: ListWordsForAudio :many
SELECT id, lemma, senses FROM words
WHERE exam_id = sqlc.arg(exam_id) AND lower(lemma) = ANY (sqlc.arg(lemmas)::text[]);
