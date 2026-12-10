package essay

import (
	"crypto/sha256"
	"encoding/hex"
	"testing"
)

// Версия промпта закреплена за его текстом (ревью s2b п. 7). Калибровка балла подогнана на дословном тексте
// prompts/score.md, и оценка пишет версию промпта: правка без новой версии молча сдвинула бы баллы, а сервер считал
// бы прежнюю калибровку подходящей. Тест падает на любой правке промпта, пока у неё нет своей версии.
//
// Правишь промпт — новая версия (ScorePromptVersion и т. п.) и новая строка здесь. Для балла ещё и сверка на
// эталонных эссе (greprep essay-reference-check) и новая калибровка в essay_calibrations (AGENTS.md, «Контент
// заданий»): без неё сервер честно ответит «оценка недоступна», а не поставит неверный балл.
func TestPromptVersionsPinText(t *testing.T) {
	t.Parallel()
	pinned := map[string]string{
		"issue-rubric-v1": "7d58d3dfa7d28b61304fa31f9b8e5d233470753613cff80461dd2d1034f6de85",
		// v2 — данные в XML-тегах с экранированием (ревью s2b п. 3).
		"tips-v2":    "13ec1938f8adde48e88bfd287166d72bdc1449e6af6cb0aeb5d8f77897b80206",
		"rewrite-v2": "4fa096db0fb5f39408790352b10762862a430990dd2255ae2bde778dd233b663",
	}
	for version, text := range map[string]string{
		ScorePromptVersion: ScorePrompt, TipsPromptVersion: TipsPrompt, RewritePromptVersion: RewritePrompt,
	} {
		want, ok := pinned[version]
		if !ok {
			t.Errorf("prompt version %s is not pinned: add its sha256 here", version)
			continue
		}
		sum := sha256.Sum256([]byte(text))
		if got := hex.EncodeToString(sum[:]); got != want {
			t.Errorf("prompt %s changed (sha256 %s): give it a new version; for the score prompt also run "+
				"greprep essay-reference-check and add a calibration", version, got)
		}
	}
}
