import Capacitor
import UIKit
import WebKit

@objc(LeapGlassNavigationPlugin)
final class LeapGlassNavigationPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapGlassNavigationPlugin"
    let jsName = "LeapGlassNavigation"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise)]
    private var systemTabBar: SystemGlassTabBar?

    @objc func update(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self else {
                call.resolve(["system": false])
                return
            }
            guard call.getBool("visible") == true else {
                self.systemTabBar?.overlay.isHidden = true
                call.resolve()
                return
            }
            guard let webView = self.bridge?.webView, let parent = self.bridge?.viewController,
                  let selected = call.getInt("selected"), (0..<4).contains(selected) else {
                self.systemTabBar?.overlay.isHidden = true
                call.reject("无法同步系统标签栏")
                return
            }
            let tabBar: SystemGlassTabBar
            if let existing = self.systemTabBar {
                tabBar = existing
            } else {
                let icons = self.decodedIcons(from: call) ?? ["car.fill", "map.fill", "chart.bar.fill", "person.fill"]
                    .map { UIImage(systemName: $0) ?? UIImage() }
                tabBar = SystemGlassTabBar(parent: parent, webView: webView, icons: icons) { [weak self] index in
                    self?.notifyListeners("systemTabSelected", data: ["index": index])
                }
                self.systemTabBar = tabBar
            }
            let blocked = call.getBool("blocked") == true
            tabBar.overlay.isUserInteractionEnabled = !blocked
            tabBar.overlay.accessibilityElementsHidden = blocked
            tabBar.update(selected: selected, dark: call.getBool("dark") == true, tint: call.getInt("tint"))
            call.resolve(["system": true])
        }
    }

    private func decodedIcons(from call: CAPPluginCall) -> [UIImage]? {
        guard let masks = call.getArray("iconMasks", String.self), masks.count == 4 else { return nil }
        let icons = masks.compactMap { mask -> UIImage? in
            guard let data = Data(base64Encoded: mask), let image = UIImage(data: data, scale: 4) else { return nil }
            return image.withRenderingMode(.alwaysTemplate)
        }
        return icons.count == masks.count ? icons : nil
    }
}

@MainActor
private final class SystemGlassTabBar: NSObject, UITabBarControllerDelegate {
    let overlay = TabBarOverlay()
    private let controller = UITabBarController()
    private let onSelect: (Int) -> Void

    init(parent: UIViewController, webView: WKWebView, icons: [UIImage], onSelect: @escaping (Int) -> Void) {
        self.onSelect = onSelect
        super.init()
        // Keep the native tab bar at the bottom on iPadOS 18 and newer.
        if #available(iOS 18.0, *), webView.traitCollection.userInterfaceIdiom == .pad {
            controller.traitOverrides.horizontalSizeClass = .compact
        }
        controller.viewControllers = zip(["车辆", "记录", "统计", "我的"], icons).map { title, icon in
            let page = UIViewController()
            page.view.backgroundColor = .clear
            page.tabBarItem = UITabBarItem(title: title, image: icon, selectedImage: icon)
            return page
        }
        controller.delegate = self
        parent.addChild(controller)
        overlay.frame = webView.bounds
        overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        overlay.tabBar = controller.tabBar
        controller.view.backgroundColor = .clear
        controller.view.frame = overlay.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        overlay.addSubview(controller.view)
        webView.addSubview(overlay)
        controller.didMove(toParent: parent)
    }

    func update(selected: Int, dark: Bool, tint: Int?) {
        controller.tabBar.tintColor = tint.map { rgb in
            UIColor(red: CGFloat(rgb >> 16 & 255) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                    blue: CGFloat(rgb & 255) / 255, alpha: 1)
        }
        controller.overrideUserInterfaceStyle = dark ? .dark : .light
        if controller.selectedIndex != selected {
            controller.selectedIndex = selected
        }
        overlay.isHidden = false
    }

    func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
        onSelect(tabBarController.selectedIndex)
    }
}

private final class TabBarOverlay: UIView {
    weak var tabBar: UITabBar?

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let tabBar, !tabBar.isHidden, tabBar.point(inside: tabBar.convert(point, from: self), with: event) else {
            return nil
        }
        return super.hitTest(point, with: event)
    }
}
