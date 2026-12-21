import AppIntents
import Foundation

@available(iOS 17.0, *)
struct VehicleActionIntent: AppIntent {
    static var title: LocalizedStringResource = "打开 LeapMore 控车确认"
    static let isDiscoverable = false
    static var openAppWhenRun = true
    @Parameter(title: "操作") var action: String

    init() {}
    init(_ action: String) { self.action = action }

    func perform() async throws -> some IntentResult {
        if ["lock", "climate"].contains(action), let prefs = LeapWidgetStorage.defaults {
            prefs.set(action, forKey: "widget-action")
            prefs.set(Date.now, forKey: "widget-action-at")
        }
        return .result()
    }
}

@available(iOS 17.0, *)
struct DirectWidgetIntent: AppIntent {
    static let title: LocalizedStringResource = "桌面小组件控车"
    static let isDiscoverable = false
    static let openAppWhenRun = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
    @Parameter(title: "按钮") var slot: String
    @Parameter(title: "操作") var action: String
    @Parameter(title: "车辆") var target: String

    init() {}
    init(slot: String, action: String, target: String) {
        self.slot = slot
        self.action = action
        self.target = target
    }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let message = await DirectQuickRuntime.run(action: action, target: target, widgetSlot: slot)
        return .result(dialog: "\(message)")
    }
}

enum WidgetTap {
    static func snapshot() -> (data: Data?, at: Date?) {
        let prefs = LeapWidgetStorage.defaults
        let date = prefs?.object(forKey: "vehicle-summary-at") as? Date
        if let date, date == prefs?.object(forKey: "widget-result-at") as? Date,
           let result = prefs?.data(forKey: "widget-result") {
            return (result, date)
        }
        return (prefs?.data(forKey: "vehicle-summary"), date)
    }

    static func current(slot: String, action: String, target: String) -> (value: [String: Any], at: Date)? {
        let snapshot = snapshot()
        guard let date = snapshot.at, (0...900).contains(Date.now.timeIntervalSince(date)),
              let data = snapshot.data, let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              value["directTarget"] as? String == target,
              let actions = value["directActions"] as? [String: String], actions[slot] == action, !action.isEmpty else { return nil }
        return (value, date)
    }

    static func update(slot: String, action: String, target: String, at: Date, message: String, effect: String) {
        guard let current = current(slot: slot, action: action, target: target), at == current.at,
              let prefs = LeapWidgetStorage.defaults else { return }
        var next = current.value
        next["directFeedback"] = message
        if let change = try? JSONSerialization.jsonObject(with: Data(effect.utf8)) as? [String: Any],
           let fields = change["summary"] as? [String: Any], let replacement = change["next"] as? String,
           var actions = next["directActions"] as? [String: String] {
            next.merge(fields) { _, new in new }
            actions[slot] = replacement
            next["directActions"] = actions
        }
        guard let data = try? JSONSerialization.data(withJSONObject: next) else { return }
        prefs.set(data, forKey: "widget-result")
        prefs.set(at, forKey: "widget-result-at")
    }
}
