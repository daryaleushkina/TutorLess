import CoreGraphics
import Foundation

/// Место окна калькулятора на iPad и Mac — как у сайта (`moveTo` в `calculator/Calculator.tsx`, #141; решение Даши
/// 15.12.2026: «калькулятор как на сайте»). Кнопки «Переставить окно к другому краю» нет: окно только перетаскивается за
/// заголовок (решение Даши 17.12.2026, #145). Всё — в координатах экрана сессии; чистые функции, без вида.
enum CalculatorPlacement {
    struct Scene: Equatable, Sendable {
        /// Вся область сессии (окно сайта — `innerWidth`, `innerHeight`).
        var size: CGSize
        /// Шапка сессии: её края — края колонки, низ — над ним окно встаёт по умолчанию.
        var header: CGRect?
        /// Верх нижней панели с «Проверить»: окно над ней, пока хватает места.
        var bottom: CGFloat
        /// Вопрос, рисунок, текст — окно, поставленное само, их не закрывает (`[data-calculator-avoid]` веба).
        var content: [CGRect] = []
        /// Поля ответа: окно их не прячет никогда (у дроби — оба поля).
        var fields: [CGRect] = []
        var gutter: CGFloat

        var top: CGFloat { gutter }
    }

    private static func overlaps(_ origin: CGPoint, _ size: CGSize, _ rect: CGRect) -> Bool {
        origin.x < rect.maxX && origin.x + size.width > rect.minX && origin.y < rect.maxY
            && origin.y + size.height > rect.minY
    }

    /// Окно на этом месте легло бы на вопрос, рисунок или текст.
    static func overContent(_ origin: CGPoint, _ size: CGSize, _ scene: Scene) -> Bool {
        scene.content.contains { overlaps(origin, size, $0) }
    }

    /// Окно — в пределах экрана и над панелью действий; `avoid` — обойти вопрос и поле ответа (перетаскивание — ровно
    /// туда, куда тянут). `moved` — окно переставил человек: оно стоит, где его оставили, и только не прячет поле.
    static func place(
        _ desired: CGPoint?, size: CGSize, scene: Scene, moved: Bool, avoid: Bool = true
    ) -> CGPoint {
        let g = scene.gutter
        let right = min(scene.size.width - g, scene.header?.maxX ?? scene.size.width - g)
        func within(_ place: CGPoint) -> CGPoint {
            CGPoint(
                x: max(g, min(place.x, scene.size.width - size.width - g)),
                y: max(scene.top, min(place.y, scene.bottom - size.height - g)))
        }
        let under = (scene.header?.maxY ?? scene.top) + g
        var place = within(desired ?? CGPoint(x: right - size.width, y: under))
        func covers(_ at: CGPoint) -> Bool { !moved && overContent(at, size, scene) }
        let field = scene.fields.reduce(nil as CGRect?) { union, rect in union.map { $0.union(rect) } ?? rect }
        func hides(_ at: CGPoint) -> Bool { field.map { overlaps(at, size, $0) } ?? false }
        if avoid && covers(place) {
            // Сначала пустая половина рядом с вопросом, на широком экране — место справа от колонки, а если свободного
            // места нет — правый нижний угол над кнопками: условие и рисунок видны, закрыт только правый край нижних
            // вариантов (решение Даши 16.12.2026).
            let edge = scene.size.width - g - size.width
            place =
                [CGPoint(x: right - size.width, y: under), CGPoint(x: edge, y: under)].map(within)
                .first { !covers($0) && !hides($0) } ?? within(CGPoint(x: edge, y: scene.bottom - g - size.height))
        }
        if avoid, let field, hides(place) {
            // Окно не прячет поле ответа: справа от поля, слева, над ним или под ним — первое место, где окно,
            // поставленное само, ещё и не ложится на вопрос; если такого нет — первое, где поле видно. На узком широком
            // окне у задания с рисунком это слева от поля, на часть рисунка: поле важнее (решение Даши 16.12.2026).
            var beside: [CGPoint] = []
            if field.maxX + g + size.width <= scene.size.width - g {
                beside.append(CGPoint(x: field.maxX + g, y: place.y))
            }
            if field.minX - g - size.width >= g { beside.append(CGPoint(x: field.minX - g - size.width, y: place.y)) }
            if field.minY - g - size.height >= scene.top {
                beside.append(CGPoint(x: place.x, y: field.minY - g - size.height))
            }
            beside.append(CGPoint(x: place.x, y: min(scene.bottom - size.height - g, field.maxY + g)))
            place = beside.first { !covers($0) } ?? beside[0]
        }
        return place
    }
}
