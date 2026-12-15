import GPAPI
import SwiftUI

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
    @Environment(\.gpType) private var type
    @Environment(\.textScale) private var textScale

    private static let scheme = "gp-sentence"
    private var paragraphs: [Components.Schemas.PassageParagraph] { question.passage?.paragraphs ?? [] }
    private var selectable: Bool { onSelect != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: GPSpace.s14) {
            ForEach(Array(paragraphs.enumerated()), id: \.offset) { index, paragraph in
                VStack(alignment: .leading, spacing: GPSpace.s4) {
                    Text("Абзац \(index + 1)").gpText(\.caption).fontWeight(.semibold).foregroundStyle(Color(.text3))
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("passage.paragraph.\(index)")
                    sentences(paragraph)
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

    @ViewBuilder private func sentences(_ paragraph: Components.Schemas.PassageParagraph) -> some View {
        let text = paragraphText(paragraph).modifier(GPTextModifier(passageStyle))
            .foregroundStyle(Color(.text)).fixedSize(horizontal: false, vertical: true)
        if selectable {
            text.textRenderer(SentenceTextRenderer())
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
        case .selected: String(interface: "Выбрано")
        case .correct: String(interface: "верное, ваш ответ")
        case .missed: String(interface: "верное")
        case .wrong: String(interface: "ваш ответ")
        case nil: revealed ? "" : String(interface: "Не выбрано")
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
            if !revealed {
                run.link = URL(string: "\(Self.scheme):\(index)")
                // Пунктир под нажимаемым предложением, как `text-decoration: underline dotted` веба.
                run.underlineStyle = Text.LineStyle(pattern: .dot, color: Color(.lineStrong))
            }
            let state = mark(sentence.id)
            let text = Text(run)
            interpolation.appendInterpolation(
                state.map { text.customAttribute(SentenceMark(index: index, state: $0)) } ?? text)
            if revealed, let state, state != .selected {
                // «верное» / «ваше» после предложения (`sentenceMark` веба) — на языке интерфейса.
                let label = state == .wrong ? String(interface: "ваше") : String(interface: "верное")
                interpolation.appendInterpolation(
                    Text(verbatim: "\u{00A0}\u{00A0}" + label).font(.gp(type.caption, scale: textScale)).fontWeight(
                        .semibold
                    )
                    .foregroundStyle(state == .wrong ? Color(.wrong) : Color(.right)))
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

/// Отметка предложения в выборе предложения: выбранное — подложка маркера и тонкая рамка цвета текста; после проверки —
/// рамка верного, неверного или пунктир пропущенного верного (`.sentence` веба).
struct SentenceMark: TextAttribute {
    enum State: Hashable { case selected, correct, missed, wrong }
    /// Номер предложения в абзаце: соседние предложения с одной отметкой — разные рамки.
    let index: Int
    let state: State
}

struct SentenceTextRenderer: TextRenderer {
    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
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
            for run in line { ctx.draw(run) }
        }
    }

    /// Поле над и под строкой — как `padding` у кнопки предложения на вебе, но в пределах межстрочного: рамки соседних
    /// строк не слипаются.
    private static func draw(_ mark: SentenceMark, _ rect: CGRect, in ctx: inout GraphicsContext) {
        let box = rect.insetBy(dx: -GPSpace.s2, dy: -GPSpace.s2)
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
                    // Колонки 1,1 : 1, как `grid-template-columns` у `.rc` веба.
                    let width = max(0, geometry.size.width - GPSpace.s48)
                    HStack(alignment: .top, spacing: GPSpace.s48) {
                        passagePanel.frame(width: width * 1.1 / 2.1)
                        questionPanel.frame(width: width / 2.1)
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
                    ZStack(alignment: .top) {
                        panel(passagePanel, shown: tab == .text)
                        panel(questionPanel, shown: tab == .question)
                    }
                }
            }
        }
        .onChange(of: questionID) { _, _ in tab = first ? .text : .question }
        .onChange(of: revealed) { _, revealed in if revealed { tab = .question } }
    }

    private var passagePanel: some View {
        ScrollView {
            PassageText(question: question).padding(.vertical, GPSpace.s20)
        }
        .scrollBounceBehavior(.basedOnSize).accessibilityIdentifier("passage.text")
    }

    private var questionPanel: some View {
        ScrollView {
            content().padding(.vertical, GPSpace.s20)
        }
        .scrollBounceBehavior(.basedOnSize).id(questionID).accessibilityIdentifier("session.content")
    }

    /// Скрытая вкладка остаётся в иерархии (место чтения цело), но не видна, не нажимается и не слышна диктору.
    private func panel(_ view: some View, shown: Bool) -> some View {
        view.opacity(shown ? 1 : 0).allowsHitTesting(shown).accessibilityHidden(!shown)
    }
}
