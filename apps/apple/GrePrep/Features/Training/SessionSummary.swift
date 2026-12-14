import GPAPI
import SwiftUI

/// Итог тренировки (R15, `Summary` веба): карточка с крупной цифрой и отметками каждого вопроса, «Все ответы и
/// разборы», «Что повторить» со ссылками на теорию и внизу «Повторить · N» и «Готово».
struct SessionSummaryScreen: View {
    let model: SessionModel
    let screen: SessionModel.Screen
    let result: Components.Schemas.TrainingSummary
    let wide: Bool
    let onClose: () -> Void
    let onReview: () -> Void
    let onRepeat: () -> Void

    var body: some View {
        let frame = wide ? GPLayout.sessionMax : GPLayout.contentMax
        VStack(spacing: 0) {
            HStack {
                Button(action: onClose) {
                    Image(systemName: "xmark").font(.system(size: GPSize.iconSm, weight: .semibold))
                        .frame(width: GPSize.tapTarget, height: GPSize.tapTarget).contentShape(Rectangle())
                }
                .buttonStyle(PressScaleStyle()).foregroundStyle(Color(.text))
                .accessibilityLabel("Готово").accessibilityIdentifier("summary.close")
                Spacer(minLength: 0)
            }
            // ✕ — у левого края колонки итога, как «назад» у итога веба, а не у края широкой рамки.
            .frame(maxWidth: GPLayout.contentMax)
            .padding(.horizontal, GPLayout.gutter).padding(.top, GPSpace.s8)
            .frame(maxWidth: .infinity)
            ScrollView {
                SessionSummary(screen: screen, result: result, wide: wide, onReview: onReview)
                    .padding(.horizontal, GPLayout.gutter).padding(.vertical, GPSpace.s20)
                    .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize).accessibilityIdentifier("session.content")
            footer(frame: frame)
        }
    }

    private func footer(frame: CGFloat) -> some View {
        VStack(alignment: wide ? .trailing : .center, spacing: GPSpace.s12) {
            if let problem = model.repeatProblem {
                Text(problem.message).gpText(\.meta).foregroundStyle(Color(.text2))
                    .multilineTextAlignment(wide ? .trailing : .center)
                    .accessibilityIdentifier("summary.problem")
            }
            if result.review.isEmpty {
                HStack {
                    if wide { Spacer(minLength: 0) }
                    Button("Готово", action: onClose).buttonStyle(PrimaryCapsuleStyle(expands: !wide))
                        .accessibilityIdentifier("summary.done")
                }
            } else if wide {
                HStack(spacing: GPSpace.s12) {
                    Spacer(minLength: 0)
                    done
                    repeatButton
                }
            } else {
                // Главное действие сверху, как `column-reverse` у итога веба.
                VStack(spacing: GPSpace.s12) {
                    repeatButton
                    done.frame(maxWidth: .infinity)
                }
            }
        }
        .padding(.horizontal, GPLayout.gutter).padding(.top, GPSpace.s12).padding(.bottom, GPSpace.s16)
        .frame(maxWidth: frame).frame(maxWidth: .infinity)
        .background(Color(.bg))
    }

    private var done: some View {
        Button(action: onClose) { Text("Готово").frame(maxWidth: wide ? nil : .infinity) }
            .buttonStyle(SecondaryCapsuleStyle()).disabled(model.startingRepeat)
            .accessibilityIdentifier("summary.done")
    }

    private var repeatButton: some View {
        Button(action: onRepeat) {
            Text(
                "Повторить · \(TrainingCopy.questions(TrainingRules.repeatCount(result.review.reduce(0) { $0 + $1.mistakes })))"
            )
            .opacity(model.startingRepeat ? 0 : 1).overlay {
                if model.startingRepeat { BusyIndicator() }
            }
        }
        .buttonStyle(PrimaryCapsuleStyle(isBusy: model.startingRepeat, expands: !wide))
        .disabled(model.startingRepeat)
        .accessibilityIdentifier("summary.repeat")
    }
}

struct SessionSummary: View {
    let screen: SessionModel.Screen
    let result: Components.Schemas.TrainingSummary
    let wide: Bool
    var onReview: () -> Void = {}
    @Environment(\.openTheory) private var openTheory
    /// Сессия кончилась под пальцем — диктор начинает с итога (веб фокусирует заголовок со счётом).
    @AccessibilityFocusState private var scoreFocused: Bool
    private var section: StudySection { StudySection(screen.training.session.section) }

    var body: some View {
        VStack(alignment: .leading, spacing: GPSpace.s20) {
            card
            Button(action: onReview) {
                HStack(spacing: GPSpace.s12) {
                    Image(systemName: "square.grid.2x2").frame(width: GPSize.iconSm).accessibilityHidden(true)
                    Text("Все ответы и разборы").frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.forward").frame(width: GPSize.iconSm).foregroundStyle(Color(.text3))
                        .accessibilityHidden(true)
                }
                .gpText(\.action).foregroundStyle(Color(.text))
                .padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s12).frame(minHeight: GPSize.tapTarget)
                .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
                .overlay(RoundedRectangle(cornerRadius: GPRadius.m).stroke(Color(.line), lineWidth: GPSize.hairline))
                .contentShape(RoundedRectangle(cornerRadius: GPRadius.m))
            }
            .buttonStyle(PressScaleStyle()).accessibilityIdentifier("summary.review")
            if screen.training.finish?.timedOut == true {
                Text("Время вышло — неотвеченные не считаются ошибками темы.").gpText(\.meta)
                    .foregroundStyle(Color(.text3)).fixedSize(horizontal: false, vertical: true)
                if result.unanswered > 0 {
                    Text("Не успели: \(TrainingCopy.questions(result.unanswered)).").gpText(\.body)
                        .accessibilityIdentifier("summary.unanswered")
                }
            }
            if !result.review.isEmpty {
                VStack(alignment: .leading, spacing: GPSpace.s16) {
                    Text("Что повторить").gpText(\.h2).accessibilityAddTraits(.isHeader)
                    ForEach(result.review, id: \.topicId) { topic in
                        // Тема со статьёй ведёт на теорию (R18); без статьи — строка как была.
                        if topic.hasTheory == true, let openTheory {
                            Button {
                                openTheory.open(topic.topicId)
                            } label: {
                                reviewTopic(topic, minutes: topic.theoryMinutes)
                            }
                            .buttonStyle(PressScaleStyle()).accessibilityIdentifier("summary.theory.\(topic.topicId)")
                        } else {
                            reviewTopic(topic, minutes: nil, theory: false)
                        }
                    }
                }
            } else if result.unanswered == 0 {
                Text("Без ошибок — повторять нечего.").gpText(\.body).accessibilityIdentifier("summary.noMistakes")
            }
        }
        .foregroundStyle(Color(.text)).frame(maxWidth: GPLayout.contentMax, alignment: .leading)
        .accessibilityElement(children: .contain).accessibilityIdentifier("summary")
        .onAppear { scoreFocused = true }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: GPSpace.s20) {
            Text(verbatim: summaryLine).gpText(\.meta).foregroundStyle(Color(.text3))
                .fixedSize(horizontal: false, vertical: true)
            HStack(alignment: .lastTextBaseline, spacing: GPSpace.s12) {
                Text(result.correct, format: .number).gpText(wide ? \.numXxlWide : \.numXxl)
                    .foregroundStyle(section.ink).accessibilityIdentifier("summary.correct")
                VStack(alignment: .leading, spacing: 0) {
                    Text("из \(result.total)")
                    Text("верно")
                }
                .gpText(wide ? \.numLabelWide : \.numLabel).foregroundStyle(Color(.text2))
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(Text(verbatim: "\(result.correct) \(TrainingCopy.correctOf(result.total))"))
            .accessibilityAddTraits(.isHeader)
            .accessibilityFocused($scoreFocused)
            FlowLayout(spacing: GPSpace.s8) {
                ForEach(screen.training.session.items, id: \.position) { item in
                    let chosen = screen.training.answers[item.position]?.optionIds ?? []
                    let correct = !chosen.isEmpty && TrainingRules.isCorrect(item.question, chosen)
                    ZStack {
                        Circle().fill(correct ? Color(.rightSoft) : Color(.wrongSoft))
                        Image(systemName: correct ? "checkmark" : "xmark").font(
                            .system(size: GPSpace.s12, weight: .bold)
                        )
                        .foregroundStyle(correct ? Color(.right) : Color(.wrong))
                    }
                    .frame(width: GPSpace.s28, height: GPSpace.s28)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(
                        Text("Вопрос \(item.position + 1)") + Text(verbatim: ": ")
                            + (correct ? Text("верно") : Text("неверно")))
                }
            }
            .accessibilityElement(children: .contain).accessibilityLabel("Все ответы и разборы")
            .accessibilityIdentifier("summary.marks")
        }
        .padding(GPSpace.s24).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
        .overlay(RoundedRectangle(cornerRadius: GPRadius.l).stroke(Color(.line), lineWidth: GPSize.hairline))
    }

    private func reviewTopic(_ topic: Components.Schemas.TopicToReview, minutes: Int?, theory: Bool = true)
        -> some View
    {
        HStack(alignment: .top, spacing: GPSpace.s12) {
            Circle().fill(section.color).frame(width: GPSpace.s8, height: GPSpace.s8).padding(
                .top, GPSpace.s8
            ).accessibilityHidden(true)
            // Шеврон — по середине текста темы, точка — у первой строки, как у веба.
            HStack(spacing: GPSpace.s12) {
                VStack(alignment: .leading, spacing: GPSpace.s4) {
                    Text(verbatim: topic.title.localized).gpText(\.h3)
                    let places = TrainingCopy.positions(topic.positions)
                    let location =
                        topic.positions.count == 1
                        ? String(interface: "вопрос \(places)") : String(interface: "вопросы \(places)")
                    Text("\(TrainingCopy.mistakes(topic.mistakes)) · \(location)")
                        .gpText(\.meta).foregroundStyle(Color(.text2))
                    if theory {
                        // Третья строка «значок книги Теория · 2 мин» (R15, решение Даши 09.12.2026): значок — text-3,
                        // как у веба; название темы над ней не сжимается.
                        HStack(spacing: GPSpace.s6) {
                            Image(systemName: "book").foregroundStyle(Color(.text3)).accessibilityHidden(true)
                            if let minutes { Text("Теория · \(minutes) мин") } else { Text("Теория") }
                        }.gpText(\.meta).foregroundStyle(Color(.text2))
                    }
                }.frame(maxWidth: theory ? .infinity : nil, alignment: .leading)
                if theory {
                    Image(systemName: "chevron.forward").foregroundStyle(Color(.text3)).accessibilityHidden(true)
                }
            }
        }
        // Строка без статьи остаётся прежней; со статьёй — вся нажимается.
        .frame(minHeight: theory ? GPSize.tapTarget : nil).contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var summaryLine: String {
        let t = screen.training
        let time = TrainingRules.summaryMinutes(
            result.durationSeconds, limit: t.isCheck ? t.session.timeLimitSeconds : nil)
        let duration = String(interface: "\(time.minutes) минут").replacingOccurrences(of: " ", with: "\u{00A0}")
        let section = TrainingText.sectionLabel(t.session.section)
        if let limit = time.limit {
            return String(interface: "Проверка") + " · " + section + " · "
                + String(interface: "\(duration) из \(limit)")
        }
        return ([section] + t.session.questionTypes.map(\.label) + [duration]).joined(separator: " · ")
    }
}
