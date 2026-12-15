import GPAPI
import SwiftUI

/// Теория по теме (R18): разделы статьи по порядку, RU/EN как в разборе, внизу — «Потренировать».
/// Открывается из строки темы в разборе и из «Что повторить» в итоге тренировки. Образец — веб
/// (`apps/web/src/theory`): те же тексты, порядок, маркер, схемы и мини-проверка (решение Даши 09.12.2026).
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

/// Тексты статьи на её языке (`apps/web/src/i18n/theory.ts`): переключатель RU/EN меняет их вместе со статьёй.
struct TheoryCopy {
    let english: Bool
    func callAsFunction(_ ru: String, _ en: String) -> String { english ? en : ru }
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
    /// Тихая строка «Нет сети» над статьёй: копия без сверки или сеть пропала посреди чтения (как веб).
    private var offline: Bool { model.offlineCopy || !app.network.isOnline }

    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width >= GPLayout.breakpointWide
            Group {
                switch model.content {
                case .loading:
                    VStack(spacing: GPSpace.s12) {
                        ProgressView()
                        Text("Загружаем теорию…").gpText(\.meta).foregroundStyle(Color(.text2))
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
        // Первое появление и каждый возврат (из «Потренировать»): статью сверяют с сервером (TheoryModel.appear).
        .task { await model.appear() }
        .onChange(of: app.network.isOnline) { _, online in
            if online { Task { await model.online() } }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await model.online() } }
        }
        .onChange(of: offline) { _, offline in
            // Как живая область веба: пропажу сети посреди чтения диктор объявляет; первое появление строки — нет,
            // её читают по порядку под заголовком.
            if offline, model.article != nil {
                AccessibilityNotification.Announcement(String(interface: Self.offlineCopy)).post()
            }
        }
        .navigationDestination(isPresented: Binding(get: { builder != nil }, set: { if !$0 { builder = nil } })) {
            if let builder {
                TrainingBuilderView(
                    model: builder, onTopics: { topics = true }, onStarted: { trainingStarted?.run($0) }
                )
                .navigationDestination(isPresented: $topics) { TrainingTopicsView(model: builder) { topics = false } }
            }
        }
        .sheet(item: $model.viewer) { item in
            TheoryDiagramSheet(item: item)
                #if os(iOS)
                    // iPad — лист страницы, а не маленькая карточка формы: схеме нужно место.
                    .presentationSizing(.page)
                #else
                    // Лист окна Mac размером с колонку чтения; меньше — подписи схемы мельче, чем в статье.
                    .frame(minWidth: GPLayout.contentMax, minHeight: GPLayout.contentMax * 3 / 4)
                #endif
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("theory")
    }

    private static let offlineCopy: LocalizedStringResource =
        "Нет сети\u{00A0}— это сохранённая копия. Обновим, когда сеть вернётся."

    private func page(_ article: TheoryArticle, wide: Bool) -> some View {
        let section = StudySection(article.section)
        return VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: GPSpace.s40) {
                    header(article, section: section, wide: wide)
                    ForEach(article.sections, id: \.id) { part in
                        VStack(alignment: .leading, spacing: GPSpace.s20) {
                            MathAwareText(text: text(part.title), role: \.h2, english: english, marks: true)
                                .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                            ForEach(Array(part.blocks.enumerated()), id: \.offset) { index, block in
                                TheoryBlockView(
                                    block: block, model: model, section: section, english: english,
                                    id: "\(part.id).\(index)", openDiagram: { model.viewer = $0 })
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
                Circle().fill(section.color).frame(width: GPSpace.s8, height: GPSpace.s8).accessibilityHidden(true)
                // Пометка — на языке статьи, как подписи блоков (решение Даши 07.12.2026): RU/EN меняет её вместе с
                // текстом. Цвет — text-3, полужирная, как на вебе и макете (решение Даши 07.12.2026).
                let label = TrainingText.sectionLabel(article.section)
                Text(
                    verbatim: english
                        ? "Theory · \(label) · \(article.minutes)\u{00A0}min read"
                        : "Теория · \(label) · \(article.minutes)\u{00A0}мин чтения"
                )
                .gpText(\.meta).fontWeight(.semibold).foregroundStyle(Color(.text3))
                .accessibilityIdentifier("theory.kicker")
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
            if offline {
                // Состояние приложения, а не текст статьи — на языке интерфейса (как веб и Android).
                HStack(alignment: .firstTextBaseline, spacing: GPSpace.s8) {
                    Image(systemName: "wifi.slash").frame(width: GPSize.iconSm).accessibilityHidden(true)
                    Text(Self.offlineCopy).fixedSize(horizontal: false, vertical: true)
                }
                .gpText(\.meta).foregroundStyle(Color(.text2))
                .accessibilityElement(children: .combine).accessibilityIdentifier("theory.offline")
            }
        }
    }

    private func title(_ article: TheoryArticle, wide: Bool) -> some View {
        MathAwareText(text: text(article.title), role: wide ? \.h1Wide : \.h1, english: english, marks: true)
            .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("theory.title")
    }

    private var language: some View {
        LanguageSwitch(label: "Язык теории", english: Binding(get: { english }, set: { model.english = $0 }))
            .accessibilityIdentifier("theory.language")
    }

    private func text(_ value: Components.Schemas.LocalizedText) -> String { english ? value.en : value.ru }

    /// Состояния — тексты веба (`theory.ts`, `home.offlineTitle`, `home.failedText`, `home.retry`), на языке
    /// интерфейса; «Попробовать снова» — вторичная кнопка, как у экрана состояния веба.
    private func unavailable(_ problem: TheoryModel.Problem) -> some View {
        ContentUnavailableView {
            Group {
                switch problem {
                case .offline: Label("Нет сети", systemImage: "wifi.slash")
                case .missing: Text("Теории по\u{00A0}этой теме пока нет")
                case .failed: Label("Не получилось загрузить теорию", systemImage: "exclamationmark.circle")
                }
            }
            .gpText(\.h2)
        } description: {
            Group {
                switch problem {
                case .offline: Text("Теория загрузится, когда сеть вернётся.")
                case .missing: Text("У\u{00A0}каждого задания этой темы есть подробный разбор.")
                case .failed: Text("Мы уже знаем об ошибке. Попробуйте ещё раз чуть позже.")
                }
            }
            .gpText(\.lead).foregroundStyle(Color(.text2))
        } actions: {
            if problem != .missing {
                Button("Попробовать снова") { Task { await model.load() } }.buttonStyle(SecondaryCapsuleStyle())
                    .fixedSize().accessibilityIdentifier("theory.retry")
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
    let openDiagram: (TheoryDiagramItem) -> Void

    private var copy: TheoryCopy { TheoryCopy(english: english) }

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
                    // Подписи вокруг задания («верный», «Выбран») — на языке статьи, как обвязка проверки на вебе.
                    .environment(\.locale, Locale(identifier: english ? "en" : "ru"))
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
        Text(verbatim: copy(ru, en)).gpText(\.caption).fontWeight(.semibold).foregroundStyle(Color(.text3))
            .accessibilityAddTraits(.isHeader)
    }

    /// Шаги — номером в круге, без подписи «По шагам» над ними: заголовок раздела уже говорит, что это (как веб).
    private func steps(_ items: [Components.Schemas.LocalizedText]) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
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

    /// Ловушки — как на вебе: заголовок без значка, у каждой — нейтральный «!» в круге цвета text-2.
    private func traps(_ items: [Components.Schemas.LocalizedText]) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            Text(verbatim: copy("Ловушки", "Traps")).gpText(\.h3).accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: GPSpace.s10) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: GPSpace.s10) {
                        Image(systemName: "exclamationmark.circle").frame(width: GPSize.iconSm)
                            .gpText(\.explainBody).foregroundStyle(Color(.text2)).accessibilityHidden(true)
                        paragraph(item, role: \.explainBody)
                    }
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

    /// Схема (DESIGN.md, «Схема теории (R18)»): карточка `surface` с кромкой, подпись в ней по центру. Нажатие на всю
    /// карточку открывает схему во весь экран; в углу — тихий значок «развернуть». Для диктора — картинка с описанием
    /// (`alt`), подпись и отдельная кнопка «Схема во весь экран», как на вебе.
    @ViewBuilder private var diagram: some View {
        let alt = block.alt.map(text) ?? ""
        let drawing = block.svg.flatMap(model.diagram)
        let caption = block.caption.map(text)
        VStack(spacing: GPSpace.s10) {
            if let drawing {
                TheoryDiagramView(diagram: drawing, section: section)
                    .frame(maxWidth: .infinity)
                    .accessibilityElement().accessibilityLabel(Text(verbatim: alt)).accessibilityAddTraits(.isImage)
                    .accessibilityIdentifier("theory.diagram")
            } else if !alt.isEmpty {
                // Схему не удалось разобрать: что на ней — словами, с объяснением, почему вместо рисунка текст.
                VStack(alignment: .leading, spacing: GPSpace.s8) {
                    Text(
                        verbatim: copy(
                            "Схему не\u{00A0}удалось нарисовать. Что на\u{00A0}ней:",
                            "Couldn’t draw the diagram. What it shows:"))
                    Text(verbatim: alt)
                }
                .gpText(\.body).foregroundStyle(Color(.text2)).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine).accessibilityIdentifier("theory.diagram.failed")
            }
            if let caption {
                MathAwareText(text: caption, role: \.meta, english: english, marks: true)
                    .foregroundStyle(Color(.text2)).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity)
                    .accessibilityIdentifier("theory.diagram.caption")
            }
        }
        .padding(GPSpace.s16).frame(maxWidth: .infinity)
        .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
        .overlay(RoundedRectangle(cornerRadius: GPRadius.l).stroke(Color(.line), lineWidth: GPSize.hairline))
        .overlay {
            if let drawing {
                Button {
                    openDiagram(
                        TheoryDiagramItem(
                            id: id, diagram: drawing, alt: alt, caption: caption, english: english, section: section))
                } label: {
                    Image(systemName: "arrow.up.left.and.arrow.down.right").frame(width: GPSize.iconSm)
                        .gpText(\.meta).padding(GPSpace.s10)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                        .contentShape(RoundedRectangle(cornerRadius: GPRadius.l))
                }
                .buttonStyle(DiagramOpenStyle())
                .accessibilityLabel(Text(verbatim: copy("Схема во\u{00A0}весь экран", "Open the diagram full screen")))
                .accessibilityIdentifier("theory.diagram.open")
            }
        }
    }
}

/// Кнопка поверх карточки схемы: сама карточка не меняется, значок «развернуть» при нажатии темнеет до text-2 —
/// как при наведении на вебе.
private struct DiagramOpenStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.foregroundStyle(configuration.isPressed ? Color(.text2) : Color(.text3))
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

/// Мини-проверка — как на вебе (`TheoryCheck`): рядом с «Проверьте себя» — «Ответ не идёт в статистику»; над условием —
/// подсказка, что выбрать, а после «Проверить» на её месте — вердикт, и фокус VoiceOver переходит на него; под заданием
/// — «Разбор» с «Почему не …?». Вся обвязка — на языке статьи. Ответ не уходит ни на сервер, ни в статистику.
private struct TheoryCheckView: View {
    let model: TheoryCheckModel
    let english: Bool
    let id: String
    /// «Проверить» с фокусом VoiceOver исчезает, и без переноса фокус уходит куда придётся — вердикт не слышен.
    /// Фокус ставится в onChange: вердикт вставлен тем же обновлением (так в WWDC21 «SwiftUI Accessibility: Beyond
    /// the basics»). Веб так же фокусирует вердикт. Без VoiceOver ничего не меняется.
    @AccessibilityFocusState private var verdictFocused: Bool

    private var copy: TheoryCopy { TheoryCopy(english: english) }

    var body: some View {
        let screen = model.screen
        VStack(alignment: .leading, spacing: GPSpace.s20) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: GPSpace.s12) {
                    heading
                    Spacer(minLength: 0)
                    note
                }
                VStack(alignment: .leading, spacing: GPSpace.s4) {
                    heading
                    note
                }
            }
            VStack(alignment: .leading, spacing: GPSpace.s20) {
                if model.checked {
                    verdict(screen)
                } else {
                    LimitFlashText(
                        text: TheoryCheckModel.instruction(screen.question, english: english), hits: model.limitHits
                    ).accessibilityIdentifier("theory.check.instruction")
                }
                SessionQuestion(
                    screen: screen, onSelect: model.select, onChange: model.change, onSubmit: model.check,
                    language: Locale(identifier: english ? "en" : "ru"))
            }
            if model.checked {
                // Язык разбора — язык страницы: второй переключатель RU/EN здесь не нужен.
                SessionExplanation(model: model, screen: screen, nested: true)
            } else {
                Button(action: model.check) {
                    Text(verbatim: copy("Проверить", "Check answer")).fixedSize(horizontal: false, vertical: true)
                }
                .buttonStyle(SecondaryCapsuleStyle()).disabled(!model.canCheck)
                .accessibilityIdentifier("theory.check.submit")
            }
        }
        .padding(.top, GPSpace.s24)
        .overlay(alignment: .top) {
            Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).accessibilityHidden(true)
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("theory.check.\(id)")
        .onChange(of: model.checked) { _, checked in
            if checked { verdictFocused = true }
        }
        .sensoryFeedback(.warning, trigger: model.limitHits)
        .onChange(of: model.limitHits) { old, new in
            // Лишний выбор не принят: подсказка повторяется диктору на языке статьи при каждом отказе.
            guard new > old else { return }
            AccessibilityNotification.Announcement(TheoryCheckModel.instruction(model.question, english: english))
                .post()
        }
    }

    private var heading: some View {
        Text(verbatim: copy("Проверьте себя", "Check yourself")).gpText(\.h3).accessibilityAddTraits(.isHeader)
    }

    private var note: some View {
        Text(verbatim: copy("Ответ не\u{00A0}идёт в\u{00A0}статистику", "Doesn’t count toward your stats"))
            .gpText(\.meta).foregroundStyle(Color(.text3)).fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("theory.check.note")
    }

    /// Вердикт на месте подсказки: значок и фраза, как в разборе тренировки, на языке статьи.
    private func verdict(_ screen: SessionModel.Screen) -> some View {
        let correct = AnswerFormat.isCorrect(screen.question, screen.draft)
        // Без годного ключа (#47) — нейтральный значок: ответ не неверен, его просто нечем проверить.
        let unchecked = AnswerFormat.keyMissing(screen.question)
        return HStack(alignment: .firstTextBaseline, spacing: GPSpace.s12) {
            Image(systemName: unchecked ? "info.circle.fill" : correct ? "checkmark.circle.fill" : "xmark.circle.fill")
                .foregroundStyle(unchecked ? Color(.text2) : correct ? Color(.right) : Color(.wrong))
                .accessibilityHidden(true)
            Text(verbatim: TrainingText.verdict(screen.question, chosen: screen.selection, english: english))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader).accessibilityFocused($verdictFocused)
                .accessibilityIdentifier("explanation.verdict")
        }
        .gpText(\.answer).fontWeight(.semibold)
    }
}
