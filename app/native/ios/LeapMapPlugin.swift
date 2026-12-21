import Capacitor
import CoreLocation
import MapKit
import UIKit

// Use MapKit for the basemap only. The WebView owns the route, pins and gestures.
@objc(LeapMapPlugin)
final class LeapMapPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapMapPlugin"
    let jsName = "LeapMap"
    let pluginMethods: [CAPPluginMethod] = ["snapshot", "search", "address", "navigate"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private func point(_ call: CAPPluginCall) -> CLLocationCoordinate2D? {
        guard let lat = call.getDouble("lat"), let lon = call.getDouble("lon") else { return nil }
        let coordinate = CLLocationCoordinate2D(latitude: lat, longitude: lon)
        return CLLocationCoordinate2DIsValid(coordinate) ? coordinate : nil
    }

    @objc func snapshot(_ call: CAPPluginCall) {
        guard let center = point(call), let zoom = call.getDouble("zoom"), (2...20).contains(zoom),
              let width = call.getInt("width"), (1...1280).contains(width),
              let height = call.getInt("height"), (1...1280).contains(height) else {
            call.reject("地图范围无效")
            return
        }
        DispatchQueue.main.async {
            let options = MKMapSnapshotter.Options()
            options.size = CGSize(width: width, height: height)
            options.scale = 2
            options.mapType = call.getBool("satellite") == true ? .satellite : .standard
            options.traitCollection = UITraitCollection(userInterfaceStyle: call.getBool("dark") == true ? .dark : .light)
            let scale = MKMapRect.world.size.width / (256 * pow(2, zoom))
            let middle = MKMapPoint(center)
            let w = Double(width) * scale, h = Double(height) * scale
            options.mapRect = MKMapRect(x: middle.x - w / 2, y: middle.y - h / 2, width: w, height: h)
            let source = MKMapSnapshotter(options: options)
            source.start(with: DispatchQueue.global(qos: .userInitiated)) { [source] result, error in
                defer { withExtendedLifetime(source) {} }
                guard let result, let data = result.image.jpegData(compressionQuality: 0.9) else {
                    call.reject("系统地图加载失败", nil, error)
                    return
                }
                // MapKit may clamp the requested region. Report its actual projection
                // instead of assuming that each snapshot exactly fits mapRect.
                let origin = result.point(for: center)
                let east = result.point(for: MKMapPoint(x: middle.x + scale * 32, y: middle.y).coordinate)
                let south = result.point(for: MKMapPoint(x: middle.x, y: middle.y + scale * 32).coordinate)
                let factorX = (east.x - origin.x) / 32
                let factorY = (south.y - origin.y) / 32
                let size = result.image.size
                guard [factorX, factorY, size.width, size.height].allSatisfy({ $0.isFinite && $0 > 0 }),
                      origin.x.isFinite, origin.y.isFinite else {
                    call.reject("系统地图范围无效")
                    return
                }
                call.resolve(["image": data.base64EncodedString(), "factorX": Double(factorX), "factorY": Double(factorY),
                              "width": Double(size.width), "height": Double(size.height),
                              "x": Double(origin.x), "y": Double(origin.y)])
            }
        }
    }

    @objc func search(_ call: CAPPluginCall) {
        guard let keyword = call.getString("keyword"), !keyword.isEmpty else { call.resolve(["places": []]); return }
        let center = point(call)
        DispatchQueue.main.async {
            let request = MKLocalSearch.Request()
            request.naturalLanguageQuery = keyword
            if let center {
                request.region = MKCoordinateRegion(center: center, latitudinalMeters: 30000, longitudinalMeters: 30000)
            }
            MKLocalSearch(request: request).start { response, error in
                if let error, (error as NSError).code != MKError.placemarkNotFound.rawValue {
                    call.reject("地点搜索失败", nil, error)
                    return
                }
                let places: [[String: Any]] = (response?.mapItems ?? []).prefix(8).compactMap { item in
                    guard let name = item.name, !name.isEmpty else { return nil }
                    let place = item.placemark
                    return ["name": name, "address": place.title ?? name,
                            "point": ["lat": place.coordinate.latitude, "lon": place.coordinate.longitude]]
                }
                call.resolve(["places": places])
            }
        }
    }

    @objc func address(_ call: CAPPluginCall) {
        guard let center = point(call) else { call.reject("地址坐标无效"); return }
        DispatchQueue.main.async {
            let location = CLLocation(latitude: center.latitude, longitude: center.longitude)
            CLGeocoder().reverseGeocodeLocation(location, preferredLocale: Locale(identifier: "zh_CN")) { places, error in
                guard let place = places?.first else { call.reject("无法读取地址", nil, error); return }
                let address = [place.administrativeArea, place.locality, place.subLocality, place.name]
                    .compactMap { $0 }.reduce("") { $0.hasSuffix($1) ? $0 : $0 + $1 }
                call.resolve(["address": address])
            }
        }
    }

    @objc func navigate(_ call: CAPPluginCall) {
        guard let center = point(call) else { call.reject("导航坐标无效"); return }
        DispatchQueue.main.async {
            let destination = MKMapItem(placemark: MKPlacemark(coordinate: center))
            destination.name = call.getString("title")
            let mode = call.getString("mode") == "walk" ? MKLaunchOptionsDirectionsModeWalking : MKLaunchOptionsDirectionsModeDriving
            if destination.openInMaps(launchOptions: [MKLaunchOptionsDirectionsModeKey: mode]) {
                call.resolve()
            } else {
                call.reject("无法打开系统地图")
            }
        }
    }
}
