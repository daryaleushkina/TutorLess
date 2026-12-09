import Foundation

/// Текст эссе на устройстве: пишется почти сразу после правки, раньше сервера. Пропала сеть или приложение
/// закрылось — открытое снова эссе берёт с устройства то, что сервер ещё не получил.
///
/// Каталог — внутри `trainings` (`TrainingStore.live(beside:)`): выход и вход другого человека стирают его вместе с
/// тренировками, а 401 оставляет до следующего входа того же человека, как ответы (решение Даши 08.10.2026).
actor EssayDrafts {
    struct Draft: Codable, Equatable, Sendable {
        let body: String
        let savedAt: Date
    }

    nonisolated let directory: URL

    init(directory: URL) {
        self.directory = directory
    }

    static func live(beside cache: ShellCache = .live()) -> EssayDrafts {
        EssayDrafts(directory: TrainingStore.live(beside: cache).directory.appending(path: "essays"))
    }

    func save(_ id: String, _ draft: Draft) throws {
        guard UUID(uuidString: id) != nil else { throw TrainingStorageError.invalidRecord }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var folder = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        let data = try JSONEncoder().encode(draft)
        #if os(iOS)
            try data.write(to: file(id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
            try data.write(to: file(id), options: .atomic)
        #endif
    }

    /// Нет файла — nil; нечитаемый файл — ошибка: экран возьмёт текст сервера, а отчёт уйдёт без содержимого.
    func load(_ id: String) throws -> Draft? {
        guard UUID(uuidString: id) != nil, FileManager.default.fileExists(atPath: file(id).path) else { return nil }
        return try JSONDecoder().decode(Draft.self, from: Data(contentsOf: file(id)))
    }

    /// Оценённое эссе на устройстве больше не нужно: текст оценки хранит сервер.
    func remove(_ id: String) throws {
        guard UUID(uuidString: id) != nil else { return }
        do { try FileManager.default.removeItem(at: file(id)) } catch CocoaError.fileNoSuchFile { return }
    }

    private func file(_ id: String) -> URL { directory.appending(path: id.lowercased() + ".json") }
}
