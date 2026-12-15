package service

import "sync"

// versionCache — неизменяемые версии справочника в памяти по id: шкалы пересчёта и издания перцентилей пробника (ревью
// s2b п. 30). Строки версии база менять и удалять не даёт (миграция 00026), новая версия приходит под новым id —
// поэтому запись не устаревает и не вытесняется; версий единицы. Значения только читают: их делят все запросы.
type versionCache[V any] struct {
	mu      sync.Mutex
	entries map[string]V
}

// load — версия id из памяти, иначе из read; ошибку не запоминает. Два промаха разом прочитают базу оба — версия
// та же, лишнее чтение дешевле очереди за замком на время запроса.
func (c *versionCache[V]) load(id string, read func() (V, error)) (V, error) {
	c.mu.Lock()
	v, ok := c.entries[id]
	c.mu.Unlock()
	if ok {
		return v, nil
	}
	v, err := read()
	if err != nil {
		return v, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = map[string]V{}
	}
	c.entries[id] = v
	return v, nil
}
