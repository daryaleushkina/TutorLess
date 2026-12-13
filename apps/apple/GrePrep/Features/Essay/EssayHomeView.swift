import GPAPI
import SwiftUI

/// Раздел «Эссе» вкладки «Экзамен» GRE: карточка «Эссе · Analyze an Issue» с остатком оценок и «Мои эссе» под ней.
/// Пробника на телефонах нет — он остаётся на вебе (решение Даши 09.12.2026).
struct EssayHomeView: View {
    let model: EssayModel
    var onTopics: () -> Void = {}
    var onOpen: (EssaySummary) -> Void = { _ in }
    @Environment(\.gpWideLayout) private var wide
    @Environment(\.locale) private var locale

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: GPSpace.s24) {
                if wide { Text("Экзамен").gpText(\.h1).accessibilityAddTraits(.isHeader) }
                card
                VStack(alignment: .leading, spacing: GPSpace.s12) {
                    Text("Мои эссе").gpText(\.h2).accessibilityAddTraits(.isHeader)
                    if let problem = model.problem {
                        EssayProblemText(problem: problem, quota: model.quota).accessibilityIdentifier(
                            "essay.home.problem")
                    }
                    if let items = model.items {
                        if items.isEmpty {
                            Text("Здесь появятся ваши эссе с\u{00A0}оценкой.").gpText(\.meta).foregroundStyle(
                                Color(.text2)
                            )
                            .accessibilityIdentifier("essay.home.empty")
                        } else {
                            list(items)
                        }
                    } else if model.problem != nil {
                        Button("Попробовать снова") { Task { await model.load() } }.buttonStyle(SecondaryCapsuleStyle())
                            .accessibilityIdentifier("essay.home.retry")
                    } else {
                        ProgressView().frame(maxWidth: .infinity).padding(GPSpace.s24)
                            .accessibilityLabel(Text("Загружаем эссе"))
                    }
                }
            }
            .frame(maxWidth: GPLayout.contentMax, alignment: .leading)
            .padding(GPLayout.gutter)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Color(.bg).ignoresSafeArea())
        .refreshable { await model.load() }
        .task { await model.load() }
        .accessibilityIdentifier("essay.home")
    }

    /// Карточка как строка эссе на X1: значок, название, «30 минут, оценка примерная», справа — остаток.
    private var card: some View {
        Button(action: onTopics) {
            HStack(spacing: GPSpace.s12) {
                Image(systemName: "pencil").font(GPType.systemFont(size: GPSize.icon, weight: .semibold))
                    .foregroundStyle(Color(.essayInk))
                    .frame(width: GPSize.tapTarget, height: GPSize.tapTarget)
                    .background(Color(.essaySoft), in: RoundedRectangle(cornerRadius: GPRadius.s))
                    .accessibilityHidden(true)
                // Остаток справа, как на X1, если помещается; на узком экране — строкой под названием.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: GPSpace.s12) {
                        title
                        Spacer(minLength: GPSpace.s8)
                        if let quota = model.quota {
                            VStack(alignment: .trailing, spacing: 0) {
                                Text("\(quota.remaining) из \(quota.limit)").gpText(\.sectionStat)
                                Text("оценок осталось").gpText(\.caption).foregroundStyle(Color(.text3))
                            }
                            .fixedSize().accessibilityElement(children: .combine)
                        }
                    }
                    VStack(alignment: .leading, spacing: GPSpace.s4) {
                        title
                        if let quota = model.quota {
                            // На крупном тексте подпись уходит строкой ниже, а не рвётся посреди слова.
                            ViewThatFits(in: .horizontal) {
                                HStack(alignment: .firstTextBaseline, spacing: GPSpace.s4) { remaining(quota) }
                                VStack(alignment: .leading, spacing: 0) { remaining(quota) }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                Image(systemName: "chevron.forward").foregroundStyle(Color(.text3)).accessibilityHidden(true)
            }
            .padding(GPSpace.s16).surface().contentShape(Rectangle())
        }
        .buttonStyle(PressScaleStyle()).accessibilityIdentifier("essay.new")
    }

    @ViewBuilder private func remaining(_ quota: EssayQuota) -> some View {
        Text("\(quota.remaining) из \(quota.limit)").gpText(\.statValue)
        Text("оценок осталось").gpText(\.caption).foregroundStyle(Color(.text3))
            .fixedSize(horizontal: false, vertical: true)
    }

    private var title: some View {
        VStack(alignment: .leading, spacing: GPSpace.s2) {
            Text("Эссе · Analyze an Issue").gpText(\.sectionName)
            Text("30 минут, оценка примерная").gpText(\.caption).foregroundStyle(Color(.text2))
        }
        // По ширине — перенос: на крупном тексте узкий вариант карточки иначе вылез бы за край.
        .fixedSize(horizontal: false, vertical: true)
    }

    private func list(_ items: [EssaySummary]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                if index > 0 { Divider().overlay(Color(.line)).padding(.horizontal, GPSpace.s16) }
                Button {
                    onOpen(item)
                } label: {
                    row(item)
                }
                .buttonStyle(PressScaleStyle()).accessibilityIdentifier("essay.item.\(index)")
            }
        }
        .surface()
    }

    /// Строка «Моих эссе»: дата, тема в одну-две строки и полоса, если эссе оценено.
    private func row(_ item: EssaySummary) -> some View {
        HStack(alignment: .center, spacing: GPSpace.s12) {
            VStack(alignment: .leading, spacing: GPSpace.s4) {
                HStack(spacing: GPSpace.s4) {
                    Text(verbatim: EssayText.day(item.createdAt, locale: locale))
                    if item.kind == .mock { Text("· Пробник") }
                }
                .gpText(\.caption).foregroundStyle(Color(.text3))
                Text(verbatim: "“\(item.claim)”").gpText(\.body).lineLimit(2).multilineTextAlignment(.leading)
                    .environment(\.locale, Locale(identifier: "en"))
            }
            Spacer(minLength: GPSpace.s8)
            if item.evaluating {
                // Оценка ещё идёт на сервере (закрыли экран посреди «Читаем эссе…»): эссе откроется ожиданием.
                Text("Оценивается").gpText(\.caption).foregroundStyle(Color(.essayInk))
            } else if let band = item.band {
                Text(verbatim: EssayText.range(band, locale: locale)).gpText(\.statValue).monospacedDigit()
                    .accessibilityLabel(Text("примерно \(EssayText.range(band, locale: locale))"))
            } else {
                Text("Не оценено").gpText(\.caption).foregroundStyle(Color(.text3))
            }
            Image(systemName: "chevron.forward").foregroundStyle(Color(.text3)).accessibilityHidden(true)
        }
        .padding(GPSpace.s16).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }
}

/// X8: три темы, «Случайная тема», своя тема со ссылкой на пул ETS и таймер 30 минут.
struct EssayTopicsView: View {
    @State private var lifetime: TrainingViewModelState<EssayTopicsModel>
    let onStarted: (Essay) -> Void

    init(essays: EssayModel, onStarted: @escaping (Essay) -> Void) {
        _lifetime = State(wrappedValue: TrainingViewModelState { EssayTopicsModel(essays: essays) })
        self.onStarted = onStarted
    }
    /// Снимки и тесты получают уже подготовленную модель.
    init(model: EssayTopicsModel, onStarted: @escaping (Essay) -> Void = { _ in }) {
        _lifetime = State(wrappedValue: TrainingViewModelState { model })
        self.onStarted = onStarted
    }

    var body: some View { EssayTopicsContent(model: lifetime.value, onStarted: onStarted) }
}

private struct EssayTopicsContent: View {
    @Bindable var model: EssayTopicsModel
    let onStarted: (Essay) -> Void
    @Environment(\.gpWideLayout) private var wide

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: GPSpace.s16) {
                VStack(alignment: .leading, spacing: GPSpace.s6) {
                    Text("Эссе").gpText(wide ? \.h1Wide : \.h1).accessibilityAddTraits(.isHeader)
                    Group {
                        if let quota = model.essays.quota {
                            Text(
                                "Analyze an Issue · 30 минут · осталось \(quota.remaining)\u{00A0}из\u{00A0}\(quota.limit)"
                            )
                        } else {
                            Text("Analyze an Issue · 30 минут")
                        }
                    }
                    .gpText(\.lead).foregroundStyle(Color(.text2)).fixedSize(horizontal: false, vertical: true)
                }
                Toggle(isOn: $model.timed) { Text("Таймер 30 минут").gpText(\.body) }
                    .tint(Color(.accent)).padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s8).surface()
                    .accessibilityIdentifier("essay.timer")
                topics
                if let problem = model.startProblem {
                    EssayProblemText(problem: problem, quota: model.essays.quota)
                        .accessibilityIdentifier("essay.start.problem")
                }
                own
            }
            .frame(maxWidth: GPLayout.contentMax, alignment: .leading)
            .padding(GPLayout.gutter)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Color(.bg).ignoresSafeArea())
        .navigationTitle(Text(verbatim: ""))
        #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
        #endif
        .task { if !model.loaded { await model.load() } }
        .accessibilityElement(children: .contain).accessibilityIdentifier("essay.topics")
    }

    @ViewBuilder private var topics: some View {
        if model.loaded {
            if model.topics.isEmpty {
                Text("Темы скоро появятся").gpText(\.lead).foregroundStyle(Color(.text2))
                    .accessibilityIdentifier("essay.topics.empty")
            } else {
                VStack(spacing: GPSpace.s10) {
                    ForEach(Array(model.topics.enumerated()), id: \.element.id) { index, topic in
                        Button {
                            start(.topic(topic.id))
                        } label: {
                            HStack(spacing: GPSpace.s12) {
                                Text(verbatim: "“\(topic.claim)”").gpText(\.body).multilineTextAlignment(.leading)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .fixedSize(horizontal: false, vertical: true)
                                Group {
                                    if model.starting == .topic(topic.id) {
                                        ProgressView()
                                    } else {
                                        Image(systemName: "chevron.forward").foregroundStyle(Color(.text3))
                                    }
                                }
                                .frame(width: GPSize.icon).accessibilityHidden(true)
                            }
                            .padding(GPSpace.s16).frame(minHeight: GPSize.sectionRow)
                            .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(PressScaleStyle()).disabled(model.starting != nil)
                        .accessibilityIdentifier("essay.topic.\(index)")
                    }
                }
                Button {
                    start(.random)
                } label: {
                    Label("Случайная тема", systemImage: "shuffle")
                }
                .buttonStyle(SecondaryCapsuleStyle()).disabled(model.starting != nil)
                .accessibilityIdentifier("essay.random")
            }
        } else if let problem = model.problem {
            VStack(alignment: .leading, spacing: GPSpace.s12) {
                EssayProblemText(problem: problem, quota: model.essays.quota)
                Button("Попробовать снова") { Task { await model.load() } }.buttonStyle(SecondaryCapsuleStyle())
                    .accessibilityIdentifier("essay.topics.retry")
            }
        } else {
            ProgressView().frame(maxWidth: .infinity).padding(GPSpace.s24)
                .accessibilityLabel(Text("Загружаем темы"))
        }
    }

    /// Своя тема: утверждение и необязательная инструкция. Темы ETS приложение не показывает — ETS их не
    /// лицензирует; ссылка ведёт на её пул, откуда тему вставляют сами (решение Даши 10.12.2026).
    private var own: some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    ownTitle
                    Spacer(minLength: GPSpace.s8)
                    pool
                }
                VStack(alignment: .leading, spacing: GPSpace.s4) {
                    ownTitle
                    pool
                }
            }
            TextField("Вставьте утверждение темы", text: $model.claim, axis: .vertical)
                .lineLimit(2...6).gpText(\.body).padding(GPSpace.s12)
                .background(Color(.bg), in: RoundedRectangle(cornerRadius: GPRadius.s))
                .accessibilityIdentifier("essay.own.claim")
            OwnTopicLimit(text: model.claim)
            TextField("Инструкция\u{00A0}— по желанию", text: $model.instructions, axis: .vertical)
                .lineLimit(1...4).gpText(\.meta).padding(GPSpace.s12)
                .background(Color(.bg), in: RoundedRectangle(cornerRadius: GPRadius.s))
                .accessibilityIdentifier("essay.own.instructions")
            OwnTopicLimit(text: model.instructions)
            Button {
                start(.own)
            } label: {
                Text("Писать на свою тему").opacity(model.starting == .own ? 0 : 1)
                    .overlay { if model.starting == .own { BusyIndicator() } }
            }
            .buttonStyle(PrimaryCapsuleStyle(isBusy: model.starting == .own)).disabled(!model.canStartOwn)
            .accessibilityIdentifier("essay.own.start")
        }
        .padding(GPSpace.s16).surface()
    }

    private var ownTitle: some View { Text("Своя тема").gpText(\.h3).accessibilityAddTraits(.isHeader) }

    @ViewBuilder private var pool: some View {
        if let url = model.poolURL {
            Link(destination: url) {
                Label("Пул тем ETS", systemImage: "arrow.up.right").labelStyle(.titleAndIcon)
            }
            .gpText(\.action).foregroundStyle(Color(.accent)).accessibilityIdentifier("essay.pool")
        }
    }

    private func start(_ choice: EssayTopicsModel.Choice) {
        Task { if let essay = await model.start(choice) { onStarted(essay) } }
    }
}

/// Предел поля своей темы (1000 знаков договора): счётчик появляется у края, лишнее поле не принимает.
private struct OwnTopicLimit: View {
    let text: String

    var body: some View {
        let count = text.unicodeScalars.count
        if count > EssayTopicsModel.ownLimit * 9 / 10 {
            Text("\(count) из \(EssayTopicsModel.ownLimit)").gpText(\.caption).monospacedDigit()
                .foregroundStyle(count >= EssayTopicsModel.ownLimit ? Color(.essayInk) : Color(.text3))
                .frame(maxWidth: .infinity, alignment: .trailing).padding(.top, -GPSpace.s8)
                .accessibilityIdentifier("essay.own.limit")
        }
    }
}

/// Отказ эссе текстом по коду договора (бриф 10.12.2026), а не по `message` сервера.
struct EssayProblemText: View {
    let problem: EssayProblem
    let quota: EssayQuota?
    @Environment(\.locale) private var locale

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: GPSpace.s8) {
            Image(systemName: problem == .offline ? "wifi.slash" : "exclamationmark.circle")
                .frame(width: GPSize.iconSm).foregroundStyle(Color(.text3)).accessibilityHidden(true)
            message.fixedSize(horizontal: false, vertical: true)
        }
        .gpText(\.meta).foregroundStyle(Color(.text2)).accessibilityElement(children: .combine)
    }

    private var message: Text {
        switch problem {
        case .offline: Text("Нет сети\u{00A0}— попробуйте, когда она вернётся.")
        case .tooShort: Text("Для оценки нужно хотя бы 50\u{00A0}слов")
        case .metaText: Text("Уберите из текста пометки об оценке\u{00A0}— при проверке их не учитываем")
        case let .limit(date):
            if let date = date ?? quota?.resetsAt {
                Text("Оценки на этот месяц закончились\u{00A0}— новые будут \(EssayText.day(date, locale: locale))")
            } else {
                Text("Оценки на этот месяц закончились")
            }
        case .unavailable: Text("Оценка сейчас недоступна\u{00A0}— текст сохранён, попробуйте позже")
        case .scoringFailed: Text("Не удалось оценить\u{00A0}— оценка не потрачена, попробуйте ещё раз")
        case .busy: Text("Уже оцениваются два эссе\u{00A0}— дождитесь их, оценка не потрачена")
        case .noTopics: Text("Темы скоро появятся")
        case .readOnly: Text("Эссе пробника можно только читать")
        case .failed: Text("Не получилось. Попробуйте ещё раз.")
        }
    }
}
