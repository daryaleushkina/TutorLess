import GPAPI
import SwiftUI

/// Теория по теме (R18): разделы статьи по порядку, RU/EN как в разборе, внизу — «Потренировать».
/// Открывается из строки темы в разборе и из «Что повторить» в итоге тренировки.
struct TheoryView: View {
    @State private var lifetime: TrainingViewModelState<TheoryModel>

    init(topicID: String, trainings: TrainingModel) {
        _lifetime = State(wrappedValue: TrainingViewModelState { TheoryModel(topicID: topicID, trainings: trainings) })
    }
    /// Снимки и тесты получают уже подготовленную модель.
    init(model: TheoryModel) {
        _lifetime = State(wrappedValue: TrainingViewModelState { model })
    }

    var body: some View { TheoryContent(model: lifetime.value) }
}

private struct TheoryContent: View {
    @Bindable var model: TheoryModel
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.locale) private var locale
    @Environment(\.trainingStarted) private var trainingStarted
    @State private var builder: BuilderModel?
    @State private var topics = false

    private var english: Bool { model.english ?? (locale.language.languageCode?.identifier == "en") }

    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width >= GPLayout.breakpointWide
            Group {
                switch model.content {
                case .loading:
                    VStack(spacing: GPSpace.s12) {
                        ProgressView()
                        Text("Загружаем теорию").gpText(\.meta).foregroundStyle(Color(.text2))
                    }.frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityIdentifier("theory.loading")
                case let .unavailable(problem):
                    unavailable(problem)
                case let .ready(article):
                    page(article, wide: wide)
                }
            }
            .background(Color(.bg).ignoresSafeArea())
            .environment(\.gpWideLayout, wide)
            // Разбор мини-проверки не ведёт на эту же страницу.
            .environment(\.openTheory, nil)
        }
        // Шапка — как на R18: «Теория» в пометке над заголовком темы, в панели — только «Назад».
        .navigationTitle(Text(verbatim: ""))
        #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
        #endif
        .task { await model.appear() }
        .onChange(of: app.network.isOnline) { _, online in
            if online, case .unavailable = model.content { Task { await model.load() } }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, case .unavailable = model.content { Task { await model.load() } }
        }
        .navigationDestination(isPresented: Binding(get: { builder != nil }, set: { if !$0 { builder = nil } })) {
            if let builder {
                TrainingBuilderView(
                    model: builder, onTopics: { topics = true }, onStarted: { trainingStarted?.run($0) }
                )
                .navigationDestination(isPresented: $topics) { TrainingTopicsView(model: builder) { topics = false } }
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("theory")
    }

    private func page(_ article: TheoryArticle, wide: Bool) -> some View {
        let section = StudySection(article.section)
        return VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: GPSpace.s32) {
                    header(article, section: section, wide: wide)
                    ForEach(article.sections, id: \.id) { part in
                        VStack(alignment: .leading, spacing: GPSpace.s16) {
                            MathAwareText(text: text(part.title), role: \.h2, english: english, marks: true)
                                .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                            ForEach(Array(part.blocks.enumerated()), id: \.offset) { index, block in
                                TheoryBlockView(
                                    block: block, model: model, section: section, english: english,
                                    id: "\(part.id).\(index)")
                            }
                        }.accessibilityElement(children: .contain).accessibilityIdentifier("theory.section.\(part.id)")
                    }
                }
                .foregroundStyle(Color(.text))
                .frame(maxWidth: GPLayout.contentMax, alignment: .leading)
                .padding(GPLayout.gutter).frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize).accessibilityIdentifier("theory.content")
            Button {
                builder = BuilderModel(trainings: model.trainings, prefill: model.practice)
            } label: {
                Text("Потренировать")
            }
            .buttonStyle(PrimaryCapsuleStyle()).accessibilityIdentifier("theory.practice")
            .frame(maxWidth: GPLayout.contentMax).padding(.horizontal, GPLayout.gutter)
            .padding(.vertical, GPSpace.s12).frame(maxWidth: .infinity).background(Color(.bg))
        }
    }

    private func header(_ article: TheoryArticle, section: StudySection, wide: Bool) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            HStack(spacing: GPSpace.s8) {
                Circle().fill(section.color).frame(width: GPSize.sectionMark, height: GPSize.sectionMark)
                    .accessibilityHidden(true)
                // Пометка — на языке статьи, как подписи блоков (решение Даши 07.12.2026): RU/EN меняет её вместе с текстом.
                let label = TrainingText.sectionLabel(article.section)
                Text(
                    verbatim: english
                        ? "Theory · \(label) · \(article.minutes) min read"
                        : "Теория · \(label) · \(article.minutes) мин чтения"
                )
                .gpText(\.meta).foregroundStyle(section.ink).accessibilityIdentifier("theory.kicker")
            }
            ViewThatFits(in: .horizontal) {
                // Сюда попадает только заголовок в одну строку: переключатель — по его середине.
                HStack(alignment: .center, spacing: GPSpace.s16) {
                    title(article, wide: wide)
                    Spacer(minLength: 0)
                    language
                }
                VStack(alignment: .leading, spacing: GPSpace.s16) {
                    title(article, wide: wide)
                    language
                }
            }
        }
    }

    private func title(_ article: TheoryArticle, wide: Bool) -> some View {
        MathAwareText(text: text(article.title), role: wide ? \.h1Wide : \.h1, english: english, marks: true)
            .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("theory.title")
    }

    private var language: some View {
        Picker("Язык теории", selection: Binding(get: { english }, set: { model.english = $0 })) {
            Text(verbatim: "RU").tag(false)
            Text(verbatim: "EN").tag(true)
        }.pickerStyle(.segmented).labelsHidden().fixedSize().accessibilityIdentifier("theory.language")
    }

    private func text(_ value: Components.Schemas.LocalizedText) -> String { english ? value.en : value.ru }

    private func unavailable(_ problem: TheoryModel.Problem) -> some View {
        ContentUnavailableView {
            Label {
                switch problem {
                case .offline: Text("Нет сети")
                case .missing: Text("Теории по этой теме пока нет")
                case .failed: Text("Не получилось загрузить теорию")
                }
            } icon: {
                Image(systemName: problem == .offline ? "wifi.slash" : "exclamationmark.triangle")
            }
            .gpText(\.h2)
        } description: {
            switch problem {
            case .offline: Text("Эта статья ещё не сохранена на устройстве. Откроем её, когда появится сеть.")
            case .missing: Text("Статья по этой теме сейчас недоступна.")
            case .failed: Text("Мы уже знаем об ошибке. Попробуйте ещё раз чуть позже.")
            }
        } actions: {
            if problem != .missing {
                Button("Повторить") { Task { await model.load() } }.buttonStyle(PrimaryCapsuleStyle()).fixedSize()
                    .accessibilityIdentifier("theory.retry")
            }
        }
        .accessibilityIdentifier("theory.unavailable")
    }
}

/// Блок статьи по виду (`TheoryBlock.kind`); поля чужого вида не читаются.
private struct TheoryBlockView: View {
    let block: TheoryBlock
    let model: TheoryModel
    let section: StudySection
    let english: Bool
    let id: String

    var body: some View {
        // Вид — открытая строка договора: незнакомый (новый вид из будущей версии сервера) пропускается, статья
        // остаётся.
        switch block.kind {
        case "text":
            if let value = block.text {
                paragraph(value, role: \.explainBody)
            }
        case "steps":
            steps(block.items ?? [])
        case "traps":
            traps(block.items ?? [])
        case "table":
            TheoryTable(
                head: (block.head ?? []).map(text), rows: (block.rows ?? []).map { $0.cells.map(text) },
                english: english
            )
            .accessibilityIdentifier("theory.table")
        case "example":
            example
        case "diagram":
            diagram
        case "check":
            if let question = block.question {
                TheoryCheckView(model: model.check(question), english: english, id: id)
            }
        default:
            EmptyView()
        }
    }

    private func text(_ value: Components.Schemas.LocalizedText) -> String { english ? value.en : value.ru }

    private func paragraph(_ value: Components.Schemas.LocalizedText, role: KeyPath<GPType, GPTextStyle>)
        -> some View
    {
        MathAwareText(text: text(value), role: role, english: english, marks: true)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Подпись вида блока — на языке статьи, как «Почему не …?» в разборе.
    private func eyebrow(_ ru: String, _ en: String) -> some View {
        Text(verbatim: english ? en : ru).gpText(\.caption).fontWeight(.semibold).foregroundStyle(Color(.text3))
            .accessibilityAddTraits(.isHeader)
    }

    private func steps(_ items: [Components.Schemas.LocalizedText]) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            eyebrow("По шагам", "Step by step")
            ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                HStack(alignment: .firstTextBaseline, spacing: GPSpace.s12) {
                    Text(index + 1, format: .number).gpText(\.meta).fontWeight(.semibold).monospacedDigit()
                        .frame(minWidth: GPSize.icon, minHeight: GPSize.icon)
                        .background(Color(.surface2), in: Circle())
                    paragraph(item, role: \.explainBody)
                }.accessibilityElement(children: .combine)
            }
        }.accessibilityElement(children: .contain).accessibilityIdentifier("theory.steps")
    }

    private func traps(_ items: [Components.Schemas.LocalizedText]) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            Label {
                Text(verbatim: english ? "Traps" : "Ловушки")
            } icon: {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(Color(.wrong))
            }
            .gpText(\.answer).accessibilityAddTraits(.isHeader)
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: GPSpace.s10) {
                    Text(verbatim: "•").gpText(\.explainBody).foregroundStyle(Color(.text3)).accessibilityHidden(true)
                    paragraph(item, role: \.explainBody)
                }
            }
        }
        .padding(GPSpace.s16).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.surface2), in: RoundedRectangle(cornerRadius: GPRadius.m))
        .accessibilityElement(children: .contain).accessibilityIdentifier("theory.traps")
    }

    @ViewBuilder private var example: some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            eyebrow("Пример", "Example")
            if let prompt = block.prompt {
                // Условие — по-английски, как на экзамене: формулы диктор читает английскими словами.
                MathAwareText(text: prompt, role: \.example, english: true, marks: true)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            }
            if let solution = block.solution {
                MathAwareText(text: text(solution), role: \.example, english: english, marks: true)
                    .foregroundStyle(Color(.text2))
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(GPSpace.s16).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.surface2), in: RoundedRectangle(cornerRadius: GPRadius.m))
        .accessibilityElement(children: .contain).accessibilityIdentifier("theory.example")
    }

    @ViewBuilder private var diagram: some View {
        let alt = block.alt.map(text) ?? ""
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            if let svg = block.svg, let drawing = model.diagram(svg) {
                TheoryDiagramView(diagram: drawing, section: section)
                    .frame(maxWidth: .infinity)
                    .accessibilityElement().accessibilityLabel(Text(verbatim: alt)).accessibilityAddTraits(.isImage)
                    .accessibilityIdentifier("theory.diagram")
            } else if !alt.isEmpty {
                // Схему не удалось разобрать: словесное описание вместо пустого места.
                Text(verbatim: alt).gpText(\.meta).foregroundStyle(Color(.text2))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let caption = block.caption {
                MathAwareText(text: text(caption), role: \.meta, english: english, marks: true)
                    .foregroundStyle(Color(.text2)).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(GPSpace.s16).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
        .overlay(RoundedRectangle(cornerRadius: GPRadius.m).stroke(Color(.line), lineWidth: GPSize.hairline))
    }
}

/// Таблица-шпаргалка (как слова-сигналы на R18): две колонки — слово и смысл, первая — треть ширины. Три и больше
/// колонок на узком экране складываются в карточки строк: «шапка: значение» — без прокрутки вбок.
private struct TheoryTable: View {
    let head: [String]
    let rows: [[String]]
    let english: Bool
    @State private var width: CGFloat = 0

    private var columns: Int { max(head.count, rows.map(\.count).max() ?? 0) }
    /// Колонка уже половины самого узкого текстового блока (GPLayout.textMax) читается по слову в строке.
    private var folded: Bool {
        columns > 2 && width > 0 && (width - GPSpace.s16 * 2) / CGFloat(columns) < GPLayout.textMax / 2
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if folded {
                ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                    if index > 0 { line }
                    VStack(alignment: .leading, spacing: GPSpace.s4) {
                        cell(row.first ?? "", strong: true)
                        ForEach(Array(row.enumerated().dropFirst()), id: \.offset) { column, value in
                            let label = head.indices.contains(column) ? head[column] + ": " : ""
                            cell(label + value, strong: false)
                        }
                    }.padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s12)
                        .accessibilityElement(children: .combine)
                }
            } else {
                if !head.isEmpty {
                    TableColumns(columns: columns) {
                        ForEach(Array(head.enumerated()), id: \.offset) { _, value in
                            MathAwareText(text: value, role: \.caption, english: english, marks: true)
                                .foregroundStyle(Color(.text3)).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.horizontal, GPSpace.s16).padding(.top, GPSpace.s12).padding(.bottom, GPSpace.s8)
                    .accessibilityElement(children: .combine)
                }
                ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                    if index > 0 || !head.isEmpty { line }
                    TableColumns(columns: columns) {
                        ForEach(Array(row.enumerated()), id: \.offset) { column, value in
                            cell(value, strong: column == 0)
                        }
                    }
                    .padding(.horizontal, GPSpace.s16).padding(.vertical, GPSpace.s12)
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m))
        .overlay(RoundedRectangle(cornerRadius: GPRadius.m).stroke(Color(.line), lineWidth: GPSize.hairline))
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: {
            width = $0
        }
    }

    private var line: some View {
        Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).padding(.leading, GPSpace.s16)
    }

    private func cell(_ value: String, strong: Bool) -> some View {
        MathAwareText(text: value, role: strong ? \.answer : \.example, english: english, marks: true)
            .foregroundStyle(strong ? Color(.text) : Color(.text2))
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Колонки таблицы долями ширины: у двух — 1 : 2 (слово и его смысл), у большего числа — поровну.
private struct TableColumns: Layout {
    let columns: Int

    private func widths(_ total: CGFloat) -> [CGFloat] {
        let count = max(1, columns)
        let weights: [CGFloat] = count == 2 ? [1, 2] : Array(repeating: 1, count: count)
        let available = max(0, total - GPSpace.s12 * CGFloat(count - 1))
        return weights.map { available * $0 / weights.reduce(0, +) }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let total =
            proposal.width ?? subviews.reduce(0) { $0 + $1.sizeThatFits(.unspecified).width }
            + GPSpace.s12 * CGFloat(max(0, columns - 1))
        let heights = zip(subviews, widths(total)).map {
            $0.sizeThatFits(ProposedViewSize(width: $1, height: nil)).height
        }
        return CGSize(width: total, height: heights.max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        for (subview, width) in zip(subviews, widths(bounds.width)) {
            subview.place(
                at: CGPoint(x: x, y: bounds.minY), anchor: .topLeading,
                proposal: ProposedViewSize(width: width, height: nil))
            x += width + GPSpace.s12
        }
    }
}

/// Мини-проверка: задание теми же компонентами, что в тренировке; после «Проверить» — «верно / неверно» и разбор с
/// «Почему не …?». Ответ не уходит ни на сервер, ни в статистику.
private struct TheoryCheckView: View {
    let model: TheoryCheckModel
    let english: Bool
    let id: String
    /// «Проверить» с фокусом VoiceOver исчезает, и без переноса фокус уходит куда придётся — вердикт не слышен.
    /// Фокус ставится в onChange: разбор вставлен тем же обновлением (так в WWDC21 «SwiftUI Accessibility: Beyond
    /// the basics»). Веб так же фокусирует вердикт. Без VoiceOver ничего не меняется.
    @AccessibilityFocusState private var verdictFocused: Bool

    var body: some View {
        let screen = model.screen
        VStack(alignment: .leading, spacing: GPSpace.s16) {
            Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).accessibilityHidden(true)
            Text(verbatim: english ? "Check yourself" : "Проверьте себя").gpText(\.h3)
                .accessibilityAddTraits(.isHeader)
            SessionQuestion(screen: screen, onSelect: model.select)
            if model.checked {
                // Язык разбора — язык страницы: второй переключатель RU/EN здесь не нужен.
                SessionExplanation(model: model, screen: screen, showsLanguage: false, verdictFocus: $verdictFocused)
            } else {
                VStack(alignment: .leading, spacing: GPSpace.s8) {
                    if let note = model.missingNote {
                        Text(verbatim: note).gpText(\.meta).foregroundStyle(Color(.text2))
                    }
                    Button(action: model.check) {
                        Text("Проверить").fixedSize(horizontal: false, vertical: true)
                    }
                    .buttonStyle(SecondaryCapsuleStyle()).disabled(!model.canCheck)
                    .accessibilityIdentifier("theory.check.submit")
                }
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("theory.check.\(id)")
        .onChange(of: model.checked) { _, checked in
            if checked { verdictFocused = true }
        }
    }
}
