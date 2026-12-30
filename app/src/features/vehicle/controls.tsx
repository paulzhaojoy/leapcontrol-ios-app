import { climateFanLevel, validClimate, seats, seatFolded, seatInfo, seatReading, type FridgePosition, type SeatLevels, type SeatPosition, type SeatFeature } from '../../data/cabin';
import { readSetting, saveSetting } from '../../data/localDatabase';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useModelContext } from '../context';
import { useLiveSentry } from './useLiveSentry';
import { useCommands, type CabinCommand } from './commands';
import { Capacitor } from '@capacitor/core';
import { App as NativeApp } from '@capacitor/app';
import { widgetBridge } from '../../platform/widgets';
import { Sheet } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import type { IconName } from '../../ui/Icon';
import { presetSeats, type PreparationPreset } from '../../data/cloud/preparation';
import type { CabinHeater, ClimateMode, RemoteCommand } from '../../data/cloud/remote';
import { reportedWindowPosition, weekdays } from '../../data/cloud/remote';
import { supportsWindowModes, type WindowTarget } from '../../data/cloud/windowControl';
import './comfort.css';

import { availableClimatePresets, climatePresets as presets, findClimatePreset, quickClimatePreset } from '../../data/cloud/climatePresets';
export { presets };
type Climate = { on: boolean; temp: number; mode: ClimateMode; fan: number; seat: number; vent: number; preset: string };
const windowChoices = ['closed', 'vent', 'half', 'full'] as const;
const windows = {
  closed: { status: '全关', command: '关闭车窗', icon: 'sideWindow' },
  vent: { label: '微开', status: '微开', command: '车窗通风', icon: 'sideWindowVent' },
  half: { label: '半开', status: '半开', command: '车窗半开', icon: 'sideWindowHalf' },
  full: { label: '全开', status: '全开', command: '车窗全开', icon: 'sideWindowFull' },
  open: { status: '未关，开度未知', icon: 'sideWindowOpen' },
  unknown: { status: '车窗状态未知', icon: 'sideWindowOpen' },
} as const;
const initial = {
  locked: true, trunk: false, window: 'closed' as WindowTarget, shade: false,
  climate: { on: false, temp: 18, mode: 'cool', fan: 2, seat: 0, vent: 0, preset: '' } as Climate,
  copilot: { seat: 0, vent: 0 }, seatLevels: {} as SeatLevels, sentry: false, steeringHeat: false, mirrorHeat: false,
  limit: 90, health: true, schedule: false, start: '22:00', end: '06:00', days: weekdays,
};
export const chargeLabels = { unplugged: '未插枪', plugged: '已插枪', charging: '充电中', done: '充电完成', unknown: '状态未知' } as const;
const demoPlugStates = ['unplugged', 'plugged', 'charging', 'done', 'stopped'] as const;
export const demoPlugLabels = { ...chargeLabels, stopped: '充电已停止' };
export function useDemoPlug() {
  const m = useModelContext();
  const { settings } = useVehicleControls();
  function choose(value: string) {
    const charging = demoPlugStates.find(state => state === value);
    if (!m.simulated || !charging || charging === m.debug.charging) return;
    m.setDebug(s => ({
      ...s, charging, chargeUnlocked: false,
      chargeSoc: charging === 'done' ? settings.limit : charging === 'charging' || charging === 'stopped' ? undefined : s.chargeSoc,
    }));
  }
  return { states: demoPlugStates, state: m.debug.charging, choose };
}
const seatFeatures = ['heat', 'vent'] as const;
const cabinHeaters = {
  steeringHeat: { title: '方向盘加热', icon: 'steering', activeIcon: 'heatedSteering' },
  mirrorHeat: { title: '后视镜加热', icon: 'sideMirror', activeIcon: 'heatedMirror' },
} as const;
const heaterKeys = ['steeringHeat', 'mirrorHeat'] as const;

function preparationSettings(current: typeof initial, preset: PreparationPreset) {
  const prepared = { ...current.climate };
  const levels = { ...current.seatLevels };
  const selected = findClimatePreset(preset.climatePreset);
  if (preset.climate) Object.assign(prepared, { on: true, temp: preset.temperature, fan: preset.fan, ...(preset.manualMode && { mode: preset.manualMode }), ...selected?.[2], preset: selected?.[0] ?? '' });
  for (const {position, feature, level} of presetSeats(preset)) {
    const heat = feature === 'heat' ? level : 0;
    const vent = feature === 'vent' ? level : 0;
    if (position === 'driver') Object.assign(prepared, { seat: heat, vent });
    else levels[position] = { heat, vent };
  }
  return { climate: prepared, seatLevels: levels, ...(preset.steering && { steeringHeat: true }), ...(preset.mirrors && { mirrorHeat: true }) };
}

type VehicleSettings = Record<string, typeof initial>;
type CabinTarget = { kind: 'seat'; position: SeatPosition; feature: SeatFeature; level: number }
  | { kind: 'cabinHeat'; feature: CabinHeater; on: boolean };
const targetKey = (t: CabinTarget) => t.kind === 'seat' ? t.position + ':' + t.feature : t.feature;
const demoStorage = 'native-demo-controls';
const nativeDemoPlatform = () => ['android', 'ios'].includes(Capacitor.getPlatform());
const readDemoControls = () => readSetting<VehicleSettings>(demoStorage, {});

function useControlsModel() {
  const model = useModelContext();
  const cmd = useCommands();
  const [settingsByVehicle, setSettings] = useState<VehicleSettings>({});
  const [demoSettings, setDemoSettings] = useState<VehicleSettings>(readDemoControls);
  const [demoLoaded, setDemoLoaded] = useState(false);
  const nativeDemo = model.simulated && nativeDemoPlatform();
  const demoControlsReady = !nativeDemo || demoLoaded;
  const settings = (nativeDemo ? demoSettings : settingsByVehicle)[model.vehicleId] ?? initial;
  const [sheet, setSheet] = useState<'seat' | null>(null);
  const current = model.current;
  const healthCharging = useRef(false);
  healthCharging.current = model.simulated ? settings.health : current.healthCharging === true;
  const targetTemp = model.simulated ? settings.climate.temp : current.climateTemp;
  const climate = model.simulated ? settings.climate : {
    ...initial.climate, mode: current.climateMode ?? initial.climate.mode, temp: current.climateTemp ?? 24, fan: climateFanLevel(model.vehicle, current.climateFan),
    seat: current.seatHeat ?? -1, vent: current.seatVent ?? -1,
  };
  const heating = model.simulated ? settings : current;
  const hasCabinHeating = heaterKeys.some(key => model.cabin.heater(key).present);
  const hasSeats = seats.some(s => model.cabin.seat(s.position, 'heat').present || model.cabin.seat(s.position, 'vent').present);
  const hasComfort = hasCabinHeating || hasSeats;
  const cabinWritable = heaterKeys.some(key => model.cabin.heater(key).writable) ||
    seats.some(s => seatFeatures.some(f => model.cabin.seat(s.position, f).writable));
  const availablePresets = availableClimatePresets(model.vehicle);
  useEffect(() => setSheet(null), [model.profileScope, model.vehicleId]);
  const locked = model.simulated ? settings.locked : model.current.locked;
  const [kept, setKept] = useState<Record<string, boolean>>(() => readSetting('demo-sentry-kept', {}));
  const liveSentry = useLiveSentry();
  const keepSentry = model.simulated ? kept[model.vehicleId] === true : liveSentry.enabled;
  const sentry = model.simulated ? keepSentry || settings.sentry : current.sentry;
  const sentryActive = sentry === true && !model.expired && model.scenario !== 'offline' && model.scenario !== 'stale';
  const climateOn = model.simulated ? climate.on : model.current.climateOn;
  const trunk = model.simulated ? settings.trunk : model.current.trunkOpen;
  const shadeOpen = model.simulated ? settings.shade : model.current.sunshadeOpen;
  const reportedWindow = model.current.windowOpen;
  const preciseWindow = reportedWindowPosition(current.windowPercent);
  const windowPosition = model.simulated ? settings.window : reportedWindow === null ? 'unknown' :
    reportedWindow ? preciseWindow && preciseWindow !== 'closed' ? preciseWindow : 'open' : 'closed';
  const window = windows[windowPosition];
  const windowOpen = windowPosition !== 'closed' && windowPosition !== 'unknown';
  // 车况改为手动刷新并缓存上次状态后，超过 30 分钟会进入 stale；
  // 车窗不再因 stale 永久置灰（发车/安全停车由云端与车辆二次校验），仅受命令授权/行驶态限制。
  const canToggleWindow = !cmd.reason('window');
  const canChooseWindowMode = canToggleWindow && supportsWindowModes(model.vehicle);
  // The live client does not support fully opening the windows.
  const windowOptions = windowChoices.filter(key => key !== 'full' || model.simulated)
    .map(key => ({ key, ...windows[key], selected: key === windowPosition }));
  const lockTitle = locked === false ? '上锁车门' : '解锁车门';
  const climateTitle = climateOn ? '关闭空调' : '开启空调';
  const trunkTitle = trunk ? '关闭后备箱' : '打开后备箱';
  function patch(update: Partial<typeof initial> | ((before: typeof initial) => Partial<typeof initial>)) {
    const id = model.vehicleId;
    const apply = (records: VehicleSettings) => {
      const before = records[id] ?? initial;
      return { ...records, [id]: { ...before, ...(typeof update === 'function' ? update(before) : update) } };
    };
    if (nativeDemo) {
      const next = apply(readDemoControls());
      saveSetting(demoStorage, next);
      setDemoSettings(next);
    } else setSettings(apply);
  }
  function applyPreparation(preset: PreparationPreset) { patch(preparationSettings(settings, preset)); }
  useEffect(() => {
    if (!model.booted || !nativeDemo) { setDemoLoaded(false); return; }
    let mounted = true;
    const apply = async () => {
      const effects = await widgetBridge.takeDemo().catch(() => []);
      const next = readDemoControls();
      if (effects.length) {
        for (const { vehicleId, action, preset } of effects) {
          const before = next[vehicleId] ?? initial;
          if (action === 'lock-only') next[vehicleId] = { ...before, locked: true };
          if (action === 'climate-on' || action === 'climate-off') next[vehicleId] = { ...before, climate: { ...before.climate, on: action === 'climate-on' } };
          if (action === 'window-close' || action === 'window-vent') next[vehicleId] = { ...before, window: action === 'window-close' ? 'closed' : 'vent' };
          const selected = quickClimatePreset(action);
          if (selected) next[vehicleId] = { ...before, climate: { ...before.climate, ...selected[2], on: true, preset: selected[0] } };
          if (preset && (action === 'prepare' || action === 'prepare-2')) next[vehicleId] = { ...before, ...preparationSettings(before, preset) };
        }
        saveSetting(demoStorage, next);
      }
      if (mounted) { setDemoSettings(next); setDemoLoaded(true); }
    };
    const visible = () => { if (!document.hidden) void apply(); };
    visible();
    const changed = (event: StorageEvent) => {
      if (event.key === 'leapmore.' + demoStorage) setDemoSettings(readDemoControls());
    };
    globalThis.addEventListener('storage', changed);
    const listener = NativeApp.addListener('appStateChange', e => { if (e.isActive) visible(); });
    document.addEventListener('visibilitychange', visible);
    globalThis.addEventListener('focus', visible);
    return () => { mounted = false; globalThis.removeEventListener('storage', changed); void listener.then(l => l.remove()).catch(() => {}); document.removeEventListener('visibilitychange', visible); globalThis.removeEventListener('focus', visible); };
  }, [model.mode, model.booted]);
  function toggleSentry(on: boolean, keep = false) {
    const remember = on && keep;
    if (!model.simulated && (!liveSentry.key || cmd.reason('sentry'))) return;
    // Only the local preference changes when switching between single and keep while already on.
    if (!model.simulated && sentry === on) {
      liveSentry.save(remember);
      return;
    }
    void cmd.ask({ kind: 'sentry', title: remember ? '保持哨兵模式' : (on ? '开启' : '关闭') + '哨兵模式', icon: 'shield',
      description: model.simulated ? undefined : remember
        ? '本次开启后，每次打开 App 或回到前台时，若车辆已挂 P 挡且哨兵关闭，将按控车验证设置尝试开启。驻车监测会消耗车辆电量。'
        : keepSentry ? '同时取消本车的保持哨兵设置。' : undefined,
      remote: { kind: 'sentry', on, ...(remember && { onlyWhenParkedOff: true }) },
      onComplete: model.simulated ? undefined : () => liveSentry.save(remember),
      apply: () => {
        const next = { ...kept, [model.vehicleId]: remember };
        saveSetting('demo-sentry-kept', next);
        setKept(next);
        patch({ sentry: on });
      } });
  }
  function setDoorLock(target: boolean) {
    cmd.ask({ kind: 'lock', title: target ? '上锁车门' : '解锁车门', icon: target ? 'doorLock' : 'doorUnlock',
      description: target ? '请确认已带出钥匙。' : '请确认车辆周围安全，解锁后他人可打开车门。', remote: { kind: 'lock', locked: target }, apply: () => patch({ locked: target }) });
  }
  function lock() { setDoorLock(locked === false); }
  function toggleTrunk() {
    cmd.ask({ kind: 'trunk', title: trunkTitle, icon: trunk ? 'tailgate' : 'tailgateOpen',
      description: '请确认车后无人、无遮挡。', remote: { kind: 'trunk', open: !trunk }, apply: () => patch({ trunk: !trunk }) });
  }
  function setWindow(position: WindowTarget) {
    setSheet(null);
    const target = windows[position];
    cmd.ask({ kind: 'window', title: target.command, icon: target.icon,
      description: '请确认车窗周围无遮挡。', remote: { kind: 'window', position }, apply: () => patch({ window: position }) });
  }
  function shade() {
    cmd.ask({ kind: 'shade', title: shadeOpen ? '关闭遮阳帘' : '打开遮阳帘', icon: shadeOpen ? 'roofShade' : 'roofShadeOpen',
      remote: { kind: 'shade', open: !shadeOpen }, apply: () => patch({ shade: !shadeOpen }) });
  }
  function powerCommand(on: boolean): CabinCommand {
    const auto = model.cabin.fanControl === 'auto';
    return { kind: 'climate', title: on ? '开启空调' : '关闭空调', icon: 'climateFan',
      description: on && !model.simulated ? [auto ? '自动空调' : ({ cool: '制冷', heat: '制热', vent: '通风', def: '风挡除霜', auto: '自动空调' } as const)[climate.mode], climate.temp + '℃',
        model.cabin.fanControl === 'manual' && '风量 ' + climate.fan + ' 档'].filter(Boolean).join(' · ') : undefined,
      remote: { ...climate, kind: 'climate', on, mode: auto ? 'auto' : climate.mode, preset: false },
      apply: () => patch(before => ({ climate: { ...before.climate, on } })) };
  }
  function setClimatePower(on: boolean) { cmd.ask(powerCommand(on)); }
  function toggleClimate() { setClimatePower(!climateOn); }
  function adjustTemperature(temp: number, onComplete?: () => void) {
    if (!climateOn || !model.cabin.action(170) || !validClimate(model.vehicle, temp, climate.fan)) return;
    if (temp === targetTemp) { onComplete?.(); return; }
    const mode = model.cabin.fanControl === 'auto' ? 'auto' : climate.mode;
    void cmd.ask({ kind: 'climate', title: '发送空调设置', icon: 'climateFan', description: '目标温度 ' + temp + '℃',
      remote: { kind: 'climate', on: true, mode, fan: climate.fan, temp, temperatureOnly: true },
      apply: () => patch(before => before.climate.on ? { climate: { ...before.climate, temp, preset: '' } } : {}),
      onComplete });
  }
  function climateCommand(update: Partial<Climate>, description: string, after?: () => void): CabinCommand {
    const target = { ...climate, ...update, on: true, preset: '' };
    if (model.cabin.fanControl === 'auto') target.mode = 'auto';
    else if (target.mode === 'def' || target.mode === 'auto') target.mode = current.climateMode ?? 'cool';
    return { kind: 'climate', title: '发送空调设置', icon: 'climateFan', description,
      remote: { ...target, kind: 'climate', on: true, preset: false, checkMode: update.mode !== undefined },
      apply: () => patch({ climate: target }), onComplete: after };
  }
  function presetCommand(p: (typeof presets)[number], after?: () => void): CabinCommand {
    return { kind: 'climate', title: '启用' + p[0], icon: p[1],
      remote: { kind: 'climate', on: true, ...p[2], preset: true },
      onComplete: after, apply: () => patch(before => ({ climate: { ...before.climate, on: true, ...p[2], preset: p[0] } })) };
  }
  function preset(p: (typeof presets)[number]) {
    if (!availablePresets.includes(p) || !model.cabin.action(170)) { model.setToast('当前车辆不支持此空调预设'); return; }
    setSheet(null);
    cmd.ask(presetCommand(p));
  }
  function seatLevel(position: SeatPosition, feature: SeatFeature) {
    const key = feature === 'heat' ? 'seat' : 'vent';
    if (model.simulated) {
      if (position === 'driver') return climate[key];
      const stored = settings.seatLevels?.[position]?.[feature];
      if (stored != null) return stored;
      if (position === 'copilot') return settings.copilot?.[key] ?? 0;
    }
    return seatReading(model.cabinReport, position, feature);
  }
  function cabinCommand(target: CabinTarget, onComplete: () => void): CabinCommand {
    if (target.kind === 'cabinHeat') {
      const { feature, on } = target;
      const { title, icon } = cabinHeaters[feature];
      return { kind: target.kind, title, description: on ? '开启' : '关闭', icon, remote: target,
        apply: () => patch({ [feature]: on }), onComplete };
    }
    const { position, feature, level } = target;
    const key = feature === 'heat' ? 'seat' : 'vent';
    return { kind: 'seat', title: seatInfo(position).label + (feature === 'heat' ? '座椅加热' : '座椅通风'),
      description: level ? level + ' 档' : '关闭', icon: 'seatComfort', remote: { ...target, feature: key },
      apply: () => patch(before => position === 'driver' ? { climate: { ...before.climate, [key]: level } } :
        { seatLevels: { ...before.seatLevels, [position]: { ...before.seatLevels?.[position], [feature]: level } } }), onComplete };
  }
  function charging(update: Partial<typeof initial>, title: string, description?: string, onComplete?: () => void) {
    const { limit, schedule, start, end, days, health } = update;
    const remote: RemoteCommand = health !== undefined ? { kind: 'charge', health } :
      { kind: 'charge', plan: { limit, enabled: schedule, start, end, days } };
    cmd.ask({ kind: 'charge', title, icon: 'plug', description, remote, onComplete,
      stillRequested: limit === undefined ? undefined : () => !healthCharging.current,
      apply: () => patch(update) });
  }
  function find() { cmd.ask({ kind: 'find', title: '鸣笛寻车', icon: 'carHorn', description: '车辆将闪灯并鸣笛。', remote: { kind: 'find' } }); }
  const chargeLabel = model.simulated ? demoPlugLabels[model.debug.charging] : chargeLabels[model.current.charging];
  return { ...cmd, availablePresets, demoControlsReady, settings, chargeLabel, sentry, sentryActive, keepSentry, toggleSentry, cancelKeepSentry: () => liveSentry.save(false), applyPreparation, setDoorLock, setClimatePower, climate, targetTemp, heating, hasComfort, cabinWritable, cabinCommand, sheet, setSheet, locked, lockTitle, climateOn, climateTitle, trunk, trunkTitle,
    window, windowPosition, windowOpen, canToggleWindow, shadeOpen, lock, toggleTrunk, setWindow, canChooseWindowMode, windowOptions, shade, toggleClimate, adjustTemperature, powerCommand, climateCommand, presetCommand, preset, seatLevel, charging, find };
}
const Controls = createContext<ReturnType<typeof useControlsModel> | null>(null);
export const useVehicleControls = () => useContext(Controls)!;

// Each editor owns its unsent changes. One target replaces every earlier tap on that control.
export function useCabinDraft() {
  const c = useVehicleControls();
  const m = useModelContext();
  const [targets, setTargets] = useState<CabinTarget[]>([]);
  const pending = targets.filter(t => {
    if (t.kind === 'cabinHeat') return m.cabin.heater(t.feature).writable && c.heating[t.feature] != null && c.heating[t.feature] !== t.on;
    const actual = c.seatLevel(t.position, t.feature);
    return m.cabin.seat(t.position, t.feature).writable && !seatFolded(m.cabinReport, t.position) && actual != null && actual !== t.level;
  });
  useEffect(() => {
    if (pending.length !== targets.length) setTargets(prev => prev.filter(t => !targets.includes(t) || pending.includes(t)));
  }, [targets, pending]);
  function change(key: string, next: (previous?: CabinTarget) => CabinTarget | undefined) {
    setTargets(prev => {
      const target = next(prev.find(t => targetKey(t) === key));
      const others = prev.filter(t => targetKey(t) !== key);
      return target ? [...others, target] : others;
    });
  }
  function selectSeat(position: SeatPosition, feature: SeatFeature, selected?: number) {
    const actual = c.seatLevel(position, feature);
    if (actual == null || !m.cabin.seat(position, feature).writable || seatFolded(m.cabinReport, position)) return;
    change(position + ':' + feature, t => {
      const level = selected ?? ((t?.kind === 'seat' ? t.level : actual) + 1) % 4;
      return level === actual ? undefined : { kind: 'seat', position, feature, level };
    });
  }
  function toggleHeater(feature: CabinHeater) {
    const actual = c.heating[feature];
    if (actual == null) return;
    change(feature, t => t ? undefined : { kind: 'cabinHeat', feature, on: !actual });
  }
  const commands = pending.map(t => c.cabinCommand(t, () => setTargets(prev => prev.filter(item => item !== t))));
  return { commands, selectSeat, toggleHeater,
    seat: (position: SeatPosition, feature: SeatFeature) => pending.find(t => t.kind === 'seat' && t.position === position && t.feature === feature),
    heater: (feature: CabinHeater) => pending.find(t => t.kind === 'cabinHeat' && t.feature === feature) };
}
type CabinDraft = ReturnType<typeof useCabinDraft>;

function CabinHeaterButton({ feature, side, draft, wide }: {
  feature: CabinHeater; side?: 'left' | 'right'; draft: CabinDraft; wide?: boolean;
}) {
  const c = useVehicleControls();
  const { cabin } = useModelContext();
  const ability = cabin.heater(feature);
  if (!ability.present) return null;
  const target = draft.heater(feature);
  const checked = target?.kind === 'cabinHeat' ? target.on : c.heating[feature];
  const { title, icon, activeIcon } = cabinHeaters[feature];
  const label = (side === 'left' ? '左' : side === 'right' ? '右' : '') + title;
  const state = checked == null ? '未上报' : checked ? '已开启' : '已关闭';
  const mirrors = feature === 'mirrorHeat';
  const detail = [target && '待发送', state, mirrors && '左右同步', !ability.writable && '只读'].filter(Boolean).join(' · ');
  return <button type="button" className={wide ? 'comfort-tool' : 'cabin-switch'} data-pending={!!target || undefined}
    data-place={side ?? (mirrors ? 'mirrors' : 'steering')} role={checked == null ? undefined : 'switch'}
    aria-checked={checked ?? undefined} aria-label={label} aria-description={detail} title={label + ' · ' + detail}
    disabled={!ability.writable || checked == null || !!c.reason('cabinHeat')} onClick={() => draft.toggleHeater(feature)}>
    <Icon name={checked ? activeIcon : icon} size={wide ? 27 : 19} />
    {wide ? <span>{title}<small>{mirrors && '双侧'}{state}</small></span>
      : <span>{side ? '后视镜' : '方向盘'}{checked == null ? ' —' : checked ? ' 开' : ' 关'}</span>}
  </button>;
}

function CabinFridge({ position, wide }: { position: FridgePosition; wide?: boolean }) {
  const m = useModelContext();
  const [open, setOpen] = useState(false);
  const reading = m.cabinReport?.fridges?.[position];
  const title = (position === 'front' ? '前排' : '后排') + '车载冰箱';
  const power = reading?.power, mode = reading?.mode, target = reading?.target;
  const state = power == null ? '未上报' : power === 0 ? '已关闭' : mode === 0 ? '制冷中' : mode === 1 ? '制热中' : '已开启';
  const stale = m.scenario === 'stale' || m.scenario === 'offline';
  const temperature = target == null ? '未上报' : target + ' ℃';
  return <>
    <button type="button" className={wide ? 'comfort-tool' : 'cabin-fridge'} data-place={position} data-running={power === 1 && !stale ? mode : undefined}
      aria-haspopup="dialog" aria-label={title} aria-description={(stale ? '上次上报 · ' : '') + state + ' · 设定温度 ' + temperature + ' · 只读'}
      onClick={() => setOpen(true)}>
      <Icon name="fridge" size={wide ? 27 : 22} />
      {wide ? <span>{title}<small>{temperature} · 只读</small></span> : <span>{target == null ? '—' : target + '°'}</span>}
    </button>
    {open && <Sheet title={title} sub="只读" showClose close={() => setOpen(false)}>
      <dl className="fridge-readings"><div><dt>{stale ? '上次上报状态' : '运行状态'}</dt><dd>{state}</dd></div>
        <div><dt>设定温度</dt><dd>{temperature}</dd></div></dl>
    </Sheet>}
  </>;
}

function SeatLevelButton({ position, feature, draft, folded }: {
  position: SeatPosition; feature: SeatFeature; draft: CabinDraft; folded: boolean;
}) {
  const c = useVehicleControls();
  const m = useModelContext();
  const [choose, setChoose] = useState(false);
  const hold = useRef<ReturnType<typeof setTimeout>>();
  const skipTap = useRef(false);
  const origin = useRef({ x: 0, y: 0 });
  function cancelHold() { clearTimeout(hold.current); hold.current = undefined; }
  function cancelTap() { cancelHold(); skipTap.current = true; }
  useEffect(() => cancelHold, []);
  const target = draft.seat(position, feature);
  const level = target?.kind === 'seat' ? target.level : c.seatLevel(position, feature);
  const canWrite = m.cabin.seat(position, feature).writable;
  const disabled = !canWrite || folded || level == null || !!c.reason('seat');
  const mode = feature === 'heat' ? '加热' : '通风';
  const title = seatInfo(position).label + '座椅' + mode;
  const reading = level == null ? '未上报' : level === 0 ? '关闭' : level + ' 档';
  const detail = [target && '待发送', reading, folded ? '座椅已折叠' : !canWrite ? '只读' : ''].filter(Boolean).join(' · ');
  function openLevels() { if (!disabled) { cancelTap(); setChoose(true); } }
  return <><button type="button" className="cabin-level" data-pending={!!target || undefined}
    data-feature={feature} data-mode={mode} data-level={level ?? 'unknown'} data-active={level != null && level > 0}
    aria-label={title} aria-description={detail} title={title + ' · ' + detail} disabled={disabled}
    aria-keyshortcuts="ArrowDown" aria-haspopup="dialog" aria-expanded={choose}
    onPointerDown={e => {
      if (disabled || !e.isPrimary) return;
      cancelHold(); skipTap.current = false;
      if (e.button !== 0) return;
      origin.current = { x: e.clientX, y: e.clientY };
      hold.current = setTimeout(openLevels, 450);
    }} onPointerMove={e => {
      if (hold.current !== undefined && Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > 8) cancelTap();
    }} onPointerUp={cancelHold} onPointerLeave={cancelHold} onPointerCancel={cancelTap}
    onContextMenu={e => { e.preventDefault(); if (!skipTap.current) openLevels(); }}
    onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); openLevels(); } }}
    onClick={e => { if (!skipTap.current || e.detail === 0) draft.selectSeat(position, feature); skipTap.current = false; }}>
    <Icon name={feature === 'heat' ? 'seatHeater' : level === 0 ? 'fanOff' : 'climateFan'} size={24} />
    <span>{level == null ? '—' : level || '关'}</span>
  </button>
  {choose && createPortal(<Sheet title={title} close={() => setChoose(false)} showClose>
    <div className="seat-level-choices" data-feature={feature}>{[0, 1, 2, 3].map(n => <button key={n} type="button" className="btn secondary"
      aria-pressed={level === n} disabled={disabled} onClick={() => { draft.selectSeat(position, feature, n); setChoose(false); }}>
      {n ? n + ' 档' : '关闭'}</button>)}</div>
  </Sheet>, document.body)}</>;
}

export function CabinMap({ draft, inSheet = false }: { draft: CabinDraft; inSheet?: boolean }) {
  const m = useModelContext();
  const positions = seats.map(s => ({ ...s, features: seatFeatures.filter(f => m.cabin.seat(s.position, f).present) }))
    .filter(s => s.features.length > 0);
  const fridges = (['front','rear'] as const).filter(p => m.cabin.fridge(p));
  const lastRow = Math.max(0, ...positions.map(s => s.row), ...fridges.map(p => p === 'front' ? 1 : 2));
  const threeRows = m.cabin.rows === 3 || lastRow === 3;
  const writable = positions.some(s => s.features.some(f => m.cabin.seat(s.position, f).writable));
  function seatControl({ position, label, row, side, features }: typeof positions[number]) {
    const folded = seatFolded(m.cabinReport, position);
    return <div className={inSheet ? 'comfort-seat' : 'cabin-seat'} data-row={row} data-side={side}
      role="group" aria-label={label} key={position}>
      <span className={inSheet ? 'comfort-position' : 'cabin-seat-label'}>{label}{folded && ' · 已折叠'}</span>
      <div className={inSheet ? 'comfort-actions' : 'cabin-seat-actions'}>{features.map(feature =>
        <SeatLevelButton key={feature} position={position} feature={feature} draft={draft} folded={folded} />)}</div>
    </div>;
  }
  if (inSheet) return <div className="cabin-panel comfort-panel">
    <div className="cabin-map comfort-grid" role="group" aria-label="座舱舒适控制">
      {[...new Set(positions.map(s => s.row))].map(row =>
        <div className="comfort-seats" key={row}>{positions.filter(s => s.row === row).map(seatControl)}</div>)}
      <div className="comfort-tools">
        {heaterKeys.map(feature => <CabinHeaterButton key={feature} feature={feature} draft={draft} wide />)}
        {fridges.map(p => <CabinFridge key={p} position={p} wide />)}
      </div>
    </div>
    <SeatActions draft={draft} seatsPresent={positions.length > 0} writable={writable} />
  </div>;
  return <div className="cabin-panel">
    <div className="cabin-map" data-layout={threeRows ? 'three' : 'two'} data-last-row={lastRow} role="group" aria-label="座舱位置图">
      <div className="cabin-stage">
        <CabinHeaterButton draft={draft} feature="mirrorHeat" side="left" />
        <CabinHeaterButton draft={draft} feature="steeringHeat" />
        <CabinHeaterButton draft={draft} feature="mirrorHeat" side="right" />
        {fridges.map(p => <CabinFridge key={p} position={p} />)}
        {positions.map(seatControl)}
      </div>
    </div>
    {positions.length > 0 && <p className="cabin-hint">{writable ? '点按切档，长按直选档位' : '座椅状态只读'}</p>}
  </div>;
}

function SeatActions({ draft, seatsPresent, writable }: { draft: CabinDraft; seatsPresent: boolean; writable: boolean }) {
  const c = useVehicleControls();
  const hint = seatsPresent ? writable ? '点按切档，长按选择档位' : '座椅状态只读'
    : c.cabinWritable ? '点按切换加热状态' : '加热状态只读';
  return <footer className="comfort-footer">
    {draft.commands.length ? <button type="button" className="btn" disabled={!!c.reason('seat')}
      onClick={() => c.askSettings(draft.commands)}>发送座舱设置</button> : <p>{hint}</p>}
  </footer>;
}

function SeatSheet({ name, close }: { name: string; close: () => void }) {
  const draft = useCabinDraft();
  return <Sheet title="座椅与加热" sub={name} close={close} showClose className="comfort-sheet">
    <CabinMap draft={draft} inSheet />
  </Sheet>;
}

export function ControlsProvider({ children }: { children: ReactNode }) {
  const c = useControlsModel();
  const { name, vehicleId, profileScope } = useModelContext();
  const close = () => c.setSheet(null);
  return <Controls.Provider value={c}>
    {children}
    {c.sheet === 'seat' && c.hasComfort && <SeatSheet key={profileScope + ':' + vehicleId} name={name} close={close} />}

  </Controls.Provider>;
}

function QuickButton({ icon, label, title, status, active, onClick, disabled, expanded, detail }: {
  icon: IconName; label: string; title: string; status: string; active: boolean; onClick: (button: HTMLButtonElement) => void; disabled?: boolean; expanded?: boolean; detail?: string;
}) {
  if (detail) return <button type="button" aria-label={title} aria-description={status} data-open={active || undefined}
    disabled={disabled} aria-expanded={expanded} onClick={e => onClick(e.currentTarget)}>
    <Icon name={icon} size={23} /><span>{label}</span><small>{detail}</small>
  </button>;
  return <div className="act" data-open={active || undefined}><button className="circ" aria-label={title} aria-description={status}
    title={status} disabled={disabled} aria-expanded={expanded} onClick={e => onClick(e.currentTarget)}><Icon name={icon} size={25} /></button><span className="act-label">{label}</span></div>;
}

export function VehicleShortcuts({ compact = false, visible = true }: { compact?: boolean; visible?: boolean }) {
  const { cabin, vehicleId } = useModelContext();
  const c = useVehicleControls();
  const [anchor, setAnchor] = useState<HTMLButtonElement>();
  useEffect(() => { if (!visible || !c.canChooseWindowMode) setAnchor(undefined); }, [visible, c.canChooseWindowMode]);
  useEffect(() => setAnchor(undefined), [vehicleId]);
  const state = (open: boolean | null) => open === null ? '状态未知' : open ? '已打开' : '已关闭';
  return <>
    <div className={compact ? 'control-shortcuts' : 'hero-actions'}>
      {cabin.action(110) && (compact ?
        <QuickButton icon={c.locked === false ? 'doorLock' : 'doorUnlock'} label="车门" title={c.lockTitle}
          detail={c.locked === null ? '状态未知' : c.locked ? '已上锁' : '未上锁'}
          status={c.locked === null ? '车门锁状态未知' : c.locked ? '车门已锁' : '车门未锁'} active={c.locked === false}
          onClick={c.lock} disabled={!!c.reason('lock')} /> :
        <>
          <QuickButton icon="doorUnlock" label="解锁" title="解锁车门"
            status={c.locked === null ? '车门锁状态未知' : c.locked ? '车门已锁' : '车门未锁'} active={c.locked === false}
            onClick={() => c.setDoorLock(false)} disabled={!!c.reason('lock')} />
          <QuickButton icon="doorLock" label="上锁" title="上锁车门"
            status={c.locked === null ? '车门锁状态未知' : c.locked ? '车门已锁' : '车门未锁'} active={false}
            onClick={() => c.setDoorLock(true)} disabled={!!c.reason('lock')} />
        </>)}
      {cabin.action(130) && <QuickButton icon={c.trunk ? 'tailgateOpen' : 'tailgate'} label="后备箱" title={c.trunkTitle}
        detail={compact ? state(c.trunk) : undefined}
        status={c.trunk === null ? '后备箱状态未知' : c.trunk ? '后备箱未关' : '后备箱已关'} active={c.trunk === true} onClick={c.toggleTrunk} disabled={!!c.reason('trunk')} />}
      {cabin.action(230) && <QuickButton icon={c.window.icon} label="车窗" title="车窗" status={c.window.status} active={c.windowOpen}
        detail={compact ? c.window.status === '全关' ? '已关闭' : c.window.status.replace('车窗', '') : undefined}
        expanded={c.canChooseWindowMode ? !!anchor : undefined} onClick={button => c.canChooseWindowMode ? setAnchor(button) :
          c.setWindow(c.windowOpen || c.windowPosition === 'unknown' ? 'closed' : 'vent')}
        disabled={!c.canToggleWindow} />}
      {cabin.action(240) && <QuickButton icon={c.shadeOpen ? 'roofShadeOpen' : 'roofShade'} label="遮阳帘" title="遮阳帘"
        detail={compact ? state(c.shadeOpen) : undefined}
        status={c.shadeOpen === null ? '遮阳帘状态未知' : c.shadeOpen ? '遮阳帘未关' : '遮阳帘已关'} active={c.shadeOpen === true} onClick={c.shade} disabled={!!c.reason('shade')} />}
    </div>
    {visible && anchor && c.canChooseWindowMode &&
      <Sheet anchor={anchor} title="车窗开度 · 四窗同步调整" className="window-bubble" close={() => setAnchor(undefined)} decorated={false}>
        {c.windowOptions.map(o => <button key={o.key} aria-pressed={o.selected} onClick={() => {
          setAnchor(undefined);
          if (!o.selected) c.setWindow(o.key);
        }}><Icon name={o.icon} size={26} />{o.status}</button>)}
      </Sheet>}
  </>;
}
