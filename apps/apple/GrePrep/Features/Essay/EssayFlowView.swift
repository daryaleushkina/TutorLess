import GPAPI
import SwiftUI

/// Эссе поверх вкладок, как тренировка: письмо (X9), «Читаем эссе…», оценка (X10, вариант Б) и переписывание абзаца.
/// Закрыть можно в любой момент: текст сохраняется, начатая оценка доводится и появляется в «Моих эссе».
struct EssayEntry: Identifiable {
    let session: EssaySession
    let id: String

    init(_ session: EssaySession) {
        self.session = session
        id = session.id
    }
}

struct EssayFlowView: View {
    let session: EssaySession
    let onClose: () -> Void
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    @State private var confirmingDelete = false

    var body: some View {
        NavigationStack {
            GeometryReader { geometry in
                let wide = geometry.size.width >= GPLayout.breakpointWide
                content.environment(\.gpWideLayout, wide)
            }
            .background(Color(.bg).ignoresSafeArea())
            .navigationTitle(title)
            #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { leading }
                if session.canDelete {
                    ToolbarItem(placement: .primaryAction) { deleteButton }
                }
            }
            // Окно — у содержимого, а не у кнопки в панели: показ из панели SwiftUI не везде доводит до конца.
            .alert("Удалить эссе?", isPresented: $confirmingDelete) {
                Button("Удалить", role: .destructive, action: delete)
                Button("Отмена", role: .cancel) {}
            } message: {
                if session.evaluation == nil {
                    Text("Текст эссе удалится насовсем.")
                } else {
                    Text("Эссе, его оценка и советы удалятся насовсем. Потраченная оценка не вернётся.")
                }
            }
        }
        .tint(Color(.text))
        .task { await session.load() }
        // Экран убрали не крестиком (выход, 401, смена окна): набранное — на устройство и, если можно, на сервер.
        .onDisappear { Task { await session.flush() } }
        // Фон и возврат сети: набранное — на сервер сейчас, а не через 2 с, которых у фона может не быть.
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { Task { await session.flush() } }
        }
        .onChange(of: app.network.isOnline) { _, online in
            if online { Task { await session.networkReturned() } }
        }
        // Отказ удаления появляется под шапкой, пока окно подтверждения ещё закрывается: объявление высокого
        // приоритета смена фокуса после окна не обрывает.
        .onChange(of: session.deleteProblem) { _, problem in
            if let problem { AccessibilityNotification.Announcement.alert(problem.message).post() }
        }
        // Эссе удалено — здесь или в другом окне с тем же эссе (Mac, iPad): экран закрывается, закрытие сверяет «Мои
        // эссе». Закрывает только экран этого эссе: поздний ответ удаления не застанет на экране другое.
        .onChange(of: session.deleted, initial: true) { _, deleted in
            if deleted { onClose() }
        }
        .accessibilityIdentifier("essay.flow")
    }

    /// «Удалить эссе» (#78, решение Даши 14.12.2026): тихая иконка в шапке, потеря данных подтверждается окном;
    /// пустой черновик без оценки удаляется сразу.
    @ViewBuilder private var deleteButton: some View {
        if session.deleting {
            // Запрос в пути: на месте корзины — ход удаления, а не молча недоступные «Закрыть» и «Отправить».
            ProgressView().controlSize(.small).accessibilityLabel(Text("Удаляем эссе…"))
                .accessibilityIdentifier("essay.deleting")
        } else {
            Button {
                if session.deletesWithoutAsking { delete() } else { confirmingDelete = true }
            } label: {
                Label("Удалить эссе", systemImage: "trash")
            }
            .accessibilityIdentifier("essay.delete")
        }
    }

    /// Удалено — экран закрывается сам (`session.deleted`), назад к «Моим эссе». Набранное не сохраняется — его больше
    /// нет.
    private func delete() {
        let session = session
        Task { await session.delete() }
    }

    private var title: Text {
        switch session.phase {
        case .review: Text("Эссе · \(session.evaluation?.words ?? 0) слов")
        case .rewriting: Text("Переписать абзац")
        case let .rewritten(rewrite): Text("Абзац \(rewrite.paragraph + 1) · было и\u{00A0}стало")
        case .loading, .unavailable, .writing, .evaluating: Text("Эссе")
        }
    }

    @ViewBuilder private var leading: some View {
        switch session.phase {
        case .rewriting, .rewritten:
            // Пока абзац проверяется, назад не уйти: ответ увёл бы с советов на «было — стало».
            Button(action: session.backToReview) { Label("Назад к советам", systemImage: "chevron.backward") }
                .disabled(session.checking).accessibilityIdentifier("essay.back")
        case .loading, .unavailable, .writing, .evaluating, .review:
            // Пока эссе удаляется, не закрыть: ответ удаления не должен застать на экране другое эссе.
            Button(action: close) { Label("Закрыть эссе", systemImage: "xmark") }
                .disabled(session.deleting).accessibilityIdentifier("essay.close")
        }
    }

    private func close() {
        let session = session
        Task { await session.flush() }
        onClose()
    }

    @ViewBuilder private var content: some View {
        switch session.phase {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityLabel(Text("Загружаем эссе")).accessibilityIdentifier("essay.loading")
        case let .unavailable(problem):
            VStack(alignment: .leading, spacing: GPSpace.s16) {
                EssayProblemText(problem: problem, quota: session.essays.quota)
                Button("Попробовать снова") { Task { await session.load() } }.buttonStyle(SecondaryCapsuleStyle())
                    .accessibilityIdentifier("essay.retry")
            }
            .frame(maxWidth: GPLayout.textMax, alignment: .leading).padding(GPLayout.gutter)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .accessibilityIdentifier("essay.unavailable")
        case .writing:
            EssayWritingView(session: session)
        case .evaluating:
            EssayWaitingView()
        case .review:
            EssayReviewView(session: session, onDone: onClose)
        case .rewriting:
            EssayRewriteView(session: session)
        case let .rewritten(rewrite):
            EssayRewrittenView(session: session, rewrite: rewrite)
        }
    }
}

/// X9: тема сверху, поле, таймер по желанию; после 30 минут писать можно дальше — таймер пишет «Время вышло».
private struct EssayWritingView: View {
    @Bindable var session: EssaySession
    @Environment(AppModel.self) private var app
    @Environment(\.gpWideLayout) private var wide
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: GPSpace.s12) {
                if let problem = session.deleteProblem { EssayDeleteNotice(problem: problem) }
                if wide {
                    HStack(alignment: .top, spacing: GPSpace.s48) {
                        prompt.frame(maxWidth: GPLayout.sessionMax * 2 / 5)
                        editor
                    }
                } else {
                    VStack(spacing: GPSpace.s12) {
                        prompt
                        editor
                    }
                }
            }
            // Колонка письма — ширины чтения, как у теории; от 900 pt — тема слева, поле справа.
            .padding(.horizontal, GPLayout.gutter).padding(.top, GPSpace.s8)
            .frame(maxWidth: wide ? GPLayout.sessionMax : GPLayout.contentMax).frame(maxWidth: .infinity)
            bottom
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("essay.writing")
    }

    private var compact: Bool { focused && !wide }

    private var prompt: some View {
        VStack(alignment: .leading, spacing: GPSpace.s8) {
            if session.remainingSeconds != nil {
                TimelineView(.periodic(from: .now, by: 1)) { _ in timer }
            }
            if let essay = session.essay {
                // Клавиатура на телефоне съедает половину экрана: пока пишут, тема — в две строки без инструкции,
                // иначе длинная тема оставила бы полю пару строк.
                Text(verbatim: "“\(essay.claim)”").gpText(\.h3).lineLimit(compact ? 2 : nil)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("essay.claim")
                if !compact {
                    Text(verbatim: essay.instructions).gpText(\.meta).foregroundStyle(Color(.text2))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(GPSpace.s16).background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
    }

    @ViewBuilder private var timer: some View {
        let seconds = session.remainingSeconds ?? 0
        HStack(spacing: GPSpace.s6) {
            Image(systemName: "clock").foregroundStyle(Color(.essayInk)).accessibilityHidden(true)
            if seconds > 0 {
                Text(verbatim: EssayText.clock(seconds)).monospacedDigit()
                    .accessibilityLabel(Text("Осталось \(seconds / 60) минут \(seconds % 60) секунд"))
            } else {
                Text("Время вышло").foregroundStyle(Color(.essayInk))
            }
        }
        .gpText(\.action).accessibilityElement(children: .combine).accessibilityIdentifier("essay.timer.value")
    }

    @ViewBuilder private var editor: some View {
        if session.readOnly {
            ScrollView {
                Text(verbatim: session.body).gpText(\.explainBody).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(GPSpace.s16)
            }
            .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
        } else {
            VStack(alignment: .trailing, spacing: GPSpace.s6) {
                field
                // Счётчик под полем, как у эссе пробника (X3): в панели iOS 26 текст стал бы кнопкой из стекла.
                Text("\(session.words) слов").gpText(\.caption).foregroundStyle(Color(.text3)).monospacedDigit()
                    .accessibilityIdentifier("essay.words")
            }
        }
    }

    private var field: some View {
        TextEditor(text: $session.body)
            .gpText(\.explainBody).scrollContentBackground(.hidden).autocorrectionDisabled()
            #if os(iOS)
                .textInputAutocapitalization(.sentences)
            #endif
            .focused($focused)
            .padding(GPSpace.s12)
            .overlay(alignment: .topLeading) {
                if session.body.isEmpty {
                    Text("Пишите здесь…").gpText(\.explainBody).foregroundStyle(Color(.text3))
                        .padding(GPSpace.s16).padding(.top, GPSpace.s2).allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
            .overlay(
                RoundedRectangle(cornerRadius: GPRadius.m).stroke(
                    focused ? Color(.accent) : Color(.lineStrong), lineWidth: focused ? GPSpace.s2 : GPSize.hairline
                )
            )
            .accessibilityLabel(Text("Текст эссе")).accessibilityIdentifier("essay.editor")
    }

    private var bottom: some View {
        VStack(spacing: GPSpace.s8) {
            if session.readOnly {
                notice("doc.text", "Эссе пробника можно только читать")
            } else {
                if session.draftFailed, !app.network.isOnline || session.saveProblem != nil {
                    // Копия на устройство не записалась, а сервер текст не получил: «сохранён на устройстве» — неправда.
                    notice(
                        "exclamationmark.triangle",
                        "Текст не сохранился ни на устройстве, ни на сервере\u{00A0}— не закрывайте эссе, попробуем ещё раз."
                    )
                    .accessibilityIdentifier("essay.unsaved")
                } else if !app.network.isOnline || session.saveProblem == .offline {
                    notice("wifi.slash", "Нет сети\u{00A0}— текст сохранён на устройстве и уйдёт сам.")
                        .accessibilityIdentifier("essay.offline")
                } else if session.saveProblem != nil {
                    notice(
                        "exclamationmark.circle",
                        "Не получилось сохранить на сервере\u{00A0}— текст на устройстве, попробуем ещё раз.")
                }
                if let problem = session.essays.visible(session.problem) {
                    EssayProblemText(problem: problem, quota: session.essays.quota)
                        .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("essay.problem")
                }
                Button {
                    focused = false
                    Task { await session.submit() }
                } label: {
                    Text("Отправить на оценку")
                }
                // Удаляемое эссе на оценку не уходит.
                .buttonStyle(PrimaryCapsuleStyle()).disabled(limitReached || session.deleting)
                .accessibilityIdentifier("essay.submit")
                EssayQuotaNote(quota: session.essays.quota, kind: .afterEvaluation)
            }
        }
        .padding(.horizontal, GPLayout.gutter).padding(.vertical, GPSpace.s12)
        .frame(maxWidth: GPLayout.contentMax).frame(maxWidth: .infinity)
    }

    private var limitReached: Bool { session.essays.quota?.remaining == 0 }

    private func notice(_ symbol: String, _ message: LocalizedStringKey) -> some View {
        ShellNotice(symbol: symbol, message: message).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Строка остатка под главным действием: что останется после оценки или проверки абзаца, или до какой даты
/// оценок больше нет.
struct EssayQuotaNote: View {
    enum Kind { case afterEvaluation, afterCheck, left }
    let quota: EssayQuota?
    let kind: Kind
    @Environment(\.locale) private var locale

    var body: some View {
        if let quota {
            Group {
                let day = EssayText.day(quota.resetsAt, locale: locale)
                if quota.remaining == 0 {
                    Text("Оценки на этот месяц закончились\u{00A0}— новые будут \(day)")
                } else {
                    switch kind {
                    case .afterEvaluation: Text("Останется \(quota.remaining - 1) из \(quota.limit) оценок")
                    case .afterCheck:
                        Text("Проверка займёт 1 из \(quota.limit) оценок\u{00A0}— останется \(quota.remaining - 1)")
                    case .left: Text("Осталось \(quota.remaining) из \(quota.limit) оценок до \(day)")
                    }
                }
            }
            .gpText(\.caption).foregroundStyle(Color(.text3)).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("essay.quota")
        }
    }
}

/// Ожидание оценки на том же экране (решение Даши 10.12.2026): 10–30 с, уйти можно.
private struct EssayWaitingView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: GPSpace.s16) {
            Image(systemName: "text.magnifyingglass").font(GPType.systemFont(size: GPSpace.s48, weight: .medium))
                .foregroundStyle(Color(.essay))
                .symbolEffect(.pulse, options: .repeating, isActive: !reduceMotion).accessibilityHidden(true)
            Text("Читаем эссе…").gpText(\.h2)
            Text("Обычно это 10–30\u{00A0}секунд. Можно закрыть\u{00A0}— оценка появится в\u{00A0}«Моих эссе».")
                .gpText(\.meta).foregroundStyle(Color(.text2)).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: GPLayout.authColumnMax).padding(GPLayout.gutter)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine).accessibilityIdentifier("essay.evaluating")
    }
}

/// Отказ удаления (#78) — сразу под шапкой, рядом с кнопкой в ней; удалить можно снова той же кнопкой.
struct EssayDeleteNotice: View {
    let problem: EssayDeleteProblem

    var body: some View {
        ShellNotice(symbol: problem == .offline ? "wifi.slash" : "exclamationmark.circle", resource: problem.message)
            .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("essay.deleteProblem")
    }
}

extension EssayDeleteProblem {
    var message: LocalizedStringResource {
        switch self {
        case .offline: "Нет сети\u{00A0}— удалить эссе можно, когда сеть вернётся"
        case .evaluating: "Эссе сейчас оценивается\u{00A0}— удалить его можно после оценки"
        case .failed: "Не получилось удалить. Попробуйте ещё раз."
        }
    }
}
