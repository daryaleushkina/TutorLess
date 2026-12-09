import SwiftUI

/// RU/EN статьи и разбора — как `.segments` веба (`Training.module.css`) и Android: выбранный — фон `text` и буквы `bg`,
/// невыбранный — буквы `text-3` на `surface-2`. Системный сегмент рисует белый бегунок на `surface-2` — граница
/// выбранного 1,17 : 1, а WCAG 1.4.11 требует 3 : 1. Остальные сегменты (конструктор, настройки) — пока системные (#71).
struct LanguageSwitch: View {
    let label: LocalizedStringKey
    @Binding var english: Bool

    var body: some View {
        HStack(spacing: 0) {
            segment("RU", english: false)
            segment("EN", english: true)
        }
        .padding(GPSpace.s4)
        .background(Color(.surface2), in: Capsule())
        .fixedSize()
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(label))
    }

    private func segment(_ title: String, english value: Bool) -> some View {
        let selected = english == value
        return Button {
            english = value
        } label: {
            Text(verbatim: title).gpText(\.seg)
                .foregroundStyle(selected ? Color(.bg) : Color(.text3))
                .padding(.horizontal, GPSpace.s12).frame(minHeight: GPSize.tapTarget)
                .background(selected ? Color(.text) : Color.clear, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
