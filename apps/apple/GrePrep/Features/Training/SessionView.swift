import Combine
import GPAPI
import SwiftUI

/// Сессия тренировки в стиле B (R3–R20, `SessionScreen` веба): своя шапка сверху, одно главное действие снизу во
/// всех состояниях.
struct TrainingSessionView: View {
    @State private var model: SessionModel?
    /// Рамки предложений выбора — у сессии; тест окна Mac передаёт свои, чтобы проверить видимость тем же расчётом.
    @State private var sentenceFrames: SentenceFrames
    private let id: String
    private let trainings: TrainingModel
    private let runsClock: Bool
    private let keyboardAvailable: Bool?
    private var calculatorAtStart = false
    let onClose: () -> Void
    let onRepeat: (String) -> Void

    init(
        id: String, trainings: TrainingModel, keyboardAvailable: Bool? = nil, onClose: @escaping () -> Void = {},
        onRepeat: @escaping (String) -> Void = { _ in }
    ) {
        self.id = id
        self.trainings = trainings
        runsClock = true
        self.keyboardAvailable = keyboardAvailable
        self.onClose = onClose
        self.onRepeat = onRepeat
        _sentenceFrames = State(initialValue: SentenceFrames())
    }

    /// Снимки получают уже подготовленную модель и не запускают часы; `calculator` — калькулятор открыт сразу.
    init(
        model: SessionModel, keyboardAvailable: Bool? = nil, sentenceFrames: SentenceFrames = SentenceFrames(),
        calculator: Bool = false, onClose: @escaping () -> Void = {}, onRepeat: @escaping (String) -> Void = { _ in }
    ) {
        calculatorAtStart = calculator
        _model = State(initialValue: model)
        _sentenceFrames = State(initialValue: sentenceFrames)
        id = model.id
        trainings = model.trainings
        runsClock = false
        self.keyboardAvailable = keyboardAvailable
        self.onClose = onClose
        self.onRepeat = onRepeat
    }

    var body: some View {
        Group {
            if let model {
                TrainingSessionContent(
                    model: model, sentenceFrames: sentenceFrames, runsClock: runsClock,
                    keyboardAvailable: keyboardAvailable, calculatorAtStart: calculatorAtStart, onClose: onClose,
                    onRepeat: onRepeat)
            } else {
                Color(.bg)
            }
        }.hardwareKeyboard(override: keyboardAvailable).onAppear {
            // Создание модели откладывается до появления; пересчёт TrainingFlow не создаёт лишних моделей.
            if model == nil { model = SessionModel(id: id, trainings: trainings) }
        }
    }
}

/// Положение прокрутки вопроса — у объекта, а не в самом виде: его докручивают и клавиши, и пришедшие позже рамки
/// предложений (`SentenceFrames.whenReady`).
@MainActor
@Observable
final class SessionScroller {
    var position = ScrollPosition(edge: .top)
}

private struct TrainingSessionContent: View {
    let model: SessionModel
    let sentenceFrames: SentenceFrames
    let runsClock: Bool
    let keyboardAvailable: Bool?
    let calculatorAtStart: Bool
    let onClose: () -> Void
    let onRepeat: (String) -> Void
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.locale) private var locale
    @FocusState private var keyboardFocus: Bool
    @Environment(\.hasHardwareKeyboard) private var hasKeyboard
    @Environment(\.gpTrainingOffline) private var offline
    @State private var review = false
    @State private var reportPosition: Int?
    @State private var theory: TheoryRoute?
    /// Лист «Выйти из проверки?» (`TrainingSheet` веба); завершение без ответов подтверждается в листе «Вопросы».
    @State private var confirmation = false
    /// Разбор прошлого вопроса «Практики» раскрыт кнопкой «Показать разбор» (R20).
    @State private var pastExplanation = false
    /// Фокус в поле числа: пока он там, буквы, стрелки и Return — поля, а не сессии.
    @State private var inputFocused = false
    /// Выбранное стрелкой предложение докручивается, только если ушло за край (`SentenceFrames`).
    @State private var scroller = SessionScroller()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Калькулятор Quant (R13): открыт ли, свёрнута ли шторка iPhone; сцена — рамки, по которым окно iPad и Mac выбирает
    /// место (#141). Состояние самого калькулятора — `SessionCalculator` сессии.
    @State private var calculatorOpen = false
    @State private var calculatorCollapsed = false
    @FocusState private var calculatorFocused: Bool
    @State private var calculatorFocusWithin = false
    @AccessibilityFocusState private var calculatorTitleFocused: Bool
    @AccessibilityFocusState private var calculatorButtonFocused: Bool
    @State private var calculatorScene = CalculatorScene()
    /// Высота шторки и низ прокрутки вопроса: внизу прокрутки — запас на перекрытие шторкой, чтобы любую строку можно
    /// было поднять над ней. Считается в самом виде: растёт и панель кнопок, и шторка (обзор).
    @State private var sheetHeight: CGFloat = 0
    @State private var scrollBottom: CGFloat = 0
    @State private var fieldFocusRequest = 0

    /// Клавиши — только у незаконченной сессии: на итоге и «Время вышло» Return не запускает «Повторить» сам (веб
    /// тоже их там не слушает). Пока фокус в поле числа, клавиши — его: буквы и стрелки идут в поле, Return — его
    /// «Готово»; вне поля ← → и Return по-прежнему листают и проверяют.
    private var keyboardEnabled: Bool {
        hasKeyboard && !review && reportPosition == nil && theory == nil && !confirmation && !model.overview
            && !inputFocused && !calculatorFocused && !calculatorFocusWithin
            && model.screen.map { !$0.training.isFinished } == true
    }

    /// Калькулятор — у вопроса Quant до проверки, вне листов и итога, как у веба.
    private func calculatorAvailable(_ s: SessionModel.Screen) -> Bool {
        s.training.session.section == .quant && !s.revealed && !model.overview && !confirmation
            && !s.training.isFinished
    }
    @AccessibilityFocusState private var headerFocused: Bool
    @AccessibilityFocusState private var verdictFocused: Bool

    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width >= GPLayout.breakpointWide
            Group {
                if let s = model.screen {
                    if s.showsTimeout {
                        SessionTimeout(screen: s, wide: wide, onSummary: model.acknowledgeTimeout)
                    } else if let result = s.result {
                        SessionSummaryScreen(
                            model: model, screen: s, result: result, wide: wide, onClose: onClose,
                            onReview: { review = true }, onRepeat: repeatMistakes)
                    } else {
                        session(s, wide: wide, height: geometry.size.height)
                    }
                } else {
                    // Своей шапки здесь нет, системная полоса скрыта — выход кнопкой на самом экране.
                    ContentUnavailableView {
                        Label("Тренировки нет на устройстве", systemImage: "tray")
                    } description: {
                        Text("Она могла устареть. Начните новую с экрана «Тренировка».")
                    } actions: {
                        Button("Закрыть", action: onClose).buttonStyle(SecondaryCapsuleStyle())
                            .accessibilityIdentifier("session.missing.close")
                    }
                    .background(Color(.bg))
                }
            }
            .background(Color(.bg).ignoresSafeArea())
            .environment(\.gpWideLayout, wide)
        }
        .trainingChrome()
        .focusable(keyboardEnabled).focusEffectDisabled().focused($keyboardFocus)
        // Фокус при открытии — у сессии, а не у первого поля числа: AppKit иначе сам отдаёт его полю (то так, то нет),
        // и клавиши сессии молчат, пока человек не щёлкнет мимо поля.
        .defaultFocus($keyboardFocus, true)
        .onKeyPress(
            characters: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"),
            phases: .down
        ) { press in
            guard keyboardEnabled, press.modifiers.intersection([.command, .control, .option]).isEmpty else {
                return .ignored
            }
            model.selectKey(press.characters)
            return .handled
        }
        .onKeyPress(keys: [.return], phases: .down) { press in
            guard keyboardEnabled, press.modifiers.isEmpty else { return .ignored }
            primary()
            return .handled
        }
        .onKeyPress(keys: [.rightArrow], phases: .down) { press in
            guard keyboardEnabled, press.modifiers.isEmpty else { return .ignored }
            model.next()
            return .handled
        }
        .onKeyPress(keys: [.leftArrow], phases: .down) { press in
            guard keyboardEnabled, press.modifiers.isEmpty else { return .ignored }
            model.previous()
            return .handled
        }
        .onKeyPress(keys: [.upArrow, .downArrow], phases: .down) { press in
            // В выборе предложения ↑ ↓ ходят по предложениям; в остальных заданиях стрелки листают содержимое.
            guard keyboardEnabled, press.modifiers.isEmpty,
                let s = model.screen, s.format == .passage, !s.revealed
            else { return .ignored }
            model.moveSentence(press.key == .downArrow ? 1 : -1)
            if let selected = model.screen?.selection.first,
                let y = sentenceFrames.request(selected, question: s.question.id, margin: GPSpace.s24)
            {
                Self.scroll(scroller, to: y, reduceMotion: reduceMotion)
            }
            return .handled
        }
        .task(id: runsClock && model.hasTimer && scenePhase == .active) {
            guard runsClock, model.hasTimer, scenePhase == .active else { return }
            // Часы существуют только у незаконченной «Проверки» и отменяются при уходе в фон или итог.
            do {
                while !Task.isCancelled {
                    try await Task.sleep(for: .seconds(1))
                    model.tick()
                }
            } catch is CancellationError {
                // SwiftUI отменяет задачу часов при смене состояния или закрытии экрана.
            } catch {
                assertionFailure("Session clock failed: \(error)")
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                model.tick()
            } else {
                // Уход в фон не ждёт паузы в наборе: набранное число записывается сразу.
                model.flush()
            }
        }
        .onChange(of: keyboardEnabled) { _, enabled in keyboardFocus = enabled }
        .onChange(of: model.screen?.position) { _, _ in
            pastExplanation = false
            // Новая прокрутка начинается сверху; окно калькулятора выберет место по рамкам нового вопроса.
            calculatorScene.offset = 0
            // Прокрутка нового вопроса — сверху: прежнее смещение не переносится в новую прокрутку.
            scroller.position = ScrollPosition(edge: .top)
            // Новый вопрос — фокус диктора на «Вопрос N из M», как фокус веба на заголовке вопроса.
            headerFocused = true
        }
        // Время вышло, пока открыт лист «Выйти из проверки?», — лист уходит: «время продолжит идти» уже неправда.
        .onChange(of: model.screen?.training.isFinished) { _, finished in
            if finished == true {
                confirmation = false
                // Калькулятор живёт до конца сессии: на итоге он больше не нужен.
                model.trainings.clearCalculator(model.id)
            }
        }
        .onChange(of: model.screen.map(calculatorAvailable) ?? false) { _, available in
            // Закрылся сам (проверка, листы) — фокус диктора остаётся там, куда его ведёт новый экран.
            if !available { closeCalculator(returnFocus: false) }
        }
        .onChange(of: model.screen?.revealed) { _, revealed in
            // «Проверить» сменилась на «Дальше» под пальцем: диктор переходит к вердикту.
            if revealed == true, model.screen?.browsingPast == false { verdictFocused = true }
        }
        // Отказ виден и когда строка задания ушла за край прокрутки: короткий отклик «предупреждение».
        .sensoryFeedback(.warning, trigger: model.limitHits)
        // Выбор сменился не стрелкой — касанием или вместе с вопросом: отложенная прокрутка к прежнему предложению отменяется.
        .onChange(of: model.screen?.selection) { _, selection in sentenceFrames.cancel(unless: selection?.first) }
        .onChange(of: model.limitHits) { old, new in
            // Лишний выбор не принят: подсказка повторяется диктору при каждом отказе, как role="status" у веба.
            guard new > old, let q = model.screen?.question else { return }
            AccessibilityNotification.Announcement(String(interface: TrainingText.instruction(q))).post()
        }
        .onDisappear {
            keyboardFocus = false
            model.flush()
        }
        .onAppear {
            model.tick()
            keyboardFocus = keyboardEnabled
            let scroller = scroller
            let reduceMotion = reduceMotion
            sentenceFrames.whenReady { offset in Self.scroll(scroller, to: offset, reduceMotion: reduceMotion) }
            if calculatorAtStart, let s = model.screen, calculatorAvailable(s) { calculatorOpen = true }
        }
        .navigationDestination(isPresented: $review) {
            TrainingReviewView(
                id: model.id, trainings: model.trainings, onClose: onClose, onSummary: { review = false })
        }
        .theoryNavigation(model.trainings, route: $theory)
        .sheet(isPresented: Binding(get: { reportPosition != nil }, set: { if !$0 { reportPosition = nil } })) {
            if let position = reportPosition {
                QuestionReportView(
                    model: QuestionReportModel(id: model.id, position: position, trainings: model.trainings))
            }
        }
        .sheet(isPresented: Binding(get: { model.overview }, set: { if !$0 { model.closeOverview() } })) {
            if let s = model.screen {
                SessionOverviewSheet(model: model, screen: s)
            }
        }
        .sheet(isPresented: $confirmation) {
            SessionExitSheet(
                onContinue: { confirmation = false },
                onExit: {
                    confirmation = false
                    onClose()
                })
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("training.session")
    }

    private var english: Bool { model.english ?? (locale.language.languageCode?.identifier == "en") }

    private static func scroll(_ scroller: SessionScroller, to offset: CGFloat, reduceMotion: Bool) {
        withAnimation(reduceMotion ? nil : GPMotion.easeOut(duration: GPMotion.reveal)) {
            scroller.position.scrollTo(y: offset)
        }
    }

    // MARK: Вопрос.

    /// height — высота экрана сессии из раскладки: от неё зависит, сколько клавиш калькулятора помещается.
    private func session(_ s: SessionModel.Screen, wide: Bool, height: CGFloat) -> some View {
        let frame = wide ? GPLayout.sessionMax : GPLayout.contentMax
        return VStack(spacing: 0) {
            header(s)
                .onGeometryChange(for: CGRect.self) {
                    $0.frame(in: .named(CalculatorScene.space))
                } action: {
                    calculatorScene.update(\.header, $0)
                }
                .padding(.horizontal, GPLayout.gutter).padding(.top, GPSpace.s8)
                .frame(maxWidth: frame).frame(maxWidth: .infinity)
            if offline {
                ShellNotice(symbol: "wifi.slash", message: "Нет сети — ответы сохранятся и уйдут сами.")
                    .frame(maxWidth: frame, alignment: .leading)
                    .padding(.horizontal, GPLayout.gutter).padding(.top, GPSpace.s8)
                    .frame(maxWidth: .infinity)
                    .accessibilityIdentifier("session.offline")
            }
            if let passage = s.question.passage, s.format != .passage {
                // Задание к тексту (R7): вкладки или две колонки; текст того же отрывка держит место при смене вопроса.
                PassageQuestionLayout(
                    question: s.question, first: firstOfPassage(s), wide: wide, revealed: s.revealed,
                    questionID: s.position
                ) {
                    VStack(alignment: .leading, spacing: GPSpace.s28) {
                        questionSection(s)
                        explanation(s)
                        reportLink(s)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .id(passage.id)
                .padding(.top, GPSpace.s12)
                .frame(maxWidth: frame).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            } else {
                content(s, wide: wide, frame: frame, cover: sheetCover(wide: wide, height: height))
            }
            footer(s, wide: wide, frame: frame)
                .onGeometryChange(for: CGFloat.self) {
                    $0.frame(in: .named(CalculatorScene.space)).minY
                } action: {
                    calculatorScene.update(\.bottom, $0)
                }
        }
        .coordinateSpace(.named(CalculatorScene.space))
        .onGeometryChange(for: CGSize.self, of: \.size) { calculatorScene.update(\.size, $0) }
        // Сцена — всегда: рамки пишутся и без калькулятора, а дерево вида не меняется при «Проверить».
        .environment(\.calculatorScene, calculatorScene)
        .overlay(alignment: wide ? .topLeading : .bottom) { calculatorLayer(s, wide: wide, height: height) }
        // Поворот iPad с открытым калькулятором: шторка становится окном и обратно — запас под вопросом и окно не
        // остаются от прежнего вида (обзор).
        .onChange(of: wide) { _, wide in calculatorModeChanged(wide: wide) }
    }

    /// Первый вопрос этого текста в тренировке открывается на вкладке «Текст» (`first` веба).
    private func firstOfPassage(_ s: SessionModel.Screen) -> Bool {
        s.training.session.items.first { $0.question.passage?.id == s.question.passage?.id }?.position == s.position
    }

    private func header(_ s: SessionModel.Screen) -> SessionHeader {
        let label = s.training.isCheck ? String(interface: "Проверка") : TrainingText.title(s.question)
        let previous: (() -> Void)? = !s.training.isCheck && s.position > 0 ? { model.previous() } : nil
        let calculator: (() -> Void)? = calculatorAvailable(s) ? { toggleCalculator() } : nil
        return SessionHeader(
            section: s.training.session.section, label: label, position: s.position, total: s.training.total,
            remaining: s.remaining, focus: $headerFocused, onClose: close, onPrevious: previous,
            calculatorOpen: calculatorOpen, calculatorFocus: $calculatorButtonFocused, onCalculator: calculator)
    }

    /// Сколько низа прокрутки закрывает шторка калькулятора (окно на широком экране ничего не закрывает).
    private func sheetCover(wide: Bool, height: CGFloat) -> CGFloat {
        guard calculatorOpen, !wide, sheetHeight > 0 else { return 0 }
        return max(0, scrollBottom - (height - sheetHeight))
    }

    private func content(_ s: SessionModel.Screen, wide: Bool, frame: CGFloat, cover: CGFloat) -> some View {
        ScrollView {
            layout(s, wide: wide).padding(.horizontal, GPLayout.gutter).padding(.vertical, GPSpace.s20)
                .frame(maxWidth: frame).frame(maxWidth: .infinity, alignment: .top)
                .coordinateSpace(.named(SentenceFrames.space))
        }
        .scrollBounceBehavior(.basedOnSize).accessibilityIdentifier("session.content")
        .contentMargins(.bottom, cover, for: .scrollContent)
        .scrollPosition($scroller.position)
        .onScrollGeometryChange(for: CGFloat.self, of: \.contentOffset.y) { _, y in
            sentenceFrames.scroll(to: y)
            calculatorScene.offset = y
        }
        .onGeometryChange(for: CGRect.self) {
            $0.frame(in: .named(CalculatorScene.space))
        } action: {
            calculatorScene.update(\.scroll, $0)
        }
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { height in sentenceFrames.resize(height) }
        // Новый вопрос начинается сверху; разбор добавляется рядом с условием без принудительной прокрутки.
        .id("question-\(s.position)")
    }

    /// Узко — одна колонка: вопрос, разбор, жалоба. Широко (iPad, Mac): вопрос всегда в левой колонке на одном месте,
    /// разбор появляется справа — раскладка не прыгает после «Проверить» (#94, решение Даши 15.12.2026). «Проверка» —
    /// тоже слева, правая колонка пуста: туда встаёт окно калькулятора в Quant, а вопрос стоит там же, где в «Практике»
    /// (решение Даши 15.12.2026, `site-columns` п. 2). Задание с рисунком — рисунок слева, вопрос и разбор справа.
    @ViewBuilder private func layout(_ s: SessionModel.Screen, wide: Bool) -> some View {
        if let figure = s.question.figure {
            // «Сообщить об ошибке» — под рисунком и вопросом, а не в колонке вопроса, как у веба.
            VStack(alignment: .leading, spacing: GPSpace.s28) {
                FigureQuestionLayout(figure: figure, wide: wide) {
                    VStack(alignment: .leading, spacing: GPSpace.s28) {
                        questionSection(s)
                        explanation(s)
                    }
                }
                reportLink(s)
            }
            .frame(maxWidth: wide ? .infinity : GPLayout.contentMax, alignment: .leading)
            .frame(maxWidth: .infinity)
        } else if wide {
            SplitColumns(spacing: GPSpace.s48) {
                VStack(alignment: .leading, spacing: GPSpace.s28) {
                    questionSection(s)
                    reportLink(s)
                }
                VStack(alignment: .leading, spacing: GPSpace.s28) { explanation(s) }
            }
        } else {
            VStack(alignment: .leading, spacing: GPSpace.s28) {
                questionSection(s)
                explanation(s)
                reportLink(s)
            }
            .frame(maxWidth: GPLayout.contentMax, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
    }

    private func questionSection(_ s: SessionModel.Screen) -> some View {
        VStack(alignment: .leading, spacing: GPSpace.s20) {
            if s.browsingPast {
                Text(
                    "Это вопрос \(s.position + 1) — ответ уже засчитан, изменить его нельзя. Вы остановились на вопросе \(s.returnPosition + 1)."
                )
                .gpText(\.meta).foregroundStyle(Color(.text2)).fixedSize(horizontal: false, vertical: true)
                .padding(GPSpace.s14).frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.surface2), in: RoundedRectangle(cornerRadius: GPRadius.m))
                .accessibilityIdentifier("session.pastNotice")
            }
            if s.training.isCheck { checkTools(s) }
            if s.revealed {
                SessionVerdict(screen: s, english: english, focus: $verdictFocused)
            } else {
                LimitFlashText(
                    text: String(interface: TrainingText.instruction(s.question)), hits: model.limitHits
                ).accessibilityIdentifier("session.instruction")
            }
            SessionQuestion(
                screen: s, onSelect: model.select, onChange: model.change, onSubmit: primary,
                onInputFocus: { inputFocused = $0 }, sentenceFrames: sentenceFrames, compact: s.browsingPast,
                fieldFocusRequest: fieldFocusRequest)
        }
        .calculatorRegion()
    }

    @ViewBuilder private func explanation(_ s: SessionModel.Screen) -> some View {
        if s.browsingPast && !pastExplanation {
            Button {
                pastExplanation = true
            } label: {
                Label("Показать разбор", systemImage: "book")
            }
            .buttonStyle(TextActionStyle()).accessibilityIdentifier("session.showExplanation")
        } else if s.revealed {
            SessionExplanation(model: model, screen: s)
        }
    }

    private func reportLink(_ s: SessionModel.Screen) -> some View {
        Button {
            reportPosition = s.position
        } label: {
            Label {
                Text("Сообщить об ошибке")
            } icon: {
                Image(systemName: "flag").frame(width: GPSize.iconSm).accessibilityHidden(true)
            }
        }
        .buttonStyle(TextActionStyle()).accessibilityIdentifier("question.report")
    }

    /// «Вопросы» и «Вернуться» над заданием «Проверки» (`questionTools` веба).
    private func checkTools(_ s: SessionModel.Screen) -> some View {
        HStack(spacing: GPSpace.s8) {
            Button(action: model.openOverview) {
                Label("Вопросы", systemImage: "square.grid.2x2")
            }
            .buttonStyle(ToolCapsuleStyle(pressed: false)).accessibilityIdentifier("question.overview")
            Spacer(minLength: 0)
            Button(action: model.toggleFlag) {
                Label("Вернуться", systemImage: s.flagged ? "flag.fill" : "flag")
            }
            // Имя для диктора — видимое «Вернуться» (голосовое управление находит кнопку по нему), состояние — значением.
            .buttonStyle(ToolCapsuleStyle(pressed: s.flagged))
            .accessibilityValue(s.flagged ? Text("отмечен") : Text("не отмечен"))
            .accessibilityHint(s.flagged ? Text("Снять отметку") : Text("Отметить, чтобы вернуться"))
            .accessibilityIdentifier("question.flag")
        }
    }

    // MARK: Калькулятор.

    /// Широкий экран сейчас — по замеру сцены (шапка вызывает открытие вне GeometryReader).
    private var wideNow: Bool { calculatorScene.size.width >= GPLayout.breakpointWide }

    private func toggleCalculator() {
        if calculatorOpen { closeCalculator() } else { openCalculator(wide: wideNow) }
    }

    private func openCalculator(wide: Bool) {
        calculatorCollapsed = false
        calculatorScene.windowOpen = wide
        withAnimation(reduceMotion ? nil : GPMotion.easeOut(duration: GPMotion.reveal)) { calculatorOpen = true }
        // Клавиатура — калькулятору: цифры и знаки считают, а не выбирают варианты.
        calculatorFocused = true
    }

    private func calculatorModeChanged(wide: Bool) {
        guard calculatorOpen else { return }
        if wide {
            sheetHeight = 0
            calculatorScene.windowOpen = true
            calculatorScene.placeWindow()
        } else {
            calculatorScene.close()
        }
    }

    /// returnFocus — диктор возвращается на кнопку калькулятора (✕, Esc, кнопка в шапке).
    private func closeCalculator(returnFocus: Bool = true) {
        guard calculatorOpen else { return }
        calculatorFocusWithin = false
        if returnFocus { calculatorButtonFocused = true }
        calculatorScene.close()
        withAnimation(reduceMotion ? nil : GPMotion.easeOut(duration: GPMotion.reveal)) {
            calculatorOpen = false
            sheetHeight = 0
        }
        calculatorFocused = false
        keyboardFocus = keyboardEnabled
    }

    /// Перенос — только у ввода числа (не дроби): число встаёт в поле, калькулятор закрывается, фокус — в поле.
    private func transfer(_ s: SessionModel.Screen) -> ((String) -> Void)? {
        guard s.question.questionType == .numericEntry, s.question.numericEntry?.format == .number else { return nil }
        return { value in
            model.change([value])
            closeCalculator(returnFocus: false)
            fieldFocusRequest += 1
        }
    }

    /// Высота — из раскладки, а не из сцены: сцена — обычный класс, и её новый размер панель не перерисовал бы (обзор).
    @ViewBuilder private func calculatorLayer(_ s: SessionModel.Screen, wide: Bool, height: CGFloat) -> some View {
        if calculatorOpen && calculatorAvailable(s) {
            let calculator = model.trainings.calculator(model.id)
            let drag: ((CGSize?) -> Void)? = wide ? { calculatorScene.drag($0) } : nil
            let collapsed: Binding<Bool>? = wide ? nil : $calculatorCollapsed
            // Окно — не выше экрана сессии с отступами (`max-height` окна сайта); над шторкой — только шапка вопроса
            // (`--space-72` сайта). Вычитаются и поля самой панели.
            let room = height - (wide ? GPSpace.s16 * 2 : GPSpace.s72) - GPSpace.s10 - GPSpace.s16
            let panel = CalculatorPanel(
                calculator: calculator, mode: wide ? .window : .sheet, collapsed: collapsed, maxHeight: room,
                onDrag: drag, onClose: { closeCalculator() },
                onTransfer: transfer(s), focus: $calculatorFocused, focusWithin: $calculatorFocusWithin,
                titleFocus: $calculatorTitleFocused)
            if wide {
                calculatorWindow(panel, origin: calculatorScene.origin)
            } else {
                calculatorSheet(panel)
            }
        }
    }

    /// Окно над вопросом (iPad, Mac): ширина колонки текста, тень и кромка, как у окна сайта; возникает лёгким
    /// увеличением и до выбора места не видно.
    private func calculatorWindow(_ panel: CalculatorPanel, origin: CGPoint?) -> some View {
        panel
            .padding(.top, GPSpace.s10).padding(.horizontal, GPSpace.s14).padding(.bottom, GPSpace.s16)
            .frame(width: GPLayout.textMax)
            .background { CalculatorSurface(shape: RoundedRectangle(cornerRadius: GPRadius.l)) }
            .onGeometryChange(for: CGSize.self, of: \.size) { size in
                calculatorScene.window = size
                calculatorScene.windowOpen = true
                calculatorScene.placeWindow()
            }
            .offset(x: origin?.x ?? 0, y: origin?.y ?? 0)
            .opacity(origin == nil ? 0 : 1)
            .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: GPMotion.pressScale)))
    }

    /// Шторка снизу (iPhone и узкое окно): по ширине — колонкой по центру, въезжает снизу без прозрачности.
    private func calculatorSheet(_ panel: CalculatorPanel) -> some View {
        panel
            .padding(.top, GPSpace.s10).padding(.horizontal, GPSpace.s16).padding(.bottom, GPSpace.s16)
            .frame(maxWidth: GPLayout.authColumnMax).frame(maxWidth: .infinity)
            .background {
                CalculatorSurface(
                    shape: UnevenRoundedRectangle(topLeadingRadius: GPRadius.l, topTrailingRadius: GPRadius.l)
                )
                .ignoresSafeArea(edges: .bottom)
            }
            .onGeometryChange(for: CGFloat.self, of: \.size.height) { height in
                sheetHeight = height
                let top = calculatorScene.size.height - height
                guard calculatorCollapsed else { return }
                // Шторку свернули ради поля ответа: поле поднимается над её осевшим верхом.
                let bottom = calculatorScene.rects(.field).map(\.maxY).max()
                if let bottom, bottom + GPSpace.s16 > top {
                    let target = calculatorScene.offset + bottom + GPSpace.s16 - top
                    Self.scroll(scroller, to: target, reduceMotion: reduceMotion)
                }
            }
            .transition(.move(edge: .bottom))
    }

    // MARK: Низ.

    private func footer(_ s: SessionModel.Screen, wide: Bool, frame: CGFloat) -> some View {
        VStack(alignment: wide ? .trailing : .center, spacing: GPSpace.s12) {
            if let note = note(s) {
                Text(verbatim: note).gpText(\.meta).foregroundStyle(Color(.text3))
                    .multilineTextAlignment(wide ? .trailing : .center).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("session.note")
            }
            // Крупный текст: кнопки встают друг под другом, а не рвут подписи по слогам.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: GPSpace.s12) {
                    if wide { Spacer(minLength: 0) }
                    secondary(s)
                    primaryButton(s, expands: !wide)
                }
                VStack(spacing: GPSpace.s8) {
                    primaryButton(s, expands: true)
                    secondary(s)
                }
            }
        }
        .padding(.horizontal, GPLayout.gutter).padding(.top, GPSpace.s12).padding(.bottom, GPSpace.s16)
        .frame(maxWidth: frame).frame(maxWidth: .infinity)
        .background(Color(.bg))
        .overlay(alignment: .top) {
            if wide { Rectangle().fill(Color(.line)).frame(height: GPSize.hairline).accessibilityHidden(true) }
        }
    }

    private func primaryButton(_ s: SessionModel.Screen, expands: Bool) -> some View {
        Button(action: primary) {
            Text(verbatim: primaryTitle(s)).fixedSize(horizontal: false, vertical: true)
        }
        .buttonStyle(PrimaryCapsuleStyle(expands: expands))
        .disabled(!s.training.isCheck && !s.revealed && !s.canCheck)
        .accessibilityIdentifier(primaryID(s))
    }

    private func note(_ s: SessionModel.Screen) -> String? {
        if s.training.isCheck { return String(interface: "Разбор — после последнего вопроса") }
        guard !s.revealed else { return nil }
        return TrainingText.missing(s)
    }

    @ViewBuilder private func secondary(_ s: SessionModel.Screen) -> some View {
        if s.training.isCheck && s.position > 0 {
            // Только стрелка, как у веба (`TrainingButton` с иконкой): подпись слышит диктор, а главной кнопке
            // остаётся место — словами «Предыдущий вопрос» на узком экране переносился бы по слогам.
            Button(action: model.previous) {
                Image(systemName: "chevron.backward").font(.system(size: GPSize.iconSm, weight: .semibold))
            }
            .buttonStyle(SecondaryCapsuleStyle()).accessibilityLabel("Предыдущий вопрос")
            .accessibilityIdentifier("question.previous")
        } else if !s.training.isCheck && !s.revealed {
            Button("Не знаю", action: model.dontKnow).buttonStyle(SecondaryCapsuleStyle())
                .accessibilityIdentifier("question.dontKnow")
        }
    }

    private func primaryTitle(_ s: SessionModel.Screen) -> String {
        if s.browsingPast { return String(interface: "К вопросу \(s.returnPosition + 1)") }
        if s.training.isCheck {
            if s.isLast { return String(interface: "К списку вопросов") }
            // Неполные «Несколько ответов» и незаконченное число не засчитываются — это пропуск (`canAdvance` веба).
            return s.canAdvance ? String(interface: "Дальше") : String(interface: "Пропустить")
        }
        if s.revealed { return s.isLast ? String(interface: "К итогу") : String(interface: "Дальше") }
        return String(interface: "Проверить")
    }

    private func primaryID(_ s: SessionModel.Screen) -> String {
        if s.browsingPast { return "question.return" }
        if s.training.isCheck || s.revealed { return "question.next" }
        return "question.check"
    }

    private func primary() {
        guard let s = model.screen, !s.training.isFinished else { return }
        if s.browsingPast {
            model.returnToCurrent()
        } else if s.training.isCheck || s.revealed {
            model.next()
        } else {
            model.check()
        }
    }

    private func close() {
        guard let s = model.screen else { return onClose() }
        if s.training.isCheck && !s.training.isFinished { confirmation = true } else { onClose() }
    }

    private func repeatMistakes() {
        Task { if let id = await model.repeatMistakes() { onRepeat(id) } }
    }

}

/// Строка задания над вариантами. Лишний выбор не принят — она коротко подсвечивается маркером и набирает цвет
/// текста (R6: «коротко подсвечивается строка задания»), чтобы человек увидел, почему выбор не сменился. Без
/// анимации при «Уменьшить движение» — подсветка просто появляется и уходит.
struct LimitFlashText: View {
    let text: String
    let hits: Int
    @State private var flashing = false
    @State private var flash: Task<Void, Never>?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Text(verbatim: text).gpText(\.meta).foregroundStyle(flashing ? Color(.text) : Color(.text3))
            .fixedSize(horizontal: false, vertical: true)
            .background {
                RoundedRectangle(cornerRadius: GPRadius.s).fill(Color(.highlight)).padding(-GPSpace.s4)
                    .opacity(flashing ? 1 : 0).accessibilityHidden(true)
            }
            // Только новый отказ, а не появление: строка следующего вопроса видит прежний счёт и мигать не должна.
            .onChange(of: hits) { old, new in if new > old { start() } }
            .onDisappear { flash?.cancel() }
    }

    private func start() {
        flash?.cancel()
        flash = Task {
            withAnimation(reduceMotion ? nil : GPMotion.easeOut(duration: GPMotion.reveal)) { flashing = true }
            do { try await Task.sleep(for: .seconds(GPMotion.pulse / 2)) } catch { return }
            withAnimation(reduceMotion ? nil : GPMotion.easeOut(duration: GPMotion.reveal)) { flashing = false }
        }
    }
}

/// Небольшая капсула действия над заданием («Вопросы», «Вернуться»): высота касания, шрифт action; нажатая — фон `text`.
struct ToolCapsuleStyle: ButtonStyle {
    let pressed: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .labelStyle(ToolLabelStyle())
            .gpText(\.action)
            .foregroundStyle(pressed ? Color(.bg) : Color(.text))
            .padding(.horizontal, GPSpace.s16).frame(minHeight: GPSize.tapTarget)
            .background(pressed ? Color(.text) : Color(.surface2), in: Capsule())
            .contentShape(Capsule())
            .scaleEffect(configuration.isPressed && !reduceMotion ? GPMotion.pressScale : 1)
            .animation(reduceMotion ? nil : GPMotion.easeOut(duration: GPMotion.press), value: configuration.isPressed)
    }
}

private struct ToolLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: GPSpace.s8) {
            configuration.icon.frame(width: GPSize.iconSm).accessibilityHidden(true)
            configuration.title
        }
    }
}

/// Лист «Вопросы» «Проверки» (R14): таймер, «Отвечено N из M · отмечено K», сетка вопросов и «Завершить проверку».
/// С вопросами без ответа завершение спрашивает подтверждение в том же листе.
struct SessionOverviewSheet: View {
    let model: SessionModel
    let screen: SessionModel.Screen
    @State private var confirming: Bool
    @AccessibilityFocusState private var titleFocused: Bool

    init(model: SessionModel, screen: SessionModel.Screen, confirming: Bool = false) {
        self.model = model
        self.screen = screen
        _confirming = State(initialValue: confirming)
    }

    private var unanswered: Int { screen.training.total - screen.answeredCount }

    var body: some View {
        TrainingSheetContent(
            title: confirming
                ? String(interface: "Без ответа: \(unanswered). Завершить?") : String(interface: "Вопросы"),
            // ✕ и Escape в подтверждении возвращают к сетке вопросов, а не закрывают весь лист (как диалог веба).
            onClose: { if confirming { confirming = false } else { model.closeOverview() } },
            titleFocus: $titleFocused
        ) {
            if confirming {
                SheetActions(
                    secondary: String(interface: "Продолжить"), onSecondary: { confirming = false },
                    primary: String(interface: "Завершить проверку"), onPrimary: model.end)
            } else {
                if let remaining = screen.remaining {
                    Text(verbatim: String(format: "%d:%02d", remaining / 60, remaining % 60)).gpText(\.h3)
                        .monospacedDigit().foregroundStyle(remaining <= 60 ? Color(.wrong) : Color(.text))
                        .accessibilityLabel("Осталось \(remaining / 60) минут \(remaining % 60) секунд")
                }
                let flagged = screen.training.answers.values.filter(\.flagged).count
                Text("Отвечено \(screen.answeredCount) из \(screen.training.total) · отмечено \(flagged)")
                    .gpText(\.meta).foregroundStyle(Color(.text3)).accessibilityIdentifier("overview.status")
                LazyVGrid(
                    columns: Array(repeating: GridItem(.flexible(), spacing: GPSpace.s8), count: 6),
                    spacing: GPSpace.s8
                ) {
                    ForEach(0..<screen.training.total, id: \.self) { index in cell(index) }
                }
                Button("Завершить проверку") {
                    if unanswered > 0 { confirming = true } else { model.end() }
                }
                .buttonStyle(PrimaryCapsuleStyle()).accessibilityIdentifier("overview.finish")
            }
        }
        .accessibilityIdentifier("overview")
        // Подтверждение подменяет содержимое под пальцем — диктор переходит к его заголовку.
        .onChange(of: confirming) { _, _ in titleFocused = true }
    }

    private func cell(_ index: Int) -> some View {
        let answered = screen.isAnswered(index)
        let flagged = screen.training.answers[index]?.flagged == true
        let current = screen.position == index
        return Button {
            model.goTo(index)
        } label: {
            // Отвеченный отмечен галочкой, а не только заливкой: заливка и пунктир — ниже 3 : 1 (WCAG 1.4.11).
            VStack(spacing: GPSpace.s2) {
                Text(index + 1, format: .number).gpText(\.action).monospacedDigit()
                if answered {
                    Image(systemName: "checkmark").font(.system(size: GPSpace.s10, weight: .bold))
                        .accessibilityHidden(true)
                }
            }
            .frame(maxWidth: .infinity, minHeight: GPSize.tapTarget).padding(.vertical, GPSpace.s4)
            .background(
                answered ? Color(.surface3) : Color(.surface), in: RoundedRectangle(cornerRadius: GPRadius.m)
            )
            .overlay {
                let shape = RoundedRectangle(cornerRadius: GPRadius.m)
                if current {
                    shape.strokeBorder(Color(.text), lineWidth: GPSize.hairline * 2)
                } else if answered {
                    shape.strokeBorder(Color(.line), lineWidth: GPSize.hairline)
                } else {
                    shape.strokeBorder(
                        Color(.lineStrong), style: StrokeStyle(lineWidth: GPSize.hairline, dash: [GPSpace.s4]))
                }
            }
            .overlay(alignment: .topTrailing) {
                if flagged {
                    Image(systemName: "flag.fill").font(.system(size: GPSpace.s10)).padding(GPSpace.s4)
                        .accessibilityHidden(true)
                }
            }
            .foregroundStyle(Color(.text))
        }
        .buttonStyle(PressScaleStyle())
        .accessibilityLabel("Вопрос \(index + 1)")
        .accessibilityValue(
            Text(
                verbatim: [
                    answered ? String(interface: "отвечен") : String(interface: "без ответа"),
                    flagged ? String(interface: "отмечен") : "",
                ].filter { !$0.isEmpty }.joined(separator: ", "))
        )
        .accessibilityAddTraits(current ? .isSelected : [])
        .accessibilityIdentifier("overview.question.\(index)")
    }
}

/// Лист «Выйти из проверки?»: ответы сохранятся, время продолжит идти.
struct SessionExitSheet: View {
    let onContinue: () -> Void
    let onExit: () -> Void

    var body: some View {
        TrainingSheetContent(title: String(interface: "Выйти из проверки?"), onClose: onContinue) {
            Text("Ответы сохранятся, время продолжит идти").gpText(\.body).foregroundStyle(Color(.text2))
                .fixedSize(horizontal: false, vertical: true)
            SheetActions(
                secondary: String(interface: "Продолжить"), onSecondary: onContinue,
                primary: String(interface: "Выйти из проверки"), onPrimary: onExit)
        }
        .accessibilityIdentifier("session.confirmation")
    }
}

/// Пара кнопок листа: вторичная по ширине подписи и главная на остаток (`TrainingActions` веба).
struct SheetActions: View {
    let secondary: String
    let onSecondary: () -> Void
    let primary: String
    let onPrimary: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: GPSpace.s12) {
                secondaryButton
                primaryButton
            }
            VStack(spacing: GPSpace.s8) {
                primaryButton
                secondaryButton.frame(maxWidth: .infinity)
            }
        }
    }

    private var secondaryButton: some View {
        Button(action: onSecondary) { Text(verbatim: secondary).fixedSize(horizontal: false, vertical: true) }
            .buttonStyle(SecondaryCapsuleStyle()).accessibilityIdentifier("sheet.secondary")
    }

    private var primaryButton: some View {
        Button(action: onPrimary) { Text(verbatim: primary).fixedSize(horizontal: false, vertical: true) }
            .buttonStyle(PrimaryCapsuleStyle()).accessibilityIdentifier("sheet.primary")
    }
}

/// Содержимое листа тренировки: заголовок с ✕ и столбец действий. Высота листа — по содержимому (на iPhone — своя
/// высота шторки, на iPad и Mac — окно по содержимому), как `TrainingSheet` веба.
struct TrainingSheetContent<Content: View>: View {
    let title: String
    let onClose: () -> Void
    /// Фокус диктора на заголовке, когда лист подменяет содержимое под пальцем (подтверждение в «Вопросах»).
    var titleFocus: AccessibilityFocusState<Bool>.Binding?
    @ViewBuilder let content: () -> Content
    @State private var height: CGFloat = GPSize.opt * 4

    /// Высота листа — по содержимому, но не выше экрана: дальше содержимое листается (альбомный iPhone, крупный текст).
    var body: some View {
        ScrollView {
            sheetBody.onGeometryChange(for: CGFloat.self) {
                $0.size.height
            } action: {
                height = $0
            }
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationDetents([.height(height)])
        .presentationBackground(Color(.bg))
        .presentationDragIndicator(.hidden)
        #if os(macOS)
            .frame(minWidth: GPLayout.contentMax * 0.6, idealHeight: height)
            .onExitCommand(perform: onClose)
        #endif
    }

    private var sheetBody: some View {
        VStack(alignment: .leading, spacing: GPSpace.s20) {
            HStack(alignment: .firstTextBaseline, spacing: GPSpace.s12) {
                Text(verbatim: title).gpText(\.h2).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                    .optionalAccessibilityFocus(titleFocus)
                Button(action: onClose) {
                    Image(systemName: "xmark").font(.system(size: GPSize.iconSm, weight: .semibold))
                        .frame(width: GPSize.tapTarget, height: GPSize.tapTarget).contentShape(Rectangle())
                }
                .buttonStyle(PressScaleStyle()).foregroundStyle(Color(.text))
                .accessibilityLabel("Закрыть").accessibilityIdentifier("sheet.close")
            }
            content()
        }
        .foregroundStyle(Color(.text))
        .padding(GPLayout.gutter)
        .frame(maxWidth: GPLayout.contentMax)
        .accessibilityElement(children: .contain)
    }
}

/// «Время вышло» (R14) перед итогом: часы, текст о сохранённых ответах и «К итогу».
struct SessionTimeout: View {
    let screen: SessionModel.Screen
    let wide: Bool
    let onSummary: () -> Void
    /// Сессия кончилась под пальцем — диктор начинает с «Время вышло» (веб фокусирует заголовок).
    @AccessibilityFocusState private var titleFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(spacing: GPSpace.s16) {
                    Image(systemName: "clock").font(.system(size: GPSpace.s40, weight: .regular))
                        .foregroundStyle(Color(.text2)).accessibilityHidden(true)
                    Text("Время вышло").gpText(\.h1).accessibilityAddTraits(.isHeader)
                        .accessibilityFocused($titleFocused)
                    Text(
                        "Ответы сохранены: \(screen.answeredCount) из \(screen.training.total). Остальные засчитаны как без ответа — их разберём вместе со всеми."
                    )
                    .gpText(\.body).foregroundStyle(Color(.text2)).fixedSize(horizontal: false, vertical: true)
                }
                .multilineTextAlignment(.center).foregroundStyle(Color(.text))
                .frame(maxWidth: GPLayout.contentMax).padding(GPLayout.gutter).padding(.top, GPSpace.s64)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            HStack {
                if wide { Spacer(minLength: 0) }
                Button("К итогу", action: onSummary).buttonStyle(PrimaryCapsuleStyle(expands: !wide))
                    .accessibilityIdentifier("timeout.summary")
            }
            .padding(.horizontal, GPLayout.gutter).padding(.top, GPSpace.s12).padding(.bottom, GPSpace.s16)
            .frame(maxWidth: wide ? GPLayout.sessionMax : GPLayout.contentMax).frame(maxWidth: .infinity)
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("session.timeout")
        .onAppear { titleFocused = true }
    }
}

extension BuilderModel.Problem {
    var message: LocalizedStringKey {
        switch self {
        case .noQuestions: "Под этот выбор заданий пока нет — попробуйте другие темы или сложность."
        case .offline: "Нет сети — тренировку не начать. Попробуйте, когда она появится."
        case .failed: "Не получилось начать тренировку. Попробуйте ещё раз."
        }
    }
}

/// Подложка шторки и окна калькулятора: поверхность с кромкой и тенью только от неё — не от каждой клавиши (обзор).
/// Тень — от фигуры, утопленной на `space-10`: как отрицательный разлёт `0 −10px 40px −10px` у веба, без тёмной полосы
/// над шторкой. Тень — от тёмного `onAccent`: в тёмной теме она не светится.
private struct CalculatorSurface<S: InsettableShape>: View {
    let shape: S

    var body: some View {
        ZStack {
            shape.fill(Color(.onAccent).opacity(GPOpacity.disabled)).padding(GPSpace.s10)
                .blur(radius: GPSpace.s20).offset(y: -GPSpace.s10)
            shape.fill(Color(.surface))
            shape.strokeBorder(Color(.line), lineWidth: GPSize.hairline)
        }
        .accessibilityHidden(true)
    }
}
