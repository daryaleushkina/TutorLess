-- Звук «Учить слова» (миграция 00011): озвучка текстов карточек, ключ наружу — sha256 файла.

-- Импорт озвучки (greprep import-word-audio): новый файл — новая строка, прежняя остаётся для начатых занятий. Тот же
-- файл, уже действующий, — не изменение (повтор — ноль строк); тот же файл, который сменили другим, снова становится
-- действующим (вернулись к прежнему голосу).
-- name: InsertWordAudio :execrows
INSERT INTO word_audio AS a (word_id, text_sha, audio_sha, voice, data)
VALUES (sqlc.arg(word_id), sqlc.arg(text_sha), sqlc.arg(audio_sha), sqlc.arg(voice), sqlc.arg(data))
ON CONFLICT (word_id, text_sha, audio_sha) DO UPDATE SET created_at = now()
WHERE a.created_at < (SELECT max(b.created_at) FROM word_audio b WHERE b.word_id = a.word_id AND b.text_sha = a.text_sha);

-- Действующие ключи озвучки слов карточек — самая новая строка каждого текста, без самих файлов: data лежит в
-- TOAST и не читается.
-- name: ListWordAudioKeys :many
SELECT DISTINCT ON (word_id, text_sha) word_id, text_sha, audio_sha FROM word_audio
WHERE word_id = ANY (sqlc.arg(word_ids)::uuid[])
ORDER BY word_id, text_sha, created_at DESC, audio_sha;

-- Файл по ключу — только у одобренного слова экзамена: черновик словаря наружу не уходит.
-- name: GetWordAudio :one
SELECT a.data FROM word_audio a JOIN words w ON w.id = a.word_id
WHERE a.audio_sha = sqlc.arg(audio_sha) AND w.exam_id = sqlc.arg(exam_id) AND w.status = 'approved'
LIMIT 1;

-- Слова экзамена с карточками для сверки озвучки: id и тексты, которые озвучиваются.
-- name: ListWordsForAudio :many
SELECT id, lemma, senses FROM words
WHERE exam_id = sqlc.arg(exam_id) AND lower(lemma) = ANY (sqlc.arg(lemmas)::text[]);
