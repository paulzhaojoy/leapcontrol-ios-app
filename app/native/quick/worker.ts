import 'core-js/web/url';
import 'core-js/web/url-search-params';
import { CloudSessionExpired, renewVehicleCredentials, LiveVehicleClient, RemoteDeliveryUnknown, vehicleCredentialsRejected, vehicleRenewalDue } from '../../src/data/cloud/LiveClient';
import type { LiveVehicles } from '../../src/data/cloud/LiveClient';
import { matchesReportedCommand, requiresSeatReadback, seatCommandFeedback, OperationPinRejected, RemoteCommandError } from '../../src/data/cloud/remote';
import type { RemoteCommand } from '../../src/data/cloud/remote';
import { preparationContent, permitsCommand } from '../../src/data/cloud/preparation';
import { cabinCapabilities, climateFanControl, climateFanLevel } from '../../src/data/cabin';
import { windowCommandId } from '../../src/data/cloud/windowControl';
import type { PreparationPreset } from '../../src/data/cloud/preparation';
import { defaultStateIdentity, stateIdentityKey, type StateIdentity } from '../../src/data/cloud/stateIdentity';
import { sha256Hex } from '../../src/data/cloud/liveCrypto';

import { quickClimatePreset } from '../../src/data/cloud/climatePresets';

export function quickStateIdentity(account: string) {
  return async (vin: string): Promise<StateIdentity> =>
    QuickHost.vault?.(await stateIdentityKey(account, vin)) === 'false' ? 'vehicle' : defaultStateIdentity;
}

export interface QuickHost {
  input(): string;
  credentials?(account: string, device: string): string;
  tripSession?(previous: string, next: string): string;
  enteredPin?(): string;
  vault(key: string): string | null;
  session(previous: string, next: string): boolean | Promise<boolean>;
  http(request: string): string | Promise<string>;
  finish(message: string, effect: string): void;
}
declare global { var QuickHost: QuickHost; }
type Entry = {id: string; title: string; preset: boolean; definition?: PreparationPreset; demoBlocked?: string;
  demoControl?: boolean; demoDriving?: boolean; widgetAction?: string};
const invalid = '绑定的车辆或预设已不可用';
const widgetActions = {
  'widget-lock': { slot: 'lock', next: 'widget-unlock', summary: { locked: '已锁', lockAction: '解锁' } },
  'widget-unlock': { slot: 'lock', next: 'widget-lock', summary: { locked: '未锁', lockAction: '上锁' } },
  'widget-climate-on': { slot: 'climate', next: 'widget-climate-off', summary: { climateOn: true } },
  'widget-climate-off': { slot: 'climate', next: 'widget-climate-on', summary: { climateOn: false } },
  'widget-trunk-open': { slot: 'trunk', next: 'widget-trunk-close', summary: { trunkOpen: true } },
  'widget-trunk-close': { slot: 'trunk', next: 'widget-trunk-open', summary: { trunkOpen: false } },
  'widget-find': null,
} as const;

async function execute(action: string, target: string, approval: string) {
  const widget = Object.prototype.hasOwnProperty.call(widgetActions, action);
  const effect = widget ? widgetActions[action as keyof typeof widgetActions] : null;
  const feedback = (message: string, confirmed = false) => QuickHost.finish(message, confirmed && effect ? JSON.stringify(effect) : '');
  const entry = (): Entry => {
    const value = JSON.parse(QuickHost.input() || 'null') as Entry | null;
    if (!value || value.id !== target || value.widgetAction !== (widget ? action : undefined) ||
        value.preset !== (action === 'prepare' || action === 'prepare-2')) throw new RemoteCommandError(invalid);
    return value;
  };
  const current = entry();
  const [profile, vehicleId, vin, presetId] = JSON.parse(target) as string[];
  if (!vehicleId || !vin || current.definition?.id !== presetId) throw new RemoteCommandError(invalid);
  const climatePreset = quickClimatePreset(action);
  const windowPosition = action === 'window-close' ? 'closed' : action === 'window-vent' ? 'vent' : null;
  if (!widget && !climatePreset && !windowPosition && !['prepare', 'prepare-2', 'lock-only', 'climate-on', 'climate-off', 'find'].includes(action)) throw new RemoteCommandError(invalid);
  // A native confirmation is scoped to the exact action, target and configuration shown.
  async function userApproved(method: 'confirm' | 'pin') {
    const challenge = method + ':' + await sha256Hex(JSON.stringify([method, action, current]));
    if (approval === challenge) return true;
    if (approval) throw new RemoteCommandError('控车配置已变更，请重新操作');
    QuickHost.finish(challenge, '');
    return false;
  }
  if (profile === 'demo' && !widget) {
    if (action !== 'lock-only' && current.demoControl === false) throw new RemoteCommandError('车辆控制未授权');
    if (action !== 'lock-only' && current.demoDriving) throw new RemoteCommandError('行驶中，请停车后再试');
    if (current.demoBlocked) throw new RemoteCommandError(current.demoBlocked);
    if (!await userApproved('confirm')) return;
    QuickHost.finish('模拟已执行', JSON.stringify({ vehicleId, action, preset: current.definition }));
    return;
  }
  const read = <T>(key: string): T | null => JSON.parse(QuickHost.vault(key) || 'null');
  let original = QuickHost.vault('leapmotor-session') || '';
  let session = JSON.parse(original || 'null') as LiveVehicles | null;
  if (!session || profile !== 'cloud:' + session.account.userId) throw new RemoteCommandError('请先登录绑定车辆的账号');
  const scope = await sha256Hex(JSON.stringify([session.account.userId, vin.toUpperCase()]));
  function savedPin() {
    const pin = read<unknown>((widget ? 'widget' : 'shortcut') + '-control:pin:' + scope);
    return typeof pin === 'string' && /^\d{4,6}$/.test(pin) ? pin : '';
  }
  const saved = savedPin();
  if (widget) {
    if (approval || !saved) throw new RemoteCommandError('请在桌面卡片与快捷方式中开启小组件免密码控车');
  } else if (!await userApproved(saved ? 'confirm' : 'pin')) return;
  const pin = saved || QuickHost.enteredPin?.() || '';
  if (!/^\d{4,6}$/.test(pin)) throw new RemoteCommandError('请输入 4 至 6 位操作密码');
  const accountId = session.account.userId, deviceId = session.deviceId;
  async function save(next: LiveVehicles) {
    const encoded = JSON.stringify(next);
    if (await QuickHost.session(original, encoded)) {
      original = encoded;
      return next;
    }
    original = QuickHost.vault('leapmotor-session') || '';
    const latest = JSON.parse(original || 'null') as LiveVehicles | null;
    if (!latest || latest.account.userId !== accountId || latest.deviceId !== deviceId) throw new CloudSessionExpired();
    return latest;
  }
  if (typeof QuickHost.credentials === 'function') {
    const raw = QuickHost.credentials(accountId, deviceId);
    if (raw === 'auth' || raw === 'binding') throw new CloudSessionExpired();
    session = JSON.parse(raw) as LiveVehicles;
  } else if (vehicleRenewalDue(session.car, 30_000)) {
    const car = await renewVehicleCredentials(session, async account => {
      const next = { ...session!, account };
      session = await save(next);
      return session === next;
    });
    if (car) session = await save({ ...session, car });
  }
  const active = session;
  const client = new LiveVehicleClient(active.car, active.account, active.deviceId, active.vehicles, quickStateIdentity(active.account.userId));
  const checkSession = () => {
    const latest = read<LiveVehicles>('leapmotor-session');
    if (latest?.account.userId !== active.account.userId || latest.deviceId !== active.deviceId ||
        latest.car.accessToken !== active.car.accessToken) throw new CloudSessionExpired();
    if (JSON.stringify(entry()) !== JSON.stringify(current) || savedPin() !== saved) throw new RemoteCommandError(invalid);
  };
  const guard = { throwIfAborted: checkSession } as AbortSignal;
  let submitted = false;
  try {
    const car = (await client.getVehicles()).find(car => car.id === vehicleId && car.vin === vin);
    if (!car) throw new RemoteCommandError(invalid);
    const find = action === 'find' || action === 'widget-find';
    const door = action === 'lock-only' || effect?.slot === 'lock';
    const trunk = effect?.slot === 'trunk';
    const commandId = action.startsWith('prepare') ? 360 : find ? 120 : door ? 110 : trunk ? 130 : windowPosition ? windowCommandId : 170;
    if (!(windowPosition ? cabinCapabilities(car).action(commandId) : permitsCommand(car, commandId))) throw new RemoteCommandError('此车未授权该操作');
    let command: RemoteCommand;
    if (current.definition) command = { kind: 'prepare', content: preparationContent(current.definition, car) };
    else if (windowPosition) command = { kind: 'window', position: windowPosition };
    else if (climatePreset) command = { kind: 'climate', on: true, preset: true, ...climatePreset[2] };
    else if (find) command = { kind: 'find' };
    else {
      const state = await client.getState(vehicleId, 6000);
      const age = Date.now() - (state.reportedAt ?? 0);
      const fresh = age >= -5000 && age <= 90_000;
      if (door) {
        const locked = action !== 'widget-unlock';
        if (fresh && state.locked === locked) { feedback(locked ? '车辆已上锁' : '车辆已解锁', true); return; }
        command = { kind: 'lock', locked };
      } else if (trunk) {
        const open = action === 'widget-trunk-open';
        if (fresh && state.trunkOpen === open) { feedback(open ? '后备箱已打开' : '后备箱已关闭', true); return; }
        command = { kind: 'trunk', open };
      } else {
        const on = action === 'climate-on' || action === 'widget-climate-on';
        if (fresh && state.climateOn === on) { feedback(on ? '空调已开启' : '空调已关闭', true); return; }
        command = {kind:'climate', on, temp: state.climateTempC ?? 24, fan: climateFanLevel(car, state.climateFan),
          mode: climateFanControl(car) === 'auto' ? 'auto' : state.climateMode ?? 'cool'};
      }
    }
    const receipt = await client.sendCommand(vehicleId, command, pin, guard, () => { checkSession(); submitted = true; }, undefined, vin);
    let ack = await client.queryCommand(receipt).catch(() => 'pending' as const);
    if (ack === 'confirmed' && requiresSeatReadback(command)) {
      const matched = await client.getState(vehicleId, 6000).then(frame => matchesReportedCommand(command, receipt.before, frame, receipt.sentAt)).catch(() => false);
      if (seatCommandFeedback(command, ack, matched) !== 'observed') ack = 'pending';
    }
    feedback(ack === 'confirmed' ? '车辆已确认' : ack === 'failed' ? '车辆执行失败' : '云端已受理，等待车辆确认', ack === 'confirmed');
  } catch (error) {
    if (saved && error instanceof OperationPinRejected) {
      throw new RemoteCommandError((widget ? '小组件' : '快捷方式') + '控车密码已失效，请在桌面卡片与快捷方式中重新设置');
    }
    if (error instanceof RemoteCommandError || error instanceof CloudSessionExpired || vehicleCredentialsRejected(error)) throw error;
    if (submitted || error instanceof RemoteDeliveryUnknown) throw new RemoteCommandError('发送结果未知，请查看车况');
    throw error;
  }
}

export function run(action: string, target: string, approval = '') {
  return execute(action, target, approval).catch(error => QuickHost.finish(error instanceof CloudSessionExpired ? '登录已失效，请打开 App 刷新登录' :
    error instanceof RemoteCommandError || vehicleCredentialsRejected(error) ? error.message : '无法连接车辆服务，请稍后重试', ''));
}

