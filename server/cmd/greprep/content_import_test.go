package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
)

// Общие флаги команд импорта контента и правило выкладки — одним тестом на все четыре команды: в бой одобренным идёт
// только контент, проверенный на стенде (--confirm-reviewed). Что команда делает с файлом — в её собственном тесте.
func TestParseContentImport(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "content.json")
	if err := os.WriteFile(file, []byte(`{"x":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []contentKind{questionSetImport, mockFormImport, theoryImport, essayTopicsImport} {
		t.Run(kind.command, func(t *testing.T) {
			t.Parallel()
			got, err := parseContentImport(kind, config.EnvProduction, []string{"--file", file}, nil)
			if err != nil || got.status != "draft" || got.source != file || string(got.data) != `{"x":1}` {
				t.Fatalf("default draft: %+v, %v", got, err)
			}
			_, err = parseContentImport(kind, config.EnvProduction, []string{"--status", "approved", "--file", file}, nil)
			if err == nil || err.Error() != kind.command+": --status approved in production needs --confirm-reviewed: "+kind.reviewed {
				t.Fatalf("approved without confirmation in production: %v", err)
			}
			if got, err := parseContentImport(kind, config.EnvProduction, []string{"--status", "approved", "--confirm-reviewed", "--file", file}, nil); err != nil || got.status != "approved" {
				t.Fatalf("approved with confirmation: %+v, %v", got, err)
			}
			// На стенде одобренное — без флага: там Даша его и проверяет.
			if got, err := parseContentImport(kind, config.EnvStaging, []string{"--status", "approved", "--file", file}, nil); err != nil || got.status != "approved" {
				t.Fatalf("approved on stage: %+v, %v", got, err)
			}
			// Из stdin — сообщения называют stdin, а не «-».
			if got, err := parseContentImport(kind, config.EnvStaging, []string{"--file", "-"}, strings.NewReader("{}")); err != nil || got.source != "stdin" || string(got.data) != "{}" {
				t.Fatalf("stdin: %+v, %v", got, err)
			}
			usage := "usage: " + kind.command + " --file <json|-> [--status draft|approved [--confirm-reviewed]]"
			for _, args := range [][]string{
				{},
				{"--file", file, "extra"},
				{"--file", file, "--status", "retired"},
				{"--file", file, "--confirm-reviewed"},
			} {
				if _, err := parseContentImport(kind, config.EnvStaging, args, nil); err == nil || err.Error() != usage {
					t.Errorf("%v: %v, want usage", args, err)
				}
			}
			if _, err := parseContentImport(kind, config.EnvStaging, []string{"--unknown"}, nil); err == nil || !strings.HasPrefix(err.Error(), kind.command+" arguments: ") {
				t.Errorf("unknown flag: %v", err)
			}
			if _, err := parseContentImport(kind, config.EnvStaging, []string{"--file", "missing.json"}, nil); err == nil || !strings.HasPrefix(err.Error(), "read "+kind.noun+" missing.json: ") {
				t.Errorf("missing file: %v", err)
			}
		})
	}
}
