import CoreBluetooth
import CryptoKit
import Foundation
import UIKit

/// 座舱直进直出（EEED/EEE2）独立连接：认证与回包解码均独立于无感钥匙 FFFE/FFF2。
/// 底层帧与状态机对齐官方 1.22.66+ / 旧 yipao-src CallCarController 与 CallCarProtocol。
struct CallCarPacket {
    let type: UInt16
    let payload: Data
}

struct CallCarPacketBuffer {
    private var data = Data()

    mutating func reset() { data.removeAll() }

    mutating func append(_ bytes: Data) throws -> [CallCarPacket] {
        data.append(bytes)
        var packets: [CallCarPacket] = []
        while data.count >= 2 {
            if data.prefix(2) != Data([0xaa, 0xac]) {
                data.removeFirst(1)
                continue
            }
            guard data.count >= 9 else { break }
            let length = (0..<4).reduce(0) { $0 | (Int(data[5 + $1]) << (8 * $1)) }
            guard length <= 65536 else {
                data.removeAll()
                throw VehicleKeyError.invalidFrame
            }
            guard data.count >= length + 11 else { break }
            guard data[2] == 1 else { throw VehicleKeyError.invalidFrame }
            packets.append(CallCarPacket(type: UInt16(data[3]) | UInt16(data[4]) << 8,
                                         payload: data.subdata(in: 9..<(9 + length))))
            data.removeFirst(length + 11)
        }
        return packets
    }
}

enum CallCarStatus: Equatable {
    case waiting, activate, ready, paused(Int), failed(Int), unavailable(Int)

    /// 对应官方 LMVCallCarService.handleRecieveDataStr:，至少五项，不能把 2;01;3 当业务就绪。
    static func parse(_ text: String) -> CallCarStatus? {
        let parts = text.components(separatedBy: ";")
        guard parts.count >= 5 else { return nil }
        let values = parts.prefix(5).compactMap(Int.init)
        guard values.count == 5, values.allSatisfy({ $0 >= 0 }) else { return nil }
        guard values.contains(where: { $0 != 0 }) else { return .waiting }
        let status = values[1]
        if status == 5 { return values[2] == 1 ? .activate : .unavailable(values[2]) }
        if values[4] != 0 { return .failed(values[4]) }
        if values[3] != 0 { return .paused(values[3]) }
        if values[2] != 0 { return .unavailable(values[2]) }
        switch status {
        case 1: return .waiting
        case 2, 6: return .ready
        case 4: return .paused(0)
        default: return .failed(status)
        }
    }
}

enum CallCarState: Equatable {
    case idle
    case preparing(Int)
    case ready
    case moving(forward: Bool)
    case paused(Int)
    case failed(String)

    var name: String {
        switch self {
        case .idle: return "idle"
        case .preparing: return "preparing"
        case .ready: return "ready"
        case .moving: return "moving"
        case .paused: return "paused"
        case .failed: return "failed"
        }
    }

    var isMoving: Bool {
        if case .moving = self { return true }
        return false
    }
}

@MainActor
final class IOSCallCarConnection: NSObject, @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate {
    static let shared = IOSCallCarConnection()
    weak var observer: VehicleBluetoothPlugin?

    private static let service = CBUUID(string: "0000EEED-0000-1000-8000-00805F9B34FB")
    private static let characteristic = CBUUID(string: "0000EEE2-0000-1000-8000-00805F9B34FB")
    /// App 侧兜底上限（车端仍按官方「单次 5 米、最远 15 米」独立判定）。
    private static let maxHoldSeconds: TimeInterval = 5
    private static let maxSessionMoveSeconds: TimeInterval = 15

    private(set) var state: CallCarState = .idle
    private var authenticated = false
    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var channel: CBCharacteristic?
    private var crypto: VehicleKeyProtocol?
    private var buffer = CallCarPacketBuffer()
    private var order: UInt8 = 3
    private var chunks: [Data] = []
    private var writing = false
    private var writeStarted = Date.distantPast
    private var lastResponse = Date.distantPast
    private var generation = 0
    private var closing = false
    private var prepareCompletion: ((Bool, String) -> Void)?
    private var heartbeat: Timer?
    private var prepareTimeout: Timer?
    private var trace: [String] = []
    /// 连接失败时 disconnectOnly 会清空 trace，这里保留最后一次诊断供前端展示。
    private var lastTrace: [String] = []
    private var holdStartedAt: Date?
    private var moveBudget: TimeInterval = IOSCallCarConnection.maxSessionMoveSeconds
    private var brakePending = false
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

    private override init() {
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(resignActive),
                                               name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(resignActive),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    private func record(_ event: String) {
        trace.append(event)
        if trace.count > 12 { trace.removeFirst(trace.count - 12) }
    }

    private var statusPayload: [String: Any] {
        var payload: [String: Any] = ["state": state.name]
        if let identity = VehicleKeyEnrollment.load()?.identity {
            payload["vin"] = identity.vin
            payload["accountId"] = identity.account
        }
        switch state {
        case .preparing(let step): payload["step"] = step
        case .paused(let reason): payload["reason"] = reason
        case .failed(let message): payload["message"] = message
        case .moving(let forward): payload["direction"] = forward ? "forward" : "reverse"
        default: break
        }
        let lines = trace.isEmpty ? lastTrace : trace
        if !lines.isEmpty { payload["diagnostic"] = lines.joined(separator: " | ") }
        return payload
    }

    private func setState(_ next: CallCarState) {
        guard state != next else { return }
        state = next
        observer?.publish("straightMoveChanged", statusPayload)
    }

    func currentStatus() -> [String: Any] { statusPayload }

    /// 准备直进直出：复用本机蓝牙钥匙证书，发起 EEED 独立座舱会话，最多等待 50 秒。
    func prepare(accountId: String, vin: String, completion: @escaping (Bool, String) -> Void) {
        guard UIApplication.shared.applicationState == .active,
              let enrollment = VehicleKeyEnrollment.load(),
              enrollment.identity.account == accountId, enrollment.identity.vin == vin,
              enrollment.identity.isAuthorized,
              let deviceId = BluetoothKeyIdentity.currentDeviceId(),
              let certificate = try? enrollment.callCarKeyMaterial.certificate(),
              let session = try? VehicleKeyProtocol(vin: vin, certificate: certificate) else {
            completion(false, "请先同步车辆蓝牙证书，并保持 App 在前台")
            return
        }
        disconnectOnly()
        lastTrace = []
        generation += 1
        closing = false
        moveBudget = Self.maxSessionMoveSeconds
        holdStartedAt = nil
        brakePending = false
        prepareCompletion = completion
        crypto = session
        record("准备 证书=\(enrollment.callCarMaterial == nil ? "bluetoothKey" : "mobileControl") 设备=\(deviceId)")
        setState(.preparing(0))
        central = CBCentralManager(delegate: self, queue: .main)
        prepareTimeout?.invalidate()
        prepareTimeout = Timer.scheduledTimer(timeInterval: 50, target: self,
                                              selector: #selector(prepareTimedOut), userInfo: nil, repeats: false)
    }

    func startStraightMove(forward: Bool) -> String? {
        guard !closing, UIApplication.shared.applicationState == .active,
              case .ready = state, authenticated, Date().timeIntervalSince(lastResponse) < 1 else {
            return "请等待车辆就绪；暂停后需先恢复"
        }
        guard moveBudget > 0 else {
            return "本次移动已达 App 侧安全上限（15 秒），请退出并重新准备"
        }
        holdStartedAt = Date()
        order = forward ? 1 : 2
        setState(.moving(forward: forward))
        record("TX order=\(order)")
        sendOrder()
        return nil
    }

    /// 松开即停 / 紧急制动：制动帧优先级最高，即使上一条方向帧正在写入也会补发。
    func stopStraightMove() {
        if let started = holdStartedAt {
            moveBudget = max(0, moveBudget - Date().timeIntervalSince(started))
            holdStartedAt = nil
        }
        guard authenticated, !closing else { return }
        order = 3
        brakePending = writing
        record("TX order=3 brake")
        if state.isMoving || state == .ready { setState(.paused(0)) }
        sendOrder()
    }

    func resume() {
        guard case .paused = state, authenticated, !closing, moveBudget > 0 else { return }
        order = 4 // 官方「继续」，不会在恢复后自动续发方向。
        record("TX order=4 resume")
        setState(.preparing(4))
        sendOrder()
    }

    /// 主动退出业务：order 3 制动（确认已写入）→ 200ms → order 6 退出 → 200ms → 断开。
    func close() {
        generation += 1
        let epoch = generation
        closing = true
        order = 3
        holdStartedAt = nil
        prepareCompletion = nil
        setState(.idle)
        guard authenticated else {
            disconnectOnly()
            closing = false
            return
        }
        beginBackgroundTaskIfNeeded()
        brakePending = writing
        sendOrder()
        Task { @MainActor [weak self] in
            guard let self else { return }
            // 必须等制动帧真正发出，才允许发退出帧并断开蓝牙。
            for _ in 0..<20 {
                guard self.generation == epoch else { return }
                if !self.writing && !self.brakePending { break }
                try? await Task.sleep(nanoseconds: 50_000_000)
            }
            guard self.generation == epoch else { return }
            self.order = 6
            self.sendOrder()
            try? await Task.sleep(nanoseconds: 200_000_000)
            guard self.generation == epoch else { return }
            self.disconnectOnly()
            self.closing = false
            self.endBackgroundTaskIfNeeded()
        }
    }

    private func beginBackgroundTaskIfNeeded() {
        guard backgroundTask == .invalid else { return }
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "CallCarBrake") { [weak self] in
            self?.endBackgroundTaskIfNeeded()
        }
    }

    private func endBackgroundTaskIfNeeded() {
        guard backgroundTask != .invalid else { return }
        let task = backgroundTask
        backgroundTask = .invalid
        UIApplication.shared.endBackgroundTask(task)
    }

    private func fail(_ message: String) {
        record("失败：\(message)")
        lastTrace = trace
        let completion = prepareCompletion
        prepareCompletion = nil
        close()
        setState(.failed(message))
        completion?(false, message)
    }

    private func finishPrepare(_ message: String = "") {
        prepareTimeout?.invalidate()
        prepareTimeout = nil
        let completion = prepareCompletion
        prepareCompletion = nil
        completion?(true, message)
    }

    @objc private func resignActive() {
        guard state != .idle else { return }
        beginBackgroundTaskIfNeeded()
        stopStraightMove()
        close()
        observer?.publish("straightMoveChanged", statusPayload)
    }

    @objc private func prepareTimedOut() {
        fail("车辆直进直出未就绪，请检查上电、车门、P 档和周围环境")
    }

    @objc private func tickHeartbeat() {
        guard !closing else { return }
        if let started = holdStartedAt, Date().timeIntervalSince(started) > Self.maxHoldSeconds {
            holdStartedAt = nil
            stopStraightMove()
            record("单次长按 5 秒上限，已自动制动")
            return
        }
        if Date().timeIntervalSince(lastResponse) > 1 ||
            (writing && Date().timeIntervalSince(writeStarted) > 0.35) {
            fail("座舱控制连接超时，已停止")
            return
        }
        sendOrder()
    }

    private func disconnectOnly() {
        heartbeat?.invalidate()
        heartbeat = nil
        prepareTimeout?.invalidate()
        prepareTimeout = nil
        central?.stopScan()
        if let peripheral {
            peripheral.delegate = nil
            central?.cancelPeripheralConnection(peripheral)
        }
        peripheral = nil
        channel = nil
        crypto = nil
        authenticated = false
        chunks = []
        writing = false
        buffer.reset()
        central?.delegate = nil
        central = nil
        trace.removeAll()
        holdStartedAt = nil
        brakePending = false
        endBackgroundTaskIfNeeded()
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central === self.central else { return }
        guard central.state == .poweredOn else { fail("手机蓝牙不可用"); return }
        record("扫描 EEED")
        setState(.preparing(0))
        central.scanForPeripherals(withServices: [Self.service])
    }

    func centralManager(_ central: CBCentralManager, didDiscover device: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard central === self.central, peripheral == nil, !closing,
              let enrollment = VehicleKeyEnrollment.load(),
              let manufacturer = advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data,
              Self.matches(manufacturerData: manufacturer, vin: enrollment.identity.vin) else { return }
        record("匹配 VIN 广播 rssi=\(RSSI)")
        setState(.preparing(1))
        central.stopScan()
        peripheral = device
        device.delegate = self
        central.connect(device)
    }

    private static func matches(manufacturerData: Data, vin: String) -> Bool {
        let hex = Insecure.MD5.hash(data: Data(vin.utf8)).map { String(format: "%02x", $0) }.joined()
        let marker = Data(hex.dropFirst(8).prefix(8).utf8)
        return manufacturerData.count >= 14 && manufacturerData.subdata(in: 6..<14) == marker
    }

    private static func traceHex(_ data: Data, limit: Int = 24) -> String {
        let head = data.prefix(limit).map { String(format: "%02x", $0) }.joined()
        return data.count > limit ? head + "…" : head
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard peripheral === self.peripheral else { return }
        record("连接成功")
        setState(.preparing(2))
        peripheral.discoverServices([Self.service])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        guard peripheral === self.peripheral else { return }
        fail("座舱蓝牙连接失败")
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard peripheral === self.peripheral else { return }
        authenticated = false
        fail("座舱蓝牙已断开")
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard peripheral === self.peripheral else { return }
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == Self.service }) else {
            fail("车辆未提供直进直出蓝牙服务"); return
        }
        peripheral.discoverCharacteristics([Self.characteristic], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard peripheral === self.peripheral else { return }
        guard error == nil,
              let channel = service.characteristics?.first(where: { $0.uuid == Self.characteristic }),
              channel.properties.contains(.write) else {
            fail("座舱蓝牙特征不可用"); return
        }
        self.channel = channel
        peripheral.setNotifyValue(true, for: channel)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor channel: CBCharacteristic, error: Error?) {
        guard peripheral === self.peripheral, channel === self.channel else { return }
        guard error == nil, channel.isNotifying else { fail("座舱蓝牙订阅失败"); return }
        guard let enrollment = VehicleKeyEnrollment.load(), let crypto,
              let deviceId = BluetoothKeyIdentity.currentDeviceId() else {
            fail("座舱蓝牙证书不可用，请同步蓝牙钥匙后重试"); return
        }
        setState(.preparing(3))
        do {
            let certificate = try enrollment.callCarKeyMaterial.certificate()
            let frame = try crypto.callCarAuthenticationFrame(certificate: certificate,
                account: enrollment.identity.account, device: deviceId,
                seconds: UInt64(max(0, Date().timeIntervalSince1970)))
            record("TX AA AE 认证 bytes=\(frame.count)")
            write(frame)
        } catch { fail(error.localizedDescription) }
    }

    private func write(_ frame: Data) {
        guard !writing, let peripheral, channel != nil else { return }
        let size = max(1, peripheral.maximumWriteValueLength(for: .withResponse))
        chunks = stride(from: 0, to: frame.count, by: size).map { frame.subdata(in: $0..<min($0 + size, frame.count)) }
        writing = true
        writeStarted = Date()
        nextChunk()
    }

    private func nextChunk() {
        guard let peripheral, let channel, !chunks.isEmpty else { writing = false; return }
        peripheral.writeValue(chunks.removeFirst(), for: channel, type: .withResponse)
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor channel: CBCharacteristic, error: Error?) {
        guard peripheral === self.peripheral, channel === self.channel else { return }
        guard error == nil else { authenticated = false; fail("座舱指令写入失败"); return }
        if chunks.isEmpty {
            writing = false
            if brakePending && (order == 3 || order == 6) {
                brakePending = false
                sendOrder()
                return
            }
            return
        }
        nextChunk()
    }

    private func sendOrder() {
        guard authenticated, let crypto, !closing || order == 3 || order == 6 else { return }
        guard !writing else {
            if order == 3 || order == 6 { brakePending = true }
            return
        }
        do { write(try crypto.callCarOrderFrame(order)) }
        catch { authenticated = false; fail(error.localizedDescription) }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor channel: CBCharacteristic, error: Error?) {
        guard peripheral === self.peripheral, channel === self.channel, !closing, let crypto else { return }
        guard error == nil, let value = channel.value else { fail("座舱回包读取失败"); return }
        do {
            for packet in try buffer.append(value) {
                guard !closing else { return }
                let plain: String
                do {
                    plain = try crypto.response(packet.payload)
                } catch {
                    let raw = Self.traceHex(packet.payload)
                    record("RX AA AC type=\(packet.type) 解密失败 bytes=\(packet.payload.count) \(raw)")
                    fail("座舱回包无法解密（类型 \(packet.type)，\(packet.payload.count) 字节 \(raw)）")
                    return
                }
                guard let status = CallCarStatus.parse(plain) else {
                    // type 只是 AA AC 帧类别，不能单凭 0 判拒绝；真正结果以解密后的状态串为准。
                    let raw = Self.traceHex(packet.payload)
                    record("RX AA AC type=\(packet.type) 非状态 \(plain.prefix(32)) \(raw)")
                    fail(packet.type == 0
                        ? "座舱认证被拒绝或回包异常（类型 0）：\(plain.prefix(40))"
                        : "无法识别座舱状态，已停止控制")
                    return
                }
                authenticated = true
                lastResponse = Date()
                record("RX AA AC type=\(packet.type) \(plain.prefix(24))")
                if case .paused = status { stopHoldClock() }
                switch status {
                case .waiting:
                    if state == .ready || state.isMoving { order = 3; setState(.preparing(4)) }
                case .activate:
                    order = 5
                    setState(.preparing(4))
                case .ready:
                    if !state.isMoving { order = 3; setState(.ready); finishPrepare() }
                case .paused(let reason):
                    order = 3
                    setState(.paused(reason))
                    finishPrepare()
                case .failed(let code):
                    fail("车辆退出直进直出（原因 \(code)）")
                case .unavailable(let code):
                    fail("车辆暂不可用，请检查车门、P 档及踏板（原因 \(code)）")
                }
                startHeartbeatIfNeeded()
            }
        } catch { fail(error.localizedDescription) }
    }

    private func stopHoldClock() {
        guard let started = holdStartedAt else { return }
        moveBudget = max(0, moveBudget - Date().timeIntervalSince(started))
        holdStartedAt = nil
    }

    private func startHeartbeatIfNeeded() {
        guard heartbeat == nil else { return }
        record("心跳 100ms 启动")
        heartbeat = Timer.scheduledTimer(timeInterval: 0.1, target: self,
                                         selector: #selector(tickHeartbeat), userInfo: nil, repeats: true)
    }
}
