-- Звук «Учить слова» (решение Даши 09.12.2026: озвучка Google Chirp 3 HD готовится заранее, файлы — платный
-- контент, отдаёт сервер вошедшему). Строка — озвучка одного текста карточки: слова, определения или примера.
-- text_sha — sha256 этого текста в UTF-8: правка текста карточки даёт новый ключ, и старая озвучка сама перестаёт
-- к ней подходить. Наружу уходит audio_sha — sha256 файла: браузер кэширует его бессрочно, а переозвучка другим
-- голосом добавляет новую строку, не стирая прежнюю: занятие, начатое со старым ключом, звучит до конца (его снимок
-- хранит ключ). Действующая озвучка текста — самая новая строка. Новая таблица совместима со старым сервером; применять
-- до выкладки.

-- +goose Up
CREATE TABLE word_audio (
    word_id uuid NOT NULL REFERENCES words(id) ON DELETE CASCADE,
    text_sha bytea NOT NULL CHECK (octet_length(text_sha) = 32),
    audio_sha bytea NOT NULL CHECK (octet_length(audio_sha) = 32),
    voice text NOT NULL CHECK (char_length(voice) BETWEEN 1 AND 128),
    -- Файл до 1 МБ: длинный пример в MP3 — десятки килобайт, больше — ошибка выгрузки, а не озвучка.
    data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 1048576),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (word_id, text_sha, audio_sha)
);
CREATE INDEX word_audio_audio_sha_idx ON word_audio (audio_sha);
CREATE INDEX word_audio_current_idx ON word_audio (word_id, text_sha, created_at DESC);

-- +goose Down
DROP TABLE word_audio;
