import { useId, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { useSetting } from '../../data/preferences';
import { Hint, Row, Section, Seg, Sheet, Switch } from '../../ui/components';
import { BluetoothKeyWarning } from './BluetoothKeyWarning';
import type { KeyMode, KeySettings, VehicleBluetooth } from './vehicleBluetooth';

const zones = [['default', '默认'], ['near', '近'], ['far', '远']] as const;
const initial: { enabled?: boolean; settings: KeySettings } = {
  settings: { autoUnlock: true, autoLock: true, zone: 'default' },
};
const methods = [
  { label: '自动解锁和闭锁', autoUnlock: true, autoLock: true },
  { label: '仅自动解锁', autoUnlock: true, autoLock: false },
  { label: '仅自动闭锁', autoUnlock: false, autoLock: true },
  { label: '关闭自动解闭锁', autoUnlock: false, autoLock: false },
] as const;

export function BluetoothKeyCard({ bluetooth, scope, compact }: { bluetooth: VehicleBluetooth; scope: string; compact?: boolean }) {
  const [sheet, show] = useState<'method' | 'zone' | 'pair' | 'disable'>();
  const [choice, choose] = useState<KeyMode>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const methodGroup = useId();
  const storageKey = (bluetooth.demo ? 'demo-bluetooth-key:' : 'bluetooth-key:') + scope;
  const [preference, setPreference] = useSetting(storageKey, initial);
  const platform = Capacitor.getPlatform();
  const android = platform === 'android';
  const diagnosticAvailable = (android || platform === 'ios') && Capacitor.isPluginAvailable('LeapSettings');
  const canConfigure = bluetooth.demo || bluetooth.keyLive;
  const loading = bluetooth.keyLive && bluetooth.keyConfig === null;
  const enabled = canConfigure && (bluetooth.demo ? preference.enabled ?? true : bluetooth.keyConfig?.enabled === true);
  const pending = enabled && bluetooth.keyConfig?.pending === true && !bluetooth.keySession;
  const firstDiscovery = pending && bluetooth.keyConfig?.firstDiscovery === true;
  const settings = bluetooth.keyConfig?.enabled
    ? { autoUnlock: bluetooth.keyConfig.autoUnlock === true, autoLock: bluetooth.keyConfig.autoLock === true,
        zone: bluetooth.keyConfig.zone ?? preference.settings.zone }
    : preference.settings;
  const selected = !bluetooth.demo && choice ? choice : settings;
  const method = methods.find(option => option.autoUnlock === settings.autoUnlock && option.autoLock === settings.autoLock);
  const operation = settings.autoUnlock ? '自动解锁' : '自动闭锁';
  const automatic = settings.autoUnlock || settings.autoLock;
  const zoneLabel = zones.find(([value]) => value === settings.zone)?.[1];
  const zonePending = enabled && bluetooth.keyConfig?.zonePending === true;

  function updateSettings(changes: Partial<KeySettings>) {
    setPreference(previous => ({ ...previous, settings: { ...previous.settings, ...changes } }));
  }

  function editMethod() {
    setNotice('');
    choose(settings);
    show('method');
  }

  async function saveZone(zone: KeySettings['zone']) {
    if (busy || zone === settings.zone) return;
    setBusy(true);
    setNotice('');
    try {
      if (bluetooth.keyLive) await bluetooth.setKeyZone(zone);
      updateSettings({ zone });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '无法保存感应区设置。');
    } finally { setBusy(false); }
  }

  async function apply(mode: KeyMode, enroll = false) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      if (enroll) await bluetooth.enrollKey({ ...mode, zone: settings.zone });
      else await bluetooth.connectKey(mode);
      updateSettings({ autoUnlock: mode.autoUnlock, autoLock: mode.autoLock });
      show(undefined);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : enroll ? '无法开通蓝牙钥匙。' : '车辆未确认解闭锁方式。');
    } finally { setBusy(false); }
  }

  async function disable() {
    if (busy) return;
    setBusy(true);
    try {
      if (automatic && !pending && bluetooth.keySession) {
        try { await bluetooth.connectKey({ autoUnlock: false, autoLock: false }); }
        catch { /* 车端不可达时仍继续关闭本机，原生层会尝试同步关闭配置。 */ }
      }
      const status = await bluetooth.disableKey();
      show(undefined);
      setNotice(status?.carConfirmed === true ? '' : '已停用本机蓝牙钥匙。车辆未确认关闭设置，请靠近车辆后重试。');
    } catch (error) { setNotice(error instanceof Error ? error.message : '无法停用本机蓝牙钥匙。'); }
    finally { setBusy(false); }
  }

  function toggle() {
    if (bluetooth.demo) setPreference(previous => ({ ...previous, enabled: !enabled }));
    else if (enabled) { setNotice(''); show('disable'); }
    else editMethod();
  }

  function close() {
    // 「关闭蓝牙钥匙」进行中仍允许退出弹窗（后台会继续完成或超时报错），避免被锁死在「正在关闭…」。
    if (busy && sheet !== 'disable') return;
    setNotice('');
    show(undefined);
  }

  const toggleKey = <Switch checked={enabled} disabled={!canConfigure || busy || loading} label="蓝牙钥匙" action={toggle} />;
  if (compact && bluetooth.demo) return <div className="demo-key-options">
    <div>蓝牙钥匙{toggleKey}</div>
    <fieldset disabled={!enabled}><legend>解闭锁方式</legend>
      <div className="seg" role="group" aria-label="解闭锁方式">
        {methods.map(({ autoUnlock, autoLock, label }) =>
          <button type="button" key={label} aria-pressed={method?.label === label}
            onClick={() => updateSettings({ autoUnlock, autoLock })}>{label}</button>)}
      </div>
    </fieldset>
    <fieldset><legend>感应区设置</legend>
      <Seg label="感应区" options={zones} current={settings.zone} choose={zone => updateSettings({ zone })} />
    </fieldset>
  </div>;
  return <Section className="bluetooth-key-card" title={<>蓝牙钥匙{toggleKey}</>}>
    {!bluetooth.demo && bluetooth.keyDiagnostic && !bluetooth.connected && <div className="bt-diagnostic" role="status">
      <strong>蓝牙诊断（长按可复制，发给开发者）：</strong>
      <span>{bluetooth.keyDiagnostic}</span>
    </div>}
    {!bluetooth.demo && bluetooth.keyEvent && <Hint icon="signal"><span role="status">{bluetooth.keyEvent}</span></Hint>}
    {firstDiscovery && <Row icon="bluetooth" title="手动选择本车蓝牙" disabled={busy} onClick={() => {
      show('pair');
      void apply(settings);
    }} />}
    {enabled && diagnosticAvailable && <BluetoothKeyWarning android={android} operation={automatic ? operation : '蓝牙钥匙'}
      waitingForRuntime={!bluetooth.demo && (automatic || pending) && bluetooth.keyConfig?.running === false} />}
    <Row icon="key" title="解闭锁方式" label="解闭锁方式" right={canConfigure ? method?.label : undefined}
      disabled={!canConfigure || busy || loading || (bluetooth.demo && !enabled)} onClick={editMethod} />
    <Row icon="signal" title="感应区设置" label="感应区设置" right={zonePending ? zoneLabel + ' · 待生效' : zoneLabel}
      disabled={busy} onClick={() => { setNotice(''); show('zone'); }} />
    {notice && !sheet && <Hint kind="warn" icon="alert"><span role="status">{notice}</span></Hint>}
    {!canConfigure && bluetooth.shared && bluetooth.keyIssue && <Hint kind="warn" icon="alert">{bluetooth.keyIssue}</Hint>}
    {sheet === 'disable' && <Sheet title="关闭蓝牙钥匙" close={close} showClose>
      <p className="control-help">{pending ? '将移除本机已保存的钥匙，并停止等待车辆连接。' :
        bluetooth.keySession && automatic ? '将关闭自动解闭锁，并移除本机钥匙。' : '将移除本机的蓝牙钥匙。'}</p>
      <button type="button" className="btn accent" disabled={busy} onClick={() => void disable()}>{busy ? '正在关闭…' : '关闭蓝牙钥匙'}</button>
      {notice && <p className="control-help" role="status">{notice}</p>}
    </Sheet>}
    {sheet === 'pair' && <Sheet title="选择车辆蓝牙" close={close} showClose>
      {bluetooth.candidates.length > 0 ? <>
        <p className="control-help">请选择本车的蓝牙设备。认证成功后会记住该设备。</p>
        {bluetooth.candidates.map(candidate => <Row key={candidate.id} icon="bluetooth" title={candidate.name} sub={candidate.id.slice(-6)}
          onClick={() => void bluetooth.selectKeyDevice(candidate.id).catch(() => setNotice('蓝牙设备列表已失效，请重试。'))} />)}
      </> : busy && <p className="control-help">正在查找本车蓝牙，请保持手机靠近车辆。</p>}
      {busy ? <button type="button" className="btn secondary" onClick={bluetooth.cancelKeyConnection}>取消连接</button>
        : <button type="button" className="btn accent" onClick={() => void apply(settings)}>重新连接</button>}
      {notice && <p className="control-help" role="status">{notice}</p>}
    </Sheet>}
    {sheet === 'method' && <Sheet title="解闭锁方式" close={close} showClose>
      <div role="group" aria-label="选择解闭锁方式">
        {methods.map(option => <label key={option.label} className="bluetooth-key-setting">
          <strong>{option.label}</strong>
          <input type="radio" name={methodGroup} aria-label={option.label} disabled={busy}
            checked={option.autoUnlock === selected.autoUnlock && option.autoLock === selected.autoLock}
            onChange={() => {
              const { autoUnlock, autoLock } = option;
              if (bluetooth.demo) updateSettings({ autoUnlock, autoLock });
              else choose({ autoUnlock, autoLock });
            }} />
        </label>)}
      </div>
      {!bluetooth.demo && choice && <>
        <button type="button" className="btn accent" disabled={busy} onClick={() => void apply(choice, !enabled || pending)}>
          {busy ? !enabled || pending ? '正在同步钥匙…' : '正在等待车辆确认…' :
            pending ? '保存设置' : enabled ? '应用到车辆' : '开通蓝牙钥匙'}
        </button>
        {busy && <button type="button" className="btn secondary" onClick={bluetooth.cancelKeyConnection}>取消</button>}
        {notice && <p className="control-help" role="status">{notice}</p>}
        {enabled && notice && !busy && <button type="button" className="btn secondary" onClick={() => void apply(choice, true)}>重新同步钥匙</button>}
      </>}
    </Sheet>}
    {sheet === 'zone' && <Sheet title="感应区设置" close={close} showClose>
      <Seg label="感应区" options={zones} current={settings.zone} disabled={busy} choose={zone => void saveZone(zone)} />
      {notice && <p className="control-help" role="status">{notice}</p>}
    </Sheet>}
  </Section>;
}
