package service

import (
	"container/list"
	"fmt"
	"sync"
	"time"
)

const locationCacheCapacity = 256

type locationEntry struct {
	zone *time.Location
	used *list.Element // имя зоны в locationCache.order
}

// Кэш принадлежит серверу, а не процессу: число зон ограничено, незнакомые имена не сохраняются. При переполнении
// вытесняется зона, которую дольше всех не спрашивали (LRU): order — имена от недавних к давним.
// Нулевое значение готово к работе, в том числе у Service из тестов без конструктора: у list.List тоже.
type locationCache struct {
	mu      sync.Mutex
	entries map[string]locationEntry
	order   list.List
	load    func(string) (*time.Location, error)
}

func (c *locationCache) get(name string) (*time.Location, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if entry, ok := c.entries[name]; ok {
		c.order.MoveToFront(entry.used)
		return entry.zone, nil
	}
	load := c.load
	if load == nil {
		load = time.LoadLocation
	}
	// Загрузка под блокировкой объединяет одновременные промахи по одной зоне в одно чтение файла.
	zone, err := load(name)
	if err != nil {
		return nil, fmt.Errorf("load time zone: %w", err)
	}
	if c.entries == nil {
		c.entries = make(map[string]locationEntry, locationCacheCapacity)
	}
	if len(c.entries) == locationCacheCapacity {
		// В order только имена (string): кладёт их одна эта функция.
		if oldest, ok := c.order.Remove(c.order.Back()).(string); ok {
			delete(c.entries, oldest)
		}
	}
	c.entries[name] = locationEntry{zone: zone, used: c.order.PushFront(name)}
	return zone, nil
}
