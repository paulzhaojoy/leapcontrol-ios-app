import Capacitor
import CoreBluetooth
import CryptoKit
import Foundation
import LocalAuthentication
import Network
import Photos
import Security
import UIKit
import WidgetKit

final class LeapBridgeViewController: CAPBridgeViewController, UIGestureRecognizerDelegate {
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }
    override var preferredInterfaceOrientationForPresentation: UIInterfaceOrientation { .portrait }
    #if compiler(>=6.2)
    @available(iOS 26.0, *)
    override var prefersInterfaceOrientationLocked: Bool { true }
    #endif

    private enum EdgeBackPhase: String { case began, moved, committed, cancelled }
    private var lastEdgeBackUpdate: TimeInterval = 0

    private lazy var edgeBack: UIScreenEdgePanGestureRecognizer = {
        let recognizer = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(handleEdgeBack(_:)))
        recognizer.edges = .left
        recognizer.maximumNumberOfTouches = 1
        recognizer.delegate = self
        recognizer.isEnabled = false
        // A dialog can open while the WebView change is being sent across the bridge.
        recognizer.cancelsTouchesInView = false
        return recognizer
    }()

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(LeapVaultPlugin())
        bridge?.registerPluginInstance(LeapAuthPlugin())
        bridge?.registerPluginInstance(LeapWidgetPlugin())
        bridge?.registerPluginInstance(LeapSettingsPlugin())
        bridge?.registerPluginInstance(LeapMapPlugin())
        bridge?.registerPluginInstance(LeapGlassNavigationPlugin())
        bridge?.registerPluginInstance(VehicleBluetoothPlugin())
        bridge?.registerPluginInstance(LeapCheckInPlugin())
        bridge?.registerPluginInstance(LeapReservationPlugin())
        bridge?.registerPluginInstance(LeapOfficialPagePlugin())
        bridge?.registerPluginInstance(LeapRecorderPlugin())
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            bridge?.registerPluginInstance(LeapTripPlugin())
        }
        #endif

        webView?.addGestureRecognizer(edgeBack)
    }

    fileprivate func setEdgeBackEnabled(_ enabled: Bool) {
        edgeBack.isEnabled = enabled
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === edgeBack, edgeBack.isEnabled, presentedViewController == nil else { return false }
        let velocity = edgeBack.velocity(in: edgeBack.view)
        let delta = edgeBack.translation(in: edgeBack.view)
        return velocity.x > abs(velocity.y) || (velocity.x == 0 && delta.x > abs(delta.y))
    }

    // A horizontal pan at the edge can begin on WKWebView's own scroll view.
    // The web layer arbitrates maps and sliders, and ignores duplicate touches.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        gestureRecognizer === edgeBack && otherGestureRecognizer is UIPanGestureRecognizer
    }

    @objc private func handleEdgeBack(_ gesture: UIScreenEdgePanGestureRecognizer) {
        let translation = gesture.translation(in: gesture.view)
        let phase: EdgeBackPhase
        switch gesture.state {
        case .began:
            lastEdgeBackUpdate = 0
            phase = presentedViewController == nil ? .began : .cancelled
        case .changed:
            if presentedViewController != nil {
                phase = .cancelled
            } else {
                let now = ProcessInfo.processInfo.systemUptime
                guard now - lastEdgeBackUpdate >= 1.0 / 60 else { return }
                lastEdgeBackUpdate = now
                phase = .moved
            }
        case .ended:
            let velocity = gesture.velocity(in: gesture.view).x
            let width = gesture.view?.bounds.width ?? 390
            let farEnough = translation.x >= min(112, width * 0.28)
            let flick = translation.x >= 76 && velocity > 650
            let forward = velocity >= -180 && translation.x > abs(translation.y)
            phase = presentedViewController == nil && forward && (farEnough || flick) ? .committed : .cancelled
        case .cancelled, .failed:
            phase = .cancelled
        default:
            return
        }
        let distance = Int(max(0, translation.x).rounded())
        guard let view = gesture.view, view.bounds.width > 0, view.bounds.height > 0 else { return }
        let location = gesture.location(in: view)
        let originX = (location.x - translation.x - view.bounds.minX) / view.bounds.width
        let originY = (location.y - translation.y - view.bounds.minY) / view.bounds.height
        bridge?.triggerWindowJSEvent(eventName: "leapmore:edgeback", data: "{\"edgePhase\":\"\(phase.rawValue)\",\"distance\":\(distance),\"originX\":\(originX),\"originY\":\(originY)}")
    }
}

@objc(LeapVaultPlugin)
final class LeapVaultPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapVaultPlugin"
    let jsName = "LeapVault"
    let pluginMethods: [CAPPluginMethod] = ["get", "set", "remove", "biometricsAvailable", "getWithBiometrics"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private let biometricPrefix = "remote-control-biometric:"

    private func query(_ key: String) -> [String: Any] {
        DirectQuickVault.appQuery(key)
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.hasPrefix(biometricPrefix) else { call.reject("无法读取安全存储"); return }
        read(call, key: key)
    }

    private func read(_ call: CAPPluginCall, key: String) {
        var attributes = query(key)
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        var entry: CFTypeRef?
        let result = SecItemCopyMatching(attributes as CFDictionary, &entry)
        if result == errSecItemNotFound { call.resolve(); return }
        guard result == errSecSuccess, let data = entry as? Data, let string = String(data: data, encoding: .utf8) else {
            call.reject("安全存储读取失败")
            return
        }
        call.resolve(["value": string])
    }

    @objc func biometricsAvailable(_ call: CAPPluginCall) {
        let available = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        call.resolve(["available": available])
    }

    @objc func getWithBiometrics(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), key.hasPrefix(biometricPrefix) else { call.reject("无法读取操作密码"); return }
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else {
            call.reject("本机生物识别不可用")
            return
        }
        context.localizedFallbackTitle = "改用操作密码"
        let action = call.getString("action") ?? ""
        let reason = action.isEmpty ? "验证身份以控车" : "验证后" + action
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { [weak self] approved, error in
            guard approved, let self else {
                if let code = (error as? LAError)?.code, [.userCancel, .appCancel, .systemCancel].contains(code) {
                    call.reject("已取消验证", "BIOMETRIC_CANCELLED")
                    return
                }
                call.reject("生物识别未通过")
                return
            }
            self.read(call, key: key)
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value") else {
            call.reject("参数不完整")
            return
        }
        let base = query(key)
        var update: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        if key == "leapmotor-session" { update[kSecAttrGeneric as String] = DirectQuickVault.tag(value) }
        var result = SecItemUpdate(base as CFDictionary, update as CFDictionary)
        if result == errSecItemNotFound {
            result = SecItemAdd(base.merging(update) { current, _ in current } as CFDictionary, nil)
        }
        if result == errSecSuccess {
            if key == "leapmotor-session" {
                DispatchQueue.main.async { VehicleBluetoothPlugin.accountChanged(); call.resolve() }
            } else { call.resolve() }
        }
        else { call.reject("安全存储写入失败") }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { call.reject("参数不完整"); return }
        let result = SecItemDelete(query(key) as CFDictionary)
        if result == errSecSuccess || result == errSecItemNotFound {
            if key == "leapmotor-session" {
                DispatchQueue.main.async {
                    VehicleBluetoothPlugin.accountSignedOut()
                    #if compiler(>=6.2)
                    if #available(iOS 26.0, *) { try? TripRecorder.shared.configure(account: "", cars: [:]) }
                    #endif
                    call.resolve()
                }
            } else { call.resolve() }
        }
        else { call.reject("安全存储删除失败") }
    }
}

@objc(LeapAuthPlugin)
final class LeapAuthPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapAuthPlugin"
    let jsName = "LeapAuth"
    let pluginMethods: [CAPPluginMethod] = ["begin", "take"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private static let callbackPath = "/leapmore-ha"
    private var listener: NWListener?
    private var callback: String?
    private var timeout: DispatchWorkItem?

    @objc func begin(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in self?.openLoopback(call) }
    }

    private func openLoopback(_ call: CAPPluginCall) {
        guard let state = call.getString("state"),
              state.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else {
            call.reject("无效授权参数")
            return
        }
        listener?.cancel()
        timeout?.cancel()
        callback = nil
        let options = NWParameters.tcp
        options.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        do {
            let server = try NWListener(using: options)
            listener = server
            var answered = false
            server.stateUpdateHandler = { state in
                guard !answered else { return }
                switch state {
                case .ready:
                    answered = true
                    guard let port = server.port else { call.reject("无法启动授权回调"); return }
                    call.resolve(["redirect": "http://127.0.0.1:\(port.rawValue)" + Self.callbackPath])
                case .failed, .cancelled:
                    answered = true
                    call.reject("无法启动授权回调")
                default:
                    break
                }
            }
            server.newConnectionHandler = { [weak self, weak server] connection in
                guard let self, let server, let port = server.port else { connection.cancel(); return }
                connection.start(queue: .main)
                self.receive(connection, server: server, expectedState: state, port: port.rawValue, data: Data())
                DispatchQueue.main.asyncAfter(deadline: .now() + 3) { connection.cancel() }
            }
            let abort = DispatchWorkItem { [weak server] in server?.cancel() }
            timeout = abort
            DispatchQueue.main.asyncAfter(deadline: .now() + 600, execute: abort)
            server.start(queue: .main)
        } catch { call.reject("无法启动授权回调") }
    }

    private func receive(_ connection: NWConnection, server: NWListener, expectedState: String, port: UInt16, data: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] chunk, _, finished, error in
            guard let self, self.listener === server else { connection.cancel(); return }
            var content = data
            if let chunk { content.append(chunk) }
            guard content.count <= 8192 else { connection.cancel(); return }
            guard let end = content.firstIndex(of: 10) else {
                if !finished && error == nil { self.receive(connection, server: server, expectedState: expectedState, port: port, data: content) }
                else { connection.cancel() }
                return
            }
            let request = String(decoding: content[..<end], as: UTF8.self).split(separator: " ")
            let redirect = "http://127.0.0.1:\(port)"
            var valid = false
            if request.count == 3, request[0] == "GET",
               request[1].hasPrefix(Self.callbackPath + "?"),
               let url = URLComponents(string: redirect + request[1]) {
                let params = url.queryItems ?? []
                valid = params.first { $0.name == "state" }?.value == expectedState
                    && params.contains { $0.name == "code" || $0.name == "error" }
                if valid { self.callback = url.string; server.cancel() }
            }
            let html = valid ? """
            <meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
            <title>返回 LeapMore</title><p><a href="com.leapmore.app://ha-auth">返回 LeapMore</a></p>
            """ : "Not found"
            let response = "HTTP/1.1 \(valid ? "200 OK" : "404 Not Found")\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: \(html.utf8.count)\r\nConnection: close\r\n\r\n" + html
            connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
    }

    @objc func take(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { call.resolve(); return }
            if let url = self.callback { call.resolve(["url": url]) }
            else { call.resolve() }
            self.callback = nil
        }
    }
}

@objc(LeapWidgetPlugin)
final class LeapWidgetPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapWidgetPlugin"
    let jsName = "LeapWidget"
    let pluginMethods: [CAPPluginMethod] = ["update", "clear", "take", "publishQuick", "takeDemo", "controlCenterStatus", "directAvailable", "hasLargeWidget"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private let storage = LeapWidgetStorage.defaults

    @objc func hasLargeWidget(_ call: CAPPluginCall) {
        WidgetCenter.shared.getCurrentConfigurations { result in
            let active = (try? result.get())?.contains { $0.kind == "LeapMoreVehicle" && $0.family == .systemLarge }
            call.resolve(["active": active ?? false])
        }
    }

    @objc func directAvailable(_ call: CAPPluginCall) {
        guard #available(iOS 17.0, *) else { call.resolve(["available": false]); return }
        guard storage != nil else { call.reject("桌面卡片共享存储不可用"); return }
        call.resolve(["available": true])
    }

    @objc func controlCenterStatus(_ call: CAPPluginCall) {
        guard #available(iOS 18.0, *) else {
            call.resolve(["available": false])
            return
        }
        Task {
            do {
                let controls = try await ControlCenter.shared.currentControls()
                let kinds = Set(controls.map(\.kind).filter { $0.hasPrefix("com.leapmore.") })
                call.resolve(["available": true, "kinds": Array(kinds)])
            } catch {
                call.resolve(["available": true])
            }
        }
    }

    @objc func update(_ call: CAPPluginCall) {
        guard let summary = call.getObject("summary"),
              let data = try? JSONSerialization.data(withJSONObject: summary), let storage else {
            call.reject("桌面卡片共享存储不可用")
            return
        }
        storage.set(data, forKey: "vehicle-summary")
        storage.set(Date.now, forKey: "vehicle-summary-at")
        WidgetCenter.shared.reloadTimelines(ofKind: "LeapMoreVehicle")
        call.resolve()
    }

    @objc func publishQuick(_ call: CAPPluginCall) {
        guard let targets = call.getArray("targets"), let storage,
              let data = try? JSONSerialization.data(withJSONObject: targets, options: .sortedKeys) else {
            call.reject("无法更新快捷控制"); return
        }
        DirectQuickVault.ensureMigrated()
        if storage.data(forKey: "quick-targets") != data {
            storage.set(data, forKey: "quick-targets")
            if #available(iOS 18.0, *) { ControlCenter.shared.reloadAllControls() }
        }
        call.resolve()
    }

    @objc func take(_ call: CAPPluginCall) {
        if let review = storage?.dictionary(forKey: "quick-review") {
            storage?.removeObject(forKey: "quick-review")
            if let at = review["at"] as? Date, (0..<60).contains(Date.now.timeIntervalSince(at)),
               let action = review["action"] as? String, let target = review["target"] as? String {
                call.resolve(["action": action, "target": target]); return
            }
        }
        let action = storage?.string(forKey: "widget-action")
        let at = storage?.object(forKey: "widget-action-at") as? Date
        storage?.removeObject(forKey: "widget-action")
        storage?.removeObject(forKey: "widget-action-at")
        if let action, let at, Date.now.timeIntervalSince(at) < 60 { call.resolve(["action": action]) }
        else { call.resolve() }
    }

    @objc func takeDemo(_ call: CAPPluginCall) {
        call.resolve(["effects": DirectQuickRuntime.takeDemo()])
    }

    @objc func clear(_ call: CAPPluginCall) {
        _ = DirectQuickRuntime.takeDemo()
        storage?.removeObject(forKey: "vehicle-summary")
        storage?.removeObject(forKey: "vehicle-summary-at")
        storage?.removeObject(forKey: "quick-targets")
        storage?.removeObject(forKey: "quick-pending")
        storage?.removeObject(forKey: "quick-review")
        if #available(iOS 18.0, *) {
            for action in QuickVehicleAction.allCases { storage?.removeObject(forKey: QuickControlFeedback.key(action)) }
        }
        if #available(iOS 18.0, *) { ControlCenter.shared.reloadAllControls() }
        WidgetCenter.shared.reloadTimelines(ofKind: "LeapMoreVehicle")
        call.resolve()
    }
}

@objc(LeapSettingsPlugin)
final class LeapSettingsPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate, CBCentralManagerDelegate {
    let identifier = "LeapSettingsPlugin"
    let jsName = "LeapSettings"
    let pluginMethods: [CAPPluginMethod] = ["open", "openAmap", "saveCsv", "saveText", "saveRewardImage", "saveTripFile", "saveTripPhoto", "getAppIcon", "setAppIcon", "setEdgeBackEnabled", "checkBluetooth"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private var pendingExport: (call: CAPPluginCall, folder: URL)?
    private var bluetoothCheck: CAPPluginCall?
    private var central: CBCentralManager?

    @objc func checkBluetooth(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            guard self.bluetoothCheck == nil else {
                call.resolve(["state": "unavailable"])
                return
            }
            let authorization = CBManager.authorization
            guard authorization == .allowedAlways ||
                    (authorization == .notDetermined && call.getBool("request", false)) else {
                call.resolve(["state": "unauthorized",
                              "permission": authorization == .notDetermined ? "requestable" : "settings"])
                return
            }
            self.bluetoothCheck = call
            self.central = CBCentralManager(delegate: self, queue: .main,
                                            options: [CBCentralManagerOptionShowPowerAlertKey: false])
            DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
                guard self?.bluetoothCheck === call else { return }
                self?.finishBluetoothCheck("unavailable")
            }
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central === self.central else { return }
        switch central.state {
        case .poweredOn: finishBluetoothCheck("ready")
        case .poweredOff: finishBluetoothCheck("off")
        case .unsupported: finishBluetoothCheck("unsupported")
        case .unauthorized: finishBluetoothCheck("unauthorized")
        case .unknown, .resetting: break
        @unknown default: finishBluetoothCheck("unavailable")
        }
    }

    private func finishBluetoothCheck(_ state: String) {
        let check = bluetoothCheck
        bluetoothCheck = nil
        central = nil
        let authorization = CBManager.authorization
        let permission = authorization == .allowedAlways ? "granted" :
            authorization == .notDetermined ? "requestable" : "settings"
        check?.resolve(["state": state, "permission": permission])
    }

    @objc func setEdgeBackEnabled(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled", false)
        DispatchQueue.main.async { [weak self] in
            guard let controller = self?.bridge?.viewController as? LeapBridgeViewController else {
                call.reject("侧滑返回不可用")
                return
            }
            controller.setEdgeBackEnabled(enabled)
            call.resolve()
        }
    }

    @objc func getAppIcon(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let app = UIApplication.shared
            let icon = app.alternateIconName == "AppIconOriginal" ? "original" : "simple"
            call.resolve(["icon": icon, "canChange": app.supportsAlternateIcons])
        }
    }

    @objc func setAppIcon(_ call: CAPPluginCall) {
        guard let icon = call.getString("icon"), ["simple", "original"].contains(icon) else {
            call.reject("应用图标无效")
            return
        }
        DispatchQueue.main.async {
            let app = UIApplication.shared
            guard app.supportsAlternateIcons else { call.reject("当前系统不支持更换桌面图标"); return }
            let name = icon == "original" ? "AppIconOriginal" : nil
            guard app.alternateIconName != name else { call.resolve(); return }
            app.setAlternateIconName(name) { error in
                if error == nil { call.resolve() } else { call.reject("系统未能切换应用图标") }
            }
        }
    }

    @objc func openAmap(_ call: CAPPluginCall) {
        guard let appText = call.getString("app"), let app = URL(string: appText), app.scheme == "iosamap", app.host == "path",
              let webText = call.getString("web"), let web = URL(string: webText), web.scheme == "https",
              web.host == "uri.amap.com", web.path == "/navigation" else {
            call.reject("导航地址无效")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(app) { opened in
                if opened { call.resolve(); return }
                UIApplication.shared.open(web) { fallback in
                    if fallback { call.resolve() } else { call.reject("无法打开高德地图") }
                }
            }
        }
    }

    @objc func saveCsv(_ call: CAPPluginCall) { saveText(call) }

    @objc func saveText(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), name.range(of: #"^[a-zA-Z0-9_-]+\.(?:csv|txt)$"#, options: .regularExpression) != nil,
              let text = call.getString("text") else {
            call.reject("文件名或文本无效")
            return
        }
        exportFile(call, name: name) { file in
            try text.write(to: file, atomically: true, encoding: .utf8)
        }
    }

    @objc func saveRewardImage(_ call: CAPPluginCall) {
        guard let image = Bundle.main.url(forResource: "wechat-reward-qr", withExtension: "png", subdirectory: "public/assets") else {
            call.reject("找不到微信赞赏码")
            return
        }
        exportFile(call, name: "LeapMore-微信赞赏码.png") { file in
            try FileManager.default.copyItem(at: image, to: file)
        }
    }

    @objc func saveTripFile(_ call: CAPPluginCall) {
        guard let name = call.getString("name"),
              name.range(of: #"\Aleapmore-track-[0-9]{8}-[0-9]{6}\.(?:csv|png)\z"#, options: .regularExpression) != nil,
              let token = call.getString("token"),
              token.range(of: #"\A[0-9a-f]{32}\z"#, options: .regularExpression) != nil,
              let bytes = call.getInt("bytes"), bytes > 0,
              let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            call.reject("行程文件参数无效")
            return
        }
        let source = cache.appendingPathComponent("leapmore-export-" + token + String(name.suffix(4)))
        exportFile(call, name: name) { file in
            try LeapSettingsPlugin.verifyTripSource(source, bytes: bytes, png: name.hasSuffix(".png"))
            try FileManager.default.copyItem(at: source, to: file)
        }
    }

    @objc func saveTripPhoto(_ call: CAPPluginCall) {
        guard let name = call.getString("name"),
              name.range(of: #"\Aleapmore-track-[0-9]{8}-[0-9]{6}\.png\z"#, options: .regularExpression) != nil,
              let token = call.getString("token"),
              token.range(of: #"\A[0-9a-f]{32}\z"#, options: .regularExpression) != nil,
              let bytes = call.getInt("bytes"), bytes > 0,
              let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            call.reject("行程图片参数无效")
            return
        }
        let source = cache.appendingPathComponent("leapmore-export-" + token + String(name.suffix(4)))
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try LeapSettingsPlugin.verifyTripSource(source, bytes: bytes, png: true)
            } catch {
                call.reject("行程图片格式无效")
                return
            }
            DispatchQueue.main.async {
                PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
                    guard status == .authorized || status == .limited else {
                        let denied = status == .denied || status == .restricted
                        DispatchQueue.main.async {
                            call.resolve(["saved": false, "reason": denied ? "denied" : "failed"])
                        }
                        return
                    }
                    PHPhotoLibrary.shared().performChanges {
                        _ = PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: source)
                    } completionHandler: { success, error in
                        let detail = error?.localizedDescription ?? ""
                        DispatchQueue.main.async {
                            call.resolve(success ? ["saved": true] : ["saved": false, "reason": "failed", "detail": detail])
                        }
                    }
                }
            }
        }
    }

    private static func verifyTripSource(_ source: URL, bytes: Int, png: Bool) throws {
        let attributes = try source.resourceValues(forKeys: [.isSymbolicLinkKey, .isRegularFileKey, .fileSizeKey])
        guard attributes.isSymbolicLink != true, attributes.isRegularFile == true,
              attributes.fileSize == bytes else { throw CocoaError(.fileReadCorruptFile) }
        if png {
            let handle = try FileHandle(forReadingFrom: source)
            defer { try? handle.close() }
            let header = Data([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
            guard bytes >= 45, try handle.read(upToCount: header.count) == header else {
                throw CocoaError(.fileReadCorruptFile)
            }
        }
    }

    private func exportFile(_ call: CAPPluginCall, name: String, prepare: @escaping (URL) throws -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let manager = FileManager.default
            let folder = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            let file = folder.appendingPathComponent(name)
            do {
                try manager.createDirectory(at: folder, withIntermediateDirectories: false)
                try prepare(file)
            } catch {
                try? manager.removeItem(at: folder)
                call.reject("无法准备导出文件")
                return
            }
            DispatchQueue.main.async {
                guard let controller = self.bridge?.viewController, controller.viewIfLoaded?.window != nil,
                      controller.presentedViewController == nil, self.pendingExport == nil else {
                    try? manager.removeItem(at: folder)
                    call.reject("无法打开系统保存窗口")
                    return
                }
                self.pendingExport = (call, folder)
                let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
                picker.delegate = self
                controller.present(picker, animated: true)
            }
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finishExport(saved: !urls.isEmpty)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finishExport(saved: false)
    }

    private func finishExport(saved: Bool) {
        guard let export = pendingExport else { return }
        pendingExport = nil
        try? FileManager.default.removeItem(at: export.folder)
        export.call.resolve(["saved": saved])
    }

    @objc func open(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else {
                call.reject("无法打开系统设置")
                return
            }
            UIApplication.shared.open(url) { ok in
                if ok { call.resolve() } else { call.reject("无法打开系统设置") }
            }
        }
    }
}

@objc(LeapRecorderPlugin)
final class LeapRecorderPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapRecorderPlugin"
    let jsName = "LeapRecorder"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise)]

    @objc func clear(_ call: CAPPluginCall) {
        guard let vehicle = call.getString("vehicle"), !vehicle.isEmpty else {
            call.reject("车辆未选择")
            return
        }
        do {
            let manager = FileManager.default
            let support = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
            let name = SHA256.hash(data: Data(vehicle.utf8)).map { String(format: "%02x", $0) }.joined()
            let file = support.appendingPathComponent("LeapMoreLocation").appendingPathComponent(name).appendingPathExtension("json")
            if manager.fileExists(atPath: file.path) { try manager.removeItem(at: file) }
            call.resolve()
        } catch let error as CocoaError where error.code == .fileNoSuchFile {
            call.resolve()
        } catch {
            call.reject("无法清理旧版定位采样")
        }
    }
}
