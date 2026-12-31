import Capacitor
import Foundation
import WebKit

/// Opens official Leapmotor H5 pages (My Energy, daily sign-in / lucky draw,
/// my reservations, my messages) with the same identity bridge exposed by the
/// official iOS shell, and keeps every link / element inside the page clickable.
@objc(LeapOfficialPagePlugin)
final class LeapOfficialPagePlugin: CAPPlugin, CAPBridgedPlugin, WKScriptMessageHandlerWithReply,
                                    WKNavigationDelegate, WKUIDelegate {
    let identifier = "LeapOfficialPagePlugin"
    let jsName = "LeapOfficialPage"
    let pluginMethods: [CAPPluginMethod] = ["officialPageOpen", "officialPageClose"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private static func isOfficialURL(_ url: URL) -> Bool {
        guard url.scheme == "https", let host = url.host?.lowercased() else { return false }
        return host == "apptec.leapmotor.cn" || host == "apptec.leapmotor.com"
            || host == "user-growth.leapmotor.com" || host == "user-growth.leapmotor.cn"
            || host.hasSuffix(".leapmotor.cn") || host.hasSuffix(".leapmotor.com")
    }

    private static func withSRApp(_ items: [URLQueryItem]) -> [URLQueryItem] {
        var result = items.filter { $0.name.lowercased() != "sr" }
        result.append(URLQueryItem(name: "sr", value: "app"))
        return result
    }

    /// 官方 App 打开官网 H5 时会带上 `sr=app`（IPA 中 PostDetail/community-detail 等链接均拼接 `?sr=app`），
    /// 社区/活动页据此隐藏「下载App」底栏并改用 LMGetID1 读取登录账号；未带（或带了 sr=h5 等分享值）时会被当成普通浏览器页面。
    /// 同时覆盖 hash 路由页面（`#/path?id=1`）里由 `$route.query` 读取的 sr 参数。
    private static func appURL(_ url: URL) -> URL {
        guard let host = url.host?.lowercased(),
              host == "leapmotor.cn" || host == "leapmotor.com"
                || host.hasSuffix(".leapmotor.cn") || host.hasSuffix(".leapmotor.com"),
              var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
        components.queryItems = withSRApp(components.queryItems ?? [])
        if let fragment = components.fragment, fragment.hasPrefix("/") || fragment.contains("?") {
            let parts = fragment.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
            let path = String(parts[0])
            let query = parts.count > 1 ? String(parts[1]) : ""
            var pairs = query.split(separator: "&", omittingEmptySubsequences: true).map(String.init).filter { pair in
                let name = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init)?.lowercased()
                return name != "sr"
            }
            pairs.append("sr=app")
            components.fragment = path + "?" + pairs.joined(separator: "&")
        }
        return components.url ?? url
    }

    @MainActor private var host: UINavigationController?
    @MainActor private var web: WKWebView?
    @MainActor private var controller: UIViewController?
    @MainActor private var backButton: UIBarButtonItem?

    private func currentIdentity() -> [String: Any]? {
        guard let stored = DirectQuickVault.appRead("leapmotor-session"),
              let session = try? JSONSerialization.jsonObject(with: Data(stored.utf8)) as? [String: Any],
              let account = session["account"] as? [String: Any],
              let user = account["userId"] as? String, !user.isEmpty,
              let token = account["token"] as? String, !token.isEmpty else { return nil }
        let deviceId = session["deviceId"] as? String ?? ""
        var identity: [String: Any] = ["LMAccID": user, "APPToken": token, "APPPlatform": "ios",
                                       "APPVersion": "1.22.77", "LMImei": deviceId, "env": "prod",
                                       "hadCars": true, "hadCar": true, "hadMyselfCars": true]
        if let phone = account["maskedPhone"] as? String, !phone.isEmpty { identity["LMPhoneNum"] = phone }
        return identity
    }

    private func identityJSON(_ identity: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: identity),
              let text = String(data: data, encoding: .utf8) else { return "{}" }
        return text
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        if message.name == "LMDrawStatus" {
            replyHandler(nil, nil)
            return
        }
        if message.name == "LMPushURL", let target = message.body as? String,
           let url = URL(string: target), url.scheme == "https" {
            let destination = Self.appURL(url)
            Task { @MainActor in self.web?.load(URLRequest(url: destination)) }
            replyHandler(nil, nil)
            return
        }
        if message.name == "LMPopWebView" {
            Task { @MainActor in self.goBackOrClose() }
            replyHandler(nil, nil)
            return
        }
        if let fresh = currentIdentity() {
            replyHandler(fresh, nil)
        } else {
            replyHandler(nil, "登录态已失效")
        }
    }

    // MARK: - WKNavigationDelegate / WKUIDelegate

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // Allow in-app navigation to any https link so linked pages keep working
        // and their elements remain clickable. Hand non-http schemes to iOS.
        if let url = navigationAction.request.url, let scheme = url.scheme?.lowercased() {
            if scheme == "https" || scheme == "http" {
                decisionHandler(.allow)
                return
            }
            if scheme == "tel" || scheme == "mailto" {
                decisionHandler(.cancel)
                Task { @MainActor in
                    if UIApplication.shared.canOpenURL(url) {
                        UIApplication.shared.open(url)
                    }
                }
                return
            }
        }
        decisionHandler(.allow)
    }

    /// target="_blank" / window.open links: load in the same webview (with the bridge
    /// still injected) instead of being silently dropped by WKWebView.
    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url,
           ["https", "http"].contains(url.scheme?.lowercased()) {
            let destination = Self.appURL(url)
            Task { @MainActor in webView.load(URLRequest(url: destination)) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Task { @MainActor in
            if let title = webView.title, !title.isEmpty {
                self.controller?.title = title
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        // 左上角「返回」始终保持可用：无历史时返回上一级页面（消息通知列表）。
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        // 页面加载失败同样保留返回能力，避免只能关闭。
    }

    @objc func officialPageOpen(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let urlString = call.getString("url"), let url = URL(string: urlString),
                  Self.isOfficialURL(url) else {
                call.reject("页面地址不在官方白名单内"); return
            }
            guard let identity = currentIdentity() else {
                call.reject("请先登录零跑账号"); return
            }
            guard let bridgeSource = Bundle.main.url(forResource: "reservation-bridge", withExtension: "js", subdirectory: "public"),
                  let bridgeJS = try? String(contentsOf: bridgeSource, encoding: .utf8) else {
                call.reject("官方页面桥接脚本缺失"); return
            }
            self.close()
            let config = WKWebViewConfiguration()
            config.processPool = WKProcessPool()
            let content = WKUserContentController()
            content.addScriptMessageHandler(self, contentWorld: .page, name: "LMRefreshIdentity")
            content.addScriptMessageHandler(self, contentWorld: .page, name: "LMDrawStatus")
            content.addScriptMessageHandler(self, contentWorld: .page, name: "LMPushURL")
            content.addScriptMessageHandler(self, contentWorld: .page, name: "LMPopWebView")
            let source = bridgeJS + "(" + identityJSON(identity) + ");"
            content.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: false))
            if call.getBool("autoDraw") == true,
               let drawSource = Bundle.main.url(forResource: "draw-bridge", withExtension: "js", subdirectory: "public"),
               let drawJS = try? String(contentsOf: drawSource, encoding: .utf8) {
                content.addUserScript(WKUserScript(source: drawJS, injectionTime: .atDocumentStart, forMainFrameOnly: false))
            }
            if url.absoluteString.contains("my-energy.html"),
               let energySource = Bundle.main.url(forResource: "energy-bridge", withExtension: "js", subdirectory: "public"),
               let energyJS = try? String(contentsOf: energySource, encoding: .utf8) {
                content.addUserScript(WKUserScript(source: energyJS, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            }
            // 官方 UGC 详情页（apptec dynamic-details.html / community-detail.html）：官方 App 外层是原生
            // 「写评论… + 评论/收藏/点赞」底栏，H5 自身只有评论列表与「下载App」底栏；这里注入 ugc-bridge.js
            // 隐藏下载底栏并补齐同样的写评论输入栏，脚本内部会按域名与路径自行判断是否生效。
            // 对所有导航都注入（不按首次 URL 过滤），点击页内相关链接跳转后同样生效。
            if let ugcSource = Bundle.main.url(forResource: "ugc-bridge", withExtension: "js", subdirectory: "public"),
               let ugcJS = try? String(contentsOf: ugcSource, encoding: .utf8) {
                content.addUserScript(WKUserScript(source: ugcJS, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
            }
            config.userContentController = content
            let web = WKWebView(frame: .zero, configuration: config)
            web.translatesAutoresizingMaskIntoConstraints = false
            web.allowsBackForwardNavigationGestures = true
            web.navigationDelegate = self
            web.uiDelegate = self
            self.web = web
            let controller = UIViewController()
            controller.title = call.getString("title") ?? "官方页面"
            self.controller = controller
            controller.view.backgroundColor = .systemBackground
            controller.view.addSubview(web)
            NSLayoutConstraint.activate([
                web.topAnchor.constraint(equalTo: controller.view.topAnchor),
                web.bottomAnchor.constraint(equalTo: controller.view.bottomAnchor),
                web.leadingAnchor.constraint(equalTo: controller.view.leadingAnchor),
                web.trailingAnchor.constraint(equalTo: controller.view.trailingAnchor),
            ])
            let back = UIBarButtonItem(title: "返回", style: .plain, target: self, action: #selector(goBackOrClose))
            back.isEnabled = true
            self.backButton = back
            controller.navigationItem.leftBarButtonItem = back
            controller.navigationItem.rightBarButtonItem = UIBarButtonItem(title: "关闭", style: .plain,
                                                                          target: self, action: #selector(dismissPage))
            let navigation = UINavigationController(rootViewController: controller)
            navigation.modalPresentationStyle = .fullScreen
            navigation.navigationBar.prefersLargeTitles = false
            self.host = navigation
            bridge?.viewController?.present(navigation, animated: true)
            web.load(URLRequest(url: Self.appURL(url)))
            call.resolve()
        }
    }

    @objc private func goBackOrClose() {
        Task { @MainActor in
            if let web = self.web, web.canGoBack {
                web.goBack()
            } else {
                self.close()
            }
        }
    }

    @objc private func dismissPage() {
        Task { @MainActor in self.close() }
    }

    @MainActor private func close() {
        web?.stopLoading()
        web?.navigationDelegate = nil
        web?.uiDelegate = nil
        web = nil
        controller = nil
        backButton = nil
        guard let host else { return }
        host.dismiss(animated: true)
        self.host = nil
    }

    @objc func officialPageClose(_ call: CAPPluginCall) {
        Task { @MainActor in
            self.close()
            call.resolve()
        }
    }
}
