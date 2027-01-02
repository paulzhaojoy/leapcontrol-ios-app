import CommonCrypto
import CryptoKit
import Foundation
import Security
import VehicleSM

enum VehicleKeyError: Error {
    case invalidCertificate, invalidFrame, encryption
}

enum VehicleKeyType: Int, Codable {
    case ecc = 0, sm = 1
}

struct VehicleKeyMaterial: Codable {
    // Keychain records saved before SM support contained only P-256 keys.
    let keyType: VehicleKeyType?
    let publicKey: String
    let passwordCard: String
    let template: String
    let signature: String
    var address: String?

    func certificate() throws -> VehicleKeyCertificate {
        try VehicleKeyCertificate(publicKey: publicKey, passwordCard: passwordCard, template: template,
                                  signature: signature, keyType: keyType ?? .ecc)
    }
}

// Discovery only narrows candidates. Trust and persist the system UUID only
// after the encrypted vehicle response and configuration acknowledgement.
struct VehicleKeyDiscovery {
    private let vin: Data
    private let address: Data?
    // 官方 LMVBluetoothDataManager 用 MD5 派生的 UUID 从广播校验车辆身份；这里只做不会误配的候选匹配，
    // 匹配不到仍回退到名称/地址/服务数据与手动选择。
    private let md5UUIDs: Set<String>

    init(vin: String, address: String?) {
        self.vin = Data(vin.utf8)
        let parts = address?.split(separator: ":", omittingEmptySubsequences: false) ?? []
        let bytes = parts.compactMap { $0.count == 2 ? UInt8($0, radix: 16) : nil }
        let parsed = parts.count == 6 && bytes.count == 6 && !bytes.allSatisfy({ $0 == 0 }) &&
            !bytes.allSatisfy({ $0 == 255 }) ? Data(bytes) : nil
        self.address = parsed
        var tokens = Set<String>()
        func add(_ text: String) {
            let hex = Insecure.MD5.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
            tokens.insert(hex)
            // 官方两种 UUID 模板：00000000-0000-0000-XXXX-XXXXXXXXXXXX / XXXX-XXXX-XXXX-0000-000000000000。
            let head = String(hex.prefix(16))
            let first = String(head.prefix(4))
            let rest = String(head.dropFirst(4))
            for value in ["00000000-0000-0000-\(first)-\(rest)",
                          "\(String(hex.prefix(4)))-\(String(hex.dropFirst(4).prefix(4)))-\(String(hex.dropFirst(8).prefix(4)))-0000-000000000000"] {
                tokens.insert(value)
                tokens.insert(value.uppercased())
            }
        }
        if vin.count == 17 {
            add(vin)
            add(vin.lowercased())
        }
        if let parsed {
            let hex = parsed.map { String(format: "%02X", $0) }.joined()
            add(hex)
            add(hex.lowercased())
        }
        self.md5UUIDs = tokens
    }

    func matches(name: String?, manufacturer: Data?, service: Data?, uuids: [String] = []) -> Bool {
        if uuids.contains(where: { md5UUIDs.contains($0.uppercased()) }) { return true }
        let payloads = [manufacturer.map { Data($0.dropFirst(2)) }, service].compactMap { $0 }
        let tokens = (name ?? "").uppercased().split { !$0.isLetter && !$0.isNumber }
        if vin.count == 17 && (tokens.contains { Data($0.utf8) == vin } ||
            payloads.contains { $0.range(of: vin) != nil }) { return true }
        guard let address else { return false }
        let bytes = address.map { String(format: "%02X", $0) }
        let hex = bytes.joined()
        let canonical = bytes.joined(separator: ":")
        if tokens.contains(where: { $0 == hex }) || name?.uppercased() == canonical { return true }
        let reversed = Data(address.reversed())
        return payloads.contains { data in
            if data.range(of: address) != nil || data.range(of: reversed) != nil { return true }
            let text = String(decoding: data, as: UTF8.self).uppercased()
            return text.contains(canonical) || text.split(whereSeparator: { !$0.isHexDigit }).contains { $0 == hex }
        }
    }
}

struct VehicleKeyCertificate {
    enum Peer {
        case ecc(P256.KeyAgreement.PublicKey)
        case sm(LMVehiclePoint)
    }
    let peer: Peer
    let passwordCard: Data
    let fields: [Substring]
    let proof: Data

    init(publicKey: String, passwordCard: String, template: String, signature: String, keyType: VehicleKeyType = .ecc) throws {
        guard (80...4096).contains(passwordCard.utf8.count), passwordCard.utf8.allSatisfy({ (32...126).contains($0) }),
              template.utf8.count <= 4096, signature.utf8.count <= 4096,
              let proof = Data(base64Encoded: signature), !proof.isEmpty else { throw VehicleKeyError.invalidCertificate }
        let fields = template.split(separator: ";", omittingEmptySubsequences: false)
        guard fields.count >= 6 else { throw VehicleKeyError.invalidCertificate }
        switch keyType {
        case .ecc:
            guard publicKey.utf8.count <= 128, let point = Data(base64Encoded: publicKey),
                  point.count == 65, point.first == 4 else { throw VehicleKeyError.invalidCertificate }
            peer = .ecc(try P256.KeyAgreement.PublicKey(x963Representation: point))
        case .sm:
            guard publicKey.utf8.count <= 65_536 else { throw VehicleKeyError.invalidCertificate }
            var body = publicKey.trimmingCharacters(in: .whitespacesAndNewlines)
            let begin = "-----BEGIN CERTIFICATE-----", end = "-----END CERTIFICATE-----"
            if body.hasPrefix(begin), body.hasSuffix(end) {
                body = String(body.dropFirst(begin.count).dropLast(end.count))
            }
            var point = LMVehiclePoint()
            guard let der = Data(base64Encoded: body.filter { !$0.isWhitespace }), !der.isEmpty,
                  der.withUnsafeBytes({ lm_sm_peer($0.bindMemory(to: UInt8.self).baseAddress, der.count, &point) })
            else { throw VehicleKeyError.invalidCertificate }
            peer = .sm(point)
        }
        self.passwordCard = Data(passwordCard.utf8)
        self.fields = fields
        self.proof = proof
    }
}

enum VehicleLockAction: UInt8 {
    case unlock = 1
    case lock = 2

    init(locked: Bool) { self = locked ? .lock : .unlock }
    var locked: Bool { self == .lock }
}

struct VehicleKeyMode: Codable, Equatable {
    let autoUnlock: Bool
    let autoLock: Bool
    var automatic: Bool { autoUnlock || autoLock }
}

enum VehicleKeyZone: String, Codable {
    case standard = "default"
    case near
    case far

    func distance(modernCar: Bool) -> UInt8 {
        switch self {
        case .standard: return modernCar ? 4 : 8
        case .near: return 4
        case .far: return 7
        }
    }
}

final class VehicleKeyProtocol {
    private let keyType: VehicleKeyType
    private let sessionID: UInt32
    private let publicKey: Data
    private var key: Data
    private var iv: Data

    init(vin: String, certificate: VehicleKeyCertificate) throws {
        var identity: UInt32 = 0
        guard SecRandomCopyBytes(kSecRandomDefault, MemoryLayout<UInt32>.size, &identity) == errSecSuccess else {
            throw VehicleKeyError.encryption
        }
        var selector = Self.littleEndian(identity)
        selector.append(contentsOf: vin.utf8.reversed())
        var digest: [UInt8]
        switch certificate.peer {
        case .ecc(let peer):
            keyType = .ecc
            let privateKey = P256.KeyAgreement.PrivateKey()
            let secret = try privateKey.sharedSecretFromKeyAgreement(with: peer)
            publicKey = privateKey.publicKey.x963Representation
            let offset = Int(Array(SHA256.hash(data: selector))[0] >> 4) * 5
            var hash = SHA256()
            hash.update(data: certificate.passwordCard[offset..<offset + 5])
            secret.withUnsafeBytes { hash.update(bufferPointer: $0) }
            digest = Array(hash.finalize())
        case .sm(var peer):
            keyType = .sm
            var local = [UInt8](repeating: 0, count: 65)
            var shared = [UInt8](repeating: 0, count: 32)
            defer { shared.resetBytes(in: shared.indices) }
            guard lm_sm_exchange(&peer, &local, &shared) else { throw VehicleKeyError.encryption }
            publicKey = Data(local)
            digest = [UInt8](repeating: 0, count: 32)
            lm_sm_digest(Array(selector), selector.count, &digest)
            let offset = Int(digest[0] >> 4) * 5
            var input = Array(certificate.passwordCard[offset..<offset + 5]) + shared
            defer { input.resetBytes(in: input.indices) }
            lm_sm_digest(input, input.count, &digest)
        }
        defer { digest.resetBytes(in: digest.indices) }
        sessionID = identity
        key = Self.hex(digest.prefix(8))
        iv = Self.hex(digest.suffix(8))
    }

    deinit {
        key.resetBytes(in: key.indices)
        iv.resetBytes(in: iv.indices)
    }

    /// 校验云端下发的标定串并按感应区档位应用：`距离基准;系数;解锁标定;闭锁标定`。
    /// 云端串的第 3 项是默认解锁标定；较近/较远档位用官方档位值（04/07），默认档保留云端基准。
    static func calibrationText(_ cloud: String?, zone: VehicleKeyZone) -> String? {
        guard let cloud, !cloud.isEmpty else { return nil }
        var parts = cloud.split(separator: ";", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 4, let distance = UInt8(parts[0]), distance > 0,
              let coefficient = Double(parts[1]), coefficient > 0, coefficient * 100 <= Double(UInt16.max),
              let _ = UInt8(parts[2]), let _ = UInt8(parts[3]) else { return nil }
        switch zone {
        case .standard: break
        case .near: parts[2] = "04"
        case .far: parts[2] = "07"
        }
        return parts.joined(separator: ";")
    }

    func authenticate(_ certificate: VehicleKeyCertificate, account: String, device: String, modernCar: Bool,
                      mode: VehicleKeyMode? = nil, zone: VehicleKeyZone = .standard, minor: Int = 9,
                      calibration: String? = nil, seconds: UInt64) throws -> Data {
        var certificateFields = Array(certificate.fields)
        guard certificateFields.count >= 6 else { throw VehicleKeyError.invalidCertificate }
        // 官方 1.22.66 口径：保留完整 plainText，只替换账号与设备号，不能丢掉后续字段。
        // 账号/设备号不得包含分号，否则车机按分号解析参数时会错位（resultCode=9 参数解析错误）。
        guard !account.isEmpty, !device.isEmpty, !account.contains(";"), !device.contains(";") else {
            throw VehicleKeyError.invalidCertificate
        }
        certificateFields[1] = account[...]
        certificateFields[2] = device[...]
        let distance = zone.distance(modernCar: modernCar)
        // 优先用云端按 VIN 下发的真实标定（按感应区档位应用）；非法或缺失时退回写死值。
        let calibration = Self.calibrationText(calibration, zone: zone)
            ?? (modernCar ? "69;1.00;0\(distance);21" : "56;2.00;0\(distance);16")
        let autoUnlock = mode?.autoUnlock == true
        let autoLock = mode?.autoLock == true
        var authFields = [
            String(seconds),
            certificateFields.map { String($0) }.joined(separator: ";"),
            calibration,
            minor >= 9 ? "1" : (autoUnlock ? "1" : "0"),
            autoLock ? "1" : "0",
        ]
        if minor >= 9 {
            authFields.append(autoUnlock ? "1" : "0")
            authFields.append("1") // supportsButton，官方实车固定要求为 1。
        }
        let text = Data(((authFields + [""]).joined(separator: ";")).utf8)
        var plaintext = Self.littleEndian(UInt32(text.count))
        defer { plaintext.resetBytes(in: plaintext.indices) }
        plaintext.append(text)
        plaintext.append(certificate.proof)
        let ciphertext = try crypt(plaintext, operation: CCOperation(kCCEncrypt)).base64EncodedData()
        let length = 4 + publicKey.count + ciphertext.count + 2
        guard let size = UInt16(exactly: length) else { throw VehicleKeyError.invalidCertificate }
        var frame = Data([0xaa, 0xae])
        frame.append(Self.littleEndian(size))
        frame.append(Self.littleEndian(sessionID))
        frame.append(publicKey)
        frame.append(ciphertext)
        frame.append(contentsOf: [1, 9])
        return frame
    }

    /// 官方 1.22.66+ 座舱「直进直出」业务认证帧（AA AE，module=1、协议 1.10）。
    /// 与无感钥匙认证不同：保留完整 plainText，只替换账号与设备号，不拼接标定、无感开关与版本字节。
    func callCarAuthenticationFrame(certificate: VehicleKeyCertificate, account: String, device: String,
                                    seconds: UInt64) throws -> Data {
        var fields = certificate.fields.map(String.init)
        guard fields.count >= 6, !account.isEmpty, !device.isEmpty,
              !account.contains(";"), !device.contains(";"), !certificate.proof.isEmpty else {
            throw VehicleKeyError.invalidCertificate
        }
        fields[1] = account
        fields[2] = device
        let text = Data("\(seconds);\(fields.joined(separator: ";"));".utf8)
        var plaintext = Self.littleEndian(UInt32(text.count))
        plaintext.append(text)
        plaintext.append(certificate.proof)
        let ciphertext = try crypt(plaintext, operation: CCOperation(kCCEncrypt)).base64EncodedData()
        // 长度字段 = sessionID(4) + publicKey(65) + cipher，不含 AA AE 与长度字段本身。
        guard ciphertext.count + 69 <= Int(UInt16.max) else { throw VehicleKeyError.invalidFrame }
        var frame = Data([0xaa, 0xae, 1, 1, 10])
        frame.append(Self.littleEndian(UInt16(ciphertext.count + 69)))
        frame.append(Self.littleEndian(sessionID))
        frame.append(publicKey)
        frame.append(ciphertext)
        return frame
    }

    /// 座舱控制帧：明文只有一个 order 字节，无 RKE 的 CRC、时间戳和 cmdID。
    func callCarOrderFrame(_ order: UInt8) throws -> Data {
        let ciphertext = try crypt(Data([order]), operation: CCOperation(kCCEncrypt)).base64EncodedData()
        var frame = Data([0xaa, 0xab])
        frame.append(Self.littleEndian(UInt32(ciphertext.count)))
        frame.append(ciphertext)
        return frame
    }

    static func decodeReconnectToken(_ token: String) -> Data? {
        guard !token.isEmpty, token.count.isMultiple(of: 2), token.count <= 1024 else { return nil }
        var data = Data()
        var index = token.startIndex
        while index < token.endIndex {
            let next = token.index(index, offsetBy: 2)
            guard let byte = UInt8(token[index..<next], radix: 16) else { return nil }
            data.append(byte)
            index = next
        }
        return data
    }

    /// 官方 1.22.66 的 9 字节蓝牙钥匙配置（v1.9 为 9 字节，1.8 为 7 字节）。
    static func configurationWireBytes(_ mode: VehicleKeyMode, modernCar: Bool, minor: Int,
                                       zone: VehicleKeyZone = .standard, calibration: String? = nil,
                                       enabled: Bool = true) -> Data {
        let parts = calibrationText(calibration, zone: zone)?.split(separator: ";").map(String.init)
        let distance: UInt8 = parts?.first.flatMap { UInt8($0) } ?? (modernCar ? 69 : 56)
        let coefficient: UInt16 = parts?.dropFirst().first
            .flatMap { Double(String($0)).map { UInt16(($0 * 100).rounded()) } } ?? (modernCar ? 100 : 200)
        let unlock: UInt8 = parts?.dropFirst(2).first.flatMap { UInt8($0) } ?? zone.distance(modernCar: modernCar)
        let lock: UInt8 = parts?.dropFirst(3).first.flatMap { UInt8($0) } ?? (modernCar ? 21 : 16)
        var result = Data([distance])
        result.append(Self.littleEndian(coefficient))
        result.append(contentsOf: [unlock, lock])
        let autoLock: UInt8 = enabled && mode.autoLock ? 1 : 0
        let autoUnlock: UInt8 = enabled && mode.autoUnlock ? 1 : 0
        if minor < 9 {
            result.append(contentsOf: [autoUnlock, autoLock])
        } else {
            // 官方 v1.9：总开关关闭时写 0，自动解闭锁一并归零，末位 supportsButton 固定 1。
            result.append(contentsOf: [enabled ? 1 : 0, autoLock, autoUnlock, 1])
        }
        return result
    }

    /// 官方 1.22.66 token 快速重连帧（AA EE）：认证通过后车端下发 `1;<hex>` 凭证，
    /// 下次连接优先复用本帧恢复会话，避免每次都做完整 SM2/SM4 握手触发车端加密芯片无应答。
    func reconnect(account: String, token: String, mode: VehicleKeyMode, minor: Int,
                   zone: VehicleKeyZone = .standard, calibration: String? = nil,
                   modernCar: Bool, seconds: UInt64) throws -> Data {
        guard let tokenData = Self.decodeReconnectToken(token),
              !account.isEmpty, !account.contains(";") else { throw VehicleKeyError.invalidFrame }
        let accountData = Data(account.utf8)
        guard accountData.count <= Int(UInt16.max) else { throw VehicleKeyError.invalidFrame }
        var plain = Self.littleEndian(seconds)
        plain.append(tokenData)
        plain.append(Self.configurationWireBytes(mode, modernCar: modernCar, minor: minor, zone: zone, calibration: calibration))
        plain.append(Self.littleEndian(UInt16(accountData.count)))
        plain.append(accountData)
        let ciphertext = try crypt(plain, operation: CCOperation(kCCEncrypt)).base64EncodedData()
        let payloadLength = 4 + publicKey.count + ciphertext.count + 2 + 16
        guard let size = UInt16(exactly: payloadLength) else { throw VehicleKeyError.invalidFrame }
        var frame = Data([0xaa, 0xee])
        frame.append(Self.littleEndian(size))
        frame.append(Self.littleEndian(sessionID))
        frame.append(publicKey)
        frame.append(ciphertext)
        frame.append(contentsOf: [1, 9])
        var digest = [UInt8](repeating: 0, count: 32)
        let header = [UInt8](frame)
        if keyType == .sm {
            lm_sm_digest(header, header.count, &digest)
        } else {
            digest = Array(SHA256.hash(data: frame))
        }
        frame.append(contentsOf: digest.prefix(16))
        return frame
    }

    func command(_ action: VehicleLockAction, seconds: UInt64) throws -> Data {
        var body = Self.littleEndian(seconds)
        body.append(action.rawValue)
        return try businessFrame(body)
    }

    func configuration(_ mode: VehicleKeyMode, modernCar: Bool, minor: Int, zone: VehicleKeyZone = .standard,
                       enabled: Bool = true, seconds: UInt64) throws -> Data {
        try businessFrame(Self.configurationBody(mode, modernCar: modernCar, minor: minor, zone: zone,
                                                 enabled: enabled, seconds: seconds))
    }

    static func configurationBody(_ mode: VehicleKeyMode, modernCar: Bool, minor: Int,
                                  zone: VehicleKeyZone = .standard, enabled: Bool = true, seconds: UInt64) -> Data {
        var body = littleEndian(seconds)
        let distance = zone.distance(modernCar: modernCar)
        body.append(contentsOf: modernCar ? [3, 69, 100, 0, distance, 21] : [3, 56, 200, 0, distance, 16])
        let unlock: UInt8 = enabled && mode.autoUnlock ? 1 : 0
        let lock: UInt8 = enabled && mode.autoLock ? 1 : 0
        if minor < 9 {
            body.append(contentsOf: [unlock, lock])
        } else {
            // 官方 1.9 配置：总开关关闭时写 0，自动解闭锁一并归零，最后一位 supportsButton 固定为 1。
            body.append(contentsOf: [enabled ? 1 : 0, lock, unlock, 1])
        }
        return body
    }

    /// 实车配置回执为 `2;<结果码>;<命令号>`，配置命令号是 3，成功结果码是 `0`/`00`（如 `2;00;3`）。
    /// 早期文档口径 `2;3;0` / `2;3;00` 一并兼容，避免旧车固件误判。
    static func acceptsConfiguration(_ response: String) -> Bool {
        let fields = response.split(separator: ";", omittingEmptySubsequences: false)
        guard fields.count >= 3, fields[0] == "2" else { return false }
        if fields[2] == "3" { return fields[1] == "0" || fields[1] == "00" }
        return fields[1] == "3" && (fields[2] == "0" || fields[2] == "00")
    }

    /// 是否属于配置命令（3）的回执；非成功结果码按「车辆拒绝配置」处理。
    static func isConfigurationReply(_ response: String) -> Bool {
        let fields = response.split(separator: ";", omittingEmptySubsequences: false)
        guard fields.count >= 3, fields[0] == "2" else { return false }
        return fields[2] == "3" || fields[1] == "3"
    }

    private func businessFrame(_ body: Data) throws -> Data {
        var plaintext = Data([Self.crc(body)])
        defer { plaintext.resetBytes(in: plaintext.indices) }
        plaintext.append(body)
        let ciphertext = try crypt(plaintext, operation: CCOperation(kCCEncrypt)).base64EncodedData()
        var frame = Data([0xaa, 0xab])
        frame.append(Self.littleEndian(UInt32(ciphertext.count)))
        frame.append(ciphertext)
        return frame
    }

    func response(_ payload: Data) throws -> String {
        guard let encrypted = Data(base64Encoded: payload) else { throw VehicleKeyError.invalidFrame }
        var plain = try crypt(encrypted, operation: CCOperation(kCCDecrypt))
        defer { plain.resetBytes(in: plain.indices) }
        guard let text = String(data: plain, encoding: .utf8) else { throw VehicleKeyError.invalidFrame }
        return text
    }

    private func crypt(_ data: Data, operation: CCOperation) throws -> Data {
        var output = Data(count: data.count + kCCBlockSizeAES128)
        let capacity = output.count
        var written = 0
        let status = output.withUnsafeMutableBytes { destination in
            data.withUnsafeBytes { source in
                key.withUnsafeBytes { keyBytes in
                    iv.withUnsafeBytes { ivBytes in
                        if keyType == .sm {
                            return lm_sm_crypt(operation == CCOperation(kCCEncrypt), keyBytes.baseAddress,
                                ivBytes.baseAddress, source.baseAddress, data.count, destination.baseAddress,
                                capacity, &written) ? Int32(kCCSuccess) : Int32(kCCDecodeError)
                        }
                        return CCCrypt(operation, CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionPKCS7Padding),
                                keyBytes.baseAddress, key.count, ivBytes.baseAddress, source.baseAddress, data.count,
                                destination.baseAddress, capacity, &written)
                    }
                }
            }
        }
        guard status == kCCSuccess else { throw VehicleKeyError.encryption }
        output.count = written
        return output
    }

    private static func hex(_ bytes: ArraySlice<UInt8>) -> Data {
        let digits = Array("0123456789abcdef".utf8)
        return Data(bytes.flatMap { [digits[Int($0 >> 4)], digits[Int($0 & 15)]] })
    }

    private static func littleEndian<T: FixedWidthInteger>(_ value: T) -> Data {
        withUnsafeBytes(of: value.littleEndian) { Data($0) }
    }

    private static func crc(_ data: Data) -> UInt8 {
        var result: UInt8 = 0
        for byte in data {
            result ^= byte
            for _ in 0..<8 {
                let carry = result & 0x80
                result = (result << 1) ^ (carry == 0 ? 0 : 0x07)
            }
        }
        return result
    }
}

enum VehicleKeyFrame {
    case encrypted(Data)
    case rejected(code: UInt8?, raw: Data)
    case lockEvent(VehicleLockAction, active: Bool)
    case areaEvent(crc8: UInt8, area: UInt8)
    /// 官方 AA AC 中其它 messageType（车门状态/测距/BCM 锁类型等）的原始负载，保留供诊断与后续解析。
    case statusEvent(type: UInt8, payload: Data)
}

struct VehicleKeyFrameDecoder {
    private static let maximumFrame = 65_539
    private var buffer: [UInt8] = []

    mutating func append(_ bytes: Data) throws -> [VehicleKeyFrame] {
        guard bytes.count <= 512, buffer.count + bytes.count <= Self.maximumFrame + 512 else { throw VehicleKeyError.invalidFrame }
        buffer.append(contentsOf: bytes)
        var frames: [VehicleKeyFrame] = []
        var start = 0
        while buffer.count - start >= 2 {
            let type = buffer[start + 1]
            guard buffer[start] == 0xaa, type == 0xab || type == 0xac else {
                start += 1
                continue
            }
            let header = type == 0xab ? 6 : 10
            guard buffer.count - start >= header else { break }
            let lengthStart = start + header - 4
            // 两个官方实现口径不同：壹跑按 4 字节小端声明长度，lingpao 按 2 字节。
            // 事件帧只取低 2 字节即可兼容两者（拒绝帧 payload 恒 < 65535）；加密帧仍按 4 字节。
            let size = type == 0xab
                ? (0..<4).reduce(0) { $0 | (Int(buffer[lengthStart + $1]) << ($1 * 8)) }
                : (Int(buffer[lengthStart]) | (Int(buffer[lengthStart + 1]) << 8))
            guard (1...Self.maximumFrame - header).contains(size) else {
                start += 1
                continue
            }
            let end = start + header + size
            guard buffer.count >= end else { break }
            let payload = start + header
            if type == 0xab {
                frames.append(.encrypted(Data(buffer[payload..<end])))
            } else {
                // 官方 AA AC 的 messageType 在 bytes[5]：1=错误应答，2=解闭锁事件，3=区域事件。
                // payload[0] 是 CRC8（如 0x07），绝不能当事件类型，否则「进入解锁区域」帧会被判成 0 帧丢掉。
                // 仅当 bytes[5] 不是 1/2/3 时，才回退到 lingpao 的 payload[0] 口径。
                let officialType = buffer[start + 5]
                let eventType = (1...3).contains(officialType) ? officialType : buffer[payload]
                let raw = Data(buffer[start..<end])
                if eventType == 1 {
                    frames.append(.rejected(code: buffer[payload..<end].last, raw: raw))
                } else if eventType == 2, size >= 3, let action = VehicleLockAction(rawValue: buffer[payload + 2]) {
                    frames.append(.lockEvent(action, active: true))
                } else if eventType == 3, size >= 2 {
                    frames.append(.areaEvent(crc8: buffer[payload], area: buffer[payload + 1]))
                } else {
                    // 其它 AA AC 类型不再静默丢弃，按原始负载上抛，避免后续抓包时无从排查。
                    frames.append(.statusEvent(type: eventType, payload: Data(buffer[payload..<end])))
                }
            }
            start = end
        }
        if start > 0 { buffer.removeFirst(start) }
        return frames
    }
}
