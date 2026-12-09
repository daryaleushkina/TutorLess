package main

import (
	"bytes"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/wordaudio"
)

// Тег ID3v2.3 перед тишиной: заголовок, размер тега (без заголовка), кадр TIT2 с размером содержимого, текст, затем
// кадры MPEG тишины — файл начинается как MP3 и проходит проверку импорта.
func TestID3Title(t *testing.T) {
	got := append(id3Title("glimlet"), silence...)
	want := []byte{'I', 'D', '3', 3, 0, 0, 0, 0, 0, 18, 'T', 'I', 'T', '2', 0, 0, 0, 8, 0, 0, 0, 'g', 'l', 'i', 'm', 'l', 'e', 't'}
	if !bytes.HasPrefix(got, want) {
		t.Fatalf("tag = % x, want % x", got[:len(want)], want)
	}
	if !bytes.Equal(got[len(want):], silence) {
		t.Fatal("silence frames must follow the tag unchanged")
	}
	if !wordaudio.IsMP3(got) {
		t.Fatal("tagged clip must pass the MP3 check")
	}
}

func TestID3TitleTooLong(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Fatal("a text that does not fit the short tag must panic")
		}
	}()
	id3Title(string(bytes.Repeat([]byte("a"), 120)))
}
