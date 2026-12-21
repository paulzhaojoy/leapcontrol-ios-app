import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Capacitor } from '@capacitor/core';
import widgetPalette from '../../data/widgetPalette.json';
import { useMatch, useNavigate, useSearchParams } from 'react-router-dom';
import { Row, Section, Seg, Sheet, Switch, stamp, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { ControlNotice } from './commands';
import { useVehicleControls } from './controls';
import { widgetBridge } from '../../platform/widgets';
import type { WidgetControlRequest } from '../../platform/widgets';
import { hasSurfacePin, removeSurfacePin, saveSurfacePin, surfacePinQueryKey, validOperationPin } from '../../platform/operationAuth';
import type { ControlSurface } from '../../platform/operationAuth';
import { RemoteCommandError } from '../../data/cloud/remote';
import { vehicleCredentialsRejected } from '../../data/cloud/LiveClient';
import { SentryIndicator } from './Sentry';
import { ChildPageLink } from '../../ui/pageNavigation';
import { SettingsPage } from '../settings/SettingsPage';
import { DemoRoads } from './DemoRoads';
import { AmapView, homeMapAnchor } from './AmapView';
import { mapPoint } from './mapPoint';
import { widgetMapSnapshot } from './widgetMap';
import { useAmapKey } from './AmapKey';

type WidgetSize = 'small' | 'medium' | 'large';
function useWidgetData() {
  const model = useModelContext();
  const commands = useVehicleControls();
  const current = model.current;
  const range = current.range;
  const state = model.expired ? '会话失效' : model.scenario === 'offline' ? (model.simulated ? '离线' : '车况读取失败') : current.driving ? '行驶中' :
    model.scenario === 'stale' ? '数据过期' : current.driving === false ? '已驻车' : '状态未知';
  const controls = [
    { id: 'lock', icon: commands.locked === false ? 'lock' : 'unlock', label: commands.locked === false ? '上锁' : '解锁', title: commands.lockTitle, invoke: commands.lock, enabled: !commands.reason('lock'), active: commands.locked === false },
    { id: 'climate', icon: 'fan', label: '空调', title: commands.climateTitle, invoke: commands.toggleClimate, enabled: !commands.reason('climate'), active: commands.climateOn },
    { id: 'trunk', icon: commands.trunk ? 'tailgateOpen' : 'tailgate', label: '后备箱', title: commands.trunkTitle, invoke: commands.toggleTrunk, enabled: !commands.reason('trunk'), active: commands.trunk === true },
    { id: 'find', icon: 'find', label: '寻车', title: '鸣笛寻车', invoke: commands.find, enabled: !commands.reason('find'), active: false },
  ] as const;
  const rangeLabel = current.rangeLabel === '续航' ? '剩余续航' : current.rangeLabel;
  const power = current.charging === 'charging' && current.power !== null ? value(current.power, 1) + ' kW' : '';
  return { model, current, commands, controls, range, state, rangeLabel, power };
}
const widgetVehicle = (model: ReturnType<typeof useModelContext>) => model.mode === 'cloud' ? model.cloudKey : model.mode + ':' + model.vehicleId;
const widgetDirectScope = (model: ReturnType<typeof useModelContext>) =>
  model.mode === 'cloud' && !model.expired ? model.operationScope : '';

function useSurfacePin(surface: ControlSurface, scope: string) {
  return useQuery({ queryKey: surfacePinQueryKey(surface, scope), queryFn: () => hasSurfacePin(surface, scope), enabled: !!scope });
}

export function PublishWidget() {
  const { current, range, state, model, commands, controls, rangeLabel, power } = useWidgetData();
  const pin = useSurfacePin('widget', widgetDirectScope(model));
  const direct = !!model.vehicle?.vin && !!widgetDirectScope(model) && pin.data === true;
  const location = current.location;
  const point = model.booted && model.vehicle && !model.expired && !model.simulated && model.canSee('location')
    && location && location.coordinate !== 'unknown' && ['android', 'ios'].includes(Capacitor.getPlatform())
    ? mapPoint(location) : null;
  const { data: installed } = useQuery({
    queryKey: ['large-widget-installed'], queryFn: widgetBridge.hasLargeWidget, enabled: !!point,
    refetchInterval: 60000, refetchOnWindowFocus: 'always', retry: false,
  });
  const { appleMaps, ready: mapReady } = useAmapKey(!!point && !!installed);
  const lat = Number(point?.lat.toFixed(4)), lon = Number(point?.lon.toFixed(4));
  const canMap = !!point && !!installed && mapReady && Number.isFinite(lat) && Number.isFinite(lon);
  const { data: mapImage } = useQuery({
    queryKey: ['widget-map', widgetVehicle(model), lat, lon, appleMaps, model.colorScheme],
    queryFn: () => widgetMapSnapshot(lat, lon, appleMaps, model.colorScheme === 'dark'),
    enabled: canMap, staleTime: 600000, gcTime: 0, retry: 1,
  });
  const summary = model.vehicle && !model.expired ? {
    vehicle: widgetVehicle(model),
    vehicleName: model.name,
    ...(direct && { directTarget: JSON.stringify([model.profileScope, model.vehicleId, model.vehicle.vin]),
      directActions: {
        lock: controls[0].enabled && commands.locked !== null ? commands.locked ? 'widget-unlock' : 'widget-lock' : '',
        climate: controls[1].enabled && commands.climateOn !== null ? commands.climateOn ? 'widget-climate-off' : 'widget-climate-on' : '',
        trunk: controls[2].enabled && commands.trunk !== null ? commands.trunk ? 'widget-trunk-close' : 'widget-trunk-open' : '',
        find: controls[3].enabled ? 'widget-find' : '',
      } }),
    soc: value(current.soc) + (current.soc !== null ? '%' : ''),
    range: value(range) + ' km', rangeLabel,
    fuel: current.powertrain === 'reev' ? value(current.fuel) + (current.fuel !== null ? '%' : '') : '',
    state, sentry: commands.sentryActive, charging: commands.chargeLabel, chargeStatus: current.charging, power,
    inside: value(current.inside, 1) + '℃', locked: commands.locked === null ? '锁状态未知' : commands.locked ? '已锁' : '未锁',
    odometer: model.canSee('mileage') ? (current.odometer?.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) ?? '—') + ' km' : '',
    ...(canMap && mapImage && { mapImage, mapSource: appleMaps ? 'Apple 地图' : '高德地图' }),
    canLocate: model.canSee('location'),
    colorScheme: model.colorScheme, climateOn: !!commands.climateOn, trunkOpen: commands.trunk === true,
    lockAction: controls[0].label, climateAction: controls[1].label, trunkAction: controls[2].label, findAction: controls[3].label,
    simulated: model.simulated, canLock: controls[0].enabled, canControl: controls[1].enabled,
    canTrunk: controls[2].enabled, canFind: controls[3].enabled,
  } : null;
  const serialized = JSON.stringify(summary);
  const ready = model.booted && commands.demoControlsReady && (!summary || model.simulated || model.mode === 'ha' || model.controlStateReady || model.scenario === 'offline');
  useEffect(() => {
    if (!ready) return;
    const next = JSON.parse(serialized) as typeof summary;
    if (next) void widgetBridge.update(next); else void widgetBridge.clear();
  }, [ready, serialized]);
  return null;
}

function SurfaceControlSettings({ scope, surface, shortcutsTo }: { scope: string; surface: ControlSurface; shortcutsTo?: string }) {
  const model = useModelContext();
  const qc = useQueryClient();
  const widget = surface === 'widget';
  const { data: enabled, isError } = useSurfacePin(surface, scope);
  const support = useQuery({ queryKey: ['widget-direct-available'], queryFn: widgetBridge.directAvailable, enabled: widget && !!scope, staleTime: Infinity });
  const supported = !widget || support.data === true;
  const ios = Capacitor.getPlatform() === 'ios';
  const shortcutTitle = ios ? '控制中心' : '快捷方式';
  const label = widget ? '小组件免密码控车' : shortcutTitle + '免密码控车';
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const active = useRef<AbortController>();
  const canEnable = !!scope && supported && enabled !== undefined && !isError;
  useEffect(() => () => { active.current?.abort(); }, []);
  async function change(save: boolean) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNote('');
    try {
      if (save) {
        const verify = async (force: boolean) => {
          const client = await model.controlClient(force);
          controller.signal.throwIfAborted();
          await client.verifyOperationPin(model.vehicleId, model.vehicle!.vin, pin, controller.signal);
        };
        await verify(false).catch(error => {
          controller.signal.throwIfAborted();
          if (vehicleCredentialsRejected(error)) return verify(true);
          throw error;
        });
        controller.signal.throwIfAborted();
        await saveSurfacePin(surface, scope, pin);
      } else await removeSurfacePin(surface, scope);
      qc.setQueryData(surfacePinQueryKey(surface, scope), save);
      setPin('');
      setEditing(false);
    } catch (error) {
      if (!controller.signal.aborted) setNote(error instanceof RemoteCommandError || vehicleCredentialsRejected(error)
        ? error.message : '无法更新控车设置，请重试。');
    } finally {
      active.current = undefined;
      setBusy(false);
    }
  }
  const detail = !scope ? '登录零跑账号并选择车辆后可开启。' :
    isError || widget && support.isError ? '无法读取控车设置。' :
    widget && support.data === false ? '当前系统版本的桌面卡片会打开 App。' :
    widget ? '仅对本车的桌面小、中、大卡片生效。' :
    ios ? '此设置同时用于本车的控制中心和快捷指令。' : '仅对本车的系统快捷设置磁贴生效。';
  return <Section title={widget ? '桌面控车' : shortcutTitle}>
    <Row list icon="doorLock" title={widget ? '免密码控车' : label} sub={detail}
      right={<Switch checked={enabled === true && supported} label={label}
        disabled={busy || !canEnable} action={() => { setNote(''); if (enabled) void change(false); else setEditing(true); }} />} />
    {shortcutsTo && <Row list icon="gear" title={ios ? '添加控制到控制中心' : '配置快捷方式'} to={shortcutsTo} />}
    {!editing && note && <p className="tiny muted" role="status">{note}</p>}
    {editing && <Sheet title={'开启' + label} swipeToClose={!busy} close={() => {
      if (!busy) { setEditing(false); setPin(''); setNote(''); }
    }} showClose>
      <form onSubmit={event => { event.preventDefault(); if (validOperationPin(pin)) void change(true); }}>
        <p className="confirm-desc">{widget
          ? '验证一次车辆操作密码。开启后，在已解锁的设备上点按桌面按钮即可发送指令，请留意误触。'
          : '验证一次车辆操作密码。开启后，通过本车的' + (ios ? '控制中心或快捷指令' : '快捷方式') + '控车时，确认操作即可发送。'}</p>
        <label className="field">车辆操作密码<input aria-label="车辆操作密码" type="password" inputMode="numeric" autoComplete="off" maxLength={6}
          value={pin} disabled={busy} onChange={event => setPin(event.target.value.replace(/\D/g, ''))} /></label>
        {note && <p className="tiny muted" role="status">{note}</p>}
        <button type="submit" className="btn primary" disabled={busy || !validOperationPin(pin)}>{busy ? '正在验证…' : '验证并开启'}</button>
      </form>
    </Sheet>}
  </Section>;
}

export function WidgetAction() {
  const { controls, model, commands } = useWidgetData();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const handled = useRef(false);
  const kind = params.get('action');
  const intent = controls.find(c => c.id === kind);
  useEffect(() => {
    if (handled.current || !model.booted || !model.vehicle || !commands.demoControlsReady) return;
    if (model.mode === 'cloud' && !model.expired && !model.controlStateReady && model.scenario !== 'offline') return;
    handled.current = true;
    navigate('/home', { replace: true });
    if (commands.command || commands.step) return;
    // The launcher promises unlock even if the lock state changed since it was opened.
    if (kind === 'unlock') {
      const blocked = commands.reason('lock');
      if (blocked) model.setToast(blocked[0]);
      else if (commands.locked == null) model.setToast('车门锁状态未知，请刷新车况。');
      else if (!commands.locked) model.setToast('车门已解锁');
      else commands.setDoorLock(false);
      return;
    }
    if (intent?.enabled) intent.invoke();
    else if (intent) model.setToast('当前状态无法执行该控车操作。');
  }, [model, commands, kind, intent, navigate]);
  return <p className="loading">正在打开车辆…</p>;
}

export function WidgetControl({ request }: { request: WidgetControlRequest }) {
  const { controls, model, commands } = useWidgetData();
  const intent = controls.find(control => control.id === request.action);
  const waiting = !model.booted || !commands.demoControlsReady || model.mode === 'cloud' && !!model.vehicle && !model.expired &&
    !model.controlStateReady && model.scenario !== 'offline';
  const [showProgress, setShowProgress] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setShowProgress(true), 800);
    return () => clearTimeout(timer);
  }, [waiting]);
  const error = waiting ? '' : model.expired || !model.vehicle ? '请打开 LeapMore 登录并同步车况。' :
    request.vehicle !== widgetVehicle(model) ? '桌面卡片里的车辆已切换，请打开 LeapMore 更新卡片。' :
    !intent?.enabled ? commands.reason(intent?.id ?? 'find')?.[0] ?? '当前状态无法执行该控车操作。' : '';
  const started = useRef(false);
  useEffect(() => {
    if (started.current || waiting || error || !intent) return;
    started.current = true;
    intent.invoke();
  }, [waiting, error, intent]);
  if (started.current || !waiting && !error) return commands.step === 'confirmed' ? <PublishWidget /> : null;
  if (waiting && !showProgress) return null;
  return <Sheet title="桌面控车" close={widgetBridge.closeControl} showClose>
    <p className="confirm-desc" role="status">{error || '正在读取车况…'}</p>
  </Sheet>;
}

const widgetSteps = {
  ios: [
    ['编辑主屏幕', '长按主屏幕空白处，轻点「编辑」或左上角的加号，然后选择「添加小组件」。'],
    ['选择 LeapMore', '搜索 LeapMore，左右滑动选择小号、中号或大号。'],
    ['添加小组件', '轻点「添加小组件」，拖到合适的位置后轻点「完成」。'],
  ],
  android: [
    ['打开小组件列表', '长按桌面空白处，选择「小组件」或「桌面工具」。'],
    ['放置卡片', '找到 LeapMore，长按想要的尺寸，拖到桌面。'],
    ['调整宽度', '五列桌面可直接选 5×2 或 5×4。也可以长按中号或大号卡片，拖动边缘调整宽度。'],
  ],
};

function WidgetLocation() {
  const model = useModelContext();
  const location = model.current.location;
  const point = location && location.coordinate !== 'unknown' ? mapPoint(location) : null;
  const demo = model.simulated && !!point;
  const updated = model.scenario === 'offline' ? '缓存位置' : model.scenario === 'stale' ? '数据过期' :
    demo ? '2 分钟前' : location?.at ? stamp(location.at) : '暂无定位';
  return <ChildPageLink to="/location" className="widget-map" aria-label="查看车辆位置">
    {demo ? <DemoRoads /> : point && <div className="home-mini-map"><AmapView lat={point.lat} lon={point.lon} height="100%" preview /></div>}
    {point && <span className="map-pin" style={demo ? { left: '55%', top: '38%' } : { left: homeMapAnchor.x * 100 + '%', top: homeMapAnchor.y * 100 + '%' }}>
      <Icon name="carFill" size={14} /></span>}
    <span className="widget-map-label"><b>{demo ? '世纪公园' : '车辆位置'}<Icon name="chevron" size={10} /></b><small>{updated}</small></span>
  </ChildPageLink>;
}

export function WidgetPreview() {
  const platform = Capacitor.getPlatform();
  const phone = platform === 'android' || (platform === 'web' && /Android/i.test(navigator.userAgent)) ? 'android' : 'ios';
  const title = platform === 'ios' ? '桌面卡片与控制中心' : '桌面卡片与快捷方式';
  const [size, setSize] = useState<WidgetSize>('medium');
  const navigate = useNavigate();
  const qc = useQueryClient();
  async function pin() {
    if (!await widgetBridge.pin(size, size === 'small' ? 2 : width)) return navigate('/widgets/guide');
    // Recheck placement after the system's confirmation sheet closes.
    window.setTimeout(() => void qc.invalidateQueries({ queryKey: ['large-widget-installed'] }), 4000);
  }
  const [width, setWidth] = useState<4 | 5>(4);
  const [params] = useSearchParams();
  const guide = useMatch('/widgets/guide');
  const { current, range, state, model, commands, controls, rangeLabel, power } = useWidgetData();
  const colors = Object.fromEntries(Object.entries(widgetPalette[model.colorScheme]).map(([role, color]) => ['--widget-' + role, color]));
  const fromMine = params.get('from') === 'mine';
  const scope = widgetDirectScope(model);
  if (guide) return <SettingsPage title="添加到桌面" parent={title} back="/widgets" className="widget-guide">
    <ol>{widgetSteps[phone].map(([title, text], index) =>
      <li key={title}><span>{index + 1}</span><div><b>{title}</b><p>{text}</p></div></li>)}</ol>
  </SettingsPage>;
  const columns = phone === 'android' ? width : 4;
  const large = size === 'large';
  const soc = value(current.soc) + (current.soc === null ? '' : '%');
  const fuel = value(current.fuel) + (current.fuel === null ? '' : '%');
  const available = !model.expired && model.scenario !== 'offline' && model.scenario !== 'stale';
  return <SettingsPage title={title} back={fromMine ? '/mine' : '/home'} parent={fromMine ? '我的' : '首页'} className="widget-page">
    <ControlNotice />
    <figure className="widget-desktop" data-phone={phone} data-columns={size === 'small' ? 2 : columns}>
      <section className={'widget widget-' + size} style={colors as CSSProperties} aria-label="桌面预览">
        <header className="widget-head">
          <div className="widget-vehicle"><b>{model.name}</b></div>
          <div className="widget-state" data-stale={!available || undefined}>
            {commands.sentryActive && <SentryIndicator />}<span>{state}</span>
          </div>
        </header>
        <div className="widget-main">
          <div className="widget-range">
            <div className="widget-stat"><span>{rangeLabel}</span><strong className="num">{value(range)}<small> km</small></strong></div>
            <div className="widget-telemetry">
              <div className="widget-levels">
                <span className="widget-energy widget-level battery" aria-label={'电量 ' + soc}>
                  <i><i style={{ width: Math.max(0, Math.min(100, current.soc ?? 0)) + '%' }} /></i><b>{soc}</b>
                </span>
                {large && current.powertrain === 'reev' && <span className="widget-level fuel" aria-label={'油量 ' + fuel}>
                  <Icon name="fuel" size={16} /><b>{fuel}</b></span>}
              </div>
              <span className="widget-charge-state" data-status={current.charging}>
                {size !== 'small' && <Icon name={current.charging === 'charging' ? 'bolt' : 'plug'} size={13} />}
                {power || commands.chargeLabel}
              </span>
            </div>
          </div>
          {large && model.canSee('location') && <WidgetLocation />}
        </div>
        {large && <dl className="widget-metrics">
          <div><dt>车门</dt><dd>{commands.locked === null ? '—' : commands.locked ? '已锁' : '未锁'}</dd></div>
          <div><dt>车内温度</dt><dd>{current.inside ?? '—'} <small>°C</small></dd></div>
          {model.canSee('mileage') && <div><dt>总里程</dt><dd>
            {current.odometer?.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) ?? '—'} <small>km</small>
          </dd></div>}
        </dl>}
        <div className="widget-actions" role="group" aria-label="快捷控车">{(size === 'small' ? controls.slice(0, 2) : controls).map(c =>
          <button key={c.id} className={'widget-action' + (c.active ? ' on' : '')} disabled={!c.enabled} onClick={c.invoke} aria-label={c.title}>
            <Icon name={c.icon} size={18} /><span>{c.label}</span></button>)}</div>
      </section>
      <figcaption>LeapMore</figcaption>
    </figure>
    <div className="widget-picker" role="group" aria-label="卡片尺寸">
      {([['small','小号','2×2'], ['medium','中号',columns + '×2'], ['large','大号',columns + '×4']] as const).map(([id, label, dimensions]) =>
        <button type="button" key={id} aria-pressed={size === id} onClick={() => setSize(id)}>{label}<small>{dimensions}</small></button>)}
    </div>
    {phone === 'android' && size !== 'small' && <div className="widget-columns">桌面宽度
      <Seg current={width} options={[[4, '4 列'], [5, '5 列']]} choose={setWidth} label="桌面宽度" /></div>}
    {platform === 'android' && <button type="button" className="btn accent widget-pin" onClick={pin}>
      添加 {size === 'small' ? '2×2' : columns + (large ? '×4' : '×2')} 到桌面
    </button>}
    <SurfaceControlSettings key={'widget:' + scope} surface="widget" scope={scope} />
    {(platform === 'ios' || platform === 'android') &&
      <SurfaceControlSettings key={'shortcut:' + scope} surface="shortcut" scope={scope} shortcutsTo={'/quick-controls?from=widgets' + (fromMine ? '&entry=mine' : '')} />}
    <Row list icon="layout" title={platform === 'android' ? '手动添加指南' : '添加到桌面'} to="/widgets/guide" keepOrigin />
  </SettingsPage>;
}
