import SwiftUI

/// Сегменты выбора в стиле B (`.segments` веба): капсула `surface-2`, выбранный — фон `text` и буквы `bg`, невыбранный —
/// буквы `text-3`. Системный сегмент рисует белый бегунок на `surface-2` — граница выбранного 1,17 : 1, а WCAG 1.4.11
/// требует 3 : 1 (как у `LanguageSwitch`). fills — сегменты делят всю ширину (режим, фильтры разбора).
struct ChoiceSegments<Value: Hashable>: View {
    let label: LocalizedStringKey
    let options: [(value: Value, title: String)]
    let selected: Value?
    var fills = false
    var id: String?
    let onSelect: (Value) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(options.enumerated()), id: \.offset) { _, option in
                let isSelected = option.value == selected
                Button {
                    onSelect(option.value)
                } label: {
                    // Крупный текст переносит подпись на вторую строку, а не ужимает её и не режет число многоточием.
                    Text(verbatim: option.title).gpText(\.seg).lineLimit(2).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .foregroundStyle(isSelected ? Color(.bg) : Color(.text3))
                        .padding(.horizontal, GPSpace.s12).padding(.vertical, GPSpace.s4)
                        .frame(
                            minWidth: GPSize.tapTarget, maxWidth: fills ? .infinity : nil, minHeight: GPSize.tapTarget
                        )
                        .background(isSelected ? Color(.text) : Color.clear, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain).accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityIdentifier("\(id ?? "segments").\(option.title)")
            }
        }
        .padding(GPSpace.s4)
        .background(Color(.surface2), in: Capsule())
        .fixedSize(horizontal: !fills, vertical: false)
        .accessibilityElement(children: .contain).accessibilityLabel(Text(label))
        .accessibilityIdentifier(id ?? "segments")
    }
}
