import UIKit
import XCTest

/// Сценарии через интерфейс, как это делает человек, против настоящего локального сервера (вход подменой,
/// DEV_AUTH=1). Адрес сервера — GP_UI_SERVER (гейт поднимает свой на отдельном порту), без него —
/// сервер разработки 127.0.0.1:8090. У каждого сценария свой пользователь.
@MainActor
final class AppFlowTests: XCTestCase {
    private var serverURL: String {
        ProcessInfo.processInfo.environment["GP_UI_SERVER"] ?? "http://127.0.0.1:8090"
    }

    /// Адрес, где точно никто не слушает: так выглядит «нет сети» для приложения.
    private var userPrefix = "ui"

    private let unreachableServer = "http://127.0.0.1:9"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    private func launch(
        reset: Bool, server: String? = nil, largeText: Bool = false, language: String = "ru", theme: String? = nil,
        useReviewTheme: Bool = true
    )
        -> XCUIApplication
    {
        let app = XCUIApplication()
        app.launchArguments =
            [
                "-AppleLanguages", "(\(language))", "-AppleLocale", language == "ru" ? "ru_RU" : "en_US",
                "-GPNoAnimations",
            ]
            + (reset ? ["-GPResetState"] : [])
        if let theme = theme ?? (useReviewTheme ? ProcessInfo.processInfo.environment["GP_REVIEW_THEME"] : nil) {
            guard ["light", "dark"].contains(theme) else {
                XCTFail("Неизвестное значение GP_REVIEW_THEME: \(theme)")
                return app
            }
            app.launchArguments += ["-GPColorTheme", theme]
        }
        if largeText {
            app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        }
        app.launchEnvironment["GP_API_BASE_URL"] = server ?? serverURL
        app.launch()
        return app
    }

    func testFirstLaunchOverridesLightSystemAndAppleIsWhite() throws {
        let previous = XCUIDevice.shared.appearance
        defer { XCUIDevice.shared.appearance = previous }
        XCUIDevice.shared.appearance = .light
        XCTAssertEqual(XCUIDevice.shared.appearance, .light)
        let app = launch(reset: true, useReviewTheme: false)
        let apple = app.buttons["signin.apple"]
        XCTAssertTrue(apple.waitForExistence(timeout: 10))
        let image = XCUIScreen.main.screenshot().image
        try expectPixel(image, at: CGPoint(x: 4, y: image.size.height / 2), rgb: backgroundRGB("dark"))
        try expectPixel(
            image, at: CGPoint(x: apple.frame.minX + apple.frame.height / 2, y: apple.frame.midY), rgb: (255, 255, 255))
        if let path = ProcessInfo.processInfo.environment["GP_REVIEW_OUTPUT"] {
            try XCUIScreen.main.screenshot().pngRepresentation.write(
                to: URL(filePath: path).appending(path: "first-launch-system-light-app-dark.png"))
        }
    }

    func testFoundationScreensForReview() throws {
        XCUIDevice.shared.orientation = .portrait
        let app = launch(reset: true)
        XCTAssertTrue(app.buttons["signin.apple"].waitForExistence(timeout: 10))
        try capture("signin")
        signIn(app)
        try capture("home")
        // На iPad родная навигация переезжает в верхнюю панель и не имеет роли TabBar.
        app.buttons["Прогресс"].firstMatch.tap()
        app.buttons["shell.profile"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["settings.etsDisclaimer"].waitForExistence(timeout: 5))
        try capture("settings")
    }

    func testStoredLightThemeSurvivesLaunchAndResetReturnsDark() throws {
        var app = launch(reset: true, theme: "light", useReviewTheme: false)
        XCTAssertTrue(app.buttons["signin.apple"].waitForExistence(timeout: 10))
        var image = XCUIScreen.main.screenshot().image
        try expectPixel(image, at: CGPoint(x: 4, y: image.size.height / 2), rgb: backgroundRGB("light"))
        app.terminate()
        app = launch(reset: false, useReviewTheme: false)
        XCTAssertTrue(app.buttons["signin.apple"].waitForExistence(timeout: 10))
        image = XCUIScreen.main.screenshot().image
        try expectPixel(image, at: CGPoint(x: 4, y: image.size.height / 2), rgb: backgroundRGB("light"))
        app.terminate()
        app = launch(reset: true, useReviewTheme: false)
        XCTAssertTrue(app.buttons["signin.apple"].waitForExistence(timeout: 10))
        image = XCUIScreen.main.screenshot().image
        try expectPixel(image, at: CGPoint(x: 4, y: image.size.height / 2), rgb: backgroundRGB("dark"))
    }

    private func backgroundRGB(_ theme: String) throws -> (Int, Int, Int) {
        // Проверяем пиксель приложения против источника цветов, без второй палитры в тестах.
        struct Asset: Decodable {
            struct Entry: Decodable {
                struct Appearance: Decodable { let value: String }
                struct Color: Decodable {
                    struct Components: Decodable {
                        let red: String
                        let green: String
                        let blue: String
                    }
                    let components: Components
                }
                let color: Color
                let appearances: [Appearance]?
            }
            let colors: [Entry]
        }
        let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let url = root.appending(path: "design/tokens/generated/apple/GPColors.xcassets/bg.colorset/Contents.json")
        let asset = try JSONDecoder().decode(Asset.self, from: Data(contentsOf: url))
        let color = try XCTUnwrap(
            asset.colors.first { entry in
                theme == "dark" ? entry.appearances?.contains { $0.value == "dark" } == true : entry.appearances == nil
            }
        ).color.components
        func channel(_ value: String) throws -> Int { Int((try XCTUnwrap(Double(value)) * 255).rounded()) }
        return try (channel(color.red), channel(color.green), channel(color.blue))
    }

    private func expectPixel(
        _ image: UIImage, at point: CGPoint, rgb: (Int, Int, Int), file: StaticString = #filePath, line: UInt = #line
    ) throws {
        let cg = try XCTUnwrap(image.cgImage, file: file, line: line)
        let scale = CGFloat(cg.width) / image.size.width
        let pixel = try XCTUnwrap(
            cg.cropping(to: CGRect(x: point.x * scale, y: point.y * scale, width: 1, height: 1)), file: file, line: line
        )
        var data = [UInt8](repeating: 0, count: 4)
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB), file: file, line: line)
        try data.withUnsafeMutableBytes { buffer in
            let context = try XCTUnwrap(
                CGContext(
                    data: buffer.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: space,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue), file: file, line: line)
            context.draw(pixel, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        }
        for (index, expected) in [rgb.0, rgb.1, rgb.2].enumerated() {
            XCTAssertLessThanOrEqual(
                abs(Int(data[index]) - expected), 3, "Цвет пикселя \(point)", file: file, line: line)
        }
    }

    @discardableResult
    private func signIn(_ app: XCUIApplication) -> String {
        let name = app.textFields["signin.dev.name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10), "нет поля входа подменой")
        name.tap()
        let userName = "\(userPrefix)-\(UUID().uuidString.prefix(12).lowercased())"
        name.typeText(userName)
        app.buttons["signin.dev.submit"].tap()
        let choice = app.buttons["exam.choose.gre"]
        XCTAssertTrue(choice.waitForExistence(timeout: 15), "после первого входа нет выбора экзамена")
        choice.tap()
        XCTAssertTrue(app.buttons["home.configure"].waitForExistence(timeout: 15), "нет главной тренировки")
        return userName
    }

    func testEnglishNewAccountUsesInterfaceLanguage() async throws {
        let app = launch(reset: true, language: "en")
        let name = signIn(app)
        // Повторный вход в тот же тестовый аккаунт язык не меняет: ответ проверяет, с чем его создало приложение.
        var request = URLRequest(url: try XCTUnwrap(URL(string: serverURL + "/api/auth/dev")))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "name": name, "transport": "bearer", "clientKind": "ios",
        ])
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        struct Session: Decodable {
            struct User: Decodable { let locale: String }
            let user: User
        }
        XCTAssertEqual(try JSONDecoder().decode(Session.self, from: data).user.locale, "en")
        app.tabBars.buttons["Progress"].firstMatch.tap()
        app.buttons["shell.profile"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["settings.etsDisclaimer"].waitForExistence(timeout: 5))
        XCTAssertTrue(
            app.staticTexts["settings.etsDisclaimer"].label.hasPrefix("GRE® and TOEFL® are registered trademarks"))
    }

    func testFirstEntryChoosesExamAndEmptyTabs() {
        let app = launch(reset: true)
        signIn(app)
        app.buttons["Слова"].firstMatch.tap()
        XCTAssertTrue(app.scrollViews["shell.empty.words"].waitForExistence(timeout: 5))
        // Вкладка «Экзамен» GRE — раздел эссе вместо заглушки (X8–X10, бриф 10.12.2026).
        app.buttons["Экзамен"].firstMatch.tap()
        XCTAssertTrue(app.scrollViews["essay.home"].waitForExistence(timeout: 5))
        app.buttons["Тренировка"].firstMatch.tap()
        XCTAssertTrue(app.buttons["home.configure"].waitForExistence(timeout: 5))
    }

    func testSessionSurvivesRelaunch() {
        let app = launch(reset: true)
        signIn(app)
        app.terminate()

        let again = launch(reset: false)
        XCTAssertTrue(again.buttons["home.configure"].waitForExistence(timeout: 15))
        XCTAssertFalse(again.buttons["signin.apple"].exists)
    }

    func testSignOutReturnsToSignInForGood() {
        let app = launch(reset: true)
        signIn(app)
        app.tabBars.buttons["Прогресс"].firstMatch.tap()
        app.buttons["shell.profile"].firstMatch.tap()
        let disclaimer = app.staticTexts["settings.etsDisclaimer"]
        XCTAssertTrue(disclaimer.waitForExistence(timeout: 5))
        XCTAssertEqual(
            disclaimer.label,
            "GRE® and TOEFL® are registered trademarks of Educational Testing Service (ETS). This product is not endorsed or approved by ETS."
        )
        app.buttons["settings.signOut"].tap()
        XCTAssertTrue(app.buttons["signin.apple"].waitForExistence(timeout: 5))
        app.terminate()

        let again = launch(reset: false)
        XCTAssertTrue(
            again.buttons["signin.apple"].waitForExistence(timeout: 10),
            "после выхода и перезапуска вход не должен вернуться")
    }

    func testOfflineKeepsCachedHomeAndExplainsStart() {
        let app = launch(reset: true)
        signIn(app)
        app.terminate()

        let offline = launch(reset: false, server: unreachableServer)
        XCTAssertTrue(
            offline.buttons["home.configure"].waitForExistence(timeout: 10),
            "без сети должна остаться сохранённая главная")
        // ShellNotice объединён для VoiceOver и имеет роль текста; прежний контейнер Today имел роль Other.
        let notice = offline.descendants(matching: .any)["home.stale"]
        XCTAssertTrue(notice.waitForExistence(timeout: 15), "нет строки «Нет сети»")
        XCTAssertTrue(notice.label.contains("Нет сети"))
        offline.buttons["home.start"].tap()
        XCTAssertTrue(
            offline.descendants(matching: .any)["home.startError"].waitForExistence(timeout: 5),
            "нет объяснения, что нужна сеть")
        XCTAssertFalse(offline.navigationBars["Слова"].exists, "без сети шаг не должен открываться")
    }

    func testProvidersWithoutAccountsSayItHonestly() {
        let app = launch(reset: true)
        let google = app.buttons["signin.google"]
        XCTAssertTrue(google.waitForExistence(timeout: 10))
        google.tap()
        let message = app.staticTexts["signin.message"]
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        XCTAssertTrue(message.label.contains("ещё не подключён"), message.label)
    }

    func testTrainingBuilderStartAndContinueAfterRelaunch() {
        let app = launch(reset: true)
        signIn(app)
        app.swipeUp()
        app.buttons["home.configure"].tap()
        XCTAssertTrue(app.buttons["builder.start"].waitForExistence(timeout: 10))
        // Full-screen cover сохраняет TabView в иерархии; под экраном тренировки вкладки недоступны.
        let hiddenTabs = expectation(
            for: NSPredicate(format: "hittable == false"), evaluatedWith: app.tabBars.firstMatch)
        wait(for: [hiddenTabs], timeout: 5)
        tapSegment(app.buttons["builder.count.5"])
        app.buttons["builder.topics"].tap()
        XCTAssertTrue(app.buttons["builder.topics.done"].waitForExistence(timeout: 5))
        let topics = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "builder.topic."))
        XCTAssertGreaterThan(topics.count, 1)
        // В наборе для разработки без «причины и следствия» средних заданий четыре: три контраста и одно сходство.
        app.buttons["builder.topic.cause-effect"].tap()
        tapSegment(app.buttons["builder.difficulty.Средняя"])
        app.buttons["builder.topics.done"].tap()
        XCTAssertTrue(app.buttons["builder.count.5"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["builder.count.5"].isSelected, "число вопросов сохранилось после тем")
        XCTAssertTrue(app.buttons["builder.topics"].label.contains("средняя"), app.buttons["builder.topics"].label)
        XCTAssertTrue(app.buttons["builder.topics"].label.contains("2 из 3"), app.buttons["builder.topics"].label)
        app.buttons["builder.topics"].tap()
        XCTAssertTrue(app.buttons["builder.topics.done"].waitForExistence(timeout: 5))
        XCTAssertFalse(isChosen(app.buttons["builder.topic.cause-effect"]))
        XCTAssertTrue(app.buttons["builder.difficulty.Средняя"].isSelected)
        app.buttons["builder.topics.done"].tap()
        XCTAssertTrue(app.buttons["builder.start"].label.contains("4 вопроса"), app.buttons["builder.start"].label)
        app.buttons["builder.start"].tap()
        XCTAssertTrue(app.otherElements["training.session"].waitForExistence(timeout: 10))
        app.terminate()

        let again = launch(reset: false, server: unreachableServer)
        let resume = again.buttons["home.continue"]
        XCTAssertTrue(resume.waitForExistence(timeout: 10), "тренировка должна пережить перезапуск без сети")
        XCTAssertTrue(
            resume.label.replacingOccurrences(of: "\u{00A0}", with: " ").contains("Вопрос 1 из 4"), resume.label)
        resume.tap()
        XCTAssertTrue(again.otherElements["training.session"].waitForExistence(timeout: 5))
        // «Практика» закрывается ✕ шапки сразу, без подтверждения.
        again.buttons["session.close"].tap()
        XCTAssertTrue(again.buttons["home.configure"].waitForExistence(timeout: 5))
    }

    func testTrainingClosePreservesHomeScroll() {
        let app = launch(reset: true, largeText: true)
        signIn(app)
        app.swipeUp()
        let entry = app.buttons["home.configure"]
        XCTAssertTrue(entry.isHittable)
        let originalY = entry.frame.midY
        entry.tap()
        XCTAssertTrue(app.buttons["builder.start"].waitForExistence(timeout: 10))
        app.buttons["training.close"].tap()
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        XCTAssertTrue(entry.isHittable)
        XCTAssertEqual(entry.frame.midY, originalY, accuracy: 2)
    }

    /// quantTopics — раздел Quant (тип по умолчанию — сравнение величин) и только эти темы, по заданию на тему;
    /// type — тип заданий из листа типов (`QuestionType`), без него — первый тип раздела; signedIn — вторая сессия того же
    /// запуска: вход уже был, приложение на главной.
    private func startSession(
        _ app: XCUIApplication, check: Bool = false, threeBlanks: Bool = false, quantTopics: [String]? = nil,
        verbalTopics: [String]? = nil, difficulty: String? = nil, type: String? = nil, signedIn: Bool = false
    ) {
        let topics = quantTopics ?? verbalTopics
        if !signedIn { signIn(app) }
        app.swipeUp()
        app.buttons["home.configure"].tap()
        XCTAssertTrue(app.buttons["builder.start"].waitForExistence(timeout: 10))
        if quantTopics != nil { tapSegment(app.buttons["builder.section.Quant"]) }
        if let type {
            app.buttons["builder.type"].tap()
            let row = app.buttons["builder.type.\(type)"]
            XCTAssertTrue(row.waitForExistence(timeout: 5), "нет типа \(type)")
            row.tap()
            XCTAssertTrue(app.buttons["builder.start"].waitForExistence(timeout: 5))
        }
        // Число вопросов — сегментами 5/10/15/20 (R1); размер сессии задают темы и сложность ниже, «Проверка» берёт
        // длину секции, а сервер отдаёт не больше подходящих заданий.
        tapSegment(app.buttons["builder.count.5"])
        if check { tapSegment(app.buttons["builder.mode.Проверка"]) }
        app.buttons["builder.topics"].tap()
        XCTAssertTrue(app.buttons["builder.topics.done"].waitForExistence(timeout: 5))
        let prefix = "builder.topic."
        let all = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix))
        // Контраст: в открытом наборе все ответы — A, средних заданий ровно три. Три пропуска — одно трудное задание
        // сходства, у двух пропусков — A и D.
        let wanted = topics ?? [threeBlanks ? "similarity-signals" : "contrast-signals"]
        // Строки тем — флажки со значением «Выбрана / Не выбрана»: без них размер сессии не сузится, и сценарий упадёт
        // дальше с непонятной причиной.
        // У новых типов в наборе для разработки бывает одна тема — тогда хватит и её.
        XCTAssertGreaterThanOrEqual(all.count, type == nil ? 2 : 1, "нет строк тем")
        for element in all.allElementsBoundByIndex
        where isChosen(element) != wanted.contains(String(element.identifier.dropFirst(prefix.count))) {
            element.tap()
        }
        for element in all.allElementsBoundByIndex {
            let expected = wanted.contains(String(element.identifier.dropFirst(prefix.count)))
            XCTAssertEqual(isChosen(element), expected, element.identifier)
        }
        if let level = difficulty ?? (topics == nil ? (threeBlanks ? "Трудная" : "Средняя") : nil) {
            tapSegment(app.buttons["builder.difficulty.\(level)"])
        }
        app.buttons["builder.topics.done"].tap()
        let start = app.buttons["builder.start"]
        // На iOS 18 завершение события «Готово» не гарантирует, что шторка уже перестала перехватывать касание.
        let ready = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in
                !app.buttons["builder.topics.done"].exists && start.isHittable && start.isEnabled
            }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed)
        start.tap()
        XCTAssertTrue(app.staticTexts["session.progress"].waitForExistence(timeout: 10))
    }

    private func isChosen(_ topic: XCUIElement) -> Bool { topic.value as? String == "Выбрана" }

    /// Сегмент стиля B — кнопка с признаком «выбран»: нажали и дождались выбора.
    private func tapSegment(_ segment: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(segment.waitForExistence(timeout: 5), segment.identifier, file: file, line: line)
        segment.tap()
        let selected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "selected == true"), object: segment)
        XCTAssertEqual(XCTWaiter.wait(for: [selected], timeout: 5), .completed, file: file, line: line)
    }

    /// Формулы Quant (#23) через интерфейс, на задании из набора для разработки: условие, величины и разбор приходят с
    /// сервера записью \( … \), а VoiceOver читает их словами — в разборе по-русски, с десятичной запятой «0{,}25».
    func testTrainingQuantFormulasAreSpokenInWords() throws {
        let app = launch(reset: true)
        startSession(app, quantTopics: ["exponents-roots"])
        let condition = app.descendants(matching: .any)["question.condition"]
        XCTAssertTrue(condition.waitForExistence(timeout: 10))
        XCTAssertEqual(condition.label, "0 is less than x is less than 1")
        // Подпись и значение величины VoiceOver читает одним элементом.
        for quantity in ["Quantity A, x squared", "Quantity B, square root of x"] {
            let element = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", quantity))
            XCTAssertTrue(element.firstMatch.exists, quantity)
        }
        try capture("formula-question")
        app.buttons["option.B"].tap()
        app.buttons["question.check"].tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["explanation.verdict"].label, "Верно.")
        let solution = app.descendants(matching: .any)["explanation.solution"]
        XCTAssertEqual(
            solution.label,
            "Для числа между 0 и 1 квадрат его уменьшает, а корень увеличивает: x в квадрате меньше x меньше корень из x. "
                + "Например, x равно 0,25: x в квадрате равно 0,0625, корень из x равно 0,5. Больше величина B.")
        if !solution.isHittable { app.swipeUp() }
        try capture("formula-explanation")
        app.descendants(matching: .any)["explanation.language"].buttons["EN"].tap()
        let english = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label CONTAINS %@", "With x equals 0.25: x squared equals 0.0625"),
            object: solution)
        XCTAssertEqual(XCTWaiter.wait(for: [english], timeout: 5), .completed, solution.label)
    }

    /// Теория по теме (R18) через интерфейс: строка темы в разборе, «Что повторить», RU/EN, мини-проверка на
    /// устройстве и «Потренировать» — конструктор с одной темой статьи и новая сессия вместо стека. Нужен сервер со
    /// статьями-образцами (`greprep seed-dev` кладёт `server/internal/theory/testdata/theory.json` одобренными: у
    /// тем contrast-signals и geometry статья есть).
    func testTheoryFromExplanationAndSummaryToPractice() throws {
        let app = launch(reset: true)
        // Лёгкое задание контраста в наборе одно — сессия из одного вопроса.
        startSession(app, verbalTopics: ["contrast-signals"], difficulty: "Лёгкая")
        choose(app, correct: false)
        app.buttons["question.check"].tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
        let link = app.buttons["theory.link"]
        XCTAssertTrue(link.waitForExistence(timeout: 5), "нет строки темы в разборе")
        reveal(link, in: app)
        // Одна строка, как на вебе (R4): тема и минуты чтения на языке разбора. Минуты — из задания (theoryMinutes):
        // статья заранее не загружается.
        let minutes = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label == %@", "Тема: Слова-сигналы контраста · теория 2\u{00A0}мин"),
            object: link)
        XCTAssertEqual(XCTWaiter.wait(for: [minutes], timeout: 10), .completed, link.label)
        try capture("theory-link")
        link.tap()
        let title = app.staticTexts["theory.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "страница теории не открылась")
        XCTAssertEqual(title.label, "Слова-сигналы контраста")
        XCTAssertEqual(app.staticTexts["theory.kicker"].label, "Теория · Verbal · 2\u{00A0}мин чтения")
        try capture("theory")
        app.descendants(matching: .any)["theory.language"].buttons["EN"].tap()
        let english = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label == %@", "Contrast signal words"), object: title)
        XCTAssertEqual(XCTWaiter.wait(for: [english], timeout: 5), .completed, title.label)
        // Пометка и подписи блоков — на языке статьи, кнопка — на языке интерфейса.
        XCTAssertEqual(app.staticTexts["theory.kicker"].label, "Theory · Verbal · 2\u{00A0}min read")
        XCTAssertEqual(app.buttons["theory.practice"].label, "Потренировать")
        app.descendants(matching: .any)["theory.language"].buttons["RU"].tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()

        app.buttons["question.next"].tap()
        let summaryTheory = app.buttons["summary.theory.contrast-signals"]
        XCTAssertTrue(summaryTheory.waitForExistence(timeout: 5), "в «Что повторить» нет ссылки на теорию")
        try capture("summary-theory")
        summaryTheory.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 5))

        // Мини-проверка: ответ проверяется на устройстве, разбор — теми же компонентами, что в тренировке.
        let check = app.descendants(matching: .any)["theory.check.flip-the-clue.6"]
        let option = check.buttons["option.C"]
        reveal(option, in: app)
        option.tap()
        let submit = check.buttons["theory.check.submit"]
        reveal(submit, in: app)
        submit.tap()
        let verdict = check.staticTexts["explanation.verdict"]
        XCTAssertTrue(verdict.waitForExistence(timeout: 5))
        XCTAssertTrue(verdict.label.hasPrefix("Неверно."), verdict.label)
        // Вердикт — над условием, на месте подсказки (как на вебе): подсказки после проверки нет.
        XCTAssertFalse(check.staticTexts["theory.check.instruction"].exists)
        XCTAssertLessThan(verdict.frame.minY, check.descendants(matching: .any)["question.prompt"].frame.minY)
        XCTAssertEqual(check.staticTexts["theory.check.note"].label, "Ответ не\u{00A0}идёт в\u{00A0}статистику")
        XCTAssertFalse(check.links["theory.link"].exists || check.buttons["theory.link"].exists)
        reveal(check.buttons["explanation.whyNotToggle"], in: app)
        try capture("theory-check")

        app.buttons["theory.practice"].tap()
        let start = app.buttons["builder.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10), "«Потренировать» не открыл конструктор")
        let topic = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label CONTAINS %@", "1 из"), object: app.buttons["builder.topics"])
        XCTAssertEqual(XCTWaiter.wait(for: [topic], timeout: 10), .completed, app.buttons["builder.topics"].label)
        let ready = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in start.isEnabled && start.isHittable }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
        start.tap()
        XCTAssertTrue(app.staticTexts["session.progress"].waitForExistence(timeout: 10))
        // Новая сессия — корень потока: страницы теории и прошлой сессии под ней нет.
        XCTAssertTrue(app.buttons["session.close"].exists)
        XCTAssertFalse(app.staticTexts["theory.title"].exists)
    }

    /// Схема статьи на устройстве: тема geometry (Quant) — треугольник из разобранного SVG, для диктора — словесное
    /// описание; проверка вида «число» приложению не пришла (его нет в X-Training-Capabilities). Сервер — как выше.
    func testTheoryDiagramFromQuantExplanation() throws {
        let app = launch(reset: true)
        startSession(app, quantTopics: ["geometry"])
        app.buttons["option.A"].tap()
        app.buttons["question.check"].tap()
        let link = app.buttons["theory.link"]
        XCTAssertTrue(link.waitForExistence(timeout: 5), "нет строки темы в разборе")
        reveal(link, in: app)
        link.tap()
        let title = app.staticTexts["theory.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        XCTAssertEqual(title.label, "Геометрия")
        let diagram = app.descendants(matching: .any)["theory.diagram"]
        reveal(diagram, in: app)
        // Схема целиком в кадре, а не только её верх у нижней кнопки: медленный жест с удержанием — без инерции.
        let top = app.navigationBars.firstMatch.frame.maxY
        if diagram.frame.minY > top {
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
            from.press(
                forDuration: 0.1, thenDragTo: from.withOffset(CGVector(dx: 0, dy: top - diagram.frame.minY)),
                withVelocity: .slow, thenHoldForDuration: 0.5)
        }
        XCTAssertEqual(
            diagram.label, "Треугольник с углами 50 и 60 градусов у основания и неизвестным углом x наверху.")
        try capture("theory-diagram")
        let checks = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH %@", "theory.check.triangle-angles."))
        // Сравнение величин и (с 3б-1, когда Apple объявил ввод числа) проверка с числом.
        XCTAssertEqual(checks.count, 2, "на странице две проверки — сравнение величин и ввод числа")
    }

    /// Схема во весь экран (DESIGN.md, «Схема теории (R18)»): нажатие на карточку открывает лист, для диктора — то же
    /// описание; щипок и двойное нажатие увеличивают, увеличенную лист не смахивает (жест двигает схему); «Закрыть» и
    /// смахивание вниз целой схемы закрывают. Сервер — как выше.
    func testTheoryDiagramFullScreenZoomAndClose() throws {
        let app = launch(reset: true)
        startSession(app, quantTopics: ["geometry"])
        app.buttons["option.A"].tap()
        app.buttons["question.check"].tap()
        let link = app.buttons["theory.link"]
        XCTAssertTrue(link.waitForExistence(timeout: 5), "нет строки темы в разборе")
        reveal(link, in: app)
        link.tap()
        let open = app.buttons["theory.diagram.open"]
        XCTAssertTrue(open.waitForExistence(timeout: 10))
        reveal(open, in: app)
        XCTAssertEqual(open.label, "Схема во\u{00A0}весь экран")
        open.tap()
        let viewer = app.descendants(matching: .any)["theory.viewer.diagram"]
        XCTAssertTrue(viewer.waitForExistence(timeout: 5), "лист схемы не открылся")
        XCTAssertEqual(
            viewer.label, "Треугольник с углами 50 и 60 градусов у основания и неизвестным углом x наверху.")
        XCTAssertTrue(app.descendants(matching: .any)["theory.viewer.caption"].exists)
        try capture("theory-viewer")
        // Смахнуть вниз целую схему — лист закрывается.
        viewer.swipeDown(velocity: .fast)
        XCTAssertTrue(viewer.waitForNonExistence(timeout: 5), "смахивание вниз не закрыло лист")
        XCTAssertTrue(open.waitForExistence(timeout: 5))

        open.tap()
        XCTAssertTrue(viewer.waitForExistence(timeout: 5))
        XCTAssertEqual(viewer.value as? String, "Вся схема")
        // До ×4: рисунок 200 × 120 становится выше листа — его можно двигать и по вертикали (пределы — по рисунку,
        // а не по сцене: ниже ×4 он на iPhone ниже листа и стоит по середине).
        viewer.pinch(withScale: 8, velocity: 3)
        let pinched = zoom(viewer)
        XCTAssertEqual(pinched.scale, 400)
        try capture("theory-viewer-zoomed")
        // Увеличенную схему палец двигает вниз — лист остаётся, а схема едет.
        viewer.swipeDown()
        XCTAssertTrue(viewer.exists, "сдвиг увеличенной схемы закрыл лист")
        let down = zoom(viewer)
        XCTAssertEqual(down.scale, 400)
        XCTAssertGreaterThan(down.y, pinched.y, "схема не сдвинулась вниз: \(viewer.value ?? "")")
        XCTAssertEqual(down.x, pinched.x, accuracy: 30, "сдвиг вниз увёл схему вбок: \(viewer.value ?? "")")
        // Щипком обратно к «вся схема»: перетаскивание выключается посреди жеста и не должно оставить свой след —
        // после двойного нажатия сдвиг идёт за пальцем, без прыжка.
        viewer.pinch(withScale: 0.1, velocity: -3)
        expectValue(viewer, "Вся схема")
        viewer.doubleTap()
        let tapped = zoom(viewer)
        XCTAssertEqual(tapped.scale, 250)
        viewer.swipeRight()
        XCTAssertTrue(viewer.exists)
        let right = zoom(viewer)
        XCTAssertEqual(right.scale, 250)
        XCTAssertGreaterThan(right.x, tapped.x, "схема не сдвинулась вправо: \(viewer.value ?? "")")
        // Двойное нажатие возвращает всю схему, и смахивание вниз снова закрывает лист.
        viewer.doubleTap()
        expectValue(viewer, "Вся схема")
        viewer.swipeDown(velocity: .fast)
        XCTAssertTrue(viewer.waitForNonExistence(timeout: 5), "смахивание всей схемы не закрыло лист")

        open.tap()
        XCTAssertTrue(viewer.waitForExistence(timeout: 5))
        let close = app.buttons["theory.viewer.close"]
        XCTAssertEqual(close.label, "Закрыть")
        close.tap()
        XCTAssertTrue(viewer.waitForNonExistence(timeout: 5), "«Закрыть» не закрыла лист")
        XCTAssertTrue(app.staticTexts["theory.title"].exists)
    }

    /// Масштаб (в процентах) и сдвиг схемы во весь экран — из значения холста для диктора; «Вся схема» — 100, 0, 0.
    private func zoom(_ viewer: XCUIElement) -> (scale: Int, x: Int, y: Int) {
        let value = (viewer.value as? String ?? "").replacingOccurrences(of: "−", with: "-")
        let numbers = value.matches(of: /-?\d+/).compactMap { Int($0.output) }
        guard numbers.count == 3 else {
            XCTAssertEqual(value, "Вся схема")
            return (100, 0, 0)
        }
        return (numbers[0], numbers[1], numbers[2])
    }

    private func expectValue(_ element: XCUIElement, _ value: String) {
        let match = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [match], timeout: 5), .completed, element.value as? String ?? "")
    }

    /// Прокрутка до элемента: длинная страница теории и разбор под заданием не помещаются в экран iPhone.
    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        var swipes = 0
        while !(element.exists && element.isHittable), swipes < 10 {
            app.swipeUp()
            swipes += 1
        }
        XCTAssertTrue(element.isHittable, "не дотянулись до \(element)")
    }

    private func choose(_ app: XCUIApplication, correct: Bool) {
        let options = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "option."))
        XCTAssertTrue(options.firstMatch.waitForExistence(timeout: 5))
        let count = options.count
        app.buttons[correct ? "option.A" : "option.C"].tap()
        if count > 5 { app.buttons[correct ? "option.D" : "option.F"].tap() }
        if count > 6 { app.buttons[correct ? "option.G" : "option.I"].tap() }
    }

    private func capture(_ name: String) throws {
        if let path = ProcessInfo.processInfo.environment["GP_REVIEW_OUTPUT"] {
            let theme = ProcessInfo.processInfo.environment["GP_REVIEW_THEME"] ?? "dark"
            let device =
                UIDevice.current.userInterfaceIdiom == .pad
                ? (XCUIDevice.shared.orientation.isLandscape ? "ipad-landscape" : "ipad") : "iphone"
            try XCUIScreen.main.screenshot().pngRepresentation.write(
                to: URL(filePath: path).appending(path: "\(name)-\(device)-\(theme).png"))
        }
    }

    func testTrainingPracticeToSummary() throws {
        let app = launch(reset: true)
        if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
        startSession(app)
        try capture("question")
        choose(app, correct: true)
        app.buttons["question.check"].tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["explanation.verdict"].label, "Верно.")
        app.buttons["question.next"].tap()
        choose(app, correct: false)
        app.buttons["question.check"].tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["explanation.verdict"].label.hasPrefix("Неверно."))
        if !app.buttons["explanation.whyNotToggle"].isHittable { app.swipeUp() }
        app.buttons["explanation.whyNotToggle"].tap()
        XCTAssertTrue(app.staticTexts["explanation.whyNot"].firstMatch.waitForExistence(timeout: 5))
        if !app.staticTexts["explanation.whyNot"].firstMatch.isHittable { app.swipeUp() }
        try capture("explanation")
        app.descendants(matching: .any)["explanation.language"].buttons["EN"].tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].label.hasPrefix("Incorrect."))
        app.descendants(matching: .any)["explanation.language"].buttons["RU"].tap()
        app.buttons["question.next"].tap()
        app.buttons["question.dontKnow"].tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
        app.buttons["question.next"].tap()
        XCTAssertTrue(app.buttons["summary.repeat"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Что повторить"].exists)
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "из 3 верно")).firstMatch.exists)
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "вопросы 2 и 3")).firstMatch.exists)
        try capture("summary")
        app.buttons["summary.done"].tap()
        XCTAssertTrue(app.buttons["home.configure"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["home.continue"].exists)
        XCUIDevice.shared.orientation = .portrait
    }

    /// Ввод числа и дроби (R11, R11b) и «Несколько ответов» (R10) на заданиях набора для разработки — одним запуском:
    /// шаг iPhone в гейте ограничен 25 минутами, а запуск со входом стоит четверть сценария. Буква в поле числа не
    /// принимается, «3,5» с запятой засчитано, дробь не сокращают, ответ — в строке «Ваш ответ» с единицами; квадраты
    /// отмечаются и снимаются, засчитывается только полный набор.
    func testTrainingNumberFractionAndSeveralAnswers() throws {
        let app = launch(reset: true)
        startSession(app, quantTopics: ["numeric-values"], difficulty: "Лёгкая", type: "numeric_entry")
        for index in 0..<2 {
            let field = app.textFields["numeric.field.0"]
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            let fraction = app.textFields["numeric.field.1"].exists
            field.tap()
            if fraction {
                field.typeText("3")
                app.textFields["numeric.field.1"].tap()
                app.textFields["numeric.field.1"].typeText("6")
            } else {
                field.typeText("3,5a")
                XCTAssertEqual(field.value as? String, "3,5", "буква в поле числа не принимается")
            }
            if index == 0 { try capture(fraction ? "fraction-entry" : "number-entry") }
            app.buttons["question.check"].tap()
            XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
            XCTAssertEqual(app.staticTexts["explanation.verdict"].label, "Верно.")
            let yours = app.descendants(matching: .any)["numeric.yours"]
            XCTAssertTrue(yours.exists)
            XCTAssertTrue(yours.label.contains(fraction ? "3 / 6" : "3,5\u{00A0}meters"), yours.label)
            app.buttons["question.next"].tap()
        }
        XCTAssertTrue(app.buttons["summary.done"].waitForExistence(timeout: 5))
        app.buttons["summary.done"].tap()
        XCTAssertTrue(app.buttons["home.configure"].waitForExistence(timeout: 5))
        startSession(
            app, quantTopics: ["integer-properties"], difficulty: "Лёгкая", type: "multiple_choice_multi",
            signedIn: true)
        let check = app.buttons["question.check"]
        XCTAssertTrue(app.buttons["option.D"].waitForExistence(timeout: 5))
        XCTAssertFalse(check.isEnabled)
        for id in ["D", "F", "H"] { app.buttons["option.\(id)"].tap() }
        XCTAssertTrue(app.buttons["option.H"].isSelected)
        app.buttons["option.H"].tap()
        XCTAssertFalse(app.buttons["option.H"].isSelected, "второе касание снимает отметку")
        for id in ["H", "J"] {
            let option = app.buttons["option.\(id)"]
            if !option.isHittable { app.swipeUp() }
            option.tap()
        }
        XCTAssertTrue(check.isEnabled)
        check.tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["explanation.verdict"].label, "Верно.")
    }

    /// Рисунок Data Interpretation (R12) и калькулятор ETS (R13) через интерфейс, на задании из набора для разработки:
    /// график заказов виден с описанием для диктора, калькулятор считает сумму, шторка сворачивается до дисплея и
    /// разворачивается, «Перенести в ответ» ставит число в поле и закрывает калькулятор, ответ засчитан. После
    /// «Проверить» калькулятора нет — как на экзамене и у веба.
    func testTrainingFigureAndCalculatorTransfer() throws {
        let app = launch(reset: true)
        startSession(app, quantTopics: ["data-interpretation"], difficulty: "Трудная", type: "numeric_entry")
        let figure = app.descendants(matching: .any)["figure.scroll"]
        XCTAssertTrue(figure.waitForExistence(timeout: 5))
        XCTAssertEqual(
            figure.label, "On days 1, 2, 3, and 4 the shop received 6, 10, 14, and 18 orders, respectively.")
        app.buttons["session.calculator"].tap()
        let display = app.descendants(matching: .any)["calculator.display"]
        XCTAssertTrue(display.waitForExistence(timeout: 5))
        // Закрытый и открытый снова калькулятор помнит набранное: состояние — на всю сессию, как на экзамене.
        app.buttons["calculator.key.6"].tap()
        app.buttons["calculator.close"].tap()
        XCTAssertTrue(display.waitForNonExistence(timeout: 5))
        app.buttons["session.calculator"].tap()
        XCTAssertTrue(display.waitForExistence(timeout: 5))
        XCTAssertEqual(display.label, "6")
        for key in ["+", "1", "0", "+", "1", "4", "+", "1", "8", "="] {
            app.buttons["calculator.key.\(key)"].tap()
        }
        XCTAssertEqual(display.label, "48")
        // Свёрнутая шторка оставляет дисплей и перенос, клавиши уходят (решение Даши 13.11.2026).
        app.buttons["calculator.collapse"].tap()
        XCTAssertTrue(app.buttons["calculator.key.7"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["calculator.transfer"].exists)
        app.buttons["calculator.collapse"].tap()
        XCTAssertTrue(app.buttons["calculator.key.7"].waitForExistence(timeout: 5))
        app.buttons["calculator.transfer"].tap()
        XCTAssertTrue(display.waitForNonExistence(timeout: 5), "перенос закрывает калькулятор")
        XCTAssertEqual(app.textFields["numeric.field.0"].value as? String, "48")
        app.buttons["question.check"].tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["explanation.verdict"].label, "Верно.")
        XCTAssertFalse(app.buttons["session.calculator"].exists, "после проверки калькулятора нет")
        // Разбор: рисунок над строкой задания в списке и над вопросом на его странице, с тем же описанием.
        app.buttons["question.next"].tap()
        XCTAssertTrue(app.buttons["summary.review"].waitForExistence(timeout: 5))
        app.buttons["summary.review"].tap()
        XCTAssertTrue(app.buttons["review.item.0"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["figure.scroll"].waitForExistence(timeout: 5))
        app.buttons["review.item.0"].tap()
        let reviewFigure = app.descendants(matching: .any)["figure.scroll"]
        XCTAssertTrue(reviewFigure.waitForExistence(timeout: 5))
        XCTAssertEqual(
            reviewFigure.label, "On days 1, 2, 3, and 4 the shop received 6, 10, 14, and 18 orders, respectively.")
    }

    /// Задание к тексту (R7) и выбор предложения (R8) — одним запуском, как выше. Первый вопрос текста открывается на
    /// вкладке «Текст»; «Проверить» с неё переводит на «Вопрос» с вердиктом (решение Даши 15.12.2026; узкая раскладка —
    /// iPhone и iPad в книжной). Предложение выбирается касанием, после проверки — «Неверно.», верное отмечено.
    func testTrainingReadingTabsAndSentencePick() throws {
        let app = launch(reset: true)
        startSession(app, verbalTopics: ["reading-evidence"], difficulty: "Лёгкая", type: "multiple_choice")
        let text = app.buttons["passage.tab.text"]
        XCTAssertTrue(text.waitForExistence(timeout: 5))
        XCTAssertTrue(text.isSelected, "первый вопрос текста — на вкладке «Текст»")
        XCTAssertTrue(app.staticTexts["passage.paragraph.0"].exists)
        try capture("reading-text")
        app.buttons["passage.tab.question"].tap()
        XCTAssertTrue(app.buttons["option.B"].waitForExistence(timeout: 5))
        app.buttons["option.B"].tap()
        tapSegment(text)
        app.buttons["question.check"].tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
        let question = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "selected == true"), object: app.buttons["passage.tab.question"])
        XCTAssertEqual(XCTWaiter.wait(for: [question], timeout: 5), .completed)
        XCTAssertEqual(app.staticTexts["explanation.verdict"].label, "Верно.")
        try capture("reading-checked")
        app.buttons["question.next"].tap()
        XCTAssertTrue(app.buttons["summary.done"].waitForExistence(timeout: 5))
        app.buttons["summary.done"].tap()
        XCTAssertTrue(app.buttons["home.configure"].waitForExistence(timeout: 5))
        startSession(
            app, verbalTopics: ["reading-evidence"], difficulty: "Лёгкая", type: "select_in_passage", signedIn: true)
        let first = app.buttons["sentence.s1"]
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["question.check"].isEnabled)
        first.tap()
        let selected = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "Выбрано"), object: first)
        XCTAssertEqual(XCTWaiter.wait(for: [selected], timeout: 5), .completed, first.debugDescription)
        try capture("sentence")
        app.buttons["question.check"].tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["explanation.verdict"].label, "Неверно.")
        XCTAssertEqual(app.descendants(matching: .any)["sentence.s2"].value as? String, "верное")
        XCTAssertEqual(app.descendants(matching: .any)["sentence.s1"].value as? String, "ваш ответ")
    }

    func testTrainingCheckSkipFlagReturnAndFinish() throws {
        let app = launch(reset: true)
        if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
        startSession(app, check: true)
        XCTAssertTrue(app.staticTexts["session.timer"].exists)
        app.buttons["question.flag"].tap()
        // Без выбора главная кнопка «Проверки» — «Пропустить» (R14).
        XCTAssertEqual(app.buttons["question.next"].label, "Пропустить")
        app.buttons["question.next"].tap()
        choose(app, correct: true)
        app.buttons["question.next"].tap()
        // Оставляем ошибку для проверки повтора: после трёх верных ответов повторять нечего.
        choose(app, correct: false)
        // На последнем вопросе — «К списку вопросов»: лист «Вопросы».
        app.buttons["question.next"].tap()
        XCTAssertTrue(app.buttons["overview.finish"].waitForExistence(timeout: 5))
        try capture("overview")
        XCTAssertTrue(app.buttons["overview.question.0"].value as? String == "без ответа, отмечен")
        app.buttons["overview.question.0"].tap()
        XCTAssertEqual(app.staticTexts["session.progress"].label, "Вопрос 1 из 3")
        // «Назад» в «Проверке» — стрелка внизу: со второго вопроса на первый и обратно «Дальше».
        app.buttons["question.next"].tap()
        XCTAssertEqual(app.staticTexts["session.progress"].label, "Вопрос 2 из 3")
        app.buttons["question.previous"].tap()
        XCTAssertEqual(app.staticTexts["session.progress"].label, "Вопрос 1 из 3")
        choose(app, correct: true)
        app.buttons["question.overview"].tap()
        XCTAssertTrue(app.buttons["overview.question.0"].value as? String == "отвечен, отмечен")
        app.buttons["overview.finish"].tap()
        XCTAssertTrue(app.buttons["summary.done"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["session.timer"].exists)
        app.buttons["summary.repeat"].tap()
        XCTAssertTrue(app.staticTexts["session.progress"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["session.timer"].exists)
        app.buttons["session.close"].tap()
        XCUIDevice.shared.orientation = .portrait
    }

    /// «Практика» возвращается к засчитанному вопросу (R20): заметка, разбор за «Показать разбор», «К вопросу N» —
    /// обратно с невыбранным выбором.
    func testTrainingPracticeGoesBackAndReturns() throws {
        let app = launch(reset: true)
        startSession(app)
        choose(app, correct: true)
        app.buttons["question.check"].tap()
        app.buttons["question.next"].tap()
        XCTAssertEqual(app.staticTexts["session.progress"].label, "Вопрос 2 из 3")
        app.buttons["option.C"].tap()
        app.buttons["session.previous"].tap()
        XCTAssertEqual(app.staticTexts["session.progress"].label, "Вопрос 1 из 3")
        XCTAssertTrue(app.descendants(matching: .any)["session.pastNotice"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any)["explanation"].exists, "разбор прошлого — по кнопке")
        try capture("past")
        app.buttons["session.showExplanation"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["explanation"].waitForExistence(timeout: 5))
        app.buttons["question.return"].tap()
        XCTAssertEqual(app.staticTexts["session.progress"].label, "Вопрос 2 из 3")
        XCTAssertTrue(app.buttons["option.C"].isSelected, "невыбранный до конца выбор вернулся")
        app.buttons["session.close"].tap()
        XCTAssertTrue(app.buttons["home.continue"].waitForExistence(timeout: 10))
    }

    /// ✕ «Проверки» спрашивает «Выйти из проверки?»: «Продолжить» оставляет в сессии, «Выйти» — на главную.
    func testTrainingCheckExitAsksFirst() throws {
        let app = launch(reset: true)
        startSession(app, check: true)
        choose(app, correct: true)
        app.buttons["session.close"].tap()
        XCTAssertTrue(app.buttons["sheet.primary"].waitForExistence(timeout: 5))
        try capture("exit")
        app.buttons["sheet.secondary"].tap()
        // «Продолжить» закрывает лист и оставляет в той же сессии с тем же выбором.
        let closed = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"), object: app.buttons["sheet.primary"])
        XCTAssertEqual(XCTWaiter.wait(for: [closed], timeout: 5), .completed)
        XCTAssertTrue(app.buttons["option.A"].isSelected)
        // Главная лежит под полноэкранной тренировкой и в иерархии есть всегда — проверяем, что сессия на экране.
        XCTAssertTrue(app.buttons["session.close"].isHittable)
        app.buttons["session.close"].tap()
        XCTAssertTrue(app.buttons["sheet.primary"].waitForExistence(timeout: 5))
        app.buttons["sheet.primary"].tap()
        XCTAssertTrue(app.buttons["home.continue"].waitForExistence(timeout: 10))
    }

    func testTrainingCheckThreeBlanksCountOnlyCompleteAnswer() throws {
        let app = launch(reset: true)
        if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
        startSession(app, check: true, threeBlanks: true)
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "option.")).count, 9)
        app.buttons["option.A"].tap()
        app.buttons["question.overview"].tap()
        XCTAssertTrue(app.staticTexts["overview.status"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["overview.status"].label, "Отвечено 0 из 1 · отмечено 0")
        XCTAssertEqual(app.buttons["overview.question.0"].value as? String, "без ответа")
        try capture("overview-partial")
        app.buttons["sheet.close"].tap()
        for id in ["D", "G"] {
            let option = app.buttons["option.\(id)"]
            if !option.isHittable { app.swipeUp() }
            if id == "G" {
                XCTAssertFalse(option.frame.intersects(app.buttons["question.next"].frame))
            }
            option.tap()
            let selected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "selected == true"), object: option)
            XCTAssertEqual(XCTWaiter.wait(for: [selected], timeout: 5), .completed)
        }
        app.buttons["question.overview"].tap()
        XCTAssertEqual(app.staticTexts["overview.status"].label, "Отвечено 1 из 1 · отмечено 0")
        XCTAssertEqual(app.buttons["overview.question.0"].value as? String, "отвечен")
        app.buttons["overview.finish"].tap()
        XCTAssertTrue(app.buttons["summary.done"].waitForExistence(timeout: 5))
        XCUIDevice.shared.orientation = .portrait
    }

    func testTrainingRelaunchResumesSameQuestionAndAnswerOffline() throws {
        let app = launch(reset: true)
        startSession(app, check: true)
        choose(app, correct: true)
        app.buttons["question.next"].tap()
        choose(app, correct: false)
        app.terminate()
        let offline = launch(reset: false, server: unreachableServer)
        XCTAssertTrue(offline.buttons["home.continue"].waitForExistence(timeout: 10))
        offline.buttons["home.continue"].tap()
        XCTAssertTrue(offline.staticTexts["session.progress"].waitForExistence(timeout: 5))
        XCTAssertEqual(offline.staticTexts["session.progress"].label, "Вопрос 2 из 3")
        XCTAssertTrue(offline.buttons["option.C"].isSelected)
        let notice = offline.descendants(matching: .any)["session.offline"]
        XCTAssertTrue(notice.waitForExistence(timeout: 10))
        XCTAssertTrue(notice.label.contains("ответы сохранятся"))
        try capture("question-offline")
        offline.terminate()
        let online = launch(reset: false)
        XCTAssertTrue(online.buttons["home.continue"].waitForExistence(timeout: 10))
        online.buttons["home.continue"].tap()
        XCTAssertTrue(online.staticTexts["session.progress"].waitForExistence(timeout: 5))
        XCTAssertFalse(online.descendants(matching: .any)["session.offline"].exists)
        online.buttons["question.overview"].tap()
        finishWithUnanswered(online)
        XCTAssertTrue(online.buttons["summary.repeat"].waitForExistence(timeout: 5))
    }

    func testTrainingReviewAnswersAndBack() throws {
        let keyboardRun = ProcessInfo.processInfo.environment["GP_REVIEW_KEYBOARD"] == "1"
        XCUIDevice.shared.orientation = .portrait
        defer { XCUIDevice.shared.orientation = .portrait }
        let app = launch(reset: true)
        if keyboardRun {
            try reviewKeyboard(app)
            return
        }
        startSession(app, check: true)
        try capture("question")
        choose(app, correct: true)
        app.buttons["question.next"].tap()
        choose(app, correct: false)
        app.buttons["question.next"].tap()
        app.buttons["question.next"].tap()
        finishWithUnanswered(app)
        XCTAssertTrue(app.buttons["summary.review"].waitForExistence(timeout: 5))
        try capture("summary")
        app.buttons["summary.review"].tap()
        XCTAssertTrue(app.buttons["review.item.0"].waitForExistence(timeout: 5))
        try capture("review")
        app.buttons["review.filter.mistakes"].tap()
        XCTAssertFalse(app.buttons["review.item.0"].exists)
        app.buttons["review.item.1"].tap()
        XCTAssertTrue(app.staticTexts["explanation.verdict"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["explanation.verdict"].label.hasPrefix("Неверно."))
        if !app.buttons["explanation.whyNotToggle"].isHittable { app.swipeUp() }
        app.buttons["explanation.whyNotToggle"].tap()
        XCTAssertTrue(app.staticTexts["explanation.whyNot"].firstMatch.waitForExistence(timeout: 5))
        try capture("review-question")
        // Вопрос разбора — своя страница со шапкой R19: «Следующий» и ‹ листают вопросы фильтра.
        app.buttons["reviewItem.next"].tap()
        XCTAssertEqual(app.staticTexts["session.progress"].label, "Вопрос 3 из 3")
        app.buttons["session.previous"].tap()
        XCTAssertEqual(app.staticTexts["session.progress"].label, "Вопрос 2 из 3")
        // ✕ возвращает к списку, «К итогу» — к итогу сессии.
        app.buttons["session.close"].tap()
        XCTAssertTrue(app.buttons["review.item.1"].waitForExistence(timeout: 5))
        app.buttons["review.item.2"].tap()
        XCTAssertTrue(app.buttons["reviewItem.summary"].waitForExistence(timeout: 5))
        app.buttons["reviewItem.summary"].tap()
        XCTAssertTrue(app.buttons["summary.review"].waitForExistence(timeout: 5))
        app.buttons["summary.review"].tap()
        XCTAssertTrue(app.buttons["review.item.1"].waitForExistence(timeout: 5))
        app.buttons["review.item.1"].tap()
        app.buttons["session.close"].tap()
        XCTAssertTrue(app.buttons["review.item.1"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["summary.review"].waitForExistence(timeout: 5))
    }

    private func reviewKeyboard(_ app: XCUIApplication) throws {
        XCTAssertEqual(UIDevice.current.userInterfaceIdiom, .pad)
        signIn(app)
        app.swipeUp()
        app.buttons["home.configure"].tap()
        XCTAssertTrue(app.buttons["builder.start"].waitForExistence(timeout: 10))
        // Для клавиш достаточно штатной проверки: «Проверка» и «Все типы вперемешку».
        tapSegment(app.buttons["builder.mode.Проверка"])
        app.buttons["builder.type"].tap()
        app.buttons["builder.type.mixed"].tap()
        app.buttons["builder.start"].tap()
        XCTAssertTrue(app.buttons["question.overview"].waitForExistence(timeout: 10))
        app.buttons["question.overview"].tap()
        finishWithUnanswered(app)
        XCTAssertTrue(app.buttons["summary.review"].waitForExistence(timeout: 5))
        XCUIDevice.shared.orientation = .landscapeLeft
        app.buttons["summary.review"].tap()
        XCTAssertTrue(app.buttons["review.item.0"].waitForExistence(timeout: 5))
        app.typeKey(.downArrow, modifierFlags: [])
        waitSelected(app.buttons["review.item.1"])
        app.typeKey(.return, modifierFlags: [])
        app.typeKey(.downArrow, modifierFlags: [])
        waitSelected(app.buttons["review.item.2"])
        app.typeKey(.upArrow, modifierFlags: [])
        waitSelected(app.buttons["review.item.1"])
        // Сессия под разбором не должна получать свои команды или возвращать себе фокус.
        app.typeKey(.rightArrow, modifierFlags: [])
        XCTAssertTrue(app.buttons["review.item.1"].isSelected)
        app.typeKey("a", modifierFlags: [])
        app.typeKey(.downArrow, modifierFlags: [])
        waitSelected(app.buttons["review.item.2"])
        app.typeKey(.upArrow, modifierFlags: [])
        waitSelected(app.buttons["review.item.1"])
        try capture("review-keyboard")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["summary.review"].waitForExistence(timeout: 5))
    }

    /// «Завершить проверку» с вопросами без ответа: лист «Вопросы» спрашивает подтверждение (R14, как на вебе).
    private func finishWithUnanswered(_ app: XCUIApplication) {
        XCTAssertTrue(app.buttons["overview.finish"].waitForExistence(timeout: 5))
        app.buttons["overview.finish"].tap()
        let confirm = app.buttons["sheet.primary"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "нет подтверждения завершения без ответов")
        confirm.tap()
    }

    private func waitSelected(_ element: XCUIElement) {
        let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "selected == true"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [expectation], timeout: 5), .completed)
    }

    func testTrainingReviewReportAndCancel() throws {
        let app = launch(reset: true)
        startSession(app, check: true, threeBlanks: true)
        app.buttons["question.overview"].tap()
        finishWithUnanswered(app)
        XCTAssertTrue(app.buttons["summary.review"].waitForExistence(timeout: 5))
        app.buttons["summary.review"].tap()
        XCTAssertTrue(app.buttons["review.item.0"].waitForExistence(timeout: 5))
        app.buttons["review.item.0"].tap()
        XCTAssertTrue(app.buttons["question.report"].waitForExistence(timeout: 5))
        app.buttons["question.report"].tap()
        XCTAssertTrue(app.buttons["report.kind.translation"].waitForExistence(timeout: 5))
        try capture("report-review")
        app.buttons["report.kind.translation"].tap()
        app.buttons["report.cancel"].tap()
        XCTAssertTrue(app.buttons["question.report"].waitForExistence(timeout: 5))
        app.buttons["question.report"].tap()
        XCTAssertTrue(app.buttons["report.send"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["report.send"].isEnabled)
        app.buttons["report.cancel"].tap()
        XCTAssertTrue(app.buttons["question.report"].waitForExistence(timeout: 5))
    }

    private func reportText(_ app: XCUIApplication) -> XCUIElement {
        // SwiftUI представляет многострочный TextField как TextView на iOS 18 и TextField на iOS 27.
        // Идентификатор договора доступности один на обеих версиях системы.
        app.descendants(matching: .any).matching(identifier: "report.text").firstMatch
    }

    func testTrainingQuestionReportDraftAndSend() throws {
        userPrefix = "report-ui"
        let app = launch(reset: true)
        startSession(app)
        app.buttons["question.report"].tap()
        XCTAssertTrue(app.buttons["report.send"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["report.send"].isEnabled)
        try capture("report")
        app.buttons["report.kind.explanation"].tap()
        let text = reportText(app)
        XCTAssertTrue(text.waitForExistence(timeout: 5))
        text.tap()
        text.typeText("ui-report-fixture")
        app.terminate()
        let again = launch(reset: false)
        XCTAssertTrue(again.buttons["home.continue"].waitForExistence(timeout: 10))
        again.buttons["home.continue"].tap()
        XCTAssertTrue(again.buttons["question.report"].waitForExistence(timeout: 5))
        again.buttons["question.report"].tap()
        XCTAssertTrue(reportText(again).waitForExistence(timeout: 5))
        XCTAssertEqual(reportText(again).value as? String, "ui-report-fixture")
        XCTAssertTrue(again.buttons["report.kind.explanation"].isSelected)
        again.buttons["report.send"].tap()
        XCTAssertTrue(again.staticTexts["report.sent"].waitForExistence(timeout: 5))
        try capture("report-sent")
        again.buttons["report.back"].tap()
        XCTAssertTrue(again.buttons["question.check"].waitForExistence(timeout: 5))
        again.buttons["question.report"].tap()
        XCTAssertTrue(again.buttons["report.send"].waitForExistence(timeout: 5))
        XCTAssertFalse(again.buttons["report.send"].isEnabled)
        again.buttons["report.cancel"].tap()
        XCTAssertTrue(again.buttons["question.check"].waitForExistence(timeout: 5))
    }

    func testTrainingLayoutInBothOrientations() throws {
        let app = launch(reset: true)
        signIn(app)
        app.swipeUp()
        app.buttons["home.configure"].tap()
        XCTAssertTrue(app.buttons["builder.start"].waitForExistence(timeout: 10))
        let output = ProcessInfo.processInfo.environment["GP_REVIEW_OUTPUT"]
        let theme = ProcessInfo.processInfo.environment["GP_REVIEW_THEME"] ?? "dark"
        let device = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        let orientations: [(UIDeviceOrientation, String)] =
            UIDevice.current.userInterfaceIdiom == .pad
            ? [(.portrait, "portrait"), (.landscapeLeft, "landscape")] : [(.portrait, "portrait")]
        for (orientation, name) in orientations {
            XCUIDevice.shared.orientation = orientation
            XCTAssertTrue(app.buttons["builder.start"].isHittable)
            if name == "landscape" { XCTAssertGreaterThan(app.frame.width, app.frame.height) }
            if let output {
                try XCUIScreen.main.screenshot().pngRepresentation.write(
                    to: URL(filePath: output).appending(path: "builder-\(device)-\(name)-\(theme).png"))
            }
            app.buttons["builder.topics"].tap()
            XCTAssertTrue(app.buttons["builder.topics.done"].waitForExistence(timeout: 5))
            if let output {
                try XCUIScreen.main.screenshot().pngRepresentation.write(
                    to: URL(filePath: output).appending(path: "topics-\(device)-\(name)-\(theme).png"))
            }
            app.buttons["builder.topics.done"].tap()
        }
        if let output {
            app.buttons["builder.start"].tap()
            XCTAssertTrue(app.otherElements["training.session"].waitForExistence(timeout: 10))
            app.buttons["session.close"].tap()
            app.swipeDown()
            XCTAssertTrue(app.buttons["home.continue"].waitForExistence(timeout: 5))
            for (orientation, name) in orientations {
                XCUIDevice.shared.orientation = orientation
                try XCUIScreen.main.screenshot().pngRepresentation.write(
                    to: URL(filePath: output).appending(path: "home-\(device)-\(name)-\(theme).png"))
            }
        }
        if output == nil { XCUIDevice.shared.orientation = .portrait }
    }
    private struct AccountSession: Decodable {
        let token: String
        struct User: Decodable {
            let activeExam: String?
            let locale: String
        }
        let user: User
    }

    private func account(_ name: String) async throws -> AccountSession {
        var request = URLRequest(url: try XCTUnwrap(URL(string: serverURL + "/api/auth/dev")))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "name": name, "transport": "bearer", "clientKind": "ios",
        ])
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try JSONDecoder().decode(AccountSession.self, from: data)
    }

    func testShellExamSwitchSavesAccountAndToeflSectionsAreInactive() async throws {
        let app = launch(reset: true)
        let name = signIn(app)
        let savedAccount0 = try await account(name)
        XCTAssertEqual(savedAccount0.user.activeExam, "gre")
        app.buttons["shell.exam"].firstMatch.tap()
        let toefl = app.buttons["exam.choose.toefl"]
        XCTAssertTrue(toefl.waitForExistence(timeout: 5))
        let presented = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in toefl.isHittable }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [presented], timeout: 5), .completed)
        try capture("exam-picker-open")
        toefl.tap()
        let empty = app.staticTexts["home.empty"]
        XCTAssertTrue(empty.waitForExistence(timeout: 10))
        let savedAccount1 = try await account(name)
        XCTAssertEqual(savedAccount1.user.activeExam, "toefl")
        XCTAssertFalse(app.buttons["home.start"].exists)
        for section in ["reading", "listening", "writing", "speaking"] {
            XCTAssertFalse(app.buttons["home.section.\(section)"].exists)
            XCTAssertTrue(app.descendants(matching: .any)["home.section.\(section)"].exists)
        }
        try capture("toefl-empty")
        app.buttons["shell.exam"].firstMatch.tap()
        app.buttons["exam.choose.gre"].tap()
        XCTAssertTrue(app.buttons["home.configure"].waitForExistence(timeout: 10))
    }

    func testShellProfileLanguageThemeTextSizeAndInactiveRows() async throws {
        var app = launch(reset: true, useReviewTheme: false)
        let name = signIn(app)
        app.buttons["shell.profile"].firstMatch.tap()
        XCTAssertTrue(app.segmentedControls["settings.language"].waitForExistence(timeout: 5))
        if UIDevice.current.userInterfaceIdiom == .phone { XCTAssertFalse(app.tabBars.firstMatch.isHittable) }
        for id in ["subscription", "identities", "contact"] {
            XCTAssertFalse(app.buttons["settings.inactive.\(id)"].exists)
            let row = app.descendants(matching: .any)["settings.inactive.\(id)"]
            XCTAssertTrue(row.exists)
            XCTAssertEqual(row.value as? String, "Недоступно")
        }
        let profile = app.scrollViews["shell.profileScreen"]
        XCTAssertTrue(profile.exists)
        XCTAssertFalse(profile.buttons["Экзамен"].exists)
        app.segmentedControls["settings.language"].buttons["English"].tap()
        XCTAssertTrue(app.buttons["Sign out"].waitForExistence(timeout: 10))
        let savedAccount2 = try await account(name)
        XCTAssertEqual(savedAccount2.user.locale, "en")
        app.segmentedControls["settings.theme"].buttons["Light"].tap()
        app.segmentedControls["settings.textSize"].buttons["Larger"].tap()
        try capture("profile-en-light-larger")
        app.terminate()
        app = launch(reset: false, useReviewTheme: false)
        XCTAssertTrue(app.buttons["home.configure"].waitForExistence(timeout: 15))
        app.buttons["shell.profile"].firstMatch.tap()
        XCTAssertTrue(app.segmentedControls["settings.theme"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.segmentedControls["settings.theme"].buttons["Light"].isSelected)
        XCTAssertTrue(app.segmentedControls["settings.textSize"].buttons["Larger"].isSelected)
        XCTAssertTrue(app.segmentedControls["settings.language"].buttons["English"].isSelected)
    }

    func testShellLocaleOfflineRollsBackAndAccountRetainsLanguage() async throws {
        let app = launch(reset: true)
        let name = signIn(app)
        app.terminate()
        let offline = launch(reset: false, server: unreachableServer)
        XCTAssertTrue(offline.buttons["home.configure"].waitForExistence(timeout: 10))
        offline.buttons["shell.profile"].firstMatch.tap()
        offline.segmentedControls["settings.language"].buttons["English"].tap()
        let error = offline.descendants(matching: .any)["settings.languageError"]
        XCTAssertTrue(error.waitForExistence(timeout: 10))
        XCTAssertTrue(offline.segmentedControls["settings.language"].buttons["Русский"].isSelected)
        let savedAccount3 = try await account(name)
        XCTAssertEqual(savedAccount3.user.locale, "ru")
        try capture("profile-locale-offline")
        if UIDevice.current.userInterfaceIdiom == .pad {
            offline.descendants(matching: .any)["shell.tab.training"].firstMatch.tap()
        } else {
            offline.navigationBars.buttons.firstMatch.tap()
        }
        XCTAssertTrue(offline.buttons["home.configure"].waitForExistence(timeout: 5))
        offline.buttons["shell.profile"].firstMatch.tap()
        XCTAssertTrue(offline.segmentedControls["settings.language"].waitForExistence(timeout: 5))
        XCTAssertFalse(error.exists, "ошибка прежнего выбора языка не должна возвращаться при открытии профиля")
    }

    func testShellRepeatMistakesStartsFromSavedWrongAnswer() async throws {
        let app = launch(reset: true)
        startSession(app)
        XCTAssertTrue(app.buttons["question.dontKnow"].waitForExistence(timeout: 5))
        app.buttons["question.dontKnow"].tap()
        app.buttons["session.close"].tap()
        let mistakes = app.buttons["home.mistakes"]
        XCTAssertTrue(mistakes.waitForExistence(timeout: 15))
        let week = app.descendants(matching: .any)["home.week"]
        XCTAssertTrue(week.waitForExistence(timeout: 5))
        app.scrollViews["home.screen"].swipeUp()
        XCTAssertTrue(week.label.contains("1 день"))
        XCTAssertTrue(week.label.contains("1 задание"))
        XCTAssertTrue(
            week.staticTexts.allElementsBoundByIndex.allSatisfy { $0.label != "1" },
            "число и подпись недели должны читаться вместе")
        let visible = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in mistakes.isHittable }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [visible], timeout: 5), .completed)
        try capture("week-saved-answer")
        mistakes.tap()
        XCTAssertTrue(app.otherElements["training.session"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.tabBars.firstMatch.exists == false || !app.tabBars.firstMatch.isHittable)
        try capture("mistakes-session")
        app.buttons["session.close"].tap()
        XCTAssertTrue(app.buttons["shell.profile"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["shell.profile"].firstMatch.tap()
        XCTAssertTrue(app.segmentedControls["settings.language"].waitForExistence(timeout: 5))
        app.segmentedControls["settings.language"].buttons["English"].tap()
        XCTAssertTrue(app.buttons["Sign out"].waitForExistence(timeout: 10))
        if UIDevice.current.userInterfaceIdiom == .pad {
            app.descendants(matching: .any)["shell.tab.training"].firstMatch.tap()
        } else {
            app.navigationBars.buttons.firstMatch.tap()
        }
        XCTAssertTrue(app.buttons["home.configure"].waitForExistence(timeout: 5))
        app.scrollViews["home.screen"].swipeUp()
        XCTAssertTrue(week.waitForExistence(timeout: 5))
        XCTAssertTrue(
            week.label.hasPrefix("This week,"), "VoiceOver следует английскому аккаунту при русском устройстве")
        XCTAssertTrue(week.label.contains("1 day") && week.label.contains("1 question"))
        try capture("week-account-en-device-ru")
    }

    /// Своё эссе, длиннее 50 слов: подмена оценщика сервера (APP_ENV=test) цитирует первый и последний абзацы.
    private let essayText = [
        "Closing a city center to cars is usually presented as a simple gain for everyone who lives there.",
        "A single traffic lane moves a few hundred cars an hour, while the same strip given to people becomes a place where they stay and shop.",
        "In the end the policy helps most residents, but only when it is built around the people the car still serves.",
    ].joined(separator: "\n\n")

    /// X8 → X9 → «Читаем эссе…» → X10 Б → правка абзаца → «было — стало» → «Мои эссе» → та же оценка снова.
    func testEssayTopicWriteScoreRewriteAndReopen() throws {
        let app = launch(reset: true)
        signIn(app)
        app.buttons["Экзамен"].firstMatch.tap()
        let start = app.buttons["essay.new"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["essay.home.empty"].waitForExistence(timeout: 10), "у нового ученика эссе нет")
        try capture("essay-home")
        start.tap()
        let topic = app.buttons["essay.topic.0"]
        XCTAssertTrue(topic.waitForExistence(timeout: 10))
        XCTAssertEqual(app.switches["essay.timer"].value as? String, "1", "таймер по умолчанию включён")
        XCTAssertTrue(app.descendants(matching: .any)["essay.pool"].exists, "ссылка на пул тем ETS")
        try capture("essay-topics")
        topic.tap()

        // Пустой черновик удаляется сразу, без окна (#78): «Мои эссе» снова пусты.
        let editor = app.textViews["essay.editor"]
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        app.buttons["essay.delete"].tap()
        XCTAssertTrue(app.staticTexts["essay.home.empty"].waitForExistence(timeout: 10), "черновик удалён")
        XCTAssertFalse(app.alerts.firstMatch.exists)
        start.tap()
        XCTAssertTrue(topic.waitForExistence(timeout: 10))
        topic.tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        XCTAssertTrue(app.descendants(matching: .any)["essay.timer.value"].exists, "таймер 30 минут идёт")
        editor.tap()
        editor.typeText(essayText)
        let words = app.staticTexts["essay.words"]
        expectValue(words, label: "65 слов")
        try capture("essay-writing")
        app.buttons["essay.submit"].tap()

        let review = app.descendants(matching: .any)["essay.review"]
        XCTAssertTrue(review.waitForExistence(timeout: 30), "оценка подмены приходит сразу")
        XCTAssertTrue(app.descendants(matching: .any)["essay.band"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["essay.tip.0"].exists)
        try capture("essay-review")
        app.buttons["essay.rewrite"].tap()

        let draft = app.descendants(matching: .any)["essay.draft"]
        XCTAssertTrue(draft.waitForExistence(timeout: 10))
        XCTAssertTrue(app.descendants(matching: .any)["essay.rewrite.tip"].exists, "абзац первого совета выбран")
        draft.tap()
        draft.typeText(" Pontevedra in Spain shows how.")
        try capture("essay-rewrite")
        app.buttons["essay.check"].tap()
        let verdict = app.descendants(matching: .any)["essay.verdict"]
        XCTAssertTrue(verdict.waitForExistence(timeout: 30))
        XCTAssertTrue(verdict.label.contains("Совет учтён"), verdict.label)
        try capture("essay-rewritten")
        app.buttons["essay.rewritten.done"].tap()
        XCTAssertTrue(review.waitForExistence(timeout: 5))
        app.buttons["essay.done"].tap()

        let item = app.buttons["essay.item.0"]
        XCTAssertTrue(item.waitForExistence(timeout: 10))
        XCTAssertFalse(item.label.contains("Не оценено"), item.label)
        item.tap()
        XCTAssertTrue(review.waitForExistence(timeout: 10), "оценённое эссе открывается оценкой")
        let rewrite = app.buttons["essay.rewrites.0"]
        reveal(rewrite, in: app)
        try capture("essay-reopened")
        rewrite.tap()
        XCTAssertTrue(verdict.waitForExistence(timeout: 5))
        app.buttons["essay.back"].tap()
        app.buttons["essay.close"].tap()
        XCTAssertTrue(item.waitForExistence(timeout: 5))

        // Оценённое эссе — через окно: «Отмена» ничего не удаляет, «Удалить» — насовсем (#78).
        item.tap()
        XCTAssertTrue(review.waitForExistence(timeout: 10))
        let delete = app.buttons["essay.delete"]
        delete.tap()
        let confirm = app.alerts["Удалить эссе?"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        XCTAssertTrue(
            confirm.staticTexts["Эссе, его оценка и советы удалятся насовсем. Потраченная оценка не вернётся."].exists)
        try capture("essay-delete-confirm")
        confirm.buttons["Отмена"].tap()
        let closed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: confirm)
        XCTAssertEqual(XCTWaiter.wait(for: [closed], timeout: 5), .completed)
        XCTAssertTrue(review.exists, "отмена оставляет эссе открытым")
        delete.tap()
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.buttons["Удалить"].tap()
        XCTAssertTrue(app.staticTexts["essay.home.empty"].waitForExistence(timeout: 10), "эссе удалено насовсем")
    }

    private func expectValue(_ element: XCUIElement, label: String) {
        let match = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", label), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [match], timeout: 5), .completed, element.label)
    }

    func testShellTabHistory() throws {
        let app = launch(reset: true)
        signIn(app)
        if UIDevice.current.userInterfaceIdiom == .pad {
            app.buttons["shell.profile"].firstMatch.tap()
            XCTAssertTrue(app.segmentedControls["settings.language"].waitForExistence(timeout: 5))
            app.descendants(matching: .any)["shell.tab.training"].firstMatch.tap()
            XCTAssertTrue(app.buttons["home.configure"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.segmentedControls["settings.language"].exists)
            app.buttons["shell.profile"].firstMatch.tap()
            XCTAssertTrue(app.segmentedControls["settings.language"].waitForExistence(timeout: 5))
            app.descendants(matching: .any)["shell.tab.words"].firstMatch.tap()
            XCTAssertTrue(app.scrollViews["shell.empty.words"].waitForExistence(timeout: 5))
            app.descendants(matching: .any)["shell.tab.training"].firstMatch.tap()
            XCTAssertTrue(
                app.buttons["home.configure"].waitForExistence(timeout: 5),
                "профиль не должен входить в историю вкладки на iPad")
            app.buttons["shell.profile"].firstMatch.tap()
            XCTAssertTrue(app.segmentedControls["settings.language"].waitForExistence(timeout: 5))
            try capture("sidebar-profile")
        } else {
            app.buttons["Прогресс"].firstMatch.tap()
            app.buttons["shell.profile"].firstMatch.tap()
            XCTAssertTrue(app.segmentedControls["settings.language"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.tabBars.firstMatch.isHittable, "профиль iPhone скрывает панель вкладок")
            // Других push-экранов в оболочке пока нет; фон и возврат сохраняют стек выбранной вкладки.
            XCUIDevice.shared.press(.home)
            app.activate()
            XCTAssertTrue(app.segmentedControls["settings.language"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.tabBars.firstMatch.isHittable)
            try capture("tab-history-profile")
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(app.scrollViews["shell.empty.progress"].waitForExistence(timeout: 5))
        }
    }

}
