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

/// Строка «Тема: … · теория N мин» в разборе (R4). Минуты приходят с заданием (`theoryMinutes`): статью ради них
/// не загружаем. Сессия, сохранённая до поля, показывает просто «Теория».
struct TheoryTopicLink: View {
    let topicID: String
    let title: Components.Schemas.LocalizedText
    let minutes: Int?
    @Environment(\.openTheory) private var action

    var body: some View {
        if let action {
            Button {
                action.open(topicID)
            } label: {
                HStack(spacing: GPSpace.s12) {
                    Image(systemName: "book").foregroundStyle(Color(.text3)).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: GPSpace.s2) {
                        Text("Тема: \(title.localized)").gpText(\.action).foregroundStyle(Color(.text))
                            .fixedSize(horizontal: false, vertical: true)
                        Group {
                            if let minutes { Text("Теория · \(minutes) мин") } else { Text("Теория") }
                        }.gpText(\.meta).foregroundStyle(Color(.text2))
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.forward").foregroundStyle(Color(.text3)).accessibilityHidden(true)
                }
                .padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s12)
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
