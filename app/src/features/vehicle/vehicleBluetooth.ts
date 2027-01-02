import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { loadCloudSession, cloudClient, rememberCloudVehicles, requestBluetoothKey } from '../account/session';
import { useModelContext } from '../context';
import { bluetoothKeyIssue } from '../../data/cloud/bluetoothAccess';
import { BluetoothKeyDenied, type LiveVehicleClient } from '../../data/cloud/LiveClient';
import type { Vehicle } from '../../data/types';
import { RemoteCommandError } from '../../data/cloud/remote';
import { diagnosticFamily } from '../../data/modelDiagnostics';
import { nativeSettings } from '../../platform/settings';

export const proximityFeatures = [['straight', '直进直出', 'straight']] as const;
type Feature = 'key' | 'remote' | 'straight' | 'parking';
export type StraightMoveStatus = {
  state: 'idle' | 'preparing' | 'ready' | 'moving' | 'paused' | 'failed';
  step?: number;
  direction?: 'forward' | 'reverse';
  reason?: number;
  message?: string;
  diagnostic?: string;
  vin?: string;
  accountId?: string;
};
type Identity = { vin: string; accountId: string };
type VehicleSession = Identity & { connected: boolean; authenticated: boolean; features: Feature[];
  sessionId?: string; locked?: boolean | null; passiveKey?: KeyRuntime; diagnostic?: string };
type KeyReadback = Identity & { sessionId: string; locked: boolean | null };
type KeyCandidate = { id: string; name: string };
export type KeyMode = { autoUnlock: boolean; autoLock: boolean };
export type KeySettings = KeyMode & { zone: 'default' | 'near' | 'far' };
type KeyZone = KeySettings['zone'];
type KeyRuntime = { enabled: boolean; running?: boolean; pending?: boolean; firstDiscovery?: boolean; zonePending?: boolean; carConfirmed?: boolean; pendingDisable?: boolean } & Partial<KeySettings>;
type KeyTicket = Awaited<ReturnType<LiveVehicleClient['getBluetoothKey']>>;
type MobileControlTicket = NonNullable<KeyTicket['mobileControl']>;

// The native driver checks the stored account, device, vehicle and role independently.
const driver = registerPlugin<{
  getSession(identity: Identity): Promise<VehicleSession>;
  connect(options: Identity & { feature: 'remote' }): Promise<void>;
  getPassiveKey(identity: Identity): Promise<KeyRuntime>;
  requestLocationAccess(): Promise<{ granted: boolean }>;
  disableKey(identity: Identity): Promise<KeyRuntime>;
  setKeyZone(options: Identity & { zone: KeyZone }): Promise<KeyRuntime>;
  enrollKey(options: Identity & KeySettings & KeyTicket & { sessionId: string; modernCar: boolean }): Promise<Identity & KeyRuntime>;
  connectKey(options: Identity & KeyMode & { sessionId: string; usePairedKey: true }): Promise<VehicleSession>;
  selectKeyDevice(options: { sessionId: string; candidateId: string }): Promise<void>;
  disconnectKey(options: { sessionId: string }): Promise<void>;
  setLock(options: Identity & { sessionId: string; locked: boolean }): Promise<KeyReadback>;
  openControl(options: Identity & { feature: 'remote' }): Promise<void>;
  prepareStraightMove(options: Identity & { mobileControl?: MobileControlTicket }): Promise<{ ready: boolean }>;
  startStraightMove(options: Identity & { direction: 'forward' | 'reverse' }): Promise<StraightMoveStatus>;
  stopStraightMove(options: Identity): Promise<StraightMoveStatus>;
  resumeStraightMove(options: Identity): Promise<StraightMoveStatus>;
  closeStraightMove(options: Identity): Promise<{ closed: boolean }>;
  getStraightMoveState(options: Identity): Promise<StraightMoveStatus>;
  addListener(event: 'sessionChanged' | 'lockStateChanged', listener: () => void): Promise<PluginListenerHandle>;
  addListener(event: 'straightMoveChanged', listener: (result: StraightMoveStatus) => void): Promise<PluginListenerHandle>;
  addListener(event: 'keyCandidates', listener: (result: { sessionId: string; candidates: KeyCandidate[] }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'areaEvent', listener: (result: { vin: string; accountId: string; area: number; crc8: string; phase: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'statusEvent', listener: (result: { vin: string; accountId: string; type: number; hex: string; phase: string }) => void): Promise<PluginListenerHandle>;
}>('VehicleBluetooth');
function matches(session: VehicleSession | null, vehicle: Identity) {
  return session?.connected === true && session.authenticated === true && session.vin === vehicle.vin &&
    session.accountId === vehicle.accountId && Array.isArray(session.features);
}
function authenticatedKeySession(session: VehicleSession | null) {
  return session?.features.includes('key') && typeof session.sessionId === 'string' ? session.sessionId : '';
}
export function useVehicleBluetooth() {
  const m = useModelContext();
  const queries = useQueryClient();
  const vin = m.vehicle?.vin ?? '';
  const accountId = m.profileScope.replace(/^cloud:/, '');
  const allowed = !!vin && !m.expired && m.canSee('control');
  const shared = m.vehicle?.shared === true;
  const keyIssue = bluetoothKeyIssue(m.vehicle);
  const demo = allowed && m.simulated;
  const hasDriver = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('VehicleBluetooth');
  const native = !!vin && !m.expired && !m.simulated && !!m.client && !!accountId && hasDriver;
  const android = Capacitor.getPlatform() === 'android';
  const ios = Capacitor.getPlatform() === 'ios';
  const live = native && allowed && !android && !ios;
  const keyLive = native && (android || ios) && !keyIssue;
  const [session, setSession] = useState<VehicleSession | null>(null);
  const [key, setKey] = useState<(Identity & KeyRuntime) | null>(null);
  const [candidates, setCandidates] = useState<KeyCandidate[]>([]);
  const [keyDiagnostic, setKeyDiagnostic] = useState('');
  const [keyEvent, setKeyEvent] = useState('');
  const [straightStatus, setStraightStatus] = useState<StraightMoveStatus>({ state: 'idle' });
  const mounted = useRef(false);
  const revision = useRef(0);
  const connecting = useRef<{ id: string; abort: AbortController }>();
  const keyLink = useRef('');
  const eventTimer = useRef<number>();
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setSession(null);
    setKey(null);
    setCandidates([]);
    setKeyEvent('');
    window.clearTimeout(eventTimer.current);
    const showKeyEvent = (text: string) => {
      setKeyEvent(text);
      window.clearTimeout(eventTimer.current);
      eventTimer.current = window.setTimeout(() => {
        if (active) setKeyEvent(current => current === text ? '' : current);
      }, 12000);
    };
    const refresh = () => {
      if (!active) return;
      const current = ++revision.current;
      if (!native || document.hidden) { setSession(null); setStraightStatus({ state: 'idle' }); return; }
      if (keyLive) void driver.getPassiveKey({ vin, accountId }).then(status => {
        if (current === revision.current) setKey({ ...status, vin, accountId });
      }).catch(() => {});
      if (keyLive && ios) void driver.getStraightMoveState({ vin, accountId }).then(status => {
        if (current === revision.current) setStraightStatus(status);
      }).catch(() => {});
      void driver.getSession({ vin, accountId }).then(session => {
        if (current === revision.current) {
          setSession(session);
          setKeyDiagnostic(session?.diagnostic ?? '');
        }
      }).catch(() => {});
    };
    const listeners = native ? [driver.addListener('sessionChanged', refresh), driver.addListener('lockStateChanged', refresh)] : [];
    if (keyLive && ios) {
      listeners.push(driver.addListener('straightMoveChanged', result => {
        if (!active || (result.vin && result.vin !== vin) || (result.accountId && result.accountId !== accountId)) return;
        setStraightStatus(result);
      }));
      listeners.push(driver.addListener('keyCandidates', result => {
        if (active && connecting.current?.id === result.sessionId && !connecting.current.abort.signal.aborted) setCandidates(result.candidates);
      }));
      // 车端感应区/状态回包此前只留在原生诊断里，这里上抛到界面做即时反馈（12 秒后自动消失）。
      listeners.push(driver.addListener('areaEvent', result => {
        if (!active || result.vin !== vin || result.accountId !== accountId) return;
        showKeyEvent(`感应区事件：area=${result.area}（${result.phase}）`);
      }));
      listeners.push(driver.addListener('statusEvent', result => {
        if (!active || result.vin !== vin || result.accountId !== accountId) return;
        showKeyEvent(`车端状态回包：type=${result.type} ${result.hex}`);
      }));
    }
    for (const listener of listeners) void listener.catch(() => {});
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      ++revision.current;
      active = false;
      document.removeEventListener('visibilitychange', refresh);
      window.clearTimeout(eventTimer.current);
      for (const listener of listeners) void listener.then(handle => handle.remove()).catch(() => {});
      const operation = connecting.current;
      connecting.current = undefined;
      operation?.abort.abort();
      const sessionId = operation?.id || keyLink.current;
      keyLink.current = '';
      if (sessionId) void driver.disconnectKey({ sessionId }).catch(() => {});
    };
  }, [vin, accountId, native, keyLive, shared, ios]);
  const verified = native && matches(session, { vin, accountId }) ? session : null;
  const keySession = keyLive ? authenticatedKeySession(verified) : '';
  const supports = (id: Exclude<Feature, 'key'>) => demo || allowed && !!verified?.features.includes(id);
  const connected = demo || !!keySession || allowed && !!verified?.features.some(feature => feature !== 'key');
  const identity = useRef({ vin, accountId, live, keyLive, shared });
  identity.current = { vin, accountId, live, keyLive, shared };
  const current = (feature: 'key' | 'remote') => mounted.current && !document.hidden &&
    (feature === 'key' ? identity.current.keyLive : identity.current.live) &&
    identity.current.vin === vin && identity.current.accountId === accountId && identity.current.shared === shared;
  async function connect(feature: 'remote') {
    if (!current(feature)) throw new Error('车辆蓝牙不可用');
    await driver.connect({ vin, accountId, feature });
    if (!current(feature)) return;
    const attempt = ++revision.current;
    const fresh = await driver.getSession({ vin, accountId });
    if (!current(feature) || attempt !== revision.current) return;
    setSession(fresh);
  }
  const keyConfig = keyLive && key?.vin === vin && key.accountId === accountId ? key : null;
  async function applyKey(mode: KeyMode, zone?: KeyZone) {
    const enroll = zone !== undefined;
    if (!current('key') || connecting.current) throw new Error('蓝牙钥匙连接不可用。');
    const operation = { id: crypto.randomUUID(), abort: new AbortController() };
    connecting.current = operation;
    setCandidates([]);
    const { signal } = operation.abort;
    try {
      if (android && !enroll) {
        const radio = await nativeSettings.checkBluetooth({ request: true });
        if (radio.state !== 'ready' || radio.permission !== 'granted' || radio.locationEnabled === false) {
          throw new Error('请开启蓝牙，并检查 零控 的设备权限。');
        }
      }
      if (!current('key')) throw new Error('蓝牙钥匙连接已取消。');
      // iOS 上请求系统定位（始终允许），用于显著位置变化唤醒后台蓝牙钥匙感应。
      if (ios && (mode.autoUnlock || mode.autoLock)) await driver.requestLocationAccess().catch(() => undefined);
      let ticket: KeyTicket | undefined;
      if (enroll || shared) {
        try {
          const cloud = await loadCloudSession(false, {});
          if (!cloud || cloud.account.userId !== accountId) throw new RemoteCommandError('蓝牙钥匙会话已失效。');
          signal.throwIfAborted();
          const refreshGrant = async (vehicles: Vehicle[]) => {
            signal.throwIfAborted();
            const list = ['cloud', 'vehicles', cloud.deviceId, accountId];
            await queries.cancelQueries({ queryKey: list, exact: true });
            signal.throwIfAborted();
            await rememberCloudVehicles(cloud, vehicles);
            signal.throwIfAborted();
            queries.setQueryData(list, vehicles);
            const vehicle = vehicles.find(item => item.id === m.vehicleId && item.vin === vin);
            const issue = bluetoothKeyIssue(vehicle);
            if (issue) throw new RemoteCommandError(issue);
            if (vehicle?.shared !== shared) throw new RemoteCommandError('车辆授权已变更，请重新开通蓝牙钥匙。');
          };
          if (enroll) {
            ticket = await requestBluetoothKey(cloud, m.vehicleId, vin, signal, ios ? 'ios' : 'android', refreshGrant);
          } else {
            // Recheck a shared grant before changing the settings of an enrolled key.
            await refreshGrant(await cloudClient(cloud).getVehicles());
          }
        } catch (error) {
          if (shared && error instanceof BluetoothKeyDenied && current('key')) await disableKey();
          if (error instanceof RemoteCommandError) throw error;
          throw new Error('无法同步蓝牙钥匙，请检查网络或重新登录。');
        }
      }
      signal.throwIfAborted();
      if (!current('key')) throw new Error('蓝牙钥匙连接已取消。');
      const request = { autoUnlock: mode.autoUnlock, autoLock: mode.autoLock, vin, accountId, sessionId: operation.id };
      if (enroll) {
        if (!ticket || ticket.sharedKey !== shared) throw new Error('当前账号的蓝牙钥匙授权已变更。');
        const family = diagnosticFamily(m.vehicle?.carType) ?? diagnosticFamily(m.vehicle?.model);
        const saved = await driver.enrollKey({ ...ticket, ...request, zone, modernCar: family === 'C10' || family === 'C16' });
        if (saved.vin !== vin || saved.accountId !== accountId || saved.enabled !== true ||
            saved.autoUnlock !== mode.autoUnlock || saved.autoLock !== mode.autoLock || saved.zone !== zone) {
          throw new Error('无法确认本机已保存蓝牙钥匙。');
        }
        if (!current('key')) return;
        // Enrollment is complete even if Bluetooth is off. Only a live vehicle session can confirm a connection.
        ++revision.current;
        keyLink.current = '';
        setSession(null);
        setKey(saved);
        if (android) {
          void nativeSettings.checkBluetooth({ request: true }).then(async () => {
            if (!current('key')) return;
            const revisionAtRead = revision.current;
            const status = await driver.getPassiveKey({ vin, accountId });
            if (current('key') && revisionAtRead === revision.current) setKey({ ...status, vin, accountId });
          }).catch(() => {});
        }
        return;
      }
      const result = await driver.connectKey({ ...request, usePairedKey: true });
      if (!matches(result, { vin, accountId }) || authenticatedKeySession(result) !== operation.id ||
          !result.passiveKey?.enabled || result.passiveKey.autoUnlock !== mode.autoUnlock || result.passiveKey.autoLock !== mode.autoLock) {
        throw new Error('车辆未确认自动解闭锁设置。');
      }
      if (current('key')) {
        keyLink.current = operation.id;
        setSession(result);
        const request = ++revision.current;
        const status = await driver.getPassiveKey({ vin, accountId }).catch(() => result.passiveKey!);
        if (current('key') && request === revision.current) setKey({ ...status, vin, accountId });
      }
    } catch (error) {
      if (!enroll) await driver.disconnectKey({ sessionId: operation.id }).catch(() => {});
      if (signal.aborted) throw new Error('已取消。');
      throw error;
    } finally {
      if (connecting.current === operation) {
        connecting.current = undefined;
        setCandidates([]);
      }
    }
  }
  const enrollKey = (settings: KeySettings) => applyKey(settings, settings.zone);
  const connectKey = (mode: KeyMode) => applyKey(mode);

  async function setKeyZone(zone: KeyZone) {
    if (!current('key') || connecting.current) throw new Error('暂时无法保存感应区设置。');
    const status = await driver.setKeyZone({ vin, accountId, zone });
    if (status.enabled && (status.zone !== zone || !current('key'))) throw new Error('无法确认已保存感应区。');
    if (current('key')) {
      ++revision.current;
      setKey({ ...status, vin, accountId });
      // Reload in case a vehicle acknowledgement arrived while the preference was being saved.
      const request = revision.current;
      void driver.getPassiveKey({ vin, accountId }).then(latest => {
        if (current('key') && request === revision.current) setKey({ ...latest, vin, accountId });
      }).catch(() => {});
    }
  }

  async function disableKey(): Promise<KeyRuntime> {
    if (!current('key')) throw new Error('蓝牙钥匙不可用。');
    // 原生层关闭流程最长约 10 秒会自行兜底；这里再加一层上限，避免任何异常路径让界面永远停在「正在关闭…」。
    let timer = 0;
    const guard = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('关闭蓝牙钥匙超时，请靠近车辆后重试。')), 20000);
    });
    try {
      const status = await Promise.race([driver.disableKey({ vin, accountId }), guard]);
      if (current('key')) {
        ++revision.current;
        setSession(null);
        setKey({ ...status, vin, accountId });
      }
      return status;
    } finally { window.clearTimeout(timer); }
  }
  async function selectKeyDevice(candidateId: string) {
    const operation = connecting.current;
    if (!operation || operation.abort.signal.aborted || !current('key')) return;
    await driver.selectKeyDevice({ sessionId: operation.id, candidateId });
    if (connecting.current === operation) setCandidates([]);
  }
  function cancelKeyConnection() {
    if (!connecting.current) return;
    connecting.current.abort.abort();
    setCandidates([]);
    void driver.disconnectKey({ sessionId: connecting.current.id }).catch(() => {});
  }
  async function openRemote() {
    if (!current('remote')) throw new Error('车辆蓝牙不可用');
    const id = { vin, accountId };
    const fresh = await driver.getSession(id);
    if (!current('remote') || !matches(fresh, id) || !fresh.features.includes('remote')) throw new Error('车辆蓝牙未连接');
    return driver.openControl({ ...id, feature: 'remote' });
  }
  async function setLock(locked: boolean) {
    if (!current('key') || !keySession) throw new Error('蓝牙钥匙未认证');
    const id = { vin, accountId };
    const result = await driver.setLock({ ...id, sessionId: keySession, locked });
    if (!current('key') || result.sessionId !== keySession || result.vin !== vin || result.accountId !== accountId || result.locked !== locked) {
      throw new Error('车辆未确认蓝牙操作。');
    }
    setSession(previous => previous?.sessionId === keySession ? { ...previous, locked } : previous);
    return locked;
  }
  const straightAvailable = native && ios && keyLive && allowed;
  async function straightMobileControl(): Promise<MobileControlTicket | undefined> {
    try {
      const cloud = await loadCloudSession(false, {});
      if (!cloud || cloud.account.userId !== accountId) return undefined;
      const refreshGrant = async (vehicles: Vehicle[]) => {
        const list = ['cloud', 'vehicles', cloud.deviceId, accountId];
        await queries.cancelQueries({ queryKey: list, exact: true });
        await rememberCloudVehicles(cloud, vehicles);
        queries.setQueryData(list, vehicles);
      };
      // 官方座舱认证使用 syncBluetoothKeys 下发的 mobileControl 证书；离线时沿用本机已保存证书。
      const ticket = await requestBluetoothKey(cloud, m.vehicleId, vin, new AbortController().signal,
        ios ? 'ios' : 'android', refreshGrant);
      return ticket.mobileControl;
    } catch {
      return undefined;
    }
  }
  async function prepareStraight() {
    if (!current('key') || !ios) throw new Error('请在 iOS 真机并确保蓝牙钥匙已同步后再使用直进直出。');
    setStraightStatus({ state: 'preparing', step: 0 });
    try {
      const mobileControl = await straightMobileControl();
      if (!current('key')) throw new Error('车辆蓝牙不可用');
      await driver.prepareStraightMove({ vin, accountId, ...(mobileControl ? { mobileControl } : {}) });
      if (current('key') && !document.hidden) setStraightStatus(await driver.getStraightMoveState({ vin, accountId }));
    } catch (error) {
      const message = error instanceof Error ? error.message : '无法准备直进直出';
      setStraightStatus({ state: 'failed', message });
      throw error;
    }
  }
  async function startStraight(direction: 'forward' | 'reverse') {
    if (!current('key') || !ios) throw new Error('车辆蓝牙不可用');
    const status = await driver.startStraightMove({ vin, accountId, direction });
    if (mounted.current) setStraightStatus(status);
  }
  async function stopStraight() {
    // 紧急制动不得依赖 keyLive 等状态判断：只要会话还在，就必须把 order 3 送到车端。
    if (!ios) return;
    const status = await driver.stopStraightMove({ vin, accountId }).catch(() => undefined);
    if (status && mounted.current) setStraightStatus(status);
  }
  async function resumeStraight() {
    if (!current('key') || !ios) throw new Error('车辆蓝牙不可用');
    const status = await driver.resumeStraightMove({ vin, accountId });
    if (mounted.current) setStraightStatus(status);
  }
  async function closeStraight() {
    if (!ios) return;
    await driver.closeStraightMove({ vin, accountId }).catch(() => undefined);
    if (mounted.current) setStraightStatus({ state: 'idle' });
  }
  const straightStatusLabel = !straightAvailable ? keyIssue ? '请先同步蓝牙证书' : '不可用' :
    ({ idle: '未连接', preparing: '准备中', ready: '已就绪', moving: '控制中',
       paused: '已暂停', failed: '连接失败' } as const)[straightStatus.state];
  return { allowed, demo, live, shared, keyIssue, keyLive, keySession, connected, supports, connect, openRemote,
    enrollKey, connectKey, disableKey, setKeyZone, keyConfig, selectKeyDevice, cancelKeyConnection, candidates, setLock,
    straightAvailable, straightStatus, straightStatusLabel, prepareStraight, startStraight, stopStraight, resumeStraight, closeStraight,
    keyDiagnostic, keyEvent,
    locked: keySession ? verified?.locked ?? null : null,
    label: demo ? '演示模式' : connected ? '蓝牙已连接' :
      keyConfig?.pending ? keyConfig.running === false ? '等待蓝牙就绪' : '等待靠近车辆' : '蓝牙未连接',
  };
}

export type VehicleBluetooth = ReturnType<typeof useVehicleBluetooth>;
