import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const app = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(resolve(app, path), 'utf8');

test('iOS 关闭蓝牙钥匙：链路断开/连接失败时兜底结算 disableCall，不再卡在「正在关闭…」', () => {
  const swift = read('native/ios/VehicleBluetoothPlugin.swift');
  const closeStart = swift.indexOf('private func close(_ message: String, retry: Bool = true)');
  assert.ok(closeStart > 0, 'close(_:retry:) 应存在');
  const close = swift.slice(closeStart, swift.indexOf('\n}', closeStart));
  // 关闭途中被 close() 打断（断链 / didFailToConnect / 切后台 / 旧定时器）时，必须停用本机钥匙并 resolve 调用方
  assert.match(close, /if let call = link\.disableCall \{/);
  assert.match(close, /call\.resolve\(\["enabled": false, "pendingDisable": true\]\)/);
  assert.match(close, /_ = VehicleKeyEnrollment\.remove\(\)/);
  // 发送关闭配置前取消认证/配置阶段的超时，避免旧超时提前 close 打断关闭
  const sendStart = swift.indexOf('private func sendDisableConfiguration');
  const sendEnd = swift.indexOf('private func finishDisableWithCarAck');
  assert.ok(sendStart > 0 && sendEnd > sendStart);
  const send = swift.slice(sendStart, sendEnd);
  assert.match(send, /cancel\(\.auth\)/);
  assert.match(send, /cancel\(\.config\)/);
  assert.match(send, /after\(\.disable, 6,/);
  // 正常结算路径保留：车端确认 2;00;3 / 车端未确认
  assert.match(swift, /finishDisableWithCarAck/);
  assert.match(swift, /finishDisableWithoutCarAck/);
  assert.match(swift, /pending\.disableCall = call/);
});

test('App 关闭蓝牙钥匙：提示文案与弹窗守卫（关闭流程有超时兜底、允许退出弹窗）', () => {
  const ts = read('src/features/vehicle/vehicleBluetooth.ts');
  assert.match(ts, /Promise\.race\(\[driver\.disableKey\(\{ vin, accountId \}\), guard\]\)/);
  assert.match(ts, /关闭蓝牙钥匙超时，请靠近车辆后重试。/);
  const card = read('src/features/vehicle/BluetoothKeyCard.tsx');
  assert.match(card, /if \(busy && sheet !== 'disable'\) return;/);
  assert.match(card, /busy \? '正在关闭…' : '关闭蓝牙钥匙'/);
  assert.match(card, /将移除本机的蓝牙钥匙。/);
});
