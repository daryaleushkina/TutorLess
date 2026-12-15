import SwiftUI
import Vision

@testable import GrePrep

#if os(iOS)
    import UIKit
#else
    import AppKit
#endif

/// Один живой экран тренировки в своём окне: повторное чтение проверяет обновление T6, не пересоздавая тренировку.
/// Окно видимое, но не ключевое — снимки, идущие рядом, берут сцену у ключевого окна хоста. Отрисовка через
/// стратегию снимка на симуляторе iPhone не подхватывала обновления живого экрана (как у `EssayScreenProbe`), поэтому
/// каждое чтение — проход раскладки и рисунок самого окна.
@MainActor
final class TrainingScreenProbe {
    private struct Screen: View {
        let shell: ShellModel
        let session: SessionModel
        var body: some View {
            NavigationStack { TrainingSessionView(model: session, keyboardAvailable: false) }
                .environment(\.gpTrainingOffline, shell.staleProblem == .offline)
                .environment(\.locale, Locale(identifier: shell.locale.rawValue))
                .gpDesignTokens()
        }
    }

    #if os(iOS)
        private var window: UIWindow?
    #else
        private var window: NSWindow?
    #endif

    init(shell: ShellModel, session: SessionModel) {
        let view = Screen(shell: shell, session: session)
        let frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        #if os(iOS)
            let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
            let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: frame)
            window.frame = frame
            window.rootViewController = UIHostingController(rootView: view)
            window.isHidden = false
        #else
            let window = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.contentViewController = NSHostingController(rootView: view)
            window.setContentSize(frame.size)
            window.orderBack(nil)
        #endif
        self.window = window
    }

    /// Строка «Нет сети» видна на экране: распознаётся текст на рисунке окна после прохода раскладки.
    func showsOfflineNotice() throws -> Bool {
        let image = try render()
        let request = VNRecognizeTextRequest()
        request.recognitionLanguages = ["ru-RU", "en-US"]
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).contains { $0.topCandidates(1).first?.string.contains("Нет сети") == true }
    }

    /// Окно убирается вместе с экраном.
    func close() {
        #if os(iOS)
            window?.isHidden = true
            window?.rootViewController = nil
        #else
            window?.orderOut(nil)
            window?.contentViewController = nil
        #endif
        window = nil
    }

    private func render() throws -> CGImage {
        #if os(iOS)
            guard let view = window?.rootViewController?.view else {
                throw APIFailure.unexpected("training probe: no window")
            }
            view.setNeedsLayout()
            view.layoutIfNeeded()
            let image = UIGraphicsImageRenderer(bounds: view.bounds).image { _ in
                _ = view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
            }
            guard let cgImage = image.cgImage else { throw APIFailure.unexpected("training probe: no image") }
        #else
            guard let view = window?.contentView else { throw APIFailure.unexpected("training probe: no window") }
            view.layoutSubtreeIfNeeded()
            guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else {
                throw APIFailure.unexpected("training probe: no bitmap")
            }
            view.cacheDisplay(in: view.bounds, to: rep)
            guard let cgImage = rep.cgImage else { throw APIFailure.unexpected("training probe: no image") }
        #endif
        return cgImage
    }
}
