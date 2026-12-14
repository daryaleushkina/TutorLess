package main

import (
	"flag"
	"fmt"
	"io"
	"os"

	"github.com/daryaleushkina/greprepapp/server/internal/content"

	"github.com/daryaleushkina/greprepapp/server/internal/config"
)

// contentKind — команда импорта контента и как называть её файл в сообщениях.
type contentKind struct {
	command  string // import-questions
	noun     string // question set — «read question set stdin: …»
	reviewed string // only a pack reviewed on stage goes live as approved
}

var (
	questionSetImport = contentKind{"import-questions", "question set", "only a pack reviewed on stage goes live as approved"}
	mockFormImport    = contentKind{"import-mock-form", "mock form", "only a form reviewed on stage goes live as approved"}
	theoryImport      = contentKind{"import-theory", "theory", "only theory reviewed on stage goes live as approved"}
	essayTopicsImport = contentKind{"import-essay-topics", "essay topics", "only topics reviewed on stage go live as approved"}
)

// contentFile — разобранные флаги и прочитанный файл команды импорта контента.
type contentFile struct {
	data   []byte
	source string // путь или «stdin» — в сообщениях об ошибке, а не «-»
	status content.Status
}

// parseContentImport — общие флаги команд импорта контента (--file, --status, --confirm-reviewed) и правило выкладки:
// в бой одобренным идёт только контент, который Даша проверила на стенде, — с явным --confirm-reviewed (решение Даши
// 07.12.2026). По умолчанию — черновики. «--file -» читает файл из stdin: так он идёт на сервер через ssh и не остаётся
// на его диске.
func parseContentImport(kind contentKind, env config.Env, args []string, stdin io.Reader) (contentFile, error) {
	flags := flag.NewFlagSet(kind.command, flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	file := flags.String("file", "", "JSON path or - for stdin")
	status := flags.String("status", string(content.Draft), "draft or approved")
	reviewed := flags.Bool("confirm-reviewed", false, "the content was reviewed on stage")
	if err := flags.Parse(args); err != nil {
		return contentFile{}, fmt.Errorf("%s arguments: %w", kind.command, err)
	}
	st, statusErr := content.ParseImport(*status)
	if flags.NArg() != 0 || *file == "" || statusErr != nil || (*reviewed && st != content.Approved) {
		return contentFile{}, fmt.Errorf("usage: %s --file <json|-> [--status draft|approved [--confirm-reviewed]]", kind.command)
	}
	if env == config.EnvProduction && st == content.Approved && !*reviewed {
		return contentFile{}, fmt.Errorf("%s: --status approved in production needs --confirm-reviewed: %s", kind.command, kind.reviewed)
	}
	out := contentFile{source: *file, status: st}
	var err error
	if *file == "-" {
		out.source = "stdin"
		out.data, err = io.ReadAll(stdin)
	} else {
		out.data, err = os.ReadFile(*file)
	}
	if err != nil {
		return contentFile{}, fmt.Errorf("read %s %s: %w", kind.noun, out.source, err)
	}
	return out, nil
}
