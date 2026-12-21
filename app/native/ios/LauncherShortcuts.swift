import Capacitor
import UIKit

extension SceneDelegate {
    // UIKit sends a shortcut here when the app already has a scene.
    func windowScene(_ windowScene: UIWindowScene,
                     performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        completionHandler(openLauncherShortcut(shortcutItem))
    }

    @discardableResult
    func openLauncherShortcut(_ item: UIApplicationShortcutItem) -> Bool {
        let prefix = "com.leapmore.app.launcher."
        guard item.type.hasPrefix(prefix) else { return false }
        let action = String(item.type.dropFirst(prefix.count))
        guard ["unlock", "climate", "walk", "find"].contains(action),
              let url = URL(string: "com.leapmore.app://widget/launcher?action=\(action)&request=\(UUID().uuidString)") else { return false }

        // This proxy both notifies appUrlOpen and saves the launch URL for a
        // cold WebView. The app handles account selection and confirmation.
        return ApplicationDelegateProxy.shared.application(.shared, open: url, options: [:])
    }
}
