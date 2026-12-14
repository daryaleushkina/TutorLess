import SnapshotTesting
import SwiftUI

@testable import GrePrep

#if os(iOS)
    import UIKit
#endif

/// Один живой экран эссе, как окно Mac или iPad: перерисовка проверяет, что экран сам закрывается, когда эссе
/// удалили в другом окне (#78), — `onClose` считает закрытия.
@MainActor
final class EssayScreenProbe {
    private(set) var closes = 0

    #if os(iOS)
        private var controller: UIHostingController<AnyView>?
    #else
        private var controller: NSHostingController<AnyView>?
    #endif

    init(session: EssaySession, app: AppModel) {
        let view = AnyView(
            EssayFlowView(session: session) { [weak self] in self?.closes += 1 }.environment(app).gpDesignTokens())
        #if os(iOS)
            controller = UIHostingController(rootView: view)
        #else
            controller = NSHostingController(rootView: view)
        #endif
    }

    /// Кадр экрана: SwiftUI пересчитывает его и выполняет `onChange`, как в настоящем окне.
    func render() async {
        guard let controller else { return }
        let size = CGSize(width: 402, height: 874)
        #if os(iOS)
            let strategy = Snapshotting<UIViewController, UIImage>.image(size: size)
            _ = await withCheckedContinuation { continuation in
                strategy.snapshot(controller).run { continuation.resume(returning: $0) }
            }
        #else
            let strategy = Snapshotting<NSViewController, NSImage>.image(size: size)
            _ = await withCheckedContinuation { continuation in
                strategy.snapshot(controller).run { continuation.resume(returning: $0) }
            }
        #endif
    }
}
