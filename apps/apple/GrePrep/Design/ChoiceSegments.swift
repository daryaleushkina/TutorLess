import SwiftUI

/// Сегменты выбора в стиле B (`.segments` веба): капсула `surface-2`, выбранный — фон `text` и буквы `bg`, невыбранный —
/// буквы `text-3`. Системный сегмент рисует белый бегунок на `surface-2` — граница выбранного 1,17 : 1, а WCAG 1.4.11
/// требует 3 : 1 (как у `LanguageSwitch`). fills — сегменты делят всю ширину (режим, сложность, фильтры разбора).
/// Не помещаются в строку целыми словами (крупный текст) — встают столбцом, а не рвут слово и не ужимают число.
struct ChoiceSegments<Value: Hashable>: View {
    let label: LocalizedStringKey
    let options: [(value: Value, title: String)]
    let selected: Value?
    var fills = false
    var id: String?
    /// Свои идентификаторы сегментов (по порядку); без них — «id.подпись».
    var optionIDs: [String]?
    let onSelect: (Value) -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 0) { segments(stacked: false) }
                .padding(GPSpace.s4)
                .background(Color(.surface2), in: Capsule())
                .fixedSize(horizontal: !fills, vertical: false)
            VStack(spacing: 0) { segments(stacked: true) }
                .padding(GPSpace.s4)
                .background(Color(.surface2), in: RoundedRectangle(cornerRadius: GPRadius.m))
        }
        .accessibilityElement(children: .contain).accessibilityLabel(Text(label))
        .accessibilityIdentifier(id ?? "segments")
    }

    private func segments(stacked: Bool) -> some View {
        ForEach(Array(options.enumerated()), id: \.offset) { index, option in
            let isSelected = option.value == selected
            Button {
                onSelect(option.value)
            } label: {
                Text(verbatim: option.title).gpText(\.seg).multilineTextAlignment(.center)
                    .lineLimit(stacked ? nil : 1).fixedSize(horizontal: !stacked, vertical: true)
                    .foregroundStyle(isSelected ? Color(.bg) : Color(.text3))
                    .padding(.horizontal, GPSpace.s12).padding(.vertical, GPSpace.s4)
                    .frame(
                        minWidth: GPSize.tapTarget, maxWidth: fills || stacked ? .infinity : nil,
                        minHeight: GPSize.tapTarget
                    )
                    .background(isSelected ? Color(.text) : Color.clear, in: Capsule())
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain).accessibilityAddTraits(isSelected ? .isSelected : [])
            .accessibilityIdentifier(optionIDs?[index] ?? "\(id ?? "segments").\(option.title)")
        }
    }
}
