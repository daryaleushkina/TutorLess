import SwiftUI

#if os(iOS)
    import UIKit
#endif

/// Схема, открытая во весь экран: уже разобранная, описание для диктора, подпись, язык и раздел статьи.
struct TheoryDiagramItem: Identifiable {
    let id: String
    let diagram: TheoryDiagram
    let alt: String
    let caption: String?
    let english: Bool
    let section: StudySection
}

/// Схема во весь экран (`DESIGN.md`, «Схема теории (R18)», решение Даши 07.12.2026): лист на iPhone, лист страницы на
/// iPad, лист окна на Mac. Масштаб — щипком (на Mac — щипком трекпада) от «вся схема» до ×4, двойным нажатием
/// «вся схема» ↔ ×2,5 (замена щипку одной рукой, WCAG 2.5.1) и действиями масштаба VoiceOver; увеличенную схему двигают
/// пальцем или мышью. Закрыть — смахнуть лист вниз, Escape или «Закрыть». Математика масштаба — `DiagramZoom`, общая с
/// вебом; рисует тот же `TheoryDiagramCanvas`, что в статье, — без предела ×1,15 и заново на каждом шаге, поэтому
/// подписи и линии остаются чёткими и на ×4.
struct TheoryDiagramSheet: View {
    let item: TheoryDiagramItem
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var zoom = DiagramZoom.fit
    /// Сцена листа и рисунок в ней: пределы сдвига — по рисунку, вписанному с теми же полями, что у холста.
    @State private var stage = DiagramStage(size: .zero, content: .zero)
    /// Перевод пальца, уже отданный схеме: жест сообщает перевод от начала, а сдвиг нужен шагом. `@GestureState`
    /// сбрасывается и при отмене жеста, а не только в конце: перетаскивание, выключенное посреди движения (щипком
    /// вернули «вся схема»), звонок или «Пункт управления» иначе оставили бы старый перевод, и следующий сдвиг прыгал.
    @GestureState private var dragged: CGSize?
    #if os(iOS)
        /// Идёт щипок: перетаскивание в это время схему не двигает — её ведёт середина щипка. Распознаватель UIKit
        /// сообщает и об отмене (`.cancelled`), поэтому хватает обычного состояния.
        @State private var pinchActive = false
        private var pinching: Bool { pinchActive }
    #else
        /// Масштаб в начале щипка трекпада: жест отдаёт отношение к началу, а не шаг. nil — щипка нет, и после отмены.
        @GestureState private var pinchStart: DiagramZoom?
        private var pinching: Bool { pinchStart != nil }
    #endif

    private func text(_ ru: String, _ en: String) -> String { item.english ? en : ru }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer(minLength: 0)
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark").font(.system(size: GPSize.iconSm, weight: .semibold))
                        .frame(width: GPSize.iconButton, height: GPSize.iconButton).contentShape(Circle())
                }
                .buttonStyle(PressScaleStyle()).foregroundStyle(Color(.text))
                .keyboardShortcut(.cancelAction)
                .accessibilityLabel(Text(verbatim: text("Закрыть", "Close")))
                .accessibilityIdentifier("theory.viewer.close")
            }
            .padding(.horizontal, GPSpace.s8).padding(.top, GPSpace.s8)
            stageView
            if let caption = item.caption {
                MathAwareText(text: caption, role: \.meta, english: item.english, marks: true)
                    .foregroundStyle(Color(.text2)).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity)
                    .padding(.horizontal, GPLayout.gutter).padding(.top, GPSpace.s12).padding(.bottom, GPSpace.s20)
                    .accessibilityIdentifier("theory.viewer.caption")
            }
        }
        .foregroundStyle(Color(.text))
        .background(Color(.bg).ignoresSafeArea())
        // Увеличенную схему палец двигает и вниз: лист в это время не смахивается, иначе жесты спорят.
        .interactiveDismissDisabled(zoom.isZoomed)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: text("Схема", "Diagram")))
        .accessibilityIdentifier("theory.viewer")
    }

    private var stageView: some View {
        TheoryDiagramCanvas(diagram: item.diagram, section: item.section, inset: GPSpace.s16, zoom: zoom)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
            .clipped()
            .onGeometryChange(for: CGSize.self) {
                $0.size
            } action: { size in
                // Поворот или новое окно Mac: сдвиг в точках прежней сцены мог увести схему за край — ограничиваем заново.
                stage = DiagramStage(size: size, view: item.diagram.viewBox.size, pad: GPSpace.s16)
                zoom = zoom.clamped(to: stage)
            }
            .gesture(pinch)
            .gesture(pan, including: zoom.isZoomed ? .all : .subviews)
            .onTapGesture(count: 2) { point in step { $0.toggled(at: point, in: stage) } }
            .accessibilityElement()
            .accessibilityLabel(Text(verbatim: item.alt))
            .accessibilityValue(Text(verbatim: zoomDescription))
            .accessibilityAddTraits(.isImage)
            .accessibilityZoomAction { action in
                let factor = action.direction == .zoomIn ? DiagramZoom.stepFactor : 1 / DiagramZoom.stepFactor
                let center = CGPoint(x: stage.size.width / 2, y: stage.size.height / 2)
                step { $0.zoomed(by: factor, at: center, in: stage) }
            }
            .accessibilityIdentifier("theory.viewer.diagram")
    }

    /// Масштаб и сдвиг для диктора и сценариев UI: «Вся схема» или «Масштаб 250 %, сдвиг −120, −80» (точки сцены).
    private var zoomDescription: String {
        guard zoom.isZoomed else { return text("Вся схема", "Whole diagram") }
        let percent = Int((zoom.scale * 100).rounded())
        // Целые точки без разрядных пробелов: «−1014», а не «−1 014» — число читается одним словом.
        let offset = [zoom.x, zoom.y].map { String(Int($0.rounded())).replacingOccurrences(of: "-", with: "−") }
            .joined(separator: ", ")
        return item.english ? "Zoom \(percent)%, offset \(offset)" : "Масштаб \(percent)\u{00A0}%, сдвиг \(offset)"
    }

    /// Шаг (двойное нажатие, VoiceOver) — плавно; щипок и перетаскивание идут за рукой без задержки.
    private func step(_ change: (DiagramZoom) -> DiagramZoom) {
        let next = change(zoom)
        withAnimation(reduceMotion ? nil : GPMotion.easeOut(duration: GPMotion.reveal)) { zoom = next }
    }

    private var pan: some Gesture {
        // Порог по умолчанию — 10 точек, как у веба: короче — это нажатие (двойное нажатие масштабирует).
        DragGesture()
            .updating($dragged) { value, applied, _ in
                let previous = applied ?? .zero
                applied = value.translation
                guard !pinching else { return }
                let delta = CGSize(
                    width: value.translation.width - previous.width, height: value.translation.height - previous.height)
                zoom = zoom.panned(by: delta, in: stage)
            }
    }

    #if os(iOS)
        private var pinch: PinchRecognizer {
            PinchRecognizer { active in
                pinchActive = active
            } changed: { from, to, factor in
                zoom = zoom.pinched(from: from, to: to, magnification: factor, in: stage)
            }
        }
    #else
        private var pinch: some Gesture {
            MagnifyGesture()
                .updating($pinchStart) { value, start, _ in
                    let origin = start ?? zoom
                    start = origin
                    zoom = origin.zoomed(by: value.magnification, at: value.startLocation, in: stage)
                }
        }
    #endif
}

#if os(iOS)
    /// Щипок UIKit: жест масштаба SwiftUI не отдаёт, куда переехала середина между пальцами, а схема, как на вебе, едет
    /// за ней. Шаг — от прошлого кадра: масштаб распознавателя сбрасывается в 1 после каждого изменения.
    struct PinchRecognizer: UIGestureRecognizerRepresentable {
        let active: (Bool) -> Void
        let changed: (CGPoint, CGPoint, CGFloat) -> Void

        final class Coordinator {
            var last: CGPoint?
            var touches = 0
        }

        func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

        func makeUIGestureRecognizer(context: Context) -> UIPinchGestureRecognizer { UIPinchGestureRecognizer() }

        func handleUIGestureRecognizerAction(_ recognizer: UIPinchGestureRecognizer, context: Context) {
            let location = context.converter.localLocation
            let coordinator = context.coordinator
            switch recognizer.state {
            case .began:
                active(true)
                coordinator.last = location
                coordinator.touches = recognizer.numberOfTouches
                recognizer.scale = 1
            case .changed:
                // Палец оторвался или добавился — середина прыгает: шаг начинается заново, без рывка схемы.
                if let last = coordinator.last, recognizer.numberOfTouches == coordinator.touches {
                    changed(last, location, recognizer.scale)
                }
                coordinator.last = location
                coordinator.touches = recognizer.numberOfTouches
                recognizer.scale = 1
            default:
                coordinator.last = nil
                active(false)
            }
        }
    }
#endif
