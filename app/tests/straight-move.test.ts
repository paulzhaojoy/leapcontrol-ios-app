import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const app = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(resolve(app, path), 'utf8');

test('车辆控制浮层菜单：直进直出位于蓝牙钥匙与一键备车之间', () => {
  const ts = read('src/features/vehicle/VehicleControl.tsx');
  const menuStart = ts.indexOf('const back = () => setPanel(\'menu\');');
  const menuEnd = ts.indexOf('if (close) {', menuStart);
  const menu = ts.slice(menuStart, menuEnd);
  const key = menu.indexOf('aria-label="蓝牙钥匙"');
  const straight = menu.indexOf('aria-label="直进直出"');
  const prepare = menu.indexOf('aria-label="一键备车"');
  assert.ok(key > 0 && straight > key && prepare > straight, '顺序应为 蓝牙钥匙 → 直进直出 → 一键备车');
  assert.match(menu.slice(straight, prepare), /bluetooth\.straightStatusLabel/);
  assert.match(menu.slice(straight, prepare), /openChild\('\/control\/straight'\)/);
  // 完整控制页同样在蓝牙钥匙卡片与一键备车之间，且移除演示三列占位
  const page = ts.slice(ts.indexOf('return <div className="page no-nav vehicle-controls">'));
  const entry = page.indexOf('className="straight-entry"');
  const presets = page.indexOf('{canPrepare && presets}');
  assert.ok(entry > 0 && presets > entry);
  assert.equal(page.includes('proximity-controls'), false);
});

test('直进直出路由直达 ProximityPage，不被通配路由重定向回控制页', () => {
  const appTsx = read('src/App.tsx');
  assert.match(appTsx, /import \{ CabinRemotePage, ProximityPage \} from '\.\/features\/vehicle\/ProximityPage'/);
  assert.match(appTsx, /<Route path="\/control\/:feature" element=\{<ProximityPage \/>\} \/>/);
  assert.equal(appTsx.includes('<Route path="/control/:feature" element={<Navigate to="/control" replace />} />'), false);
  const page = read('src/features/vehicle/ProximityPage.tsx');
  assert.match(page, /if \(feature === 'straight'\) return <StraightPage \/>;/);
  assert.match(page, /<AppBar title="直进直出" back="\/control" returnToOrigin/);
  const control = read('src/features/vehicle/VehicleControl.tsx');
  assert.match(control, /useOpenChildPage\(\)/);
  // 浮层入口不能先 close?.()：controls(false) 会 replace 当前历史条目，导致来源页丢失
  const menu = control.slice(control.indexOf('className="control-menu"'), control.indexOf('return <div className="page no-nav vehicle-controls">'));
  const straight = menu.indexOf('aria-label="直进直出"');
  const prepare = menu.indexOf('aria-label="一键备车"');
  assert.ok(straight > 0 && prepare > straight);
  assert.equal(menu.slice(straight, prepare).includes('close?.()'), false);
  assert.match(menu.slice(straight, prepare), /openChild\('\/control\/straight'\)/);
});

test('座舱 AA AC 帧按解密状态串判断，不单凭 type=0 判拒绝且保留回显诊断', () => {
  const swift = read('native/ios/VehicleCallCar.swift');
  assert.match(swift, /private var lastTrace: \[String\] = \[\]/);
  assert.match(swift, /lastTrace = trace/);
  assert.match(swift, /let lines = trace\.isEmpty \? lastTrace : trace/);
  assert.equal(swift.includes('guard packet.type != 0 else'), false);
  assert.match(swift, /type 只是 AA AC 帧类别，不能单凭 0 判拒绝/);
  assert.match(swift, /let status = CallCarStatus\.parse\(plain\)/);
  assert.match(swift, /座舱回包无法解密/);
  assert.match(swift, /座舱认证被拒绝或回包异常（类型 0）/);
  assert.match(swift, /static func traceHex/);
  const page = read('src/features/vehicle/ProximityPage.tsx');
  assert.match(page, /连接诊断详情/);
});

test('零控 iOS 座舱直进直出：EEED/EEE2 与认证/控制帧对齐官方', () => {
  const proto = read('native/ios/VehicleKeyProtocol.swift');
  const auth = proto.slice(proto.indexOf('func callCarAuthenticationFrame'), proto.indexOf('static func decodeReconnectToken'));
  assert.match(auth, /Data\(\[0xaa, 0xae, 1, 1, 10\]\)/);
  assert.match(auth, /ciphertext\.count \+ 69/);
  assert.match(auth, /fields\[1\] = account/);
  assert.match(auth, /fields\[2\] = device/);
  assert.match(auth, /Self\.littleEndian\(sessionID\)/);
  assert.match(proto.slice(proto.indexOf('func callCarOrderFrame'), proto.indexOf('static func decodeReconnectToken')),
    /Data\(\[0xaa, 0xab\]\)/);
  const callCar = read('native/ios/VehicleCallCar.swift');
  assert.match(callCar, /let certificate = try enrollment\.callCarKeyMaterial\.certificate\(\)/);
  assert.match(callCar, /let certificate = try\? enrollment\.callCarKeyMaterial\.certificate\(\)/);
  assert.ok(callCar.includes('准备 证书=\\(enrollment.callCarMaterial == nil ? "bluetoothKey" : "mobileControl")'));
  const plugin = read('native/ios/VehicleBluetoothPlugin.swift');
  assert.match(plugin, /self\.connection\.storeCallCarMaterial\(mobile, call: call\)/);
  assert.equal(plugin.includes('self.enrollment = updated'), false);
  assert.match(plugin, /func storeCallCarMaterial\(_ material: VehicleKeyMaterial, call: CAPPluginCall\)/);
  assert.match(plugin, /updated\.callCarMaterial = material/);
  assert.match(callCar, /CBUUID\(string: "0000EEED-0000-1000-8000-00805F9B34FB"\)/);
  assert.match(callCar, /CBUUID\(string: "0000EEE2-0000-1000-8000-00805F9B34FB"\)/);
  assert.match(callCar, /hex\.dropFirst\(8\)\.prefix\(8\)\.utf8/);
  assert.match(callCar, /guard parts\.count >= 5 else \{ return nil \}/);
  assert.match(callCar, /if status == 5 \{ return values\[2\] == 1 \? \.activate : \.unavailable\(values\[2\]\) \}/);
});

test('直进直出状态机：长按 order 1/2、松手 3、继续 4、激活 5、退出 6 与失焦急停', () => {
  const swift = read('native/ios/VehicleCallCar.swift');
  assert.match(swift, /order = forward \? 1 : 2/);
  assert.match(swift, /order = 3\s+\/\/|order = 3\r?\n/);
  assert.match(swift, /order = 4 \/\/ 官方「继续」/);
  assert.match(swift, /order = 5/);
  assert.match(swift, /self\.order = 6/);
  assert.match(swift, /Timer\.scheduledTimer\(timeInterval: 0\.1, target: self/);
  assert.match(swift, /Date\(\)\.timeIntervalSince\(lastResponse\) > 1/);
  assert.match(swift, /Timer\.scheduledTimer\(timeInterval: 50, target: self/);
  assert.match(swift, /UIApplication\.willResignActiveNotification/);
  assert.match(swift, /UIApplication\.didEnterBackgroundNotification/);
  assert.match(swift, /fail\("座舱控制连接超时，已停止"\)/);
});

test('原生插件方法与 Xcode 工程收录一致', () => {
  const plugin = read('native/ios/VehicleBluetoothPlugin.swift');
  for (const name of ['prepareStraightMove', 'startStraightMove', 'stopStraightMove',
    'resumeStraightMove', 'closeStraightMove', 'getStraightMoveState']) {
    assert.match(plugin, new RegExp('"' + name + '"'));
    assert.match(plugin, new RegExp('@objc func ' + name + '\\(_ call: CAPPluginCall\\)'));
  }
  assert.match(plugin, /func publish\(_ event: String, _ data: \[String: Any\]\) \{ notifyListeners/);
  assert.match(read('native/ios/VehicleCallCar.swift'), /observer\?\.publish\("straightMoveChanged", statusPayload\)/);
  assert.match(plugin, /struct BluetoothKeyIdentity: Codable, Equatable/);
  assert.match(plugin, /struct VehicleKeyEnrollment: Codable/);
  assert.match(read('scripts/ios-project.rb'), /VehicleKeyProtocol\.swift VehicleCallCar\.swift VehicleBluetoothPlugin\.swift/);
});

test('H5 桥接：长按才发方向、松手即停、不显示虚假位移读数', () => {
  const ts = read('src/features/vehicle/vehicleBluetooth.ts');
  assert.match(ts, /prepareStraightMove\(options: Identity & \{ mobileControl\?: MobileControlTicket \}\)/);
  assert.match(ts, /const mobileControl = await straightMobileControl\(\)/);
  assert.match(ts, /requestBluetoothKey\(cloud, m\.vehicleId, vin/);
  assert.match(ts, /startStraightMove\(options: Identity & \{ direction: 'forward' \| 'reverse' \}\)/);
  assert.match(ts, /addListener\(event: 'straightMoveChanged'/);
  assert.match(ts, /const straightAvailable = native && ios && keyLive && allowed/);
  const page = read('src/features/vehicle/ProximityPage.tsx');
  assert.match(page, /onPointerDown=\{e => \{ if \(!e\.isPrimary \|\| e\.button !== 0\) return; e\.preventDefault\(\); press\('forward', e\.currentTarget, e\.pointerId\); \}\}/);
  assert.match(page, /onPointerUp=\{release\} onPointerCancel=\{release\}/);
  assert.match(page, /window\.addEventListener\('blur', stop\)/);
  assert.match(page, /document\.addEventListener\('visibilitychange', visibility\)/);
  const live = page.slice(page.indexOf('function StraightLive'), page.indexOf('function ParkingDiagram'));
  assert.equal(live.includes('maneuver-reading'), false);
});

test('直进直出安全保底：松开即停、制动优先、时长/位移上限与失焦/后台退出', () => {
  const swift = read('native/ios/VehicleCallCar.swift');
  assert.match(swift, /maxHoldSeconds: TimeInterval = 5/);
  assert.match(swift, /maxSessionMoveSeconds: TimeInterval = 15/);
  assert.match(swift, /brakePending = writing/);
  assert.match(swift, /if brakePending && \(order == 3 \|\| order == 6\)/);
  assert.match(swift, /for _ in 0\.\.<20 \{[\s\S]*?if !self\.writing && !self\.brakePending \{ break \}/);
  assert.match(swift, /beginBackgroundTaskIfNeeded\(\)/);
  assert.match(swift, /Date\(\)\.timeIntervalSince\(started\) > Self\.maxHoldSeconds/);
  assert.match(swift, /stopStraightMove\(\)\s+close\(\)/);
  const ts = read('src/features/vehicle/vehicleBluetooth.ts');
  assert.match(ts, /紧急制动不得依赖 keyLive 等状态判断/);
  const page = read('src/features/vehicle/ProximityPage.tsx');
  assert.match(page, /setPointerCapture\(pointerId\)/);
  assert.match(page, /window\.setTimeout\(\(\) => \{[\s\S]*?5000\)/);
  assert.match(page, /totalHoldMs\.current >= 15000/);
  assert.match(page, /onClick=\{emergencyStop\}/);
  assert.match(page, /void latest\.current\.stopStraight\(\)\.catch/);
  assert.match(page, /window\.addEventListener\('pagehide', stop\)/);
  assert.match(page, /了解直进直出与安全限制/);
  assert.match(page, /请确认是否退出直进直出/);
});
