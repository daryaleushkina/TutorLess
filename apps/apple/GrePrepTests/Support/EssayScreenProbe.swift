import SwiftUI

@testable import GrePrep

#if os(iOS)
    import UIKit
#else
    import AppKit
#endif

/// Один живой экран эссе в своём окне, как второе окно Mac или iPad: проход раскладки проверяет, что экран сам
/// закрывается, когда эссе удалили в другом окне (#78), — `onClose` считает закрытия. Окно видимое, но не ключевое:
/// снимки, идущие рядом, берут сцену у ключевого окна хоста.
@MainActor
final class EssayScreenProbe {
    private(set) var closes = 0

    #if os(iOS)
        private var window: UIWindow?
    #else
        private var window: NSWindow?
    #endif

    init(session: EssaySession, app: AppModel) {
        let view = AnyView(
            EssayFlowView(session: session) { [weak self] in self?.closes += 1 }.environment(app).gpDesignTokens())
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
            window.orderBack(nil)
        #endif
        self.window = window
        update()
    }

    /// Проход раскладки: SwiftUI пересчитывает экран и выполняет его `onChange`, как в настоящем окне.
    func update() {
        #if os(iOS)
            window?.rootViewController?.view.setNeedsLayout()
            window?.rootViewController?.view.layoutIfNeeded()
        #else
            window?.contentView?.layoutSubtreeIfNeeded()
        #endif
    }

    /// Окно убирается: экран исчезает, как при закрытии окна.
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
}
