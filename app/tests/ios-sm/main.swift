import CryptoKit
import Foundation

// Synthetic VehicleKeySmTest.certificate(true/false), never a vehicle credential.
let sm = "MIHeMIHLoAMCAQICAQEwCgYIKoEcz1UBg3UwHDEaMBgGA1UEAwwRU3ludGhldGljIFZlaGljbGUwHhcNMjMxMTE0MjIxMzIwWhcNMzMwNTE4MDMzMzIwWjAcMRowGAYDVQQDDBFTeW50aGV0aWMgVmVoaWNsZTBZMBMGByqGSM49AgEGCCqBHM9VAYItA0IABN3wklVUCcGd/b6Gp1wTmQaoAZgzd0TueM0n44TZ/K8VhH0Y/7OOhwZc1rbpwS0pIgN5N3B9akmiIjuUllflK8EwCgYIKoEcz1UBg3UDAgAB"
let other = "MIHeMIHLoAMCAQICAQEwCgYIKoEcz1UBg3UwHDEaMBgGA1UEAwwRU3ludGhldGljIFZlaGljbGUwHhcNMjMxMTE0MjIxMzIwWhcNMzMwNTE4MDMzMzIwWjAcMRowGAYDVQQDDBFTeW50aGV0aWMgVmVoaWNsZTBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABN3wklVUCcGd/b6Gp1wTmQaoAZgzd0TueM0n44TZ/K8VhH0Y/7OOhwZc1rbpwS0pIgN5N3B9akmiIjuUllflK8EwCgYIKoEcz1UBg3UDAgAB"
let card = (0..<16).map { String(format: "%05d", $0) }.joined()
let discovery = VehicleKeyDiscovery(vin: "TEST0000000000000", address: "12:34:56:78:9A:BC")
precondition(discovery.matches(name: "EV-123456789abc", manufacturer: nil, service: nil))
precondition(discovery.matches(name: nil, manufacturer: nil, service: Data("12:34:56:78:9a:bc".utf8)))
precondition(discovery.matches(name: nil, manufacturer: Data([1, 2, 0xbc, 0x9a, 0x78, 0x56, 0x34, 0x12]), service: nil))
precondition(discovery.matches(name: nil, manufacturer: nil, service: Data("TEST0000000000000".utf8)))
precondition(!discovery.matches(name: "EV-789abc", manufacturer: nil, service: nil))
precondition(!discovery.matches(name: "EV-123456789abd", manufacturer: nil, service: Data([1, 2, 3])))
precondition(!discovery.matches(name: "车辆蓝牙", manufacturer: nil, service: nil))
func material(_ publicKey: String, _ type: VehicleKeyType? = .sm) -> VehicleKeyMaterial {
    VehicleKeyMaterial(keyType: type, publicKey: publicKey, passwordCard: card,
                       template: "a;driver;phone;b;c;d", signature: "AQID")
}
func restored(_ material: VehicleKeyMaterial) throws -> VehicleKeyMaterial {
    try JSONDecoder().decode(VehicleKeyMaterial.self, from: JSONEncoder().encode(material))
}

let old = try restored(material(P256.KeyAgreement.PrivateKey().publicKey.x963Representation.base64EncodedString(), nil))
let ecc = try old.certificate()
_ = try VehicleKeyProtocol(vin: "TEST0000000000000", certificate: ecc)
precondition(VehicleKeyType(rawValue: 2) == nil)
precondition((try? material(other).certificate()) == nil)
precondition((try? material("AQID").certificate()) == nil)
precondition((try? material(sm, .ecc).certificate()) == nil)
precondition((try? material(old.publicKey).certificate()) == nil)

for pem in [false, true] {
    let saved = try restored(material(pem ? "-----BEGIN CERTIFICATE-----\n\(sm)\n-----END CERTIFICATE-----" : sm))
    precondition(saved.keyType == .sm)
    let certificate = try saved.certificate()
    let phone = try VehicleKeyProtocol(vin: "TEST0000000000000", certificate: certificate)
    let frame = try phone.authenticate(certificate, account: "driver", device: "phone", modernCar: true, seconds: 77)
    let mode = VehicleKeyMode(autoUnlock: false, autoLock: false)
    let config = try phone.configuration(mode, modernCar: true, minor: 9, zone: .far, seconds: 78)
    let peer = Process()
    peer.executableURL = URL(fileURLWithPath: "/usr/bin/java")
    peer.arguments = ["-cp", CommandLine.arguments[1], "Peer", frame.base64EncodedString(), config.base64EncodedString()]
    let pipe = Pipe()
    peer.standardOutput = pipe
    try peer.run()
    let reply = pipe.fileHandleForReading.readDataToEndOfFile()
    peer.waitUntilExit()
    precondition(peer.terminationStatus == 0)
    let status = try phone.response(reply)
    precondition(status == "0;fixture;")
    precondition((try? phone.response(Data("AQID".utf8))) == nil)
}
print("iOS key persistence, certificate validation and SM2/SM3/SM4 interoperability passed")
