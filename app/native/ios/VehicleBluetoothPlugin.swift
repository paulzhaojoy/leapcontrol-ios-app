import Capacitor
@preconcurrency import CoreBluetooth
import CoreLocation
import Foundation
import Security
import UIKit

/// 系统级位置唤醒：用显著位置变化唤醒后台蓝牙钥匙扫描，不依赖持续 GPS。
private final class VehicleLocationWakeDelegate: NSObject, CLLocationManagerDelegate {
  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    guard manager.authorizationStatus == .authorizedAlways else { return }
    Task { @MainActor in IOSVehicleKeyConnection.shared.startLocationWakeIfNeeded() }
  }
  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    Task { @MainActor in IOSVehicleKeyConnection.shared.resume() }
  }
}

@objc(VehicleBluetoothPlugin)
final class VehicleBluetoothPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "VehicleBluetoothPlugin"
    let jsName = "VehicleBluetooth"
    let pluginMethods: [CAPPluginMethod] = ["getSession", "enrollKey", "connectKey", "selectKeyDevice", "disconnectKey", "setLock", "getPassiveKey", "setKeyZone", "disableKey", "requestLocationAccess", "prepareStraightMove", "startStraightMove", "stopStraightMove", "resumeStraightMove", "closeStraightMove", "getStraightMoveState"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    @MainActor static func bootstrap() { IOSVehicleKeyConnection.shared.resume() }

    @MainActor static func accountChanged() { IOSVehicleKeyConnection.shared.checkAuthorization() }
    @MainActor static func accountSignedOut() { IOSVehicleKeyConnection.shared.clearPassive() }

    @MainActor private var connection: IOSVehicleKeyConnection {
        let connection = IOSVehicleKeyConnection.shared
        connection.observer = self
        return connection
    }

    /// 供同模块内的 VehicleCallCar.swift 跨文件派发直进直出状态事件。
    internal func publish(_ event: String, _ data: [String: Any]) { notifyListeners(event, data: data) }

    @objc func getPassiveKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.getPassiveKey(call) }
    }

    @objc func setKeyZone(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.setKeyZone(call) }
    }

    @objc func disableKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.disableKey(call) }
    }

    @objc func getSession(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.getSession(call) }
    }

    @objc func requestLocationAccess(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let connection = IOSVehicleKeyConnection.shared
            connection.requestLocationWake(request: true)
            call.resolve(["granted": connection.locationAccessGranted])
        }
    }

    @objc func enrollKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.enroll(call) }
    }

    @objc func connectKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.connect(call) }
    }

    @objc func selectKeyDevice(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.select(call) }
    }

    @objc func disconnectKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.disconnect(call) }
    }

    @objc func setLock(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.setLock(call) }
    }

    // MARK: 座舱直进直出（EEED/EEE2，独立于无感钥匙会话）

    @objc func prepareStraightMove(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let accountId = call.getString("accountId"), let vin = call.getString("vin") else {
                call.reject("缺少车辆身份参数。")
                return
            }
            // 座舱证书随同步结果下发；校验通过后更新本机记录，缺失/非法时沿用已保存证书。
            if let mobile = VehicleKeyMaterial(mobileControl: call) {
                self.connection.storeCallCarMaterial(mobile, call: call)
            }
            let callCar = IOSCallCarConnection.shared
            callCar.observer = self
            callCar.prepare(accountId: accountId, vin: vin) { ready, message in
                if ready { call.resolve(["ready": true]) } else { call.reject(message) }
            }
        }
    }

    @objc func startStraightMove(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let direction = call.getString("direction"), direction == "forward" || direction == "reverse" else {
                call.reject("无效的移动方向。")
                return
            }
            let callCar = IOSCallCarConnection.shared
            callCar.observer = self
            if let error = callCar.startStraightMove(forward: direction == "forward") {
                call.reject(error)
            } else {
                call.resolve(callCar.currentStatus())
            }
        }
    }

    @objc func stopStraightMove(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let callCar = IOSCallCarConnection.shared
            callCar.stopStraightMove()
            call.resolve(callCar.currentStatus())
        }
    }

    @objc func resumeStraightMove(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let callCar = IOSCallCarConnection.shared
            callCar.resume()
            call.resolve(callCar.currentStatus())
        }
    }

    @objc func closeStraightMove(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            IOSCallCarConnection.shared.close()
            call.resolve(["closed": true])
        }
    }

    @objc func getStraightMoveState(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(IOSCallCarConnection.shared.currentStatus())
        }
    }
}

struct BluetoothKeyIdentity: Codable, Equatable {
    let account: String
    let device: String
    let vin: String
    // Existing owner enrollments omit this field. Only an authorized shared key has a deadline (0 = unlimited).
    let shareExpiresAt: Double?

    init?(_ call: CAPPluginCall) {
        guard let account = call.getString("accountId"), account.range(of: #"^[a-zA-Z0-9_-]{1,80}$"#, options: .regularExpression) != nil,
              let device = call.getString("deviceId"), device.range(of: #"^[a-zA-Z0-9_-]{1,128}$"#, options: .regularExpression) != nil,
              let vin = call.getString("vin"), vin.range(of: #"^[A-HJ-NPR-Z0-9]{17}$"#, options: .regularExpression) != nil else { return nil }
        self.account = account
        self.device = device
        self.vin = vin
        if call.getBool("sharedKey") == true {
            guard let expiry = Self.vehicle(account, device, vin)?.shareExpiresAt else { return nil }
            shareExpiresAt = expiry
        } else {
            shareExpiresAt = nil
        }
    }

    func matches(_ call: CAPPluginCall) -> Bool {
        call.getString("accountId") == account && call.getString("vin") == vin
    }

    private struct Session: Decodable {
        struct Account: Decodable { let userId: String }
        struct Vehicle: Decodable {
            let vin: String
            let boundOwner: Bool?
            let shared: Bool?
            let commandRights: [String]?
            let shareExpiresAt: Double?
        }
        let deviceId: String
        let account: Account
        let vehicles: [Vehicle]
    }

    private static func vehicle(_ account: String, _ device: String, _ vin: String) -> Session.Vehicle? {
        var query = DirectQuickVault.appQuery("leapmotor-session")
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data,
              let session = try? JSONDecoder().decode(Session.self, from: data),
              session.deviceId == device, session.account.userId == account else { return nil }
        return session.vehicles.first { $0.vin == vin }
    }

    var isCurrent: Bool {
        guard let expiry = shareExpiresAt else { return true }
        return expiry == 0 || expiry > Date().timeIntervalSince1970 * 1000
    }

    var isAuthorized: Bool {
        guard isCurrent, let vehicle = Self.vehicle(account, device, vin) else { return false }
        guard let shareExpiresAt else { return vehicle.boundOwner == true && vehicle.shared != true }
        return vehicle.shared == true && vehicle.boundOwner == false && vehicle.commandRights?.contains("110") == true
            && vehicle.shareExpiresAt == shareExpiresAt
    }

    /// 座舱直进直出认证帧需要当前云端登录设备的 deviceId；与钥匙认证使用同一份会话。
    static func currentDeviceId() -> String? {
        var query = DirectQuickVault.appQuery("leapmotor-session")
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data,
              let session = try? JSONDecoder().decode(Session.self, from: data), !session.deviceId.isEmpty else { return nil }
        return session.deviceId
    }
}

private extension VehicleKeyMaterial {
    init?(_ call: CAPPluginCall) {
        guard let raw = call.getInt("keyType"), let type = VehicleKeyType(rawValue: raw) else { return nil }
        self.init(keyType: type, publicKey: call.getString("ecdhPublicKey") ?? "",
                  passwordCard: call.getString("passwordCard") ?? "", template: call.getString("plainText") ?? "",
                  signature: call.getString("signResult") ?? "", address: call.getString("address"))
    }

    /// 座舱直进直出使用的 mobileControl 证书（官方 businessType=1，keyType 强制为 SM）。
    /// 同步接口解析后作为嵌套对象随 prepareStraightMove 传给原生层。
    init?(mobileControl call: CAPPluginCall) {
        guard let object = call.getObject("mobileControl") else { return nil }
        let raw: Int?
        if let number = object["keyType"] as? NSNumber { raw = number.intValue }
        else if let text = object["keyType"] as? String { raw = Int(text) }
        else { raw = nil }
        guard let raw, let type = VehicleKeyType(rawValue: raw) else { return nil }
        func text(_ key: String) -> String { object[key] as? String ?? "" }
        self.init(keyType: type, publicKey: text("ecdhPublicKey"), passwordCard: text("passwordCard"),
                  template: text("plainText"), signature: text("signResult"), address: nil)
    }
}

struct VehicleKeyEnrollment: Codable {
    let identity: BluetoothKeyIdentity
    let material: VehicleKeyMaterial
    let modernCar: Bool
    let peripheral: UUID?
    let minor: Int
    // 官方按 VIN 下发的真实协议版本/距离标定；旧记录缺失时为 nil，认证时按写死值兜底。
    var calibration: String? = nil
    var minorFromCloud: Bool = false
    // 旧版本曾把 AA EE 凭证存在主记录内；新版本独立存到 VehicleReconnectToken，此字段仅用于迁移兼容。
    var reconnectToken: String? = nil
    var mode: VehicleKeyMode
    // Existing enrollments already received a vehicle acknowledgement.
    var pending: Bool?
    var zone: VehicleKeyZone?
    var appliedZone: VehicleKeyZone?
    // 云端下发过的协议版本始终保留：本地因 code9 翻转偏离后可回退校验，不再永久丢弃云端值。
    var cloudMinor: Int? = nil
    // 官方 1.22.78 座舱 mobileControl 证书（businessType=1，强制 SM）。旧记录缺失时回退 material。
    var callCarMaterial: VehicleKeyMaterial? = nil

    /// 座舱 EEED 认证优先使用 mobileControl 证书，缺失时兼容旧记录继续用普通 bluetoothKey。
    var callCarKeyMaterial: VehicleKeyMaterial { callCarMaterial ?? material }

    var canReconnect: Bool { pending == true || (peripheral != nil && mode.automatic) }
    var preferredZone: VehicleKeyZone { zone ?? .standard }
    var confirmedZone: VehicleKeyZone { appliedZone ?? .standard }

    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.leapmore.app.passive-bluetooth-key", kSecAttrAccount as String: "enrollment"]

    var status: [String: Any] {
        ["vin": identity.vin, "accountId": identity.account, "enabled": true,
         "pending": pending == true, "firstDiscovery": peripheral == nil,
         "zone": preferredZone.rawValue, "zonePending": preferredZone != confirmedZone,
         "autoUnlock": mode.autoUnlock, "autoLock": mode.autoLock]
    }

    static func load() -> Self? {
        var query = Self.query
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }

    func save() throws {
        let update: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(self),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let existing = SecItemUpdate(Self.query as CFDictionary, update as CFDictionary)
        let status = existing == errSecItemNotFound ?
            SecItemAdd(Self.query.merging(update) { _, new in new } as CFDictionary, nil) : existing
        guard status == errSecSuccess else { throw VehicleKeyError.invalidCertificate }
    }

    static func remove() -> Bool {
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}

/// AA EE 快速重连凭证独立存放在 Keychain，按 account+vin 索引，不含私钥/证书。
/// 关闭本机蓝牙钥匙开关只删 enrollment 主记录，不连带删除该凭证；重新开启时自动回填，
/// 优先走 AA EE 快速重连，绕开车端 SE 不稳定的完整 SM2/SM4 握手。
private struct VehicleReconnectToken {
    let account: String
    let vin: String
    let token: String

    private static func query(account: String, vin: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.leapmore.app.passive-bluetooth-key.reconnect",
         kSecAttrAccount as String: "\(account):\(vin)"]
    }

    static func load(account: String, vin: String) -> String? {
        var query = Self.query(account: account, vin: vin)
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data,
              let token = String(data: data, encoding: .utf8), !token.isEmpty else { return nil }
        return token
    }

    func save() throws {
        guard let data = token.data(using: .utf8) else { throw VehicleKeyError.invalidFrame }
        let query = Self.query(account: account, vin: vin)
        let update: [String: Any] = [kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let existing = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        let status = existing == errSecItemNotFound ?
            SecItemAdd(query.merging(update) { _, new in new } as CFDictionary, nil) : existing
        guard status == errSecSuccess else { throw VehicleKeyError.invalidCertificate }
    }

    @discardableResult static func remove(account: String, vin: String) -> Bool {
        let status = SecItemDelete(query(account: account, vin: vin) as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}

/// 蓝牙钥匙诊断日志落盘：最近若干条持续写到 Application Support，进程被系统回收或杀死后仍能回溯上次会话。
private final class VehicleKeyLog {
    static let shared = VehicleKeyLog()

    private let limit = 200
    private let lock = NSLock()
    private let queue = DispatchQueue(label: "com.leapmore.vehicle-key-diagnostic", qos: .utility)
    private var lines: [String] = []
    private var loaded = false
    private let stamp: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "MM-dd HH:mm:ss.SSS"
        return formatter
    }()

    private var fileURL: URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        let folder = base.appendingPathComponent("LeapMore", isDirectory: true)
        if !FileManager.default.fileExists(atPath: folder.path) {
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        return folder.appendingPathComponent("bluetooth-key-diagnostic.log")
    }

    private func ensureLoadedLocked() {
        guard !loaded else { return }
        loaded = true
        guard let url = fileURL, let text = try? String(contentsOf: url, encoding: .utf8) else { return }
        lines = text.split(separator: "\n").suffix(limit).map(String.init)
    }

    static func append(_ event: String) {
        shared.record(event)
    }

    /// 最近日志（时间正序，取末尾若干条），无活动连接时用于展示上次会话诊断。
    static var recent: String {
        shared.snapshot().suffix(16).joined(separator: " | ")
    }

    private func record(_ event: String) {
        let line = "\(stamp.string(from: Date())) \(event)"
        lock.lock()
        ensureLoadedLocked()
        lines.append(line)
        if lines.count > limit { lines.removeFirst(lines.count - limit) }
        let snapshot = lines
        lock.unlock()
        queue.async { [weak self] in
            guard let self, let url = self.fileURL else { return }
            try? (snapshot.joined(separator: "\n") + "\n").write(to: url, atomically: true, encoding: .utf8)
        }
    }

    private func snapshot() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        ensureLoadedLocked()
        return lines
    }
}

// CoreBluetooth delivers both delegates on the main queue passed to CBCentralManager.
@MainActor
private final class IOSVehicleKeyConnection: NSObject, @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate {
    static let shared = IOSVehicleKeyConnection()
    weak var observer: VehicleBluetoothPlugin?

    private static let service = CBUUID(string: "FFFE")
    private static let data = CBUUID(string: "FFF2")

    private enum Phase {
        case starting, scanning, choosing, connecting, discovering, authenticating, configuring, ready

        var label: String {
            switch self {
            case .starting: return "启动"; case .scanning: return "扫描"; case .choosing: return "选择"
            case .connecting: return "连接中"; case .discovering: return "发现服务"
            case .authenticating: return "认证中"; case .configuring: return "配置中"; case .ready: return "就绪"
            }
        }
    }

    /// 每个阶段独立计时，避免单槽定时器互相顶掉（官方连接层也按 scan/connect/recovery 分开注册）。
    private enum StageTimer: String, Hashable {
        case permission, scan, choose, connect, discover, notify, auth, config, command, disable, retry, rescan
    }

    private struct Candidate {
        let peripheral: CBPeripheral
        let name: String
        let signal: Int
        let minor: Int?
    }

    private struct PendingAction {
        let call: CAPPluginCall
        let action: VehicleLockAction
        var confirmed = false
    }

    private final class Link {
        let identity: BluetoothKeyIdentity
        let id: String
        let modernCar: Bool
        let savedPeripheral: UUID?
        let restoring: Bool
        let discovery: VehicleKeyDiscovery?
        let material: VehicleKeyMaterial
        let mode: VehicleKeyMode
        var zone: VehicleKeyZone
        let crypto: VehicleKeyProtocol
        var certificate: VehicleKeyCertificate?
        var minor: Int
        var cloudMinor: Int?
        var calibration: String?
        var minorFromCloud: Bool
        var authenticationRetried = false
        var lockEventSeen = false
        var outgoingTag = ""
        var outstandingWrite = 0
        var writeSequence = 0
        var chipRetryCount = 0
        var disconnectRetryCount = 0
        var usedReconnect = false
        var reconnectToken: String?
        var pendingDisable = false
        var disableCall: CAPPluginCall?
        var configurationConfirmed = false
        var phase = Phase.starting
        var connecting: CAPPluginCall?
        var pending: PendingAction?
        var candidates: [UUID: Candidate] = [:]
        var peripheral: CBPeripheral?
        var characteristic: CBCharacteristic?
        var decoder = VehicleKeyFrameDecoder()
        var locked: Bool?
        var authenticated = false
        var outgoing: Data?
        var offset = 0
        var lastCommand = -Double.infinity

        init(identity: BluetoothKeyIdentity, id: String, material: VehicleKeyMaterial, mode: VehicleKeyMode,
             modernCar: Bool, previous: VehicleKeyEnrollment, call: CAPPluginCall?) throws {
            self.identity = identity
            self.id = id
            self.material = material
            self.mode = mode
            self.zone = previous.preferredZone
            self.modernCar = modernCar
            self.restoring = call == nil
            self.savedPeripheral = previous.peripheral
            self.discovery = previous.peripheral == nil && previous.pending == true
                ? VehicleKeyDiscovery(vin: identity.vin, address: material.address) : nil
            self.minor = previous.minor
            self.cloudMinor = previous.cloudMinor
            self.calibration = previous.calibration
            self.minorFromCloud = previous.minorFromCloud
            // 独立 Keychain 凭证优先；旧 enrollment 内残留的凭证作为一次性迁移兜底。
            self.reconnectToken = VehicleReconnectToken.load(account: identity.account, vin: identity.vin)
                ?? previous.reconnectToken
            let certificate = try material.certificate()
            self.certificate = certificate
            self.crypto = try VehicleKeyProtocol(vin: identity.vin, certificate: certificate)
            self.connecting = call
        }

        var background: Bool { restoring || (phase == .ready && mode.automatic) }

        var readback: [String: Any] {
            ["vin": identity.vin, "accountId": identity.account, "sessionId": id,
             "locked": locked.map { $0 as Any } ?? NSNull()]
        }

        var status: [String: Any] {
            var result = readback
            result["connected"] = true
            result["authenticated"] = true
            result["features"] = ["key"]
            result["passiveKey"] = ["enabled": true, "autoUnlock": mode.autoUnlock, "autoLock": mode.autoLock]
            return result
        }
    }

    private var central: CBCentralManager?
    private var link: Link?
    private var enrollment = VehicleKeyEnrollment.load()
    private var timers: [StageTimer: DispatchWorkItem] = [:]
    private var trace: [String] = []
    private func record(_ event: String) {
        trace.append(event)
        if trace.count > 24 { trace.removeFirst() }
        VehicleKeyLog.append(event)
    }
    private var diagnostic: String { trace.joined(separator: " | ") }
    private var shareExpiry: Timer?
    private var reconnectTask: Task<Void, Never>?
    private var reconnectAttempt = 0
    private var discardedPeripherals: [CBPeripheral] = []
    private var foreground: Bool { UIApplication.shared.applicationState == .active }

    private let locationManager = CLLocationManager()
    private let locationDelegate = VehicleLocationWakeDelegate()
    private var monitoringLocation = false
    var locationAccessGranted: Bool { locationManager.authorizationStatus == .authorizedAlways }

    private func startLocationWake() {
        guard CLLocationManager.significantLocationChangeMonitoringAvailable(), !monitoringLocation else { return }
        locationManager.delegate = locationDelegate
        locationManager.startMonitoringSignificantLocationChanges()
        monitoringLocation = true
    }

    private func stopLocationWake() {
        guard monitoringLocation else { return }
        locationManager.stopMonitoringSignificantLocationChanges()
        monitoringLocation = false
    }

    func startLocationWakeIfNeeded() {
        guard let enrollment, enrollment.canReconnect, enrollment.mode.automatic else { stopLocationWake(); return }
        guard locationManager.authorizationStatus == .authorizedAlways else { return }
        startLocationWake()
    }

    func requestLocationWake(request: Bool) {
        guard CLLocationManager.significantLocationChangeMonitoringAvailable() else { return }
        locationManager.delegate = locationDelegate
        if locationManager.authorizationStatus == .notDetermined && request {
            locationManager.requestAlwaysAuthorization()
        } else {
            startLocationWakeIfNeeded()
        }
    }

    /// 把旧 enrollment 内嵌的 AA EE 凭证迁移到独立 Keychain 项，开关解耦后不再随主记录删除。
    private func normalizedEnrollment() -> VehicleKeyEnrollment? {
        guard var saved = VehicleKeyEnrollment.load() else { return nil }
        if let legacy = saved.reconnectToken {
            let account = saved.identity.account
            let vin = saved.identity.vin
            if VehicleReconnectToken.load(account: account, vin: vin) == nil {
                try? VehicleReconnectToken(account: account, vin: vin, token: legacy).save()
            }
            saved.reconnectToken = nil
            try? saved.save()
        }
        return saved
    }

    private override init() {
        super.init()
        enrollment = normalizedEnrollment()
        NotificationCenter.default.addObserver(self, selector: #selector(backgrounded), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(checkAuthorization(_:)), name: UIApplication.significantTimeChangeNotification, object: nil)
    }

    private func notify(_ event: String, _ data: [String: Any]) { observer?.publish(event, data) }

    @objc func resume() {
        if enrollment == nil { enrollment = normalizedEnrollment() }
        checkAuthorization()
        guard enrollment?.canReconnect == true else { return }
        startLocationWakeIfNeeded()
        prepareCentral()
        // 回到前台或系统回收后恢复：取消退避等待，立刻尝试恢复连接。
        resetReconnect()
        restoreConnection()
    }

    private func cancelReconnect() {
        reconnectTask?.cancel()
        reconnectTask = nil
    }

    private func resetReconnect() {
        cancelReconnect()
        reconnectAttempt = 0
    }

    private func prepareCentral() {
        guard central == nil else { return }
        central = CBCentralManager(delegate: self, queue: .main, options: [
            CBCentralManagerOptionShowPowerAlertKey: false,
            CBCentralManagerOptionRestoreIdentifierKey: "com.leapmore.app.vehicle-key"
        ])
    }

    @objc private func backgrounded() {
        if link?.background == false { close("请保持 App 在前台完成车端设置。") }
    }

    private func authorized(_ identity: BluetoothKeyIdentity, restoring: Bool) -> Bool {
        // Only the current, unexpired enrollment can survive a locked keychain.
        if restoring && !UIApplication.shared.isProtectedDataAvailable {
            return enrollment?.identity == identity && identity.isCurrent
        }
        return identity.isAuthorized
    }

    @objc func checkAuthorization(_ sender: Any? = nil) {
        if let enrollment, !authorized(enrollment.identity, restoring: true) {
            clearReconnectToken(for: enrollment.identity)
            clearPassive()
            return
        }
        if let link, !authorized(link.identity, restoring: link.background) {
            close("蓝牙钥匙授权已失效。", retry: false)
        }
        watchShareExpiry()
    }

    private func watchShareExpiry() {
        shareExpiry?.invalidate()
        shareExpiry = nil
        guard let expiry = (link?.identity ?? enrollment?.identity)?.shareExpiresAt, expiry > 0 else { return }
        let timer = Timer(timeInterval: max(0, expiry / 1000 - Date().timeIntervalSince1970), target: self,
                          selector: #selector(checkAuthorization(_:)), userInfo: nil, repeats: false)
        shareExpiry = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    /// 保存 syncBluetoothKeys 下发的座舱 mobileControl 证书，并刷新内存中的 enrollment，
    /// 避免后续无感钥匙写回旧记录时抹掉座舱证书；落盘失败时沿用本机已保存证书。
    func storeCallCarMaterial(_ material: VehicleKeyMaterial, call: CAPPluginCall) {
        guard let stored = VehicleKeyEnrollment.load(),
              let accountId = call.getString("accountId"), let vin = call.getString("vin"),
              stored.identity.account == accountId, stored.identity.vin == vin,
              (try? material.certificate()) != nil else { return }
        var updated = stored
        updated.callCarMaterial = material
        do {
            try updated.save()
            enrollment = updated
        } catch {
            // 保留旧记录，座舱认证继续使用本机已保存证书。
        }
    }

    func getPassiveKey(_ call: CAPPluginCall) {
        checkAuthorization()
        guard let enrollment, enrollment.identity.matches(call) else { call.resolve(["enabled": false]); return }
        var status = enrollment.status
        status["running"] = enrollment.canReconnect && central?.state == .poweredOn
        let recent = VehicleKeyLog.recent
        if !recent.isEmpty { status["diagnostic"] = "最近日志：\(recent)" }
        call.resolve(status)
    }

    func setKeyZone(_ call: CAPPluginCall) {
        checkAuthorization()
        guard let choice = call.getString("zone").flatMap(VehicleKeyZone.init(rawValue:)) else {
            call.reject("无效的感应区档位。")
            return
        }
        guard var saved = enrollment, saved.identity.matches(call) else {
            call.resolve(["enabled": false])
            return
        }
        if saved.preferredZone != choice {
            saved.zone = choice
            do { try saved.save(); enrollment = saved }
            catch { call.reject("无法保存感应区设置。"); return }
        }
        var status = saved.status
        status["running"] = saved.canReconnect && central?.state == .poweredOn
        call.resolve(status)
    }

    func disableKey(_ call: CAPPluginCall) {
        guard let saved = enrollment, saved.identity.matches(call) else {
            call.resolve(["enabled": false])
            return
        }
        // 关闭开关不是本地删掉了事：车端仍留着这把钥匙，会顶住官方 App 的蓝牙连接。
        // 先向车端同步 isEnabled=false 关闭配置，收到 2;00;3 后才清 enrollment + reconnectToken。
        if let active = link, active.peripheral != nil, active.authenticated,
           (active.phase == .ready || active.phase == .configuring || active.phase == .authenticating) {
            active.pendingDisable = true
            active.disableCall = call
            active.connecting = nil
            sendDisableConfiguration(active)
            return
        }
        guard foreground, let central, central.state == .poweredOn else {
            finishDisableWithoutCarAck(nil, call: call)
            return
        }
        close("准备同步车端关闭配置。", retry: false)
        guard let pending = restoredLink(saved) else {
            finishDisableWithoutCarAck(nil, call: call)
            return
        }
        pending.pendingDisable = true
        pending.disableCall = call
        link = pending
        prepareCentral()
        if let identifier = saved.peripheral,
           let peripheral = central.retrievePeripherals(withIdentifiers: [identifier]).first {
            adopt(peripheral, link: pending)
        } else {
            scan(pending, central: central)
        }
        after(.disable, 10, "车端未确认关闭配置，请靠近车辆后重试。") { [weak self] in
            guard let self, self.link === pending, pending.pendingDisable, let pendingCall = pending.disableCall else { return }
            self.finishDisableWithoutCarAck(pending, call: pendingCall)
        }
    }

    private func sendDisableConfiguration(_ link: Link) {
        do {
            let frame = try link.crypto.configuration(
                VehicleKeyMode(autoUnlock: false, autoLock: false),
                modernCar: link.modernCar, minor: link.minor,
                zone: enrollment?.preferredZone ?? link.zone,
                enabled: false, seconds: seconds)
            link.phase = .configuring
            // 关闭流程接管链路：取消此前认证/配置阶段的超时，避免旧超时提前 close 打断关闭并让调用方悬空。
            cancel(.auth)
            cancel(.config)
            record("发送关闭配置帧 minor=\(link.minor) enabled=false")
            after(.disable, 6, "车端未确认关闭配置，请靠近车辆后重试。") { [weak self] in
                guard let self, self.link === link, link.pendingDisable, let call = link.disableCall else { return }
                self.finishDisableWithoutCarAck(link, call: call)
            }
            beginWrite(frame, tag: "disable", link: link)
        } catch {
            guard let call = link.disableCall else { return }
            finishDisableWithoutCarAck(link, call: call)
        }
    }

    private func finishDisableWithCarAck(_ link: Link) {
        record("车端已确认关闭配置(2;00;3)，清除本机钥匙与快速重连凭证")
        let identity = link.identity
        _ = VehicleKeyEnrollment.remove()
        VehicleReconnectToken.remove(account: identity.account, vin: identity.vin)
        enrollment = nil
        let call = link.disableCall
        link.disableCall = nil
        link.pendingDisable = false
        close("本机蓝牙钥匙已停用，车端已同步关闭。", retry: false)
        call?.resolve(["enabled": false, "carConfirmed": true])
    }

    private func finishDisableWithoutCarAck(_ link: Link?, call: CAPPluginCall) {
        // 车端不可达时仅停用本机：保留独立 reconnectToken，重新开启时优先 AA EE 快速重连。
        record("车端未确认关闭配置，仅停用本机并保留快速重连凭证；请靠近车辆后重试关闭")
        _ = VehicleKeyEnrollment.remove()
        enrollment = nil
        if let link {
            link.disableCall = nil
            link.pendingDisable = false
            close("车端未确认关闭配置，请靠近车辆后重试；本机蓝牙钥匙已停用。", retry: false)
        }
        call.resolve(["enabled": false, "pendingDisable": true])
    }

    private func clearReconnectToken(for identity: BluetoothKeyIdentity) {
        VehicleReconnectToken.remove(account: identity.account, vin: identity.vin)
        if var saved = enrollment, saved.reconnectToken != nil {
            saved.reconnectToken = nil
            try? saved.save()
            enrollment = saved
        }
    }

    @discardableResult func clearPassive() -> Bool {
        enrollment = nil
        stopLocationWake()
        shareExpiry?.invalidate()
        shareExpiry = nil
        let removed = VehicleKeyEnrollment.remove()
        resetReconnect()
        close("本机蓝牙钥匙已停用。", retry: false)
        notify("sessionChanged", [:])
        return removed
    }

    func getSession(_ call: CAPPluginCall) {
        checkAuthorization()
        guard let link, link.phase == .ready, link.identity.matches(call), foreground else {
            var fallback: [String: Any] = [:]
            let recent = VehicleKeyLog.recent
            if !trace.isEmpty { fallback["diagnostic"] = diagnostic }
            else if !recent.isEmpty { fallback["diagnostic"] = "上次会话日志：\(recent)" }
            call.resolve(fallback)
            return
        }
        var status = link.status
        if !trace.isEmpty { status["diagnostic"] = diagnostic }
        call.resolve(status)
    }

    func enroll(_ call: CAPPluginCall) {
        checkAuthorization()
        guard foreground, let id = call.getString("sessionId"), UUID(uuidString: id) != nil,
              let identity = BluetoothKeyIdentity(call), identity.isAuthorized else {
            call.reject("当前账号没有匹配的蓝牙钥匙授权。")
            return
        }
        guard enrollment == nil || enrollment?.identity == identity else {
            call.reject("请先关闭另一辆车在本机启用的蓝牙钥匙。")
            return
        }
        guard link?.connecting == nil else { call.reject("蓝牙钥匙设置正在进行。"); return }
        guard let material = VehicleKeyMaterial(call), (try? material.certificate()) != nil else {
            call.reject("蓝牙钥匙证书无效。")
            return
        }
        let modern = call.getBool("modernCar") == true
        guard let zone = VehicleKeyZone(rawValue: call.getString("zone") ?? "default") else {
            call.reject("无效的感应区档位。")
            return
        }
        let mode = VehicleKeyMode(autoUnlock: call.getBool("autoUnlock") == true, autoLock: call.getBool("autoLock") == true)
        // 官方口径：广播缺少 000001xx 版本 UUID 不能推断为 1.8（iOS 扫描响应常省略该 UUID）。
        // 默认按 1.9（4 个开关字段）认证；旧车若确为 1.8，车机会返回 resultCode=9，再由认证重试降级。
        // 云端下发的真实协议版本优先；无值则沿用已保存版本或 1.9 兜底。
        let cloudMinor = call.getInt("protocolMinor").flatMap { (0...255).contains($0) ? $0 : nil }
        let initialMinor = cloudMinor ?? enrollment?.minor ?? 9
        let cloudCalibration = call.getString("calibrationText").flatMap { $0.isEmpty ? nil : $0 }
        var mobile = VehicleKeyMaterial(mobileControl: call)
        if let candidate = mobile, (try? candidate.certificate()) == nil { mobile = nil }
        let saved = VehicleKeyEnrollment(identity: identity, material: material, modernCar: modern,
            peripheral: enrollment?.peripheral, minor: initialMinor, calibration: cloudCalibration ?? enrollment?.calibration,
            minorFromCloud: cloudMinor != nil, mode: mode, pending: true, zone: zone, appliedZone: enrollment?.appliedZone,
            cloudMinor: cloudMinor ?? enrollment?.cloudMinor, callCarMaterial: mobile ?? enrollment?.callCarMaterial)
        do { try saved.save() }
        catch { call.reject("无法安全保存蓝牙钥匙。"); return }
        resetReconnect()
        close("蓝牙钥匙已更新。", retry: false)
        enrollment = saved
        watchShareExpiry()
        var status = saved.status
        status["running"] = saved.canReconnect && central?.state == .poweredOn
        call.resolve(status)
        notify("sessionChanged", [:])
        if saved.canReconnect {
            prepareCentral()
            restoreConnection()
        }
    }

    func connect(_ call: CAPPluginCall) {
        checkAuthorization()
        guard foreground, let id = call.getString("sessionId"), UUID(uuidString: id) != nil,
              call.getBool("usePairedKey") == true, let previous = enrollment,
              previous.identity.matches(call), previous.identity.isAuthorized else {
            call.reject("当前账号没有匹配的蓝牙钥匙授权。")
            return
        }
        guard link?.connecting == nil else { call.reject("蓝牙钥匙设置正在进行。"); return }
        resetReconnect()
        close("蓝牙连接已切换。", retry: false)
        do {
            let mode = VehicleKeyMode(autoUnlock: call.getBool("autoUnlock") == true, autoLock: call.getBool("autoLock") == true)
            let requested = try Link(identity: previous.identity, id: id, material: previous.material, mode: mode,
                modernCar: previous.modernCar, previous: previous, call: call)
            link = requested
            watchShareExpiry()
            prepareCentral()
            if let central, central.state != .unknown { centralManagerDidUpdateState(central) }
            if requested.phase == .starting && link === requested { after(.permission, 30, "等待蓝牙权限超时。") }
        } catch {
            call.reject("蓝牙钥匙证书无效。")
            scheduleReconnect()
        }
    }

    func select(_ call: CAPPluginCall) {
        checkAuthorization()
        guard let link, link.phase == .choosing, call.getString("sessionId") == link.id,
              let id = call.getString("candidateId").flatMap(UUID.init(uuidString:)),
              let candidate = link.candidates[id], foreground else {
            call.reject("蓝牙设备列表已失效，请重新扫描。")
            return
        }
        link.minor = candidate.minor ?? link.minor
        connect(candidate.peripheral, link: link)
        call.resolve()
    }

    func disconnect(_ call: CAPPluginCall) {
        if let link, !link.background, call.getString("sessionId") == link.id { close("蓝牙连接已关闭。") }
        call.resolve()
    }

    func setLock(_ call: CAPPluginCall) {
        checkAuthorization()
        guard let link, link.phase == .ready, link.identity.matches(call), call.getString("sessionId") == link.id,
              let locked = call.getBool("locked"), foreground else { call.reject("蓝牙钥匙会话已失效。"); return }
        let now = ProcessInfo.processInfo.systemUptime
        guard link.pending == nil, now - link.lastCommand >= 1.5 else {
            call.reject("上一条蓝牙指令尚未结束，请稍后重试。")
            return
        }
        let action = VehicleLockAction(locked: locked)
        do {
            let frame = try link.crypto.command(action, seconds: seconds)
            link.pending = PendingAction(call: call, action: action)
            link.lastCommand = now
            after(.command, 6, "车辆未确认蓝牙操作。")
            beginWrite(frame, tag: locked ? "lock" : "unlock", link: link)
        } catch { call.reject("蓝牙指令准备失败。") }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central === self.central else { return }
        if central.state != .unknown { cancel(.permission) }
        switch central.state {
        case .poweredOn:
            for peripheral in discardedPeripherals { central.cancelPeripheralConnection(peripheral) }
            discardedPeripherals.removeAll()
            if link == nil { restoreConnection() }
            if let link, link.phase == .starting {
                if let peripheral = link.peripheral { adopt(peripheral, link: link) }
                else { scan(link, central: central) }
            }
        case .poweredOff: close("请先开启 iPhone 蓝牙。", retry: false)
        case .unauthorized: close("请在 iPhone 设置中允许 LeapMore 使用蓝牙。", retry: false)
        case .unsupported: close("此设备无法使用低功耗蓝牙。", retry: false)
        case .resetting:
            if link?.phase != .starting { close("蓝牙已重置。", retry: false) }
        case .unknown: break
        @unknown default: close("手机蓝牙暂不可用。", retry: false)
        }
        notify("sessionChanged", [:])
    }

    private func scan(_ link: Link, central: CBCentralManager) {
        link.phase = .scanning
        central.scanForPeripherals(withServices: [Self.service])
        cancel(.scan)
        cancel(.rescan)
        if !link.restoring {
            after(.scan, 10, "未发现车辆蓝牙，请靠近车辆后重试。") { [weak self] in self?.showCandidates() }
        } else {
            rescanLater(link)
        }
    }

    /// 后台/系统回收后的长扫描按周期重启，避免持续扫描被系统降频或丢失广播更新。
    private func rescanLater(_ link: Link) {
        after(.rescan, 20, "") { [weak self] in
            guard let self, let current = self.link, current === link, link.phase == .scanning,
                  let central = self.central, central.state == .poweredOn else { return }
            central.stopScan()
            central.scanForPeripherals(withServices: [Self.service])
            self.rescanLater(link)
        }
    }

    private func restoredLink(_ enrollment: VehicleKeyEnrollment) -> Link? {
        try? Link(identity: enrollment.identity, id: UUID().uuidString, material: enrollment.material,
            mode: enrollment.mode, modernCar: enrollment.modernCar, previous: enrollment, call: nil)
    }

    private func restoreConnection() {
        guard let central, central.state == .poweredOn, link == nil, let enrollment, enrollment.canReconnect else { return }
        guard authorized(enrollment.identity, restoring: true) else { clearPassive(); return }
        guard let pending = restoredLink(enrollment) else { _ = clearPassive(); return }
        link = pending
        if let identifier = enrollment.peripheral, let peripheral = central.retrievePeripherals(withIdentifiers: [identifier]).first {
            adopt(peripheral, link: pending)
        } else { scan(pending, central: central) }
    }

    func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        checkAuthorization()
        let peripherals = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral] ?? []
        guard let enrollment, enrollment.canReconnect, link == nil, let pending = restoredLink(enrollment),
              let peripheral = peripherals.first(where: { $0.identifier == enrollment.peripheral }) else {
            discardedPeripherals = peripherals
            return
        }
        discardedPeripherals = peripherals.filter { $0 !== peripheral }
        link = pending
        pending.peripheral = peripheral
        peripheral.delegate = self
        if central.state == .poweredOn { adopt(peripheral, link: pending) }
    }

    private func adopt(_ peripheral: CBPeripheral, link: Link) {
        link.peripheral = peripheral
        peripheral.delegate = self
        link.phase = .connecting
        switch peripheral.state {
        case .connected: discover(peripheral, link: link)
        case .connecting: break
        default:
            if central?.state == .poweredOn { connect(peripheral, link: link) }
            else { link.phase = .starting }
        }
    }

    /// 失败重连退避：1、2、4、8、16、30、30… 秒；连上就绪或用户主动操作时清零。
    private func scheduleReconnect() {
        cancelReconnect()
        guard let enrollment, enrollment.canReconnect, central?.state == .poweredOn else { return }
        reconnectAttempt = min(reconnectAttempt + 1, 6)
        let delay = min(pow(2.0, Double(reconnectAttempt - 1)), 30.0)
        record("计划重连 第\(reconnectAttempt)次 \(Int(delay))秒后")
        reconnectTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.restoreConnection()
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi: NSNumber) {
        guard central === self.central, let link, link.phase == .scanning,
              advertisementData[CBAdvertisementDataIsConnectable] as? Bool != false else { return }
        let minor = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []).compactMap(Self.protocolMinor).first
        if peripheral.identifier == link.savedPeripheral {
            if !link.minorFromCloud { link.minor = minor ?? link.minor }
            connect(peripheral, link: link)
            return
        }
        guard let discovery = link.discovery else { return }
        let serviceData = advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data]
        let advertisedUUIDs = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? [])
            .map(\.uuidString) + (serviceData.map { $0.keys.map(\.uuidString) } ?? [])
        if discovery.matches(name: advertisementData[CBAdvertisementDataLocalNameKey] as? String,
                             manufacturer: advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data,
                             service: serviceData?[Self.service], uuids: advertisedUUIDs) {
            guard authorized(link.identity, restoring: link.background) else { checkAuthorization(); return }
            if !link.minorFromCloud { link.minor = minor ?? link.minor }
            connect(peripheral, link: link)
            return
        }
        // A lone nearby device or a strong signal isn't evidence of identity.
        guard !link.restoring else { return }
        let id = peripheral.identifier
        guard link.candidates[id] != nil || link.candidates.count < 20 else { return }
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        link.candidates[id] = Candidate(peripheral: peripheral, name: name.isEmpty ? "车辆蓝牙" : String(name.prefix(40)),
                                        signal: rssi.intValue == 127 ? -128 : rssi.intValue, minor: minor)
    }

    /// 兼容 CoreBluetooth 广播里的短服务 UUID（0109）与完整 128 位形式（00000109-0000-1000-8000-00805F9B34FB）。
    private static func protocolMinor(_ uuid: CBUUID) -> Int? {
        let value = uuid.uuidString.uppercased()
        guard value.range(of: #"^(?:01[0-9A-F]{2}|000001[0-9A-F]{2}(?:-0000-1000-8000-00805F9B34FB)?)$"#,
                          options: .regularExpression) != nil else { return nil }
        return Int(value.prefix(8).suffix(2), radix: 16)
    }

    private func showCandidates() {
        guard let link, link.phase == .scanning else { return }
        guard !link.candidates.isEmpty else { close("未发现车辆蓝牙，请靠近车辆后重试。"); return }
        central?.stopScan()
        link.phase = .choosing
        let candidates = link.candidates.values.sorted { $0.signal > $1.signal }
            .map { ["id": $0.peripheral.identifier.uuidString, "name": $0.name] }
        notify("keyCandidates", ["sessionId": link.id, "candidates": candidates])
        after(.choose, 60, "选择车辆蓝牙超时，请重新扫描。")
    }

    private func connect(_ peripheral: CBPeripheral, link: Link) {
        guard let central else { close("手机蓝牙暂不可用。"); return }
        trace.removeAll()
        record("连接设备:\(peripheral.name ?? "?") minor=\(link.minor) 版本=\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") ?? "?")")
        central.stopScan()
        link.candidates.removeAll()
        link.phase = .connecting
        link.peripheral = peripheral
        peripheral.delegate = self
        central.connect(peripheral)
        record("已发起 central.connect")
        cancel(.scan)
        cancel(.choose)
        cancel(.rescan)
        if !link.restoring || link.discovery != nil { after(.connect, 15, "连接车辆蓝牙超时，请靠近车辆后重试。") }
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard central === self.central, let link, link.peripheral === peripheral, link.phase == .connecting else { return }
        record("didConnect 成功")
        discover(peripheral, link: link)
    }

    private func discover(_ peripheral: CBPeripheral, link: Link) {
        link.phase = .discovering
        peripheral.discoverServices([Self.service])
        record("discoverServices 已请求")
        cancel(.connect)
        cancel(.rescan)
        after(.discover, 10, "读取车端蓝牙服务超时。")
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        if central === self.central, link?.peripheral === peripheral { close("无法连接车辆蓝牙。") }
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard central === self.central, let failed = link, failed.peripheral === peripheral else { return }
        // 认证阶段车端直接断链（无拒绝帧、无回执）：1.2 秒后重连重试一次，仍失败再翻转 minor 9↔8 降级一次。
        if failed.phase == .authenticating && !failed.pendingDisable && failed.disconnectRetryCount < 2 {
            let attempt = failed.disconnectRetryCount + 1
            let flipMinor = attempt == 2
            record("认证阶段车端断开，\(flipMinor ? "翻转 minor 后重连重试" : "1.2 秒后重连重试")")
            close("车辆蓝牙已断开，正在重试认证。", retry: false)
            after(.retry, 1.2, "") { [weak self] in
                self?.reconnectAfterAuthenticationDrop(attempt: attempt, flipMinor: flipMinor)
            }
            return
        }
        close("车辆蓝牙已断开。", retry: false)
        restoreConnection()
    }

    private func reconnectAfterAuthenticationDrop(attempt: Int, flipMinor: Bool) {
        guard let saved = enrollment, let central, central.state == .poweredOn else {
            close("车辆蓝牙已断开。", retry: false)
            restoreConnection()
            return
        }
        var next = saved
        if flipMinor {
            // 优先回到云端版本，其次才是双向翻转；不再永久覆盖云端值。
            let minor: Int
            if let cloud = saved.cloudMinor, saved.minor != cloud { minor = cloud }
            else { minor = saved.minor >= 9 ? 8 : 9 }
            record("认证断链重试切换 minor=\(saved.minor)→\(minor) 云端=\(saved.cloudMinor.map(String.init) ?? "无")")
            next = VehicleKeyEnrollment(identity: saved.identity, material: saved.material,
                modernCar: saved.modernCar, peripheral: saved.peripheral, minor: minor,
                calibration: saved.calibration, minorFromCloud: minor == saved.cloudMinor, mode: saved.mode,
                pending: saved.pending, zone: saved.zone, appliedZone: saved.appliedZone, cloudMinor: saved.cloudMinor,
                callCarMaterial: saved.callCarMaterial)
            VehicleReconnectToken.remove(account: saved.identity.account, vin: saved.identity.vin)
            try? next.save()
            enrollment = next
        }
        guard let pending = restoredLink(next) else {
            close("车辆蓝牙已断开。", retry: false)
            restoreConnection()
            return
        }
        pending.disconnectRetryCount = attempt
        link = pending
        if let identifier = pending.savedPeripheral,
           let peripheral = central.retrievePeripherals(withIdentifiers: [identifier]).first {
            adopt(peripheral, link: pending)
        } else {
            scan(pending, central: central)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard let link, link.peripheral === peripheral, link.phase == .discovering else { return }
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == Self.service }) else {
            record("服务发现失败:\(error?.localizedDescription ?? "无目标服务")")
            close("车辆未提供蓝牙钥匙服务。"); return
        }
        record("服务已发现")
        peripheral.discoverCharacteristics([Self.data], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard let link, link.peripheral === peripheral, link.phase == .discovering, service.uuid == Self.service else { return }
        guard error == nil, let channel = service.characteristics?.first(where: { $0.uuid == Self.data }),
              !channel.properties.intersection([.notify, .indicate]).isEmpty,
              !channel.properties.intersection([.write, .writeWithoutResponse]).isEmpty else {
            close("车辆未提供可用的蓝牙钥匙通道。"); return
        }
        link.characteristic = channel
        record("特征已发现 notify=\(channel.isNotifying)")
        if channel.isNotifying {
            self.peripheral(peripheral, didUpdateNotificationStateFor: channel, error: nil)
        } else {
            peripheral.setNotifyValue(true, for: channel)
            cancel(.discover)
            after(.notify, 8, "订阅车辆蓝牙回执超时。")
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard let link, link.peripheral === peripheral, link.characteristic === characteristic else { return }
        guard error == nil, characteristic.isNotifying else { close("车辆蓝牙回执通道已断开。"); return }
        cancel(.discover)
        cancel(.notify)
        guard link.phase == .discovering, link.certificate != nil else { return }
        sendAuthentication(link)
    }

    private func sendAuthentication(_ link: Link) {
        guard let certificate = link.certificate else { close("蓝牙钥匙证书无效。"); return }
        do {
            let frame: Data
            if !link.usedReconnect, let token = link.reconnectToken, link.minor >= 9 {
                // 对齐官方 1.22.66 / 小零助手：有车端凭证时优先 AA EE 快速重连，失败再回退完整 AA AE 认证。
                link.usedReconnect = true
                frame = try link.crypto.reconnect(account: link.identity.account, token: token, mode: link.mode,
                    minor: link.minor, zone: enrollment?.preferredZone ?? link.zone, calibration: link.calibration,
                    modernCar: link.modernCar, seconds: seconds)
                record("快速重连帧已发送 AAEE minor=\(link.minor) len=\(frame.count)")
            } else {
                frame = try link.crypto.authenticate(certificate, account: link.identity.account, device: link.identity.device,
                    modernCar: link.modernCar, mode: link.restoring && link.discovery == nil ? link.mode : nil,
                    zone: enrollment?.preferredZone ?? link.zone, minor: link.minor, calibration: link.calibration, seconds: seconds)
                let profile = link.material.keyType == .sm ? "SM2/SM4" : "ECC/AES"
                record("认证帧已发送 minor=\(link.minor) len=\(frame.count) 头=\(frame.prefix(4).map { String(format: "%02X", $0) }.joined()) 算法=\(profile) 标定=\(link.calibration ?? "默认兜底") 云端版本=\(link.minorFromCloud) 重连凭证=\(link.reconnectToken == nil ? "无" : "有")")
            }
            link.phase = .authenticating
            cancel(.retry)
            after(.auth, 12, "车端未确认蓝牙钥匙认证。")
            beginWrite(frame, tag: link.usedReconnect ? "reconnect" : "auth", link: link)
        } catch {
            if link.usedReconnect {
                record("快速重连帧构造失败，回退完整认证:\(error)")
                link.usedReconnect = false
                link.reconnectToken = nil
                clearReconnectToken(for: link.identity)
                sendAuthentication(link)
                return
            }
            record("认证帧构造异常:\(error)")
            close("蓝牙钥匙证书无效。")
        }
    }

    private var seconds: UInt64 { UInt64(max(0, Date().timeIntervalSince1970)) }

    private func beginWrite(_ frame: Data, tag: String, link: Link) {
        guard authorized(link.identity, restoring: link.background) else { checkAuthorization(); return }
        link.outgoing = frame
        link.outgoingTag = tag
        link.offset = 0
        link.outstandingWrite = 0
        link.writeSequence += 1
        record("发送帧 tag=\(tag) seq=\(link.writeSequence) len=\(frame.count)")
        writeNext(link)
    }

    private func writeNext(_ link: Link) {
        guard link.identity.isCurrent else { checkAuthorization(); return }
        guard let peripheral = link.peripheral, let characteristic = link.characteristic, let frame = link.outgoing else { return }
        let type: CBCharacteristicWriteType = characteristic.properties.contains(.write) ? .withResponse : .withoutResponse
        let length = min(peripheral.maximumWriteValueLength(for: type), 160)
        guard length > 0 else { close("车辆蓝牙写入不可用。"); return }
        while link.offset < frame.count {
            if type == .withoutResponse, !peripheral.canSendWriteWithoutResponse { return }
            let end = min(frame.count, link.offset + length)
            let chunk = frame.subdata(in: link.offset..<end)
            link.offset = end
            if type == .withResponse { link.outstandingWrite = link.offset }
            peripheral.writeValue(chunk, for: characteristic, type: type)
            if type == .withResponse { return }
        }
        link.outgoing = nil
        link.outstandingWrite = 0
        completeIfReady(link)
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard let link, link.peripheral === peripheral, link.characteristic === characteristic,
              link.outgoing != nil, link.outstandingWrite != 0 else { return }
        link.outstandingWrite = 0
        guard error == nil else { close("车辆蓝牙写入失败。"); return }
        writeNext(link)
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        if let link, link.peripheral === peripheral, link.characteristic?.properties.contains(.write) == false { writeNext(link) }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        // 订阅成功后全阶段接收：认证/配置阶段车端可能提前推锁状态或感应区事件，不能直接丢弃。
        guard let link, link.peripheral === peripheral, link.characteristic === characteristic else { return }
        guard link.identity.isCurrent else { checkAuthorization(); return }
        guard error == nil, let value = characteristic.value else { close("无法读取车辆蓝牙回执。"); return }
        record("收到回执 len=\(value.count) hex=\(value.prefix(48).map { String(format: "%02X", $0) }.joined())")
        do {
            let frames = try link.decoder.append(value)
            record("解码出 \(frames.count) 帧")
            for frame in frames {
                guard self.link === link else { break }
                try receive(frame, link: link)
            }
        } catch { record("回执解码/验证异常:\(error)"); close("车端蓝牙回执无法验证。") }
    }

    private func receive(_ frame: VehicleKeyFrame, link: Link) throws {
        switch frame {
        case .encrypted(let payload):
            guard link.phase == .authenticating || link.phase == .configuring || link.phase == .ready else {
                record("忽略\(link.phase.label)阶段加密回执 len=\(payload.count)")
                return
            }
            let reply = try link.crypto.response(payload)
            record("加密回执(\(link.phase.label)) 明文=\(String(reply.prefix(60)))")
            let fields = reply.split(separator: ";", omittingEmptySubsequences: false).map(String.init)
            // 官方按首字段分派：0=认证应答（实车为「0;2;2.0.0」，锁状态后可带协议版本），
            // 1=快速重连凭证，2=指令回执。旧正则只接受 1~2 段，导致认证成功却卡在「认证中」。
            if link.phase == .authenticating, fields.count >= 2, fields[0] == "0", !fields[1].isEmpty {
                record("认证通过(锁状态=\(fields[1]))")
                // 若认证完成前已收到更新鲜的车端锁事件，不用认证应答里的旧锁状态覆盖。
                if !link.lockEventSeen { link.locked = fields[1] == "2" }
                link.authenticated = true
                completeIfReady(link)
            } else if (link.phase == .authenticating || link.phase == .configuring),
                      fields.count >= 2, fields[0] == "1", !fields[1].isEmpty {
                if VehicleKeyProtocol.decodeReconnectToken(fields[1]) != nil {
                    link.reconnectToken = fields[1]
                    let item = VehicleReconnectToken(account: link.identity.account, vin: link.identity.vin, token: fields[1])
                    try? item.save()
                    record("收到车端快速重连凭证 len=\(fields[1].count)")
                } else {
                    record("收到无效快速重连凭证")
                }
            } else if link.phase == .configuring, link.pendingDisable,
                      VehicleKeyProtocol.acceptsConfiguration(reply) {
                finishDisableWithCarAck(link)
            } else if link.phase == .configuring, link.pendingDisable,
                      VehicleKeyProtocol.isConfigurationReply(reply) {
                guard let call = link.disableCall else { return }
                finishDisableWithoutCarAck(link, call: call)
            } else if link.phase == .configuring, VehicleKeyProtocol.acceptsConfiguration(reply) {
                link.configurationConfirmed = true
                completeIfReady(link)
            } else if link.phase == .configuring, VehicleKeyProtocol.isConfigurationReply(reply) {
                rejectConfiguration()
            }
        case .lockEvent(let action, let active):
            link.lockEventSeen = true
            link.locked = action.locked
            if active, link.pending?.action == action {
                link.pending?.confirmed = true
                cancel(.command)
                completeIfReady(link)
            } else if link.phase == .ready {
                notify("lockStateChanged", link.readback)
            } else {
                // 认证/配置阶段先缓存最新锁状态，进入 ready 后 JS 刷新即可读到。
                record("阶段内锁事件 action=\(action == .lock ? "闭锁" : "解锁") phase=\(link.phase.label)")
            }
        case .areaEvent(let crc8, let area):
            let crc = String(format: "%02X", crc8)
            record("区域事件 area=\(area) crc8=\(crc) phase=\(link.phase.label)")
            notify("areaEvent", ["vin": link.identity.vin, "accountId": link.identity.account,
                                 "area": Int(area), "crc8": crc, "phase": link.phase.label])
        case .statusEvent(let type, let payload):
            let hex = payload.prefix(32).map { String(format: "%02X", $0) }.joined()
            record("状态回包 type=\(type) len=\(payload.count) payload=\(hex) phase=\(link.phase.label)")
            notify("statusEvent", ["vin": link.identity.vin, "accountId": link.identity.account,
                                   "type": Int(type), "hex": hex, "phase": link.phase.label])
        case .rejected(let code, let raw):
            record("拒绝帧 code=\(code.map(String.init) ?? "nil") raw=\(raw.map { String(format: "%02X", $0) }.joined())")
            if link.usedReconnect {
                // 快速重连凭证可能已过期或车端已重启，清掉并回退完整认证，而不是直接判失败。
                record("快速重连未被车端确认，清凭证并回退完整认证")
                link.usedReconnect = false
                link.reconnectToken = nil
                clearReconnectToken(for: link.identity)
                sendAuthentication(link)
                return
            }
            let detail = Self.rejectionDetail(code, raw: raw)
            if let pending = link.pending {
                pending.call.reject("车辆拒绝了蓝牙指令\(detail)。")
                link.pending = nil
                close("车辆拒绝了蓝牙指令\(detail)。")
            } else if link.phase == .authenticating {
                // code17=加密芯片无应答：车端 SE 刚建立连接时可能尚未就绪（与协议版本无关）。
                // 只按原 minor 延时重发，最多两次；不翻转版本、不清重连凭证、不改写已保存的钥匙记录。
                if code == 17, link.chipRetryCount < 2 {
                    link.chipRetryCount += 1
                    let delay = 1.2 * Double(link.chipRetryCount)
                    record("加密芯片无应答，\(delay) 秒后以原 minor=\(link.minor) 重发认证（不改版本）")
                    cancel(.auth)
                    after(.retry, delay, "", action: { [weak self] in
                        guard let self, self.link === link, link.phase == .authenticating else { return }
                        self.sendAuthentication(link)
                    })
                    return
                }
                // code9=参数解析错误，多数是协议版本判定不符（1.8 发 2 字段 / 1.9 发 4 字段）。
                // 仅此处允许切版本：若当前版本已偏离云端值，优先回退云端版本；否则双向翻转一次。
                if code == 9 && !link.authenticationRetried {
                    link.authenticationRetried = true
                    let next: Int
                    if let cloud = link.cloudMinor, link.minor != cloud { next = cloud }
                    else { next = link.minor >= 9 ? 8 : 9 }
                    link.minor = next
                    link.minorFromCloud = next == link.cloudMinor
                    record("参数解析错误，切换协议版本 minor=\(next)（云端=\(link.cloudMinor.map(String.init) ?? "无")）")
                    link.reconnectToken = nil
                    clearReconnectToken(for: link.identity)
                    if let saved = enrollment, saved.minor != next || saved.minorFromCloud != link.minorFromCloud || saved.cloudMinor != link.cloudMinor {
                        var upgraded = VehicleKeyEnrollment(identity: saved.identity, material: saved.material,
                            modernCar: saved.modernCar, peripheral: saved.peripheral, minor: next,
                            calibration: saved.calibration, minorFromCloud: link.minorFromCloud, mode: saved.mode,
                            pending: saved.pending, zone: saved.zone, appliedZone: saved.appliedZone,
                            cloudMinor: saved.cloudMinor ?? link.cloudMinor, callCarMaterial: saved.callCarMaterial)
                        upgraded.reconnectToken = nil
                        try? upgraded.save()
                        enrollment = upgraded
                    }
                    sendAuthentication(link)
                    return
                }
                if link.restoring && link.discovery != nil { close("车辆未确认首次连接，请手动选择本车蓝牙。", retry: false) }
                else if link.restoring { _ = clearPassive() }
                else { close("车辆拒绝了蓝牙钥匙认证\(detail)。") }
            } else if link.phase == .configuring {
                rejectConfiguration()
            }
        }
    }

    private static func rejectionDetail(_ code: UInt8?, raw: Data) -> String {
        let hex = raw.map { String(format: "%02X", $0) }.joined()
        let bytes = "原始回执=\(hex)"
        guard let code else { return "（无错误码，\(bytes)）" }
        let descriptions = [
            "认证通过", "时间戳校验不通过", "验签不通过", "Token已失效", "Token验证不通过",
            "超时5秒未收到App数据", "命令码无效", "Token生成失败", "数据包格式异常",
            "参数解析错误", "参数无效", "数据解密失败", "ECDH密钥协商失败", "AES密钥生成失败",
            "数据包类型解析错误", "明文长度异常", "协议版本号低于1.7", "加密芯片无应答", "加密芯片应答错误",
        ]
        let text = Int(code) < descriptions.count ? descriptions[Int(code)] : "未知错误码"
        return "（resultCode=\(code)：\(text)，\(bytes)）"
    }

    private func rejectConfiguration() {
        // 对齐小零助手「尚未设置无感钥匙，可手动使用蓝牙控锁」：配置失败只关闭无感开关，不清除本机钥匙。
        downgradeToManualMode()
        close("车辆未确认无感数字钥匙设置，已保留手动蓝牙控锁；可在设置中重试开启自动解闭锁。", retry: false)
    }

    private func downgradeToManualMode() {
        guard var saved = enrollment else { return }
        saved.mode = VehicleKeyMode(autoUnlock: false, autoLock: false)
        saved.pending = false
        try? saved.save()
        enrollment = saved
    }

    private func completeIfReady(_ link: Link) {
        guard link.outgoing == nil else { return }
        if link.phase == .authenticating, link.authenticated {
            if link.pendingDisable {
                sendDisableConfiguration(link)
                return
            }
            do {
                link.zone = enrollment?.preferredZone ?? link.zone
                let config = try link.crypto.configuration(link.mode, modernCar: link.modernCar, minor: link.minor,
                    zone: link.zone, seconds: seconds)
                link.phase = .configuring
                cancel(.auth)
                after(.config, 8, "车辆未确认自动解闭锁设置，请靠近车辆重试。")
                beginWrite(config, tag: "config", link: link)
            } catch { close("无法加密自动解闭锁设置。") }
        } else if link.phase == .configuring, link.configurationConfirmed, let peripheral = link.peripheral {
            guard authorized(link.identity, restoring: link.restoring) else { checkAuthorization(); return }
            if !link.restoring || enrollment?.pending == true || link.zone != enrollment?.confirmedZone {
                var confirmed = VehicleKeyEnrollment(identity: link.identity, material: link.material, modernCar: link.modernCar,
                    peripheral: peripheral.identifier, minor: link.minor, calibration: link.calibration,
                    minorFromCloud: link.minorFromCloud, mode: link.mode, pending: false,
                    zone: enrollment?.preferredZone ?? link.zone, appliedZone: link.zone,
                    cloudMinor: link.cloudMinor, callCarMaterial: enrollment?.callCarMaterial)
                // AA EE 凭证独立存放，不再写回 enrollment 主记录。
                confirmed.reconnectToken = nil
                do { try confirmed.save(); enrollment = confirmed }
                catch { close("无法安全保存后台蓝牙钥匙。"); return }
            }
            cancelAllTimers()
            resetReconnect()
            link.phase = .ready
            link.connecting?.resolve(link.status)
            link.connecting = nil
            notify("sessionChanged", [:])
            startLocationWakeIfNeeded()
        } else if let pending = link.pending, pending.confirmed {
            cancel(.command)
            link.pending = nil
            pending.call.resolve(link.readback)
        }
    }

    private func cancel(_ key: StageTimer) {
        timers.removeValue(forKey: key)?.cancel()
    }

    private func cancelAllTimers() {
        timers.values.forEach { $0.cancel() }
        timers.removeAll()
    }

    private func after(_ key: StageTimer, _ delay: TimeInterval, _ message: String, action: (() -> Void)? = nil) {
        cancel(key)
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.timers.removeValue(forKey: key)
            if let action { action() } else { self.close(message) }
        }
        timers[key] = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func close(_ message: String, retry: Bool = true) {
        guard let link else { return }
        record("关闭(\(link.phase.label)):\(message)")
        self.link = nil
        cancelAllTimers()
        cancelReconnect()
        if let central {
            central.stopScan()
            if let peripheral = link.peripheral {
                peripheral.delegate = nil
                central.cancelPeripheralConnection(peripheral)
            }
        }
        link.connecting?.reject(message)
        link.pending?.call.reject("蓝牙指令结果未确认，请先核对车辆锁状态。")
        if let call = link.disableCall {
            // 关闭途中链路断开/连接失败/切后台/旧定时器触发：按「车端未确认」兜底停用本机钥匙并回传结果。
            // 此前这里只清 link 不回调用方，JS 的 disableKey 永不返回，界面会一直卡在「正在关闭…」。
            record("关闭流程被中断，按车端未确认停用本机蓝牙钥匙")
            link.disableCall = nil
            link.pendingDisable = false
            _ = VehicleKeyEnrollment.remove()
            enrollment = nil
            call.resolve(["enabled": false, "pendingDisable": true])
        }
        if !link.restoring && link.phase == .configuring && enrollment != nil && enrollment?.pending != true { downgradeToManualMode() }
        else if retry { scheduleReconnect() }
        notify("sessionChanged", [:])
    }
}
