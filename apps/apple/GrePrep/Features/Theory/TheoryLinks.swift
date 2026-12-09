import GPAPI
import SwiftUI

struct TheoryRoute: Hashable, Identifiable {
    let topicID: String
    var id: String { topicID }
}

/// Открыть теорию из разбора или «Что повторить». Нет действия в окружении — нет и строки темы: так страница
/// теории не ссылается сама на себя из разбора своей мини-проверки.
struct OpenTheoryAction: Sendable {
    let trainings: TrainingModel
    let open: @MainActor @Sendable (String) -> Void
}

/// Тренировка, начатая со страницы теории: поток тренировки показывает её вместо всего стека.
struct TrainingStartedAction: Sendable {
    let run: @MainActor @Sendable (String) -> Void
}

extension EnvironmentValues {
    @Entry var openTheory: OpenTheoryAction?
    @Entry var trainingStarted: TrainingStartedAction?
}

extension View {
    /// Стек экрана сам показывает теорию: у каждого экрана свой адрес, а клавиши экрана знают, что он закрыт ею.
    func theoryNavigation(_ trainings: TrainingModel, route: Binding<TheoryRoute?>) -> some View {
        environment(
            \.openTheory,
            OpenTheoryAction(trainings: trainings) { route.wrappedValue = TheoryRoute(topicID: $0) }
        )
        .navigationDestination(item: route) { TheoryView(topicID: $0.topicID, trainings: trainings) }
    }
}

/// Строка «Тема: … · теория N мин» в разборе (R4) — одна строка-карточка, как `TheoryTopicRow` веба: значок книги, тема
/// и минуты на языке разбора, шеврон. Минуты приходят с заданием (`theoryMinutes`): статью ради них не загружаем.
/// Сессия, сохранённая до поля, показывает строку без минут.
struct TheoryTopicLink: View {
    let topicID: String
    let title: Components.Schemas.LocalizedText
    let minutes: Int?
    /// Язык разбора: строка — его часть, как на вебе и Android.
    let english: Bool
    @Environment(\.openTheory) private var action

    /// «Тема: Слова-сигналы контраста · теория 2 мин» / «Topic: Contrast signal words · theory, 2 min».
    static func text(title: Components.Schemas.LocalizedText, minutes: Int?, english: Bool) -> String {
        let topic = english ? "Topic: \(title.en)" : "Тема: \(title.ru)"
        guard let minutes else { return topic }
        return topic + (english ? " · theory, \(minutes)\u{00A0}min" : " · теория \(minutes)\u{00A0}мин")
    }

    var body: some View {
        if let action {
            Button {
                action.open(topicID)
            } label: {
                HStack(spacing: GPSpace.s12) {
                    Image(systemName: "book").frame(width: GPSize.iconSm).foregroundStyle(Color(.text3))
                        .accessibilityHidden(true)
                    Text(verbatim: Self.text(title: title, minutes: minutes, english: english))
                        .foregroundStyle(Color(.text)).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.forward").frame(width: GPSize.iconSm).foregroundStyle(Color(.text3))
                        .accessibilityHidden(true)
                }
                .gpText(\.action)
                .padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s8)
                .frame(minHeight: GPSize.opt).contentShape(Rectangle())
                .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
                .overlay(RoundedRectangle(cornerRadius: GPRadius.m).stroke(Color(.line), lineWidth: GPSize.hairline))
            }
            .buttonStyle(PressScaleStyle())
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("theory.link")
        }
    }
}
