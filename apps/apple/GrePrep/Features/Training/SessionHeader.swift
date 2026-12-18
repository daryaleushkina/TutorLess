import GPAPI
import SwiftUI

/// Шапка сессии и разбора в стиле B (R3–R20, `SessionHeader` веба): ✕, метка раздела и «тип» или режим, «N из M»,
/// таймер «Проверки», стрелки назад и вперёд и полоса прогресса. Выход — ✕ слева, как на сайте (решение Даши
/// 15.12.2026); системная полоса — `trainingChrome()`.
struct SessionHeader: View {
    let section: Components.Schemas.Section
    let label: String
    let position: Int
    let total: Int
    var remaining: Int?
    /// Имя ✕ для диктора: из сессии — выход, со страницы вопроса разбора — к списку.
    var closeLabel: LocalizedStringKey = "Закрыть тренировку"
    /// Фокус диктора на «Вопрос N из M» при смене вопроса: это заголовок экрана (скрытый `<h1>` веба).
    var focus: AccessibilityFocusState<Bool>.Binding?
    var onClose: (() -> Void)?
    var onPrevious: (() -> Void)?
    var onNext: (() -> Void)?
    /// Кнопка калькулятора — у вопроса Quant до проверки; nil — кнопки нет.
    var calculatorOpen = false
    var calculatorFocus: AccessibilityFocusState<Bool>.Binding?
    var onCalculator: (() -> Void)?
    @State private var announcedThreshold: Int?

    private var studySection: StudySection { StudySection(section) }

    var body: some View {
        VStack(spacing: GPSpace.s4) {
            HStack(spacing: GPSpace.s8) {
                if let onClose {
                    iconButton("xmark", label: closeLabel, id: "session.close", action: onClose)
                }
                HStack(spacing: GPSpace.s8) {
                    Circle().fill(studySection.color).frame(width: GPSpace.s8, height: GPSpace.s8)
                        .accessibilityHidden(true)
                    Text(verbatim: TrainingText.sectionLabel(section) + " · " + label)
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                }
                .gpText(\.meta).fontWeight(.semibold).foregroundStyle(Color(.text2))
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
                Text("\(position + 1) из \(total)").gpText(\.meta).fontWeight(.semibold).monospacedDigit()
                    .foregroundStyle(Color(.text3)).fixedSize()
                    .accessibilityLabel("Вопрос \(position + 1) из \(total)")
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("session.progress")
                    .optionalAccessibilityFocus(focus)
                if let remaining {
                    Text(verbatim: String(format: "%d:%02d", remaining / 60, remaining % 60))
                        .gpText(\.h3).monospacedDigit().fixedSize()
                        .foregroundStyle(remaining <= 60 ? Color(.wrong) : Color(.text))
                        .accessibilityLabel("Осталось \(remaining / 60) минут \(remaining % 60) секунд")
                        .accessibilityIdentifier("session.timer")
                }
                if let onPrevious {
                    iconButton(
                        "chevron.backward", label: "Предыдущий вопрос", id: "session.previous", action: onPrevious)
                }
                if let onNext {
                    iconButton("chevron.forward", label: "Следующий вопрос", id: "session.next", action: onNext)
                }
                if let onCalculator {
                    CalculatorButton(open: calculatorOpen, focus: calculatorFocus, action: onCalculator)
                }
            }
            GeometryReader { geometry in
                Capsule().fill(Color(.line)).overlay(alignment: .leading) {
                    Capsule().fill(Color(.text))
                        .frame(width: geometry.size.width * Double(position + 1) / Double(max(1, total)))
                }
            }
            .frame(height: GPSize.sessionBar).accessibilityHidden(true)
        }
        .padding(.bottom, GPSpace.s4)
        // Порог при открытии экрана уже виден на таймере — объявляется только следующий переход (10, 5 и 1 мин), как
        // живая область веба: диктор не слышит каждую секунду.
        .onAppear { announcedThreshold = remaining.flatMap(TrainingRules.timerThreshold) }
        .onChange(of: remaining.flatMap(TrainingRules.timerThreshold)) { _, threshold in
            guard let threshold, threshold != announcedThreshold else { return }
            announcedThreshold = threshold
            AccessibilityNotification.Announcement(
                threshold == 1
                    ? String(interface: "Осталось меньше минуты")
                    : String(interface: "Осталось меньше \(threshold) минут")
            ).post()
        }
    }

    private func iconButton(_ symbol: String, label: LocalizedStringKey, id: String, action: @escaping () -> Void)
        -> some View
    {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: GPSize.iconSm, weight: .semibold))
                .frame(width: GPSize.tapTarget, height: GPSize.tapTarget).contentShape(Rectangle())
        }
        .buttonStyle(PressScaleStyle()).foregroundStyle(Color(.text))
        .accessibilityLabel(Text(label)).accessibilityIdentifier(id)
    }
}

extension View {
    /// Фокус диктора, если экран его передал (`SessionHeader`, `SessionVerdict` в мини-проверке теории — без него).
    @ViewBuilder func optionalAccessibilityFocus(_ focus: AccessibilityFocusState<Bool>.Binding?) -> some View {
        if let focus { accessibilityFocused(focus) } else { self }
    }

    /// Своя шапка вместо системной полосы (решение Даши 15.12.2026). На iPhone и iPad полоса скрыта. На Mac в полосе
    /// окна остаётся только заголовок «Тренировка»: без элемента в полосе AppKit не делает вид клавиш SwiftUI первым
    /// отвечающим, и буквы, Return и стрелки не доходят до сессии (проверка `trainingMacKeyboard`).
    func trainingChrome() -> some View {
        #if os(iOS)
            toolbar(.hidden, for: .navigationBar)
        #else
            toolbar {
                ToolbarItem(placement: .principal) {
                    Text("Тренировка").gpText(\.meta).foregroundStyle(Color(.text2))
                }
            }
            .navigationBarBackButtonHidden(true)
        #endif
    }
}
