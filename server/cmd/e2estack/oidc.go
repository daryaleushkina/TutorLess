package main

import (
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"strings"

	"github.com/daryaleushkina/greprepapp/server/internal/oidcfake"
)

// Подменный провайдер стенда — строгий internal/oidcfake, один на Telegram, Apple и Google (у каждого свой
// client_id). Здесь только своё для e2e: клиенты, секрет, имя и id Telegram.

const fakeClientSecret = "e2e-secret"

const fakeTelegramClient = "e2e-telegram"

var fakeClients = []string{fakeTelegramClient, "e2e-apple", "e2e-google"}

func newFakeProvider(issuer string, redirects []string) (*oidcfake.Provider, error) {
	clients := map[string]func(string) bool{}
	for _, id := range fakeClients {
		clients[id] = oidcfake.Secret(fakeClientSecret)
	}
	p, err := oidcfake.New(oidcfake.Options{
		Issuer: issuer, Clients: clients, Redirects: redirects, KeyID: "e2e",
		Claims: fakeClaims, NewSubject: randomTelegramID,
	})
	if err != nil {
		return nil, fmt.Errorf("fake OIDC provider: %w", err)
	}
	return p, nil
}

// fakeClaims — имя по провайдеру; Telegram ещё отдаёт id человека числом (claim id) — по нему сайт попадает в
// аккаунт мини-аппа, поэтому subject входа через Telegram — число.
func fakeClaims(clientID, subject string) (map[string]any, error) {
	claims := map[string]any{"name": "E2E " + strings.TrimPrefix(clientID, "e2e-")}
	if clientID == fakeTelegramClient {
		id, ok := new(big.Int).SetString(subject, 10)
		if !ok || !id.IsInt64() {
			return nil, errors.New("telegram subject is not a number")
		}
		claims["id"] = id.Int64()
	}
	return claims, nil
}

// randomTelegramID — id из далёкого диапазона, чтобы не совпасть с id из initData фикстур.
func randomTelegramID() string {
	n, _ := rand.Int(rand.Reader, big.NewInt(1_000_000_000)) // crypto/rand.Int падает только на max <= 0
	return fmt.Sprint(9_000_000_000_000 + n.Int64())
}
