package main

import (
	"strconv"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/oidcfake"
)

// Сайт попадает в аккаунт мини-аппа по числовому id Telegram, поэтому вход Telegram без числа — отказ кода.
func TestFakeClaims(t *testing.T) {
	t.Parallel()
	got, err := fakeClaims(oidcfake.Grant{ClientID: fakeTelegramClient, Subject: "9000000000042"})
	if err != nil || got["id"] != int64(9000000000042) || got["name"] != "E2E telegram" {
		t.Fatalf("telegram: %v, %v", got, err)
	}
	if _, err := fakeClaims(oidcfake.Grant{ClientID: fakeTelegramClient, Subject: "masha"}); err == nil {
		t.Fatal("telegram sign-in with a non-numeric subject got claims")
	}
	if _, err := fakeClaims(oidcfake.Grant{ClientID: fakeTelegramClient, Subject: "99999999999999999999"}); err == nil {
		t.Fatal("telegram id beyond int64 got claims")
	}
	got, err = fakeClaims(oidcfake.Grant{ClientID: "e2e-apple", Subject: "masha"})
	if err != nil || got["name"] != "E2E apple" || got["id"] != nil {
		t.Fatalf("apple: %v, %v", got, err)
	}
	if id, err := strconv.ParseInt(randomTelegramID(), 10, 64); err != nil || id < 9_000_000_000_000 {
		t.Fatalf("random telegram id %d, %v", id, err)
	}
	if _, err := newFakeProvider("http://127.0.0.1:3701", []string{"http://127.0.0.1:3700/auth/callback"}); err != nil {
		t.Fatalf("provider: %v", err)
	}
}
