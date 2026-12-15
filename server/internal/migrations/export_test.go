package migrations

// UpWithRetry — повтор Up по lock_timeout для тестов без настоящей блокировки.
var UpWithRetry = upWithRetry

// RetryableIn — какие отказы Up повторяет, по файлам миграций fsys.
var RetryableIn = retryableIn
