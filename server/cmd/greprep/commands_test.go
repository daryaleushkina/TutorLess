package main

import (
	"strings"
	"testing"
)

// Разбор команд и справка — из одной таблицы: справка называет каждую команду, лишние аргументы у команд без них —
// отказ одинаково для всех, имя из двух слов («migrate up») находится целиком.
func TestCommandTable(t *testing.T) {
	t.Parallel()
	help := usage().Error()
	seen := map[string]bool{}
	for _, c := range commands {
		if seen[c.name] {
			t.Errorf("command %q twice", c.name)
		}
		seen[c.name] = true
		if !strings.Contains(help, "\n  "+c.name) {
			t.Errorf("usage misses %q", c.name)
		}
	}
	for _, args := range [][]string{{"serve", "extra"}, {"seed-dev", "x"}, {"migrate", "up", "now"}, {"rebuild-stats", "--all"}} {
		if _, _, err := findCommand(args); err == nil || !strings.Contains(err.Error(), "takes no arguments") {
			t.Errorf("%v: %v, want no arguments", args, err)
		}
	}
	c, rest, err := findCommand([]string{"migrate", "status"})
	if err != nil || c.name != "migrate status" || len(rest) != 0 {
		t.Fatalf("migrate status: %+v, %v, %v", c.name, rest, err)
	}
	c, rest, err = findCommand([]string{"import-questions", "--file", "-"})
	if err != nil || c.name != "import-questions" || strings.Join(rest, " ") != "--file -" {
		t.Fatalf("import-questions: %q, %v, %v", c.name, rest, err)
	}
	for _, args := range [][]string{{"migrate"}, {"migrate", "down"}, {"bogus"}} {
		if _, _, err := findCommand(args); err == nil || !strings.Contains(err.Error(), "unknown command") || !strings.Contains(err.Error(), "usage: greprep") {
			t.Errorf("%v: %v, want unknown command with usage", args, err)
		}
	}
	if err := run(t.Context(), nil, nil); err == nil || !strings.HasPrefix(err.Error(), "usage: greprep <command>") {
		t.Fatalf("no arguments: %v", err)
	}
}
