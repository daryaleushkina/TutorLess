import GPAPI
import SwiftUI

/// X10, вариант Б «Пометки на тексте» (выбор Даши 10.12.2026): сверху три совета с номерами, под ними полоса,
/// ниже — текст ученика с теми же номерами. От 900 pt — рукопись с полями: слева советы и полоса, справа текст.
struct EssayReviewView: View {
    let session: EssaySession
    let onDone: () -> Void
    @Environment(\.gpWideLayout) private var wide

    var body: some View {
        VStack(spacing: 0) {
            if let problem = session.deleteProblem {
                // Отказ удаления — под шапкой, по краю колонок ниже.
                EssayDeleteNotice(problem: problem).padding(.top, GPSpace.s8)
                    .padding(.horizontal, wide ? GPLayout.gutterWide : GPLayout.gutter)
                    .frame(maxWidth: wide ? .infinity : GPLayout.contentMax).frame(maxWidth: .infinity)
            }
            if let evaluation = session.evaluation {
                EssayColumns(wide: wide) {
                    tips(evaluation)
                    EssayScoreCard(band: evaluation.band)
                    meta(evaluation)
                    if let rewrites = session.essay?.rewrites, !rewrites.isEmpty { list(rewrites) }
                } paper: {
                    EssayPaper {
                        Text("номер в\u{00A0}кружке\u{00A0}— номер совета")
                    } content: {
                        ForEach(Array(session.scoredParagraphs.enumerated()), id: \.offset) { index, text in
                            EssayParagraphRow(number: index + 1) {
                                EssayMarkedText(paragraph: text, marks: marks(evaluation, index))
                            }
                        }
                    }
                }
            }
            EssayBottomBar {
                if session.canRewrite {
                    Button("Готово", action: onDone).buttonStyle(SecondaryCapsuleStyle()).accessibilityIdentifier(
                        "essay.done")
                    Button("Переписать абзац", action: session.startRewrite).buttonStyle(PrimaryCapsuleStyle())
                        .accessibilityIdentifier("essay.rewrite")
                } else {
                    Button("Готово", action: onDone).buttonStyle(PrimaryCapsuleStyle()).accessibilityIdentifier(
                        "essay.done")
                }
            }
            // Пока эссе удаляется, «Готово» не закрывает его, как и «Закрыть» в шапке, а правка абзаца не начинается.
            .disabled(session.deleting)
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("essay.review")
    }

    private func marks(_ evaluation: EssayEvaluation, _ paragraph: Int) -> [EssayMarkedText.Mark] {
        evaluation.tips.enumerated().filter { $0.element.paragraph == paragraph }.map {
            .init(number: $0.offset + 1, quote: $0.element.quote)
        }
    }

    private func tips(_ evaluation: EssayEvaluation) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(evaluation.tips.count == 3 ? "Три совета" : "Советы").gpText(wide ? \.examTitleWide : \.h2)
                .accessibilityAddTraits(.isHeader).padding(.bottom, GPSpace.s4)
            ForEach(Array(evaluation.tips.enumerated()), id: \.offset) { index, tip in
                if index > 0 { Divider().overlay(Color(.line)) }
                EssayTipRow(number: index + 1, tip: tip).accessibilityIdentifier("essay.tip.\(index)")
            }
        }
    }

    private func meta(_ evaluation: EssayEvaluation) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s6) {
            if let minutes = session.overTimeMinutes {
                HStack(spacing: GPSpace.s6) {
                    Image(systemName: "clock").foregroundStyle(Color(.essayInk)).accessibilityHidden(true)
                    Text("Писали \(minutes) минут\u{00A0}— дольше 30").foregroundStyle(Color(.text2))
                }
                .accessibilityElement(children: .combine).accessibilityIdentifier("essay.overtime")
            }
            EssayQuotaNote(quota: session.essays.quota, kind: .left).multilineTextAlignment(.leading)
        }
        .gpText(\.caption).padding(.horizontal, GPSpace.s2)
    }

    /// Проверенные после оценки абзацы: «было — стало» можно открыть снова из «Моих эссе».
    private func list(_ rewrites: [EssayRewrite]) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s8) {
            Text("Переписанные абзацы").gpText(\.eyebrow).foregroundStyle(Color(.text3))
            ForEach(Array(rewrites.enumerated()), id: \.element.id) { index, rewrite in
                Button {
                    session.show(rewrite)
                } label: {
                    HStack(spacing: GPSpace.s12) {
                        Text("Абзац \(rewrite.paragraph + 1)").gpText(\.sectionName)
                        Spacer(minLength: GPSpace.s8)
                        EssayVerdict(applied: rewrite.applied)
                        Image(systemName: "chevron.forward").foregroundStyle(Color(.text3)).accessibilityHidden(true)
                    }
                    .padding(GPSpace.s12).surface().contentShape(Rectangle())
                }
                .buttonStyle(PressScaleStyle()).accessibilityIdentifier("essay.rewrites.\(index)")
            }
        }
    }
}

/// Колонки X10 Б: на узком экране — одна лента, от 900 pt — поля слева и лист справа, каждая колонка листается сама.
private struct EssayColumns<Side: View, Paper: View>: View {
    let wide: Bool
    @ViewBuilder let side: Side
    @ViewBuilder let paper: Paper

    var body: some View {
        if wide {
            HStack(alignment: .top, spacing: GPSpace.s40) {
                ScrollView {
                    VStack(alignment: .leading, spacing: GPSpace.s20) { side }.padding(.vertical, GPSpace.s8)
                }
                .frame(width: GPLayout.authColumnMax)
                ScrollView { paper.padding(.vertical, GPSpace.s8) }
            }
            .padding(.horizontal, GPLayout.gutterWide).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: GPSpace.s20) {
                    side
                    paper
                }
                .padding(GPLayout.gutter).frame(maxWidth: GPLayout.contentMax).frame(maxWidth: .infinity)
            }
        }
    }
}

/// Лист с текстом ученика: «Ваш текст» и подпись справа, абзацы с номерами на полях.
private struct EssayPaper<Legend: View, Content: View>: View {
    @ViewBuilder let legend: Legend
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: GPSpace.s12) {
            HStack(alignment: .firstTextBaseline, spacing: GPSpace.s8) {
                Text("Ваш текст").gpText(\.eyebrow).foregroundStyle(Color(.text3)).accessibilityAddTraits(.isHeader)
                Spacer(minLength: GPSpace.s8)
                legend.gpText(\.caption).foregroundStyle(Color(.text3)).multilineTextAlignment(.trailing)
            }
            content
        }
        .padding(GPSpace.s16).frame(maxWidth: .infinity, alignment: .leading).surface()
        .accessibilityElement(children: .contain).accessibilityIdentifier("essay.paper")
    }
}

/// Абзац с номером на полях — тем же, что в «абзац N» у совета.
private struct EssayParagraphRow<Content: View>: View {
    let number: Int
    @ViewBuilder let content: Content

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: GPSpace.s8) {
            Text(verbatim: "\(number)").gpText(\.caption).foregroundStyle(Color(.text3)).monospacedDigit()
                .frame(minWidth: GPSpace.s16, alignment: .leading).accessibilityHidden(true)
            content.frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// Абзац с пометками советов: цитата подсвечена, за ней — кружок с номером совета. Пометки могут пересекаться
/// (два совета об одном месте) — подсветка общая, номера встают в конце каждой цитаты.
struct EssayMarkedText: View {
    struct Mark: Equatable {
        let number: Int
        let quote: String
    }
    let paragraph: String
    let marks: [Mark]
    @Environment(\.locale) private var locale

    var body: some View {
        Text(Self.attributed(paragraph, marks: marks)).gpText(\.explainBody).fixedSize(
            horizontal: false, vertical: true
        )
        .environment(\.locale, Locale(identifier: "en"))
        // Диктор читает номер словами «совет 1», а не знак «❶».
        .accessibilityLabel(Text(verbatim: Self.spoken(paragraph, marks: marks, locale: locale)))
    }

    /// Куски абзаца: подсветка цитат и после каждой — номер совета (`badge` для экрана, `spoken` для диктора).
    private static func pieces(_ paragraph: String, marks: [Mark]) -> [(text: Substring, marked: Bool, after: [Int])] {
        let found = marks.compactMap { mark in EssayText.quoteRange(mark.quote, in: paragraph).map { (mark, $0) } }
        var cuts = Set([paragraph.startIndex, paragraph.endIndex])
        for (_, range) in found {
            cuts.insert(range.lowerBound)
            cuts.insert(range.upperBound)
        }
        let ordered = cuts.sorted()
        var out = zip(ordered, ordered.dropFirst()).map { start, end in
            (
                text: paragraph[start..<end],
                marked: found.contains { $0.1.lowerBound <= start && end <= $0.1.upperBound },
                after: found.filter { $0.1.upperBound == end }.map(\.0.number).sorted()
            )
        }
        // Цитату не нашли (пробелы схлопнулись): номер — в конце абзаца, совет всё равно привязан к нему.
        let missing = marks.filter { mark in !found.contains { $0.0 == mark } }.map(\.number)
        if !missing.isEmpty { out.append((text: "", marked: false, after: missing)) }
        return out
    }

    static func attributed(_ paragraph: String, marks: [Mark]) -> AttributedString {
        var text = AttributedString()
        for part in pieces(paragraph, marks: marks) {
            var piece = AttributedString(part.text)
            if part.marked {
                piece.backgroundColor = Color(.essaySoft)
                piece.underlineStyle = Text.LineStyle(pattern: .solid, color: Color(.essay))
            }
            text.append(piece)
            for number in part.after { text.append(badge(number)) }
        }
        return text
    }

    /// Текст для диктора: «… as simple gain (совет 3): …» на языке интерфейса.
    static func spoken(_ paragraph: String, marks: [Mark], locale: Locale) -> String {
        pieces(paragraph, marks: marks).map { part in
            part.text + part.after.map { " (" + String(localized: "совет \($0)", locale: locale) + ")" }.joined()
        }.joined()
    }

    /// Номер совета — знак «❶» цвета эссе: одна строка текста переносится и читается целиком, без картинок внутри.
    static func badge(_ number: Int) -> AttributedString {
        let digit = Unicode.Scalar(0x2775 + min(max(number, 1), 10)).map { String(Character($0)) } ?? "\(number)"
        var badge = AttributedString("\u{00A0}" + digit)
        badge.foregroundColor = Color(.essay)
        return badge
    }
}

/// Совет: номер в кружке, вид и «абзац N», заголовок, цитата, текст и у совета о языке — «Ещё N мест — найдите сами».
private struct EssayTipRow: View {
    let number: Int
    let tip: EssayTip

    var body: some View {
        HStack(alignment: .top, spacing: GPSpace.s12) {
            EssayMarker(number: number, spoken: true)
            VStack(alignment: .leading, spacing: GPSpace.s4) {
                Text("\(Text(Self.kind(tip.kind))) · абзац\u{00A0}\(tip.paragraph + 1)").gpText(\.eyebrow)
                    .foregroundStyle(Color(.text3))
                Text(verbatim: tip.title).gpText(\.h3)
                Text(verbatim: "“\(tip.quote)”").gpText(\.meta).foregroundStyle(Color(.essayInk)).lineLimit(3)
                    .environment(\.locale, Locale(identifier: "en"))
                Text(verbatim: tip.body).gpText(\.meta).foregroundStyle(Color(.text2))
                if tip.more > 0 {
                    HStack(spacing: GPSpace.s6) {
                        Image(systemName: "magnifyingglass").accessibilityHidden(true)
                        Text("Ещё \(tip.more) мест\u{00A0}— найдите сами")
                    }
                    .gpText(\.eyebrow).foregroundStyle(Color(.essayInk)).padding(.top, GPSpace.s2)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, GPSpace.s14).accessibilityElement(children: .combine)
    }

    static func kind(_ kind: Components.Schemas.EssayTipKind) -> LocalizedStringKey {
        switch kind {
        case .argument: "Аргумент"
        case .coherence: "Связность"
        case .language: "Язык"
        }
    }
}

/// Номер совета в кружке. Диктор читает его «Совет 1» там, где номер больше нигде не назван (строка совета).
private struct EssayMarker: View {
    let number: Int
    var spoken = false
    var body: some View {
        Text(verbatim: "\(number)").gpText(\.caption).fontWeight(.semibold).foregroundStyle(Color(.bg))
            .frame(width: GPSpace.s28, height: GPSpace.s28).background(Color(.essay), in: Circle())
            .accessibilityLabel(Text("Совет \(number)")).accessibilityHidden(!spoken)
    }
}

/// Полоса «примерно 3,5–4,5 · ближе к 4» на шкале 0–6 и «Тренировочная оценка, не балл ETS» (решение Даши 08.12.2026).
private struct EssayScoreCard: View {
    let band: EssayBand
    @Environment(\.locale) private var locale

    var body: some View {
        VStack(alignment: .leading, spacing: GPSpace.s10) {
            Text("Оценка").gpText(\.eyebrow).foregroundStyle(Color(.text3))
            // «примерно 3,5–4,5 · ближе к 4» одной строкой по базовой линии; при крупном тексте — столбиком.
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: GPSpace.s10) { scoreParts }
                VStack(alignment: .leading, spacing: GPSpace.s4) { scoreParts }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(
                Text(
                    "Оценка примерно от \(EssayText.score(band.low, locale: locale)) до \(EssayText.score(band.high, locale: locale)) из 6, ближе к \(EssayText.score(band.nearest, locale: locale))"
                )
            )
            .accessibilityIdentifier("essay.band")
            EssayBandBar(band: band)
            Text("Тренировочная оценка, не\u{00A0}балл ETS").gpText(\.caption).foregroundStyle(Color(.text3))
        }
        .padding(GPSpace.s16).frame(maxWidth: .infinity, alignment: .leading).surface()
    }
}

extension EssayScoreCard {
    @ViewBuilder fileprivate var scoreParts: some View {
        Text("примерно").gpText(\.meta).foregroundStyle(Color(.text2))
        Text(verbatim: EssayText.range(band, locale: locale)).gpText(\.scoreNum).monospacedDigit()
        Text(
            "ближе к \(Text(verbatim: EssayText.score(band.nearest, locale: locale)).fontWeight(.semibold).foregroundStyle(Color(.text)))"
        )
        .gpText(\.meta).foregroundStyle(Color(.text2))
    }
}

/// Шкала 0–6: отрезок — полоса, точка — «ближе к». Подписи шкалы обязательны: без них полосу читают по-разному.
private struct EssayBandBar: View {
    let band: EssayBand

    var body: some View {
        VStack(spacing: GPSpace.s6) {
            Canvas { context, size in
                let unit = size.width / 6
                let mid = size.height / 2
                let track = CGRect(x: 0, y: mid - GPSpace.s2, width: size.width, height: GPSpace.s4)
                context.fill(Path(roundedRect: track, cornerRadius: GPSpace.s2), with: .color(Color(.surface3)))
                let range = CGRect(
                    x: unit * band.low, y: 0, width: max(unit * (band.high - band.low), GPSpace.s16),
                    height: size.height)
                let capsule = Path(roundedRect: range, cornerRadius: size.height / 2)
                context.fill(capsule, with: .color(Color(.essaySoft)))
                context.stroke(capsule, with: .color(Color(.essay)), lineWidth: GPSpace.s2)
                let dot = CGRect(
                    x: unit * band.nearest - GPSpace.s10 / 2, y: mid - GPSpace.s10 / 2, width: GPSpace.s10,
                    height: GPSpace.s10)
                context.fill(Path(ellipseIn: dot), with: .color(Color(.essay)))
            }
            .frame(height: GPSpace.s16)
            HStack(spacing: 0) {
                ForEach(0...6, id: \.self) { value in
                    Text(verbatim: "\(value)").gpText(\.caption).foregroundStyle(Color(.text3)).monospacedDigit()
                    if value < 6 { Spacer(minLength: 0) }
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// «Совет учтён», «Частично», «Пока нет» — пометка `applied` проверки абзаца.
struct EssayVerdict: View {
    let applied: Components.Schemas.EssayRewriteApplied

    var body: some View {
        HStack(spacing: GPSpace.s6) {
            Image(systemName: symbol).accessibilityHidden(true)
            Text(label)
        }
        .gpText(\.action).foregroundStyle(ink)
        .padding(.horizontal, GPSpace.s12).padding(.vertical, GPSpace.s4)
        .background(soft, in: Capsule())
        .fixedSize()
    }

    private var label: LocalizedStringKey {
        switch applied {
        case .yes: "Совет учтён"
        case .partly: "Частично"
        case .no: "Пока нет"
        }
    }
    private var symbol: String {
        switch applied {
        case .yes: "checkmark"
        case .partly: "circle.lefthalf.filled"
        case .no: "arrow.uturn.backward"
        }
    }
    private var ink: Color {
        switch applied {
        case .yes: Color(.right)
        case .partly: Color(.essayInk)
        case .no: Color(.text2)
        }
    }
    private var soft: Color {
        switch applied {
        case .yes: Color(.rightSoft)
        case .partly: Color(.essaySoft)
        case .no: Color(.surface2)
        }
    }
}

/// Нижняя полоса действий: на узком экране — во всю ширину, на широком — справа, как на макете.
struct EssayBottomBar<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.gpWideLayout) private var wide

    var body: some View {
        HStack(spacing: GPSpace.s10) { content }
            .frame(maxWidth: wide ? GPLayout.authColumnMax : .infinity)
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.horizontal, wide ? GPLayout.gutterWide : GPLayout.gutter)
            .frame(maxWidth: wide ? .infinity : GPLayout.contentMax)
            .padding(.vertical, GPSpace.s12).frame(maxWidth: .infinity)
            .background(Color(.bg))
            .overlay(alignment: .top) { Divider().overlay(Color(.line)) }
    }
}

/// Состояние 2: абзац раскрыт в поле прямо в тексте, остальные свёрнуты в строку — нажатие раскрывает любой.
struct EssayRewriteView: View {
    @Bindable var session: EssaySession
    @Environment(\.gpWideLayout) private var wide

    var body: some View {
        VStack(spacing: 0) {
            EssayColumns(wide: wide) {
                note
                Text(
                    "Правьте прямо в\u{00A0}тексте. Другой абзац\u{00A0}— нажмите на\u{00A0}него, свёрнутый раскроется."
                )
                .gpText(\.meta).foregroundStyle(Color(.text2)).fixedSize(horizontal: false, vertical: true)
            } paper: {
                EssayPaper {
                    Text("выбран абзац \(session.paragraph + 1)")
                } content: {
                    ForEach(Array(session.paragraphs.enumerated()), id: \.offset) { index, text in
                        if index == session.paragraph {
                            editor(index)
                        } else {
                            EssayCollapsedRow(number: index + 1, text: text) { session.select(index) }
                        }
                    }
                    Text("\(session.draftWords) слов в\u{00A0}абзаце").gpText(\.caption).foregroundStyle(Color(.text3))
                        .frame(maxWidth: .infinity, alignment: .trailing).accessibilityIdentifier("essay.draft.words")
                }
            }
            VStack(spacing: GPSpace.s8) {
                if let problem = session.essays.visible(session.problem) {
                    EssayProblemText(problem: problem, quota: session.essays.quota)
                        .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("essay.problem")
                }
                Button {
                    Task { await session.checkRewrite() }
                } label: {
                    Text(session.checking ? "Проверяем…" : "Проверить абзац")
                }
                .buttonStyle(PrimaryCapsuleStyle(isBusy: session.checking))
                .disabled(!session.canCheck || session.essays.quota?.remaining == 0)
                .accessibilityIdentifier("essay.check")
                // Предупреждение до нажатия: проверка тратит одну оценку из 20 (решение Даши 09.12.2026).
                EssayQuotaNote(quota: session.essays.quota, kind: .afterCheck)
            }
            .padding(.horizontal, GPLayout.gutter).padding(.vertical, GPSpace.s12)
            .frame(maxWidth: GPLayout.contentMax).frame(maxWidth: .infinity).background(Color(.bg))
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("essay.rewriting")
    }

    @ViewBuilder private var note: some View {
        if let found = session.tip(for: session.paragraph) {
            HStack(alignment: .top, spacing: GPSpace.s12) {
                EssayMarker(number: found.number)
                VStack(alignment: .leading, spacing: GPSpace.s2) {
                    Text("Совет \(found.number) · абзац\u{00A0}\(session.paragraph + 1)").gpText(\.eyebrow)
                        .foregroundStyle(Color(.text3))
                    Text(verbatim: found.tip.title).gpText(\.h3)
                    Text(verbatim: found.tip.body).gpText(\.meta).foregroundStyle(Color(.text2))
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine).accessibilityIdentifier("essay.rewrite.tip")
        } else {
            Text("Абзац \(session.paragraph + 1) без совета\u{00A0}— правьте, как считаете нужным.")
                .gpText(\.meta).foregroundStyle(Color(.text2)).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("essay.rewrite.tip")
        }
    }

    private func editor(_ index: Int) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s6) {
            Group {
                if let found = session.tip(for: index) {
                    Text("Абзац \(index + 1) · совет \(found.number) · правите сейчас")
                } else {
                    Text("Абзац \(index + 1) · правите сейчас")
                }
            }
            .gpText(\.eyebrow).foregroundStyle(Color(.accent))
            // Пока абзац проверяется, поле только для чтения: ответ меняет текст абзаца.
            TextField("Текст абзаца", text: $session.draft, axis: .vertical)
                .gpText(\.explainBody).autocorrectionDisabled().disabled(session.checking)
                .environment(\.locale, Locale(identifier: "en"))
                .accessibilityLabel(Text("Абзац \(index + 1)")).accessibilityIdentifier("essay.draft")
        }
        .padding(GPSpace.s12)
        .background(Color(.bg), in: RoundedRectangle(cornerRadius: GPRadius.m))
        .overlay(RoundedRectangle(cornerRadius: GPRadius.m).stroke(Color(.accent), lineWidth: GPSpace.s2))
    }
}

/// Свёрнутый абзац — одна строка с номером; в правке нажатие раскрывает его.
private struct EssayCollapsedRow: View {
    let number: Int
    let text: String
    var action: (() -> Void)?

    var body: some View {
        if let action {
            Button(action: action) { row }.buttonStyle(.plain).accessibilityIdentifier("essay.paragraph.\(number - 1)")
                .accessibilityLabel(Text("Абзац \(number)"))
        } else {
            row
        }
    }

    private var row: some View {
        EssayParagraphRow(number: number) {
            Text(verbatim: text).gpText(\.meta).foregroundStyle(Color(.text3)).lineLimit(1).truncationMode(.tail)
        }
        .frame(minHeight: GPSize.tapTarget).contentShape(Rectangle())
    }
}

/// Состояние 3: «было — стало» в самом абзаце, вердикт и комментарий сверху; нового балла нет.
struct EssayRewrittenView: View {
    let session: EssaySession
    let rewrite: EssayRewrite
    @Environment(\.gpWideLayout) private var wide
    @Environment(\.locale) private var locale

    var body: some View {
        VStack(spacing: 0) {
            EssayColumns(wide: wide) {
                VStack(alignment: .leading, spacing: GPSpace.s10) {
                    EssayVerdict(applied: rewrite.applied)
                    Text(verbatim: rewrite.comment).gpText(\.body).fixedSize(horizontal: false, vertical: true)
                }
                .padding(GPSpace.s16).frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.l))
                .accessibilityElement(children: .combine).accessibilityIdentifier("essay.verdict")
                if !wide { paper }
                VStack(alignment: .leading, spacing: GPSpace.s6) {
                    Text("Балл не\u{00A0}пересчитываем: это проверка совета, а\u{00A0}не\u{00A0}новая оценка.")
                        .foregroundStyle(Color(.text2))
                    EssayQuotaNote(quota: session.essays.quota, kind: .left).multilineTextAlignment(.leading)
                }
                .gpText(\.caption).fixedSize(horizontal: false, vertical: true)
            } paper: {
                if wide { paper }
            }
            EssayBottomBar {
                if session.canRewrite {
                    Button("Другой абзац", action: session.anotherParagraph).buttonStyle(SecondaryCapsuleStyle())
                        .accessibilityIdentifier("essay.another")
                }
                Button("Готово", action: session.backToReview).buttonStyle(PrimaryCapsuleStyle())
                    .accessibilityIdentifier("essay.rewritten.done")
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("essay.rewritten")
    }

    private var paper: some View {
        EssayPaper {
            HStack(spacing: GPSpace.s8) {
                Text(Self.marked(String(localized: "было", locale: locale), removed: true))
                Text(Self.marked(String(localized: "стало", locale: locale), removed: false))
            }
            .accessibilityHidden(true)
        } content: {
            ForEach(Array(session.paragraphs.enumerated()), id: \.offset) { index, text in
                if index == rewrite.paragraph {
                    EssayParagraphRow(number: index + 1) {
                        diff.gpText(\.explainBody).fixedSize(horizontal: false, vertical: true)
                            .environment(\.locale, Locale(identifier: "en"))
                            .accessibilityLabel(Text("Было: \(rewrite.before) Стало: \(rewrite.after)"))
                            .accessibilityIdentifier("essay.diff")
                    }
                } else {
                    EssayCollapsedRow(number: index + 1, text: text)
                }
            }
        }
    }

    /// Убранное зачёркнуто, добавленное подчёркнуто и в полный цвет: цвет — не единственный признак.
    private var diff: Text {
        var text = AttributedString()
        for change in EssayText.diff(rewrite.before, rewrite.after) {
            switch change {
            case let .same(value):
                var piece = AttributedString(value)
                piece.foregroundColor = Color(.text2)
                text.append(piece)
            case let .removed(value): text.append(Self.marked(value, removed: true))
            case let .added(value):
                // Убранное и добавленное подряд — через пробел: иначе «buses.This» читается одним словом.
                if let last = text.characters.last, !last.isWhitespace { text.append(AttributedString(" ")) }
                text.append(Self.marked(value, removed: false))
            }
        }
        return Text(text)
    }

    private static func marked(_ value: String, removed: Bool) -> AttributedString {
        var piece = AttributedString(value)
        if removed {
            piece.foregroundColor = Color(.text2)
            piece.backgroundColor = Color(.wrongSoft)
            piece.strikethroughStyle = Text.LineStyle(pattern: .solid, color: Color(.wrong))
        } else {
            piece.foregroundColor = Color(.text)
            piece.backgroundColor = Color(.rightSoft)
            piece.underlineStyle = Text.LineStyle(pattern: .solid, color: Color(.right))
        }
        return piece
    }
}
