import SwiftUI

/// Калькулятор сессии: вычисления живут до конца сессии только в памяти приложения (как `Map` веба), перезапуск их
/// очищает. Хранит их `TrainingModel` — пока тренировка есть на устройстве и аккаунт тот же. Место окна — у окна
/// (`CalculatorScene`): одна тренировка в двух окнах Mac делит вычисления, но не координаты (обзор).
@MainActor
@Observable
final class SessionCalculator {
    var state = CalculatorEngine.State()

    func press(_ key: String) { state = CalculatorEngine.press(state, key) }
}

/// Значок калькулятора — тот же рисунок, что у веба (`CalculatorButton`): в SF Symbols калькулятора нет.
struct CalculatorIcon: Shape {
    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height) / 24
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: rect.minX + x * s, y: rect.minY + y * s) }
        var path = Path(
            roundedRect: CGRect(origin: p(5, 3), size: CGSize(width: 14 * s, height: 18 * s)), cornerRadius: 2 * s)
        path.move(to: p(8, 7))
        path.addLine(to: p(16, 7))
        for y in [11.0, 15, 18] {
            for x in [8.0, 15] {
                path.move(to: p(x, y))
                path.addLine(to: p(x + 1, y))
            }
        }
        return path
    }
}

/// Кнопка калькулятора в шапке вопроса Quant: открыт — подложка `surface3`, как `aria-expanded` у веба.
struct CalculatorButton: View {
    let open: Bool
    /// Фокус диктора возвращается сюда, когда калькулятор закрыли (как фокус кнопки у веба).
    var focus: AccessibilityFocusState<Bool>.Binding?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            CalculatorIcon().stroke(
                style: StrokeStyle(lineWidth: 2 * GPSize.icon / 24, lineCap: .round, lineJoin: .round)
            )
            .frame(width: GPSize.icon, height: GPSize.icon)
            .frame(width: GPSize.iconButton, height: GPSize.iconButton)
            .background(open ? Color(.surface3) : .clear, in: Circle())
            .contentShape(Circle())
        }
        .buttonStyle(PressScaleStyle()).foregroundStyle(Color(.text))
        .accessibilityLabel("Калькулятор").accessibilityValue(open ? Text("открыт") : Text("закрыт"))
        .optionalAccessibilityFocus(focus)
        .accessibilityIdentifier("session.calculator")
    }
}

/// Содержимое калькулятора — шапка, дисплей, клавиши ETS и «Перенести в ответ» (R13; раскладка — как у калькулятора на
/// экзамене GRE, а не как в макете, решение Даши 17.11.2026). На iPhone — шторка снизу, сворачивается до дисплея
/// (решение Даши 13.11.2026); на iPad и Mac — окно над вопросом, перетаскивается за шапку (решение Даши 15.12.2026).
struct CalculatorPanel: View {
    enum Mode { case sheet, window }

    let calculator: SessionCalculator
    let mode: Mode
    var collapsed: Binding<Bool>?
    /// Высота, которую панель может занять целиком (экран сессии без отступов окна или шторки).
    var maxHeight: CGFloat = .infinity
    /// Перетаскивание окна за шапку: сдвиг указателя от начала жеста; nil — жест кончился.
    var onDrag: ((CGSize?) -> Void)?
    let onClose: () -> Void
    /// Перенос числа в поле ответа (Transfer Display у ETS) — только у ввода числа; nil — кнопки нет.
    var onTransfer: ((String) -> Void)?
    var focus: FocusState<Bool>.Binding
    /// Фокус клавиатуры на клавише или кнопке калькулятора: пока он там, клавиши сессии молчат.
    var focusWithin: Binding<Bool>?
    /// Фокус диктора на заголовке «Калькулятор» при открытии, как фокус диалога у веба.
    var titleFocus: AccessibilityFocusState<Bool>.Binding?

    /// Элемент калькулятора в фокусе клавиатуры: у каждого — своё кольцо `focus` (системное погашено у всей сессии).
    enum Control: Hashable {
        case key(String)
        case collapse
        case close
        case transfer
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var control: Control?
    @State private var controlsHeight: CGFloat = 0
    @State private var headingHeight: CGFloat = 0

    /// Место под шапкой для дисплея, клавиш и переноса — не меньше одной строки касания.
    private var room: CGFloat { max(GPSize.tapTarget, maxHeight - headingHeight - GPSpace.s10) }

    private var measuredControls: some View {
        controls.onGeometryChange(for: CGFloat.self, of: \.size.height) { controlsHeight = $0 }
    }

    /// Раскладка — как у калькулятора на экзамене (ETS).
    static let keyRows = [
        ["MR", "MC", "M+", "(", ")"], ["7", "8", "9", "÷", "C"], ["4", "5", "6", "×", "CE"],
        ["1", "2", "3", "−", "√"], ["±", "0", ".", "+", "="],
    ]
    private static let operators: Set<String> = ["÷", "×", "−", "+", "√", "±", "(", ")"]
    private static let functions: Set<String> = ["MR", "MC", "M+", "C", "CE"]

    private var state: CalculatorEngine.State { calculator.state }
    private var russian: Bool { InterfaceLocale.current.language.languageCode?.identifier != "en" }
    private func localNumber(_ value: String) -> String {
        russian ? value.replacingOccurrences(of: ".", with: ",") : value
    }
    private var displayed: String {
        state.error != nil ? "ERROR" : state.display.isEmpty ? "0" : localNumber(state.display)
    }
    private var keysCollapsed: Bool { mode == .sheet && collapsed?.wrappedValue == true }

    var body: some View {
        VStack(spacing: GPSpace.s10) {
            heading.onGeometryChange(for: CGFloat.self, of: \.size.height) { headingHeight = $0 }
            // Не помещается по высоте (низкое окно Mac, клавиатура iPad, «Крупнее») — клавиши листаются под шапкой с ✕,
            // а не уходят за край (обзор). Пока помещаются — без прокрутки: прокрутка заняла бы всю предложенную высоту,
            // и окно выбрало бы место под чужой размер.
            if controlsHeight > room {
                ScrollView { measuredControls }.scrollBounceBehavior(.basedOnSize).frame(height: room)
            } else {
                measuredControls
            }
        }
        .foregroundStyle(Color(.text))
        .focusable().focused(focus).focusEffectDisabled()
        .onChange(of: control) { _, control in focusWithin?.wrappedValue = control != nil }
        .onAppear { titleFocus?.wrappedValue = true }
        .onKeyPress(phases: .down) { press in key(press) }
        #if os(macOS)
            .onExitCommand(perform: onClose)
        #endif
        .onChange(of: state.announcement) { _, _ in
            // Живая строка меняется, только когда калькулятор объявляет результат или ошибку, а не с каждой цифрой.
            let message =
                state.error.map { String(interface: Self.errorText($0)) }
                ?? String(interface: "Результат: \(displayed)")
            AccessibilityNotification.Announcement(message).post()
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Калькулятор")
        .accessibilityIdentifier("calculator")
    }

    private var controls: some View {
        VStack(spacing: GPSpace.s10) {
            display
            if !keysCollapsed {
                keypad.transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .bottom)))
            }
            if let onTransfer { transfer(onTransfer) }
        }
    }

    // MARK: Шапка.

    private var heading: some View {
        HStack(spacing: GPSpace.s8) {
            VStack(alignment: .leading, spacing: GPSpace.s2) {
                Text("Калькулятор").gpText(\.action).fontWeight(.bold).accessibilityAddTraits(.isHeader)
                    .optionalAccessibilityFocus(titleFocus)
                if mode == .window {
                    Text("Перетащите за заголовок").gpText(\.caption).foregroundStyle(Color(.text3))
                        .accessibilityHidden(true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .gesture(drag, isEnabled: onDrag != nil)
            #if os(macOS)
                .pointerStyle(onDrag != nil ? .grabIdle : nil)
            #endif
            // Окно — только перетаскивание за заголовок, без кнопки «к другому краю» (решение Даши 17.12.2026, #145).
            if mode == .sheet, let collapsed {
                headButton(
                    Image(systemName: "chevron.down").rotationEffect(.degrees(collapsed.wrappedValue ? 180 : 0)),
                    label: collapsed.wrappedValue ? "Показать клавиши" : "Свернуть клавиши", id: "calculator.collapse",
                    control: .collapse, action: toggleKeys)
            }
            headButton(
                Image(systemName: "xmark"), label: "Закрыть калькулятор", id: "calculator.close", control: .close,
                action: onClose)
        }
    }

    /// Рука дрогнула при нажатии на заголовок — это ещё не перетаскивание (4 pt, как DRAG_SLOP веба).
    private var drag: some Gesture {
        DragGesture(minimumDistance: GPSpace.s4, coordinateSpace: .global)
            .onChanged { onDrag?($0.translation) }
            .onEnded { _ in onDrag?(nil) }
    }

    private func toggleKeys() {
        withAnimation(reduceMotion ? nil : GPMotion.easeOut(duration: GPMotion.reveal)) {
            collapsed?.wrappedValue.toggle()
        }
    }

    private func headButton(
        _ icon: some View, label: LocalizedStringKey, id: String, control: Control, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            icon.font(.system(size: GPSize.iconSm, weight: .semibold))
                .frame(width: GPSize.iconButton, height: GPSize.iconButton).contentShape(Circle())
        }
        .buttonStyle(PressScaleStyle()).foregroundStyle(Color(.text))
        .focused($control, equals: control)
        .overlay { ring(control, Circle()) }
        .accessibilityLabel(Text(label)).accessibilityIdentifier(id)
    }

    /// Своё кольцо фокуса: системное у сессии погашено (`focusEffectDisabled` наследуется и изнутри не включается).
    private func ring(_ control: Control, _ shape: some InsettableShape) -> some View {
        shape.strokeBorder(self.control == control ? Color(.focus) : .clear, lineWidth: GPSize.hairline * 2)
            .allowsHitTesting(false).accessibilityHidden(true)
    }

    // MARK: Дисплей.

    /// Высота дисплея не меняется ни от длинного выражения, ни от ошибки: иначе клавиши окна съезжают под курсором.
    private var display: some View {
        VStack(alignment: .trailing, spacing: GPSpace.s2) {
            HStack(alignment: .firstTextBaseline, spacing: GPSpace.s8) {
                if state.hasMemory {
                    Text(verbatim: "M").fontWeight(.semibold).accessibilityLabel("В памяти есть число")
                }
                // Длинное выражение обрезается слева: видно последнее введённое, как на ленте калькулятора.
                Text(
                    verbatim: state.error.map { String(interface: Self.errorText($0)) } ?? localNumber(state.expression)
                        + " "
                )
                .lineLimit(1).truncationMode(.head)
                .foregroundStyle(state.error != nil ? Color(.wrong) : Color(.text3))
                .frame(maxWidth: .infinity, alignment: .trailing)
                .environment(\.layoutDirection, .leftToRight)
            }
            .gpText(\.caption).foregroundStyle(Color(.text3))
            // Крупный системный шрифт: число сжимается, но видно целиком — его переносят в ответ (обзор).
            Text(verbatim: displayed).gpText(\.numCompact).monospacedDigit().lineLimit(1).minimumScaleFactor(0.5)
                .foregroundStyle(state.error != nil ? Color(.wrong) : Color(.text))
                .accessibilityIdentifier("calculator.display")
        }
        .padding(.vertical, GPSpace.s8).padding(.horizontal, GPSpace.s14)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .background(Color(.bg), in: RoundedRectangle(cornerRadius: GPRadius.s))
    }

    // MARK: Клавиши.

    private var keypad: some View {
        Grid(horizontalSpacing: GPSpace.s8, verticalSpacing: GPSpace.s8) {
            ForEach(Self.keyRows, id: \.self) { row in
                GridRow {
                    ForEach(row, id: \.self) { key in keyButton(key) }
                }
            }
        }
        .accessibilityElement(children: .contain)
    }

    private func keyButton(_ key: String) -> some View {
        let equals = key == "="
        // При ошибке работает только C (как на экзамене) — она и выделена.
        let highlighted = equals || (key == "C" && state.error != nil)
        let role: KeyPath<GPType, GPTextStyle> =
            Self.operators.contains(key) ? \.numLabel : Self.functions.contains(key) ? \.action : \.opt
        let fill =
            highlighted
            ? Color(.text)
            : Self.operators.contains(key) || Self.functions.contains(key)
                ? Color(.surface3) : Color(.surface2)
        return Button {
            calculator.press(key)
        } label: {
            Text(verbatim: key == "." && russian ? "," : key).gpText(role).fontWeight(.semibold)
                .foregroundStyle(highlighted ? Color(.bg) : Color(.text))
                .frame(maxWidth: .infinity, minHeight: GPSize.tapTarget)
                .background(fill, in: RoundedRectangle(cornerRadius: GPRadius.s))
                .contentShape(RoundedRectangle(cornerRadius: GPRadius.s))
        }
        .buttonStyle(PressScaleStyle())
        .focused($control, equals: .key(key))
        .overlay { ring(.key(key), RoundedRectangle(cornerRadius: GPRadius.s)) }
        .accessibilityLabel(Self.keyLabels[key].map { Text($0) } ?? Text(verbatim: key))
        .accessibilityIdentifier("calculator.key.\(key)")
    }

    private static let keyLabels: [String: LocalizedStringKey] = [
        "+": "Плюс", "−": "Минус", "×": "Умножить", "÷": "Разделить", "√": "Корень", "±": "Плюс-минус",
        "MR": "Память: вызвать", "MC": "Память: очистить", "M+": "Память: прибавить", "C": "Очистить всё",
        "CE": "Очистить последний ввод", "=": "Равно", ".": "Десятичный разделитель", "(": "Открыть скобку",
        ")": "Закрыть скобку",
    ]

    static func errorText(_ error: CalculatorEngine.Failure) -> LocalizedStringResource {
        switch error {
        case .divisionZero: "На ноль делить нельзя"
        case .negativeRoot: "Корень из отрицательного числа"
        case .overflow: "Больше восьми цифр"
        case .parentheses: "Проверьте скобки"
        case .incomplete: "Закончите выражение"
        }
    }

    // MARK: Перенос.

    private func transfer(_ onTransfer: @escaping (String) -> Void) -> some View {
        let reason: LocalizedStringKey? =
            state.error != nil ? "Ошибку сбрасывает клавиша C" : state.answer == nil ? "Сначала введите число" : nil
        return Button {
            if reason == nil, let answer = state.answer { onTransfer(localNumber(answer)) }
        } label: {
            Text("Перенести в ответ").gpText(\.action).frame(maxWidth: .infinity, minHeight: GPSize.tapTarget)
        }
        .buttonStyle(SecondaryCapsuleStyle()).disabled(reason != nil)
        .focused($control, equals: .transfer)
        .overlay { ring(.transfer, Capsule()) }
        // Причина — для диктора: видимая строка появлялась бы и пропадала, сдвигая клавиши под пальцем.
        .accessibilityHint(reason.map { Text($0) } ?? Text(verbatim: ""))
        .accessibilityIdentifier("calculator.transfer")
    }

    // MARK: Клавиатура.

    enum KeyAction: Equatable {
        case close
        case press(String)
    }

    /// Клавиатура — только внутри калькулятора: цифры и знаки, Return и «=» считают, ⌫ — CE, ⌦ — C, Esc закрывает;
    /// с ⌘, ⌃ и ⌥ — не калькулятору (сочетания приложения и системы). nil — клавиша не его.
    static func keyAction(_ key: KeyEquivalent, characters: String, modifiers: EventModifiers) -> KeyAction? {
        guard modifiers.isDisjoint(with: [.command, .control, .option]) else { return nil }
        switch key {
        case .escape: return .close
        case .return: return .press("=")
        case .delete: return .press("CE")
        case .deleteForward: return .press("C")
        default:
            guard characters.count == 1, "0123456789.,+−-*/×÷()=".contains(characters) else { return nil }
            return .press(characters)
        }
    }

    /// Return на клавише или кнопке в фокусе нажимает её саму, а не «=» (как у веба); прочие клавиши, кроме Tab и
    /// сочетаний, калькулятор забирает себе — буквы вариантов и стрелки сессии не срабатывают.
    private func key(_ press: KeyPress) -> KeyPress.Result {
        if press.key == .return, press.modifiers.isEmpty, let control {
            activate(control)
            return .handled
        }
        switch Self.keyAction(press.key, characters: press.characters, modifiers: press.modifiers) {
        case .close: onClose()
        case .press(let key): calculator.press(key)
        case nil:
            let own = press.key != .tab && press.modifiers.isDisjoint(with: [.command, .control, .option])
            return own ? .handled : .ignored
        }
        return .handled
    }

    private func activate(_ control: Control) {
        switch control {
        case .key(let key): calculator.press(key)
        case .collapse: toggleKeys()
        case .close: onClose()
        case .transfer:
            if state.error == nil, let answer = state.answer { onTransfer?(localNumber(answer)) }
        }
    }
}

/// Окно калькулятора своего экрана сессии: место и рамки, по которым оно его выбирает — шапка, верх панели кнопок, вопрос,
/// рисунок и поля ответа (#141). Замеры не наблюдаются: прокрутка вопроса меняет только сдвиг и экран не перерисовывает;
/// наблюдается только место окна. Вопрос, рисунок и поля пишут свои рамки в координатах содержимого прокрутки
/// (`SentenceFrames.space`) — их меняет раскладка, а не прокрутка; в координаты экрана сессии они переводятся в момент
/// выбора места, как замер сайта при открытии.
@MainActor
@Observable
final class CalculatorScene {
    enum Kind { case content, field }

    nonisolated static let space = "calculatorScene"

    /// Левый верхний угол окна на iPad и Mac, в координатах экрана сессии.
    var origin: CGPoint?
    /// Окно перетащил человек — дальше оно само место не выбирает.
    var moved = false

    @ObservationIgnored var header: CGRect?
    @ObservationIgnored var bottom: CGFloat = 0
    @ObservationIgnored var size: CGSize = .zero
    /// Рамка прокрутки вопроса на экране сессии и её сдвиг.
    @ObservationIgnored var scroll: CGRect = .zero
    @ObservationIgnored var offset: CGFloat = 0
    /// Размер окна замерен, окно открыто на широком экране.
    @ObservationIgnored var window: CGSize = .zero
    @ObservationIgnored var windowOpen = false
    @ObservationIgnored private var regions: [String: (kind: Kind, rect: CGRect)] = [:]

    /// Раскладка изменилась (не прокрутка): открытое окно выбирает место заново — от того, где стоит.
    private func onLayout() { placeWindow() }

    /// Где было окно, когда человек начал тянуть его за шапку.
    @ObservationIgnored private var dragStart: CGPoint?

    /// Перетаскивание за шапку: окно встаёт ровно туда, куда тянут, в пределах экрана, и дальше само место не выбирает;
    /// nil — жест кончился.
    func drag(_ translation: CGSize?) {
        guard let translation else {
            dragStart = nil
            return
        }
        let start = dragStart ?? origin ?? .zero
        if dragStart == nil { dragStart = start }
        moved = true
        placeWindow(desired: CGPoint(x: start.x + translation.width, y: start.y + translation.height), avoid: false)
    }

    /// Окно закрыли: жест, если шёл, кончился.
    func close() {
        windowOpen = false
        dragStart = nil
    }

    /// Окно — в пределах экрана и над панелью кнопок; `avoid` — обойти вопрос и поле (перетаскивание — без обхода).
    func placeWindow(desired: CGPoint? = nil, avoid: Bool = true) {
        // До замера шапки и панели кнопок место не выбирается: без них окно встало бы к краю экрана поверх шапки.
        guard windowOpen, window != .zero, size != .zero, header != nil, bottom > 0 else { return }
        // Окно, которое человек не трогал, каждый раз выбирает место заново от исходного — под шапкой у края колонки:
        // иначе место, выбранное по замерам прежней раскладки (поворот, первый кадр), так и осталось бы. Перетащенное
        // стоит, где его оставили.
        let placed = CalculatorPlacement.place(
            desired ?? (moved ? origin : nil), size: window, scene: placement(gutter: GPSpace.s16), moved: moved,
            avoid: avoid)
        if origin != placed { origin = placed }
    }

    func update<Value: Equatable>(_ path: ReferenceWritableKeyPath<CalculatorScene, Value>, _ value: Value) {
        guard self[keyPath: path] != value else { return }
        self[keyPath: path] = value
        onLayout()
    }

    func set(_ id: String, kind: Kind, rect: CGRect) {
        if let old = regions[id], old.kind == kind, old.rect == rect { return }
        regions[id] = (kind, rect)
        onLayout()
    }

    func remove(_ id: String) {
        if regions.removeValue(forKey: id) != nil { onLayout() }
    }

    /// Рамки на экране сессии сейчас: содержимое прокрутки сдвинуто на её начало и прокрутку.
    func rects(_ kind: Kind) -> [CGRect] {
        regions.values.filter { $0.kind == kind }
            .map { $0.rect.offsetBy(dx: scroll.minX, dy: scroll.minY - offset) }
            .sorted { ($0.minY, $0.minX) < ($1.minY, $1.minX) }
    }

    func placement(gutter: CGFloat) -> CalculatorPlacement.Scene {
        CalculatorPlacement.Scene(
            size: size, header: header, bottom: bottom, content: rects(.content), fields: rects(.field),
            gutter: gutter)
    }
}

extension EnvironmentValues {
    /// Сцена калькулятора сессии; вне сессии Quant — nil, и рамки никто не пишет.
    @Entry var calculatorScene: CalculatorScene?
}

private struct CalculatorRegion: ViewModifier {
    let kind: CalculatorScene.Kind
    @Environment(\.calculatorScene) private var scene
    /// Своя метка у каждого вида: старый вопрос уходит позже, чем приходит новый, и не должен стереть рамку нового.
    @State private var id = UUID().uuidString

    /// Без ветвления по сцене: иначе её появление и уход меняли бы дерево вида, и рисунок терял бы прокрутку (обзор).
    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .named(SentenceFrames.space))
            } action: {
                scene?.set(id, kind: kind, rect: $0)
            }
            .onDisappear { scene?.remove(id) }
    }
}

extension View {
    /// Вопрос, рисунок или текст, который окно калькулятора, поставленное само, не закрывает (`data-calculator-avoid`
    /// веба), или поле ответа, которое оно не прячет никогда.
    func calculatorRegion(_ kind: CalculatorScene.Kind = .content) -> some View {
        modifier(CalculatorRegion(kind: kind))
    }
}
