import Foundation
import GPAPI

/// Копия языка аккаунта для форматирования строк вне дерева SwiftUI. Источник выбора — ShellModel и сервер.
enum InterfaceLocale {
    static let storageKey = "GPAccountLocale"
    static var preferredLanguage: Components.Schemas.Locale {
        Bundle.main.preferredLocalizations.compactMap {
            Components.Schemas.Locale(rawValue: String($0.prefix(2)))
        }.first ?? .en
    }
    static var current: Locale {
        Locale(
            identifier: UserDefaults.standard.string(forKey: storageKey) ?? Bundle.main.preferredLocalizations.first
                ?? preferredLanguage.rawValue)
    }
}

extension String {
    init(interface resource: LocalizedStringResource) {
        self.init(resource, locale: InterfaceLocale.current)
    }

    /// Строка каталога на заданном языке: подписи мини-проверки теории — на языке статьи, а не интерфейса.
    init(_ resource: LocalizedStringResource, locale: Locale) {
        var resource = resource
        resource.locale = locale
        self = String(localized: resource)
    }
}
