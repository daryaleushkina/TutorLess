import GPAPI
import SwiftUI
import Synchronization

/// Текст задания Reading Comprehension (`Passage` веба): абзацы с подписью «Абзац N». В выборе предложения (R8)
/// предложения нажимаются прямо в строке текста, как на вебе и в каталоге: каждое — ссылка внутри одного `Text`, так что
/// перенос строк и попадание пальцем считает сама система. Отметки «выбрано», «верное», «ваше» рисует
/// `SentenceTextRenderer`; диктору каждое предложение — отдельная кнопка (`accessibilityRepresentation`), потому что
/// ссылки в тексте VoiceOver читает только ротором и без состояния выбора.
struct PassageText: View {
    let question: Question
    var selection: [String] = []
    var revealed = false
    /// nil — текст для чтения (RC): без ссылок и отметок.
    var onSelect: ((String) -> Void)?
    /// Язык отметок и состояний для диктора: nil — язык интерфейса; в мини-проверке теории — язык статьи.
    var language: Locale?
    /// Рамки предложений для прокрутки к выбранному с клавиатуры (сессия); nil — не нужны.
    var frames: SentenceFrames?
    @Environment(\.gpType) private var type
    @Environment(\.textScale) private var textScale

    private static let scheme = "gp-sentence"
    private var paragraphs: [Components.Schemas.PassageParagraph] { question.passage?.paragraphs ?? [] }
    private var selectable: Bool { onSelect != nil }
    private var chrome: Locale { language ?? InterfaceLocale.current }

    var body: some View {
        VStack(alignment: .leading, spacing: GPSpace.s14) {
            ForEach(Array(paragraphs.enumerated()), id: \.offset) { index, paragraph in
                VStack(alignment: .leading, spacing: GPSpace.s4) {
                    Text("Абзац \(index + 1)").gpText(\.caption).fontWeight(.semibold).foregroundStyle(Color(.text3))
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("passage.paragraph.\(index)")
                    sentences(paragraph, index: index)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain).accessibilityIdentifier("passage")
    }

    /// Межстрочный — как у текста веба (`line-height: calc(1em + 12px)`): отметке предложения есть место над и под
    /// строкой, и рамки соседних строк не слипаются.
    private var passageStyle: GPTextStyle {
        let opt = type.opt
        return GPTextStyle(
            size: opt.size, lineHeight: opt.size + GPSpace.s12, weight: opt.weight, tracking: opt.tracking,
            relativeTo: opt.relativeTo, fontFamily: opt.fontFamily)
    }

    @ViewBuilder private func sentences(_ paragraph: Components.Schemas.PassageParagraph, index: Int) -> some View {
        let text = paragraphText(paragraph).modifier(GPTextModifier(passageStyle))
            .foregroundStyle(Color(.text)).fixedSize(horizontal: false, vertical: true)
        if selectable {
            text.textRenderer(SentenceTextRenderer(frames: frames, paragraph: index, question: question.id))
                .onGeometryChange(for: CGPoint.self) {
                    $0.frame(in: .named(SentenceFrames.space)).origin
                } action: { [id = question.id] origin in
                    frames?.place(paragraph: index, at: origin, question: id)
                }
                // Ссылки — цветом текста: выбор показывает отметка, а не синий цвет ссылки.
                .tint(Color(.text))
                .environment(
                    \.openURL,
                    OpenURLAction { url in
                        guard url.scheme == Self.scheme, let id = Self.sentence(url, in: paragraph) else {
                            return .discarded
                        }
                        onSelect?(id)
                        return .handled
                    }
                )
                .accessibilityRepresentation {
                    VStack(alignment: .leading) {
                        ForEach(paragraph.sentences, id: \.id) { sentence in sentenceElement(sentence) }
                    }
                }
        } else {
            text
        }
    }

    /// Предложение для диктора: до проверки — кнопка с состоянием выбора, после — текст с отметкой.
    @ViewBuilder private func sentenceElement(_ sentence: Components.Schemas.PassageSentence) -> some View {
        let state = mark(sentence.id)
        if revealed {
            Text(verbatim: sentence.text).accessibilityValue(Text(verbatim: spokenState(state)))
                .accessibilityIdentifier("sentence.\(sentence.id)")
        } else {
            Button(sentence.text) { onSelect?(sentence.id) }
                .accessibilityValue(Text(verbatim: spokenState(state)))
                .accessibilityAddTraits(state == .selected ? .isSelected : [])
                .accessibilityIdentifier("sentence.\(sentence.id)")
        }
    }

    private func spokenState(_ state: SentenceMark.State?) -> String {
        switch state {
        case .selected: String("Выбрано", locale: chrome)
        case .correct: String("верное, ваш ответ", locale: chrome)
        case .missed: String("верное", locale: chrome)
        case .wrong: String("ваш ответ", locale: chrome)
        case nil: revealed ? "" : String("Не выбрано", locale: chrome)
        }
    }

    private func mark(_ id: String) -> SentenceMark.State? {
        let checked = selection.contains(id)
        guard revealed else { return checked ? .selected : nil }
        if question.answer.contains(id) { return checked ? .correct : .missed }
        return checked ? .wrong : nil
    }

    /// Абзац одним `Text`: предложения — ссылки с пунктиром, отметки — атрибутом для `SentenceTextRenderer`.
    private func paragraphText(_ paragraph: Components.Schemas.PassageParagraph) -> Text {
        var interpolation = LocalizedStringKey.StringInterpolation(
            literalCapacity: 0, interpolationCount: paragraph.sentences.count * 3)
        for (index, sentence) in paragraph.sentences.enumerated() {
            if index > 0 { interpolation.appendInterpolation(Text(verbatim: " ")) }
            guard selectable else {
                interpolation.appendInterpolation(Text(verbatim: sentence.text))
                continue
            }
            var run = AttributedString(sentence.text)
            if !revealed { run.link = URL(string: "\(Self.scheme):\(index)") }
            let state = mark(sentence.id)
            // Рамка предложения нужна прокрутке к выбранному с клавиатуры — её снимает рендерер из вёрстки.
            var text = Text(run).customAttribute(SentenceAnchor(id: sentence.id))
            // Пунктир под нажимаемым предложением, как `text-decoration: underline dotted` веба, — рисует
            // `SentenceTextRenderer` со своим отступом от строки: подчёркивание `Text` ложится на хвосты букв.
            if !revealed { text = text.customAttribute(SentenceLink()) }
            interpolation.appendInterpolation(
                state.map { text.customAttribute(SentenceMark(index: index, state: $0)) } ?? text)
            if revealed, let state, state != .selected {
                // «верное» / «ваше» — внутри рамки своего предложения, как `sentenceMark` внутри кнопки веба: иначе
                // подпись ближе к рамке соседнего и не понять, к какому она относится.
                let label = state == .wrong ? String("ваше", locale: chrome) : String("верное", locale: chrome)
                interpolation.appendInterpolation(
                    Text(verbatim: "\u{00A0}" + label + "\u{00A0}").font(.gp(type.caption, scale: textScale))
                        .fontWeight(.semibold)
                        .foregroundStyle(state == .wrong ? Color(.wrong) : Color(.right))
                        .customAttribute(SentenceMark(index: index, state: state)))
            }
        }
        return Text(LocalizedStringKey(stringInterpolation: interpolation))
    }

    private static func sentence(_ url: URL, in paragraph: Components.Schemas.PassageParagraph) -> String? {
        guard let index = Int(url.absoluteString.dropFirst(scheme.count + 1)),
            paragraph.sentences.indices.contains(index)
        else { return nil }
        return paragraph.sentences[index].id
    }
}

/// Нажимаемое предложение до проверки: под ним пунктир.
struct SentenceLink: TextAttribute {}

/// Предложение выбора: по этому атрибуту рендерер записывает его рамку в `SentenceFrames`.
struct SentenceAnchor: TextAttribute {
    let id: String
}

/// Где предложения выбора в прокручиваемом содержимом сессии: рамки строк каждого предложения из настоящей вёрстки
/// (`SentenceTextRenderer`), начала абзацев, смещение и высота прокрутки. По ним стрелки докручивают текст, только когда
/// выбранное предложение ушло за край, и ровно настолько, чтобы оно встало с полем. Рамки привязаны к вопросу: рамки
/// прошлого вопроса не годятся, а если рамок нового ещё нет, запрос ждёт их и прокручивает, когда они придут
/// (`whenReady`). Пишется при отрисовке и прокрутке, читается по нажатию клавиши — без наблюдения SwiftUI, чтобы
/// прокрутка не перестраивала экран.
final class SentenceFrames: Sendable {
    static let space = "session.scroll"

    enum Need: Equatable {
        /// Рамки этого предложения в этом вопросе ещё нет.
        case unknown
        case visible
        /// Новое смещение прокрутки по вертикали.
        case scroll(CGFloat)
    }

    private struct State {
        var question: String?
        var rects: [String: (paragraph: Int, rect: CGRect)] = [:]
        var origins: [Int: CGPoint] = [:]
        var offset: CGFloat = 0
        var height: CGFloat = 0
        var pending: (question: String, sentence: String, margin: CGFloat)?
        /// Номер последнего запроса: прокрутка, ушедшая в очередь главного актора, выполняется, только если после неё
        /// не было ни нового запроса, ни смены вопроса или выбора.
        var serial = 0
        /// К какому предложению идёт прокрутка, уже поставленная в очередь главного актора.
        var firing: String?
        var ready: (@MainActor @Sendable (CGFloat) -> Void)?
    }

    /// Отметка выбранного рисуется шире строки (подложка на `GPSpace.s2` и обводка): видимость и прокрутка считаются по
    /// ней, иначе у самого края обводка выбранного ответа обрезалась бы без докрутки.
    static let markOutset = GPSpace.s2 + GPSize.hairline
    private let state = Mutex(State())

    func record(_ rects: [String: CGRect], paragraph: Int, question: String) {
        fire(
            state.withLock { state in
                Self.switchTo(question, in: &state)
                for (id, rect) in rects { state.rects[id] = (paragraph, rect) }
                return Self.takePending(&state)
            })
    }

    func place(paragraph: Int, at origin: CGPoint, question: String) {
        fire(
            state.withLock { state in
                Self.switchTo(question, in: &state)
                state.origins[paragraph] = origin
                return Self.takePending(&state)
            })
    }

    /// Смещение прокрутки по вертикали (в координатах содержимого).
    func scroll(to offset: CGFloat) {
        state.withLock { $0.offset = offset }
    }

    /// Высота окна прокрутки. Отдельно от смещения: видимая часть из `onScrollGeometryChange` не обновлялась при смене
    /// размера окна (проверено на macOS 27), а размер вида приходит надёжно.
    func resize(_ height: CGFloat) {
        fire(
            state.withLock { state in
                state.height = height
                return Self.takePending(&state)
            })
    }

    /// Куда прокручивать, когда рамки придут после нажатия.
    func whenReady(_ action: @escaping @MainActor @Sendable (CGFloat) -> Void) {
        state.withLock { $0.ready = action }
    }

    func need(_ sentence: String, question: String, margin: CGFloat) -> Need {
        state.withLock { Self.need(sentence, question: question, margin: margin, in: $0) }
    }

    /// Выбор сменился не стрелкой (касание, другой вопрос): ожидающий запрос к другому предложению больше не нужен.
    func cancel(unless sentence: String?) {
        state.withLock { state in
            guard let target = state.pending?.sentence ?? state.firing, target != sentence else { return }
            state.pending = nil
            state.firing = nil
            state.serial += 1
        }
    }

    /// Смещение для прокрутки сейчас; nil — прокручивать не нужно или рамок ещё нет (тогда запрос ждёт их).
    func request(_ sentence: String, question: String, margin: CGFloat) -> CGFloat? {
        state.withLock { state in
            state.pending = nil
            state.firing = nil
            state.serial += 1
            switch Self.need(sentence, question: question, margin: margin, in: state) {
            case .visible: return nil
            case let .scroll(offset): return offset
            case .unknown:
                state.pending = (question, sentence, margin)
                return nil
            }
        }
    }

    /// Новый вопрос открывается сверху (сессия ставит прокрутку в начало): прежнее смещение к нему не относится, а
    /// запрос к прошлому вопросу отменяется.
    private static func switchTo(_ question: String, in state: inout State) {
        guard state.question != question else { return }
        state.question = question
        state.rects = [:]
        state.origins = [:]
        state.offset = 0
        // Запрос, сделанный уже для этого вопроса до его первой отрисовки, остаётся ждать рамок.
        if state.pending?.question != question { state.pending = nil }
        state.serial += 1
    }

    /// Видно целиком — не трогать; иначе поле у края — сколько позволяет свободное место, чтобы предложение, которое
    /// помещается в окно, после прокрутки было видно полностью; выше окна — встаёт началом.
    private static func need(_ sentence: String, question: String, margin: CGFloat, in state: State) -> Need {
        guard state.question == question, let entry = state.rects[sentence],
            let origin = state.origins[entry.paragraph], state.height > 0
        else { return .unknown }
        let rect = entry.rect.offsetBy(dx: origin.x, dy: origin.y).insetBy(dx: 0, dy: -markOutset)
        let top = state.offset
        let bottom = state.offset + state.height
        if rect.minY >= top && rect.maxY <= bottom { return .visible }
        // Выше окна предложение и так обрежется — поле оставляет его начало не у самого края.
        let room = rect.height <= state.height ? min(margin, (state.height - rect.height) / 2) : margin
        if rect.minY < top { return .scroll(max(0, rect.minY - room)) }
        return .scroll(min(rect.minY - room, rect.maxY + room - state.height))
    }

    private typealias Ready = (offset: CGFloat, serial: Int, action: @MainActor @Sendable (CGFloat) -> Void)

    private static func takePending(_ state: inout State) -> Ready? {
        guard let pending = state.pending else { return nil }
        switch need(pending.sentence, question: pending.question, margin: pending.margin, in: state) {
        case .unknown: return nil
        case .visible:
            state.pending = nil
            return nil
        case let .scroll(offset):
            state.pending = nil
            state.firing = pending.sentence
            return state.ready.map { (offset, state.serial, $0) }
        }
    }

    private func fire(_ ready: Ready?) {
        guard let ready else { return }
        Task { @MainActor in
            // Пока задача ждала главного актора, человек мог выбрать другое предложение или уйти с вопроса.
            guard self.state.withLock({ $0.serial == ready.serial }) else { return }
            ready.action(ready.offset)
        }
    }
}

/// Отметка предложения в выборе предложения: выбранное — подложка маркера и тонкая рамка цвета текста; после проверки —
/// рамка верного, неверного или пунктир пропущенного верного (`.sentence` веба).
struct SentenceMark: TextAttribute {
    enum State: Hashable { case selected, correct, missed, wrong }
    /// Номер предложения в абзаце: соседние предложения с одной отметкой — разные рамки.
    let index: Int
    let state: State
}

struct SentenceTextRenderer: TextRenderer {
    var frames: SentenceFrames?
    var paragraph = 0
    var question = ""

    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        if let frames {
            var rects: [String: CGRect] = [:]
            for line in layout {
                for run in line {
                    guard let anchor = run[SentenceAnchor.self] else { continue }
                    let rect = run.typographicBounds.rect
                    rects[anchor.id] = rects[anchor.id].map { $0.union(rect) } ?? rect
                }
            }
            frames.record(rects, paragraph: paragraph, question: question)
        }
        // Сначала все отметки, затем текст: подложка не ложится поверх букв соседней строки.
        for line in layout {
            var current: (mark: SentenceMark, rect: CGRect)?
            for run in line {
                let rect = run.typographicBounds.rect
                if let mark = run[SentenceMark.self] {
                    if let open = current, open.mark.index == mark.index {
                        current = (mark, open.rect.union(rect))
                    } else {
                        if let open = current { Self.draw(open.mark, open.rect, in: &ctx) }
                        current = (mark, rect)
                    }
                } else if let open = current {
                    Self.draw(open.mark, open.rect, in: &ctx)
                    current = nil
                }
            }
            if let open = current { Self.draw(open.mark, open.rect, in: &ctx) }
        }
        for line in layout {
            var link: (rect: CGRect, baseline: CGFloat)?
            for run in line {
                guard run[SentenceLink.self] != nil else {
                    if let open = link { Self.dots(open.rect, baseline: open.baseline, in: &ctx) }
                    link = nil
                    continue
                }
                let bounds = run.typographicBounds
                link = link.map { ($0.rect.union(bounds.rect), $0.baseline) } ?? (bounds.rect, bounds.origin.y)
            }
            if let open = link { Self.dots(open.rect, baseline: open.baseline, in: &ctx) }
            for run in line { ctx.draw(run) }
        }
    }

    /// Пунктир на `GPSpace.s4` под базовой линией, как `text-underline-offset` веба: ниже хвостов букв.
    private static func dots(_ rect: CGRect, baseline: CGFloat, in ctx: inout GraphicsContext) {
        let y = baseline + GPSpace.s4
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: y))
        path.addLine(to: CGPoint(x: rect.maxX, y: y))
        let width = GPSize.hairline * 1.5
        ctx.stroke(
            path, with: .color(Color(.lineStrong)),
            style: StrokeStyle(lineWidth: width, lineCap: .round, dash: [0, width * 2]))
    }

    /// Поле над и под строкой — как `padding` у кнопки предложения на вебе, но в пределах межстрочного: рамки соседних
    /// строк не слипаются.
    private static func draw(_ mark: SentenceMark, _ rect: CGRect, in ctx: inout GraphicsContext) {
        let box = rect.insetBy(dx: -GPSize.hairline, dy: -GPSpace.s2)
        // Обводка толщиной в две линии ложится по контуру box и выходит за него на одну — это `SentenceFrames.markOutset`.
        let shape = Path(roundedRect: box, cornerRadius: GPRadius.s)
        let thick = GPSize.hairline * 2
        switch mark.state {
        case .selected:
            ctx.fill(shape, with: .color(Color(.highlight)))
            ctx.stroke(shape, with: .color(Color(.text)), lineWidth: GPSize.hairline)
        case .correct: ctx.stroke(shape, with: .color(Color(.right)), lineWidth: thick)
        case .wrong: ctx.stroke(shape, with: .color(Color(.wrong)), lineWidth: thick)
        case .missed:
            ctx.stroke(shape, with: .color(Color(.right)), style: StrokeStyle(lineWidth: thick, dash: [GPSpace.s6]))
        }
    }
}

/// Задание к тексту (R7, `PassageQuestion` веба). Узко — вкладки «Текст» и «Вопрос», у каждой своя прокрутка, и обе
/// остаются на экране: переключение не сбрасывает место чтения. Широко (≥ 900) — две колонки: текст слева, вопрос и
/// разбор справа, каждая листается сама. Вкладка при открытии — «Текст» у первого вопроса этого текста в тренировке,
/// иначе «Вопрос» (и у уже проверенного). После «Проверить» на вкладке «Текст» — переход на «Вопрос» с вердиктом
/// (решение Даши 15.12.2026; так делает Android, веб выровнять задачей).
struct PassageQuestionLayout<Content: View>: View {
    enum Tab: Hashable { case text, question }

    let question: Question
    let first: Bool
    let wide: Bool
    let revealed: Bool
    /// Сброс прокрутки вопроса при смене задания; текст того же отрывка своё место держит.
    let questionID: AnyHashable
    @ViewBuilder let content: () -> Content
    @State private var tab: Tab
    /// Боковые поля — внутри прокрутки: полоса прокрутки у края экрана, а не поверх текста, и свайп с поля листает.
    private let gutter = GPLayout.gutter

    init(
        question: Question, first: Bool, wide: Bool, revealed: Bool, questionID: AnyHashable,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.question = question
        self.first = first
        self.wide = wide
        self.revealed = revealed
        self.questionID = questionID
        self.content = content
        // Уже проверенный вопрос открывается на вердикте: текст прочитан, важнее ответ.
        _tab = State(initialValue: first && !revealed ? .text : .question)
    }

    var body: some View {
        Group {
            if wide {
                GeometryReader { geometry in
                    // Колонки 1,1 : 1, как `grid-template-columns` у `.rc` веба; внешние поля — у каждой колонки
                    // внутри её прокрутки.
                    let width = max(0, geometry.size.width - GPSpace.s48 - gutter * 2)
                    HStack(alignment: .top, spacing: GPSpace.s48) {
                        passagePanel(edges: .leading).frame(width: width * 1.1 / 2.1 + gutter)
                        questionPanel(edges: .trailing).frame(width: width / 2.1 + gutter)
                    }
                }
            } else {
                VStack(spacing: GPSpace.s12) {
                    ChoiceSegments(
                        label: "Текст или вопрос",
                        options: [(Tab.text, String(interface: "Текст")), (Tab.question, String(interface: "Вопрос"))],
                        selected: tab, fills: true, id: "passage.tabs",
                        optionIDs: ["passage.tab.text", "passage.tab.question"]
                    ) { tab = $0 }
                    .padding(.horizontal, gutter)
                    ZStack(alignment: .top) {
                        panel(passagePanel(edges: .horizontal), shown: tab == .text)
                        panel(questionPanel(edges: .horizontal), shown: tab == .question)
                    }
                }
            }
        }
        .onChange(of: questionID) { _, _ in tab = first && !revealed ? .text : .question }
        .onChange(of: revealed) { _, revealed in if revealed { tab = .question } }
    }

    private func passagePanel(edges: Edge.Set) -> some View {
        ScrollView {
            PassageText(question: question).padding(.vertical, GPSpace.s20).padding(edges, gutter)
        }
        .scrollBounceBehavior(.basedOnSize).accessibilityIdentifier("passage.text")
    }

    private func questionPanel(edges: Edge.Set) -> some View {
        ScrollView {
            content().padding(.vertical, GPSpace.s20).padding(edges, gutter)
        }
        .scrollBounceBehavior(.basedOnSize).id(questionID).accessibilityIdentifier("session.content")
    }

    /// Скрытая вкладка остаётся в иерархии (место чтения цело), но не видна, не нажимается и не слышна диктору.
    private func panel(_ view: some View, shown: Bool) -> some View {
        view.opacity(shown ? 1 : 0).allowsHitTesting(shown).accessibilityHidden(!shown)
    }
}
