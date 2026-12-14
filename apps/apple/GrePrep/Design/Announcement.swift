import SwiftUI

extension AccessibilityNotification.Announcement {
    /// Отказ действия, который диктор должен дочитать, как `role="alert"` веба. Обычное объявление обрывает смена
    /// фокуса — закрытие окна подтверждения, кнопка, вернувшаяся из «занято», — а объявление высокого приоритета
    /// она не прерывает.
    static func alert(_ resource: LocalizedStringResource) -> Self { Self(alertText(resource)) }

    /// Текст объявления на языке интерфейса с высоким приоритетом речи.
    static func alertText(_ resource: LocalizedStringResource) -> AttributedString {
        var text = AttributedString(String(interface: resource))
        text.accessibilitySpeechAnnouncementPriority = .high
        return text
    }
}
