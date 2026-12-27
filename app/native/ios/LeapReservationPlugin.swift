import Capacitor
import Foundation
import WebKit

/// Opens the official Leapmotor after-sales reservation H5 page inside the app and injects
/// the same identity bridge that the official iOS shell exposes to apptec.leapmotor.cn.
@objc(LeapReservationPlugin)
final class LeapReservationPlugin: CAPPlugin, CAPBridgedPlugin, WKScriptMessageHandlerWithReply {
    let identifier = "LeapReservationPlugin"
    let jsName = "LeapReservation"
    let pluginMethods: [CAPPluginMethod] = ["reservationOpen", "reservationClose"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private static let pageURL = URL(string: "https://apptec.leapmotor.cn/lpv/store_orderAfterSales.html?sr=app")!

    @MainActor private var host: UINavigationController?

    private func currentIdentity() -> [String: Any]? {
        guard let stored = DirectQuickVault.appRead("leapmotor-session"),
              let session = try? JSONSerialization.jsonObject(with: Data(stored.utf8)) as? [String: Any],
              let account = session["account"] as? [String: Any],
              let user = account["userId"] as? String, !user.isEmpty,
              let token = account["token"] as? String, !token.isEmpty else { return nil }
        return ["LMAccID": user, "APPToken": token, "APPPlatform": "ios",
                "APPVersion": "1.22.77", "hadCars": true, "hadCar": true, "hadMyselfCars": true]
    }

    private func identityJSON(_ identity: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: identity),
              let text = String(data: data, encoding: .utf8) else { return "{}" }
        return text
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        if let fresh = currentIdentity() {
            replyHandler(fresh, nil)
        } else {
            replyHandler(nil, "登录态已失效")
        }
    }

    @objc func reservationOpen(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let identity = self.currentIdentity() else {
                call.reject("请先登录零跑账号"); return
            }
            guard let bridgeSource = Bundle.main.url(forResource: "reservation-bridge", withExtension: "js", subdirectory: "public"),
                  let bridgeJS = try? String(contentsOf: bridgeSource, encoding: .utf8) else {
                call.reject("预约页桥接脚本缺失"); return
            }
            self.close()
            let config = WKWebViewConfiguration()
            config.processPool = WKProcessPool()
            let content = WKUserContentController()
            content.addScriptMessageHandlerWithReply(self, contentWorld: .page, name: "LMRefreshIdentity")
            let source = bridgeJS + "(" + self.identityJSON(identity) + ");"
            content.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: false))
            config.userContentController = content
            let web = WKWebView(frame: .zero, configuration: config)
            web.translatesAutoresizingMaskIntoConstraints = false
            let controller = UIViewController()
            controller.title = "预约维保"
            controller.view.backgroundColor = .systemBackground
            controller.view.addSubview(web)
            NSLayoutConstraint.activate([
                web.topAnchor.constraint(equalTo: controller.view.topAnchor),
                web.bottomAnchor.constraint(equalTo: controller.view.bottomAnchor),
                web.leadingAnchor.constraint(equalTo: controller.view.leadingAnchor),
                web.trailingAnchor.constraint(equalTo: controller.view.trailingAnchor),
            ])
            controller.navigationItem.rightBarButtonItem = UIBarButtonItem(title: "关闭", style: .plain,
                                                                          target: self, action: #selector(self.dismissReservation))
            let navigation = UINavigationController(rootViewController: controller)
            navigation.modalPresentationStyle = .fullScreen
            navigation.navigationBar.prefersLargeTitles = false
            self.host = navigation
            self.bridge?.viewController?.present(navigation, animated: true)
            web.load(URLRequest(url: Self.pageURL))
            call.resolve()
        }
    }

    @objc private func dismissReservation() {
        Task { @MainActor in self.close() }
    }

    @MainActor private func close() {
        guard let host else { return }
        for view in host.viewControllers.first?.view.subviews ?? [] {
            (view as? WKWebView)?.stopLoading()
        }
        host.dismiss(animated: true)
        self.host = nil
    }

    @objc func reservationClose(_ call: CAPPluginCall) {
        Task { @MainActor in
            self.close()
            call.resolve()
        }
    }
}
