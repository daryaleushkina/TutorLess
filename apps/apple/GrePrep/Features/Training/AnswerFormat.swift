import Foundation
import GPAPI

typealias NumericAnswer = Components.Schemas.NumericAnswer
typealias NumericEntry = Components.Schemas.NumericEntry

/// Форма ответа задания (`answerFormats.ts` веба, `Response` Android). Сессия, очередь и черновики хранят «значение» —
/// строки, как их видит компонент: id вариантов, id предложения или набранные строки числа (с запятой, как ввёл
/// человек). В `GivenAnswer` значение переводит `encode`, обратно — `decode`.
enum AnswerFormat: Sendable, Equatable {
    case choice
    case numeric
    case passage

    static func of(_ question: Question) -> AnswerFormat {
        switch question.questionType {
        case .textCompletion, .sentenceEquivalence, .quantitativeComparison, .multipleChoice, .multipleChoiceMulti:
            .choice
        case .numericEntry: .numeric
        case .selectInPassage: .passage
        }
    }

    /// Поля ответа без служебных (позиция, время, «Не знаю», флажок).
    struct Value: Sendable, Equatable {
        var optionIDs: [String] = []
        var numericAnswer: NumericAnswer?
        var sentenceID: String?
    }

    static func decode(_ answer: GivenAnswer) -> [String] {
        if let numeric = answer.numericAnswer {
            if let number = numeric.number { return [number] }
            return [numeric.numerator ?? "", numeric.denominator ?? ""]
        }
        if let sentence = answer.sentenceId { return [sentence] }
        return answer.optionIds
    }

    /// Незаконченное число (одинокий минус, вторая запятая, пустой знаменатель) не записывается в ответ: его держит черновик, а ответ
    /// остаётся пустым — как `encode` веба.
    static func encode(_ question: Question, _ value: [String]) -> Value {
        switch of(question) {
        case .choice:
            return Value(optionIDs: value)
        case .numeric:
            let numeric =
                question.numericEntry?.format == .fraction
                ? NumericAnswer(numerator: value.first ?? "", denominator: value.dropFirst().first ?? "")
                : NumericAnswer(number: (value.first ?? "").replacingOccurrences(of: ",", with: "."))
            return validNumeric(question, numeric) ? Value(numericAnswer: numeric) : Value()
        case .passage:
            guard value.count == 1, let id = value.first, sentenceIDs(question).contains(id) else { return Value() }
            return Value(sentenceID: id)
        }
    }

    /// Ответ из значения — для проверки до записи (кнопка «Проверить», «Пропустить» в «Проверке»).
    static func draftAnswer(_ question: Question, _ value: [String]) -> GivenAnswer {
        let encoded = encode(question, value)
        return GivenAnswer(
            position: 0, optionIds: encoded.optionIDs, numericAnswer: encoded.numericAnswer,
            sentenceId: encoded.sentenceID, dontKnow: false, flagged: false,
            answeredAt: Date(timeIntervalSince1970: 0), elapsedMs: 0)
    }

    /// В ответе есть что-то от человека (не «Не знаю» и не пусто): так итог отличает ошибку от пропуска.
    static func hasValue(_ answer: GivenAnswer?) -> Bool {
        answer.map { decode($0).contains { !$0.isEmpty } } ?? false
    }

    // MARK: Проверка — `gradeTrainingAnswer` веба, общие примеры `api/conformance/question-types.json`.

    struct Grade: Equatable {
        let correct: Bool
        /// Ответ не годится по форме (неизвестный вариант, лишний выбор, «1e1») — сервер ответит 400.
        let badAnswer: Bool
        static let bad = Grade(correct: false, badAnswer: true)
        static let wrong = Grade(correct: false, badAnswer: false)
    }

    static func grade(_ question: Question, _ answer: GivenAnswer) -> Grade {
        let ids = answer.optionIds
        let numeric = answer.numericAnswer
        let sentence = answer.sentenceId
        if answer.dontKnow && (!ids.isEmpty || numeric != nil || sentence != nil) { return .bad }
        switch question.questionType {
        case .numericEntry:
            if !ids.isEmpty || sentence != nil { return .bad }
            guard let numeric else { return .wrong }
            guard let spec = question.numericEntry, let keyAnswer = question.numericAnswer,
                let value = numericValue(numeric, spec.format), let key = numericValue(keyAnswer, spec.format)
            else { return .bad }
            let expected = spec.decimalPlaces.map { rounded(key, places: $0) } ?? key
            return Grade(
                correct: value.numerator * expected.denominator == expected.numerator * value.denominator,
                badAnswer: false)
        case .selectInPassage:
            if !ids.isEmpty || numeric != nil { return .bad }
            guard let sentence else { return .wrong }
            guard sentenceIDs(question).contains(sentence) else { return .bad }
            return Grade(correct: question.answer == [sentence], badAnswer: false)
        case .textCompletion, .sentenceEquivalence, .quantitativeComparison, .multipleChoice, .multipleChoiceMulti:
            if numeric != nil || sentence != nil || Set(ids).count != ids.count { return .bad }
            let known = Set(question.groups.flatMap { $0.options.map(\.id) })
            if ids.contains(where: { !known.contains($0) }) { return .bad }
            let unlimited = question.questionType == .multipleChoiceMulti && question.selectCount == 0
            if !unlimited,
                question.groups.contains(where: { group in
                    group.options.filter { ids.contains($0.id) }.count > question.selectCount
                })
            {
                return .bad
            }
            return Grade(
                correct: !ids.isEmpty && ids.count == question.answer.count
                    && question.answer.allSatisfy(ids.contains),
                badAnswer: false)
        }
    }

    static func isCorrect(_ question: Question, _ answer: GivenAnswer?) -> Bool {
        answer.map { grade(question, $0).correct } ?? false
    }

    /// Ответ полный: «Проверить» доступна, вопрос «Проверки» отвечен.
    static func isComplete(_ question: Question, _ answer: GivenAnswer?) -> Bool {
        guard let answer, !answer.dontKnow else { return false }
        switch of(question) {
        case .choice:
            guard !grade(question, answer).badAnswer else { return false }
            return question.questionType == .multipleChoiceMulti && question.selectCount == 0
                ? !answer.optionIds.isEmpty : TrainingRules.isComplete(question, answer.optionIds)
        case .numeric:
            guard let numeric = answer.numericAnswer else { return false }
            return answer.optionIds.isEmpty && answer.sentenceId == nil && validNumeric(question, numeric)
        case .passage:
            return answer.sentenceId != nil && !grade(question, answer).badAnswer
        }
    }

    /// «Дальше» вместо «Пропустить» в «Проверке»: частичный выбор вариантов идёт дальше, кроме «Нескольких ответов» —
    /// там неполный выбор не засчитывается, это пропуск.
    static func canAdvance(_ question: Question, _ answer: GivenAnswer?, complete: Bool) -> Bool {
        guard !complete else { return true }
        guard of(question) == .choice, question.questionType != .multipleChoiceMulti else { return false }
        return answer?.optionIds.contains { !$0.isEmpty } == true
    }

    /// Нажатие на вариант или предложение. Лишний выбор при заданном числе ответов (SE — два, «Несколько ответов» с
    /// N > 0) не принимается: выбор прежний, подсказка повторяется диктору (`limit`) — молча снятый ранний ответ
    /// человек бы не заметил (решение Даши 15.12.2026; веб пока убирает ранний — задача выровнять).
    static func select(_ question: Question, _ value: [String], _ input: String) -> (value: [String], limit: Bool) {
        switch of(question) {
        case .numeric:
            return (value, false)
        case .passage:
            return ([input], false)
        case .choice:
            let known = question.groups.contains { $0.options.contains { $0.id == input } }
            // С одним ответом (N = 1) выбор переключается, как у переключателя, а не отказывает.
            let counted =
                question.questionType == .sentenceEquivalence
                || (question.questionType == .multipleChoiceMulti && question.selectCount > 1)
            if known, counted, value.count >= question.selectCount, !value.contains(input) {
                return (value, true)
            }
            if question.questionType == .multipleChoiceMulti && question.selectCount == 0 {
                return (value.contains(input) ? value.filter { $0 != input } : value + [input], false)
            }
            return (TrainingRules.toggle(question, value, input), false)
        }
    }

    static func sentenceIDs(_ question: Question) -> Set<String> {
        Set(question.passage?.paragraphs.flatMap { $0.sentences.map(\.id) } ?? [])
    }

    // MARK: Число — форма ввода и точное значение.

    static let numericLimit = 128

    enum InputError: Equatable { case tooLong, invalid, zero }

    /// Ошибка под полем пока человек набирает: длина, лишний знак, ноль в знаменателе (`numericInputError` веба).
    static func inputError(_ values: [String], fraction: Bool) -> InputError? {
        if values.contains(where: { $0.utf16.count > numericLimit }) { return .tooLong }
        if values.contains(where: { !(fraction ? isPartialInteger($0) : isPartialDecimal($0)) }) { return .invalid }
        if fraction, values.count > 1, isZeroInteger(values[1]) { return .zero }
        return nil
    }

    static func validNumeric(_ question: Question, _ value: NumericAnswer) -> Bool {
        switch question.numericEntry?.format {
        case .number:
            return value.numerator == nil && value.denominator == nil && value.number.map(isDecimal) == true
        case .fraction:
            guard value.number == nil, let numerator = value.numerator, let denominator = value.denominator else {
                return false
            }
            return isInteger(numerator) && isInteger(denominator) && !isZeroInteger(denominator)
        case nil:
            return false
        }
    }

    struct Rational: Equatable {
        let numerator: ExactInteger
        /// Всегда больше нуля.
        let denominator: ExactInteger
    }

    static func numericValue(_ answer: NumericAnswer, _ format: NumericEntry.FormatPayload) -> Rational? {
        switch format {
        case .fraction:
            guard answer.number == nil, let n = answer.numerator, let d = answer.denominator, isInteger(n),
                isInteger(d), let numerator = ExactInteger(n), let denominator = ExactInteger(d), !denominator.isZero
            else { return nil }
            return denominator.isNegative
                ? Rational(numerator: -numerator, denominator: -denominator)
                : Rational(numerator: numerator, denominator: denominator)
        case .number:
            guard answer.numerator == nil, answer.denominator == nil, let number = answer.number, isDecimal(number)
            else { return nil }
            let negative = number.hasPrefix("-")
            let unsigned = negative ? number.dropFirst() : number[...]
            let parts = unsigned.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
            let whole = parts[0].isEmpty ? "0" : parts[0]
            let fraction = parts.count > 1 ? parts[1] : ""
            guard let digits = ExactInteger(whole + fraction) else { return nil }
            return Rational(
                numerator: negative ? -digits : digits, denominator: .tenToThe(fraction.count))
        }
    }

    /// Округление до places знаков, половина — от нуля (`rounded` веба; общий пример `round_half_away_from_zero`).
    static func rounded(_ value: Rational, places: Int) -> Rational {
        let denominator = ExactInteger.tenToThe(places)
        let scaled = value.numerator * denominator
        let (quotient, remainder) = scaled.magnitude.quotientAndRemainder(dividingBy: value.denominator)
        let half = remainder * ExactInteger(2) >= value.denominator
        let magnitude = half ? quotient + ExactInteger(1) : quotient
        return Rational(numerator: scaled.isNegative ? -magnitude : magnitude, denominator: denominator)
    }

    /// Ключ для показа в разборе — с тем же округлением, что при проверке (`trainingNumericSolution` веба).
    static func solution(_ question: Question) -> NumericAnswer? {
        guard let spec = question.numericEntry, let key = question.numericAnswer, let places = spec.decimalPlaces else {
            return question.numericAnswer
        }
        guard let value = numericValue(key, spec.format) else { return nil }
        let result = rounded(value, places: places)
        if spec.format == .fraction {
            return NumericAnswer(numerator: result.numerator.description, denominator: result.denominator.description)
        }
        let (whole, fraction) = result.numerator.magnitude.quotientAndRemainder(dividingBy: result.denominator)
        let digits = fraction.description
        let tail = places == 0 ? "" : "." + String(repeating: "0", count: places - digits.count) + digits
        return NumericAnswer(number: (result.numerator.isNegative ? "-" : "") + whole.description + tail)
    }

    /// Ключ для разбора — только годный по форме поля, иначе nil (#47). Годность — по исходному ключу: округлённая
    /// запись бывает длиннее предела ввода, а ключ при этом цел.
    static func numericKey(_ question: Question) -> NumericAnswer? {
        guard let key = question.numericAnswer, validNumeric(question, key) else { return nil }
        return solution(question)
    }

    /// #47: у ввода числа нет годного ключа — ответ сохранён и отправлен, но проверить его на устройстве нечем.
    static func keyMissing(_ question: Question) -> Bool {
        question.questionType == .numericEntry && numericKey(question) == nil
    }

    // Разбор записи по байтам: только ASCII-цифры, без Unicode-цифр и составных символов, которые пропустил бы `\d`.
    private static func isDigit(_ byte: UInt8) -> Bool { byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9") }
    private static func unsignedBytes(_ text: String) -> ArraySlice<UInt8> {
        let bytes = Array(text.utf8)
        return bytes.first == UInt8(ascii: "-") ? bytes.dropFirst() : bytes[...]
    }

    /// «-?[0-9]+», не длиннее предела.
    static func isInteger(_ text: String) -> Bool {
        let digits = unsignedBytes(text)
        return text.utf16.count <= numericLimit && !digits.isEmpty && digits.allSatisfy(isDigit)
    }

    /// «-?([0-9]+(\.[0-9]*)?|\.[0-9]+)», не длиннее предела: «48.» и «.13» — числа, «.» — нет.
    static func isDecimal(_ text: String) -> Bool {
        let body = unsignedBytes(text)
        guard text.utf16.count <= numericLimit, body.filter({ $0 == UInt8(ascii: ".") }).count <= 1,
            body.allSatisfy({ isDigit($0) || $0 == UInt8(ascii: ".") })
        else { return false }
        return body.contains(where: isDigit)
    }

    /// Набор целого: «-?[0-9]*» — пустое поле и одинокий минус ещё не ошибка.
    private static func isPartialInteger(_ text: String) -> Bool { unsignedBytes(text).allSatisfy(isDigit) }

    /// Набор числа: «-?[0-9]*[.,]?[0-9]*».
    private static func isPartialDecimal(_ text: String) -> Bool {
        let body = unsignedBytes(text)
        let separators = body.filter { $0 == UInt8(ascii: ".") || $0 == UInt8(ascii: ",") }.count
        return separators <= 1
            && body.allSatisfy { isDigit($0) || $0 == UInt8(ascii: ".") || $0 == UInt8(ascii: ",") }
    }

    /// «-?0+»: знаменатель «0», «-00».
    private static func isZeroInteger(_ text: String) -> Bool {
        let digits = unsignedBytes(text)
        return !digits.isEmpty && digits.allSatisfy { $0 == UInt8(ascii: "0") }
    }
}
