// Пометка //nomutant: в конце строки у gremlins v0.8.0 глушит не только свою строку, но и самую внешнюю инструкцию,
// объявление или spec, которые на этой строке кончаются (internal/engine/directives.go, outermostStmtEndingAtLine). На
// строке «}()», «}, nil)» или в конце многострочного вызова это вся инструкция выше — гейт мутаций такую пометку не
// принимает (gate-mutations.ts, checkGoMarkScopes). Здесь — тот же разбор, что у gremlins.
//
//	go run scripts/hooks/gomarks.go файл:строка… — для каждой пометки, которая глушит больше своей строки,
//	печатает «файл:строка:начало» (начало — строка, где начинается заглушённое). Файл не разобрался — код 1.
//
// Правка этой папки — только с согласия Даши (.claude/hooks/protect-gates.mjs).
package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strconv"
	"strings"
)

func main() {
	lines := map[string][]int{}
	var files []string
	for _, arg := range os.Args[1:] {
		i := strings.LastIndex(arg, ":")
		line, err := strconv.Atoi(arg[i+1:])
		if i < 0 || err != nil {
			fmt.Fprintf(os.Stderr, "gomarks: нужно файл:строка, а не %q\n", arg)
			os.Exit(2)
		}
		file := arg[:i]
		if _, seen := lines[file]; !seen {
			files = append(files, file)
		}
		lines[file] = append(lines[file], line)
	}
	failed := false
	for _, file := range files {
		set := token.NewFileSet()
		parsed, err := parser.ParseFile(set, file, nil, parser.ParseComments|parser.SkipObjectResolution)
		if err != nil {
			fmt.Fprintf(os.Stderr, "gomarks: %v\n", err)
			failed = true
			continue
		}
		for _, line := range lines[file] {
			if node, found := outermostEndingAt(set, parsed, line); found {
				if start := set.Position(node.Pos()).Line; start != line {
					fmt.Printf("%s:%d:%d\n", file, line, start)
				}
			}
		}
	}
	if failed {
		os.Exit(1)
	}
}

// outermostEndingAt — как outermostStmtEndingAtLine у gremlins v0.8.0: первый в обходе сверху вниз узел-инструкция,
// объявление или spec, который кончается на строке line. Блоки и ветки switch/select сами не в счёт — только их
// содержимое.
func outermostEndingAt(set *token.FileSet, file *ast.File, line int) (ast.Node, bool) {
	var best ast.Node
	ast.Inspect(file, func(n ast.Node) bool {
		switch n.(type) {
		case nil, *ast.CommentGroup:
			return false
		case *ast.BlockStmt, *ast.CaseClause, *ast.CommClause:
			return true
		case ast.Stmt, ast.Decl, ast.Spec:
			if best == nil && set.Position(n.End()).Line == line {
				best = n
			}
		}
		return true
	})
	return best, best != nil
}
