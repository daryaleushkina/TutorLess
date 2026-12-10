package service

import (
	"context"
	"errors"
	"os"
	"regexp"
	"testing"

	"github.com/google/uuid"
	"github.com/ogen-go/ogen/middleware"

	"github.com/daryaleushkina/greprepapp/server/internal/apperr"
	"github.com/daryaleushkina/greprepapp/server/internal/db"
)

// Опечатка в operationId молча снимала бы квоту — каждая операция групп есть в договоре и только в одной группе.
func TestRateGroupsNameContractOperations(t *testing.T) {
	raw, err := os.ReadFile("../../../api/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]bool{}
	for _, m := range regexp.MustCompile(`(?m)^\s+operationId: (\w+)$`).FindAllStringSubmatch(string(raw), -1) {
		ids[m[1]] = true
	}
	seen := map[string]string{}
	for _, g := range rateGroups {
		for _, op := range g.operations {
			if !ids[op] {
				t.Errorf("group %s: %s is not an operationId of the contract", g.name, op)
			}
			if other, dup := seen[op]; dup {
				t.Errorf("%s is in groups %s and %s", op, other, g.name)
			}
			seen[op] = g.name
		}
	}
}

func TestRateLimitPerAccount(t *testing.T) {
	s := &Service{limits: newUserLimits()}
	as := func(id uuid.UUID) context.Context {
		return context.WithValue(context.Background(), principalKey{}, principal{user: db.User{ID: id}})
	}
	calls := 0
	next := func(middleware.Request) (middleware.Response, error) { calls++; return middleware.Response{}, nil }
	start := func(ctx context.Context) error {
		_, err := s.RateLimit(middleware.Request{Context: ctx, OperationID: "startTraining"}, next)
		return err
	}
	masha, petya := as(uuid.New()), as(uuid.New())
	for range 15 {
		if err := start(masha); err != nil {
			t.Fatalf("within the burst: %v", err)
		}
	}
	err := start(masha)
	var e *apperr.Error
	if !errors.As(err, &e) || e.Code != apperr.TooManyRequests || e.RetryAfter <= 0 {
		t.Fatalf("over the burst: %v", err)
	}
	if err := start(petya); err != nil {
		t.Fatalf("another account shares the quota: %v", err)
	}
	// Операции вне групп ограничены только общим потолком, без входа — не ограничены здесь вовсе.
	if _, err := s.RateLimit(middleware.Request{Context: masha, OperationID: "getMe"}, next); err != nil {
		t.Fatalf("getMe under the common ceiling: %v", err)
	}
	for range 1000 {
		if _, err := s.RateLimit(middleware.Request{Context: context.Background(), OperationID: "startTraining"}, next); err != nil {
			t.Fatalf("anonymous request limited by account quota: %v", err)
		}
	}
	if calls != 15+1+1+1000 {
		t.Fatalf("handler calls = %d", calls)
	}
}
