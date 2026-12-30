import { readSetting } from '../../data/localDatabase';
import { PreparationSchedules } from './PreparationSchedules';
import { loadPreparationPresets } from './PreparationPresets';
import { TimeRangePicker } from '../../ui/Picker';
import { useEffect, useState } from 'react';
import { AppBar, Section, Sheet, Switch } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext, useVehicleRefreshing } from '../context';
import { ManualTripCard } from '../records/ManualTripCard';
import { ControlNotice } from './commands';
import { CabinMap, demoPlugLabels, useCabinDraft, useDemoPlug, useVehicleControls } from './controls';
import { ChargeDisplay, ChargeLimit, ChargeScheduleOption } from './ChargeDisplay';
import { BatteryPreheat } from './BatteryPreheat';
import { useChargingConfig } from './chargeSchedules';
import { repeatLabel, WeekdaySelector } from './WeekdaySelector';
import { FanSlider, TemperatureSlider } from './ClimateSliders';
import { climatePresetIcon, manualClimateModes } from '../../data/cloud/climatePresets';
import { chargeControlReady, permitsChargeControl } from '../../data/cloud/chargeControl';
import type { ChargeControl } from '../../data/cloud/chargeControl';
import { amapVehicleScope, useAmapWeather } from './amapServices';
import { mapPoint } from './navigationDestination';

const chargeActions = {
  stopCharge: { title: '结束充电', icon: 'plug' },
  unlockChargeConnector: { title: '解锁充电枪', icon: 'unlock' },
} as const;

export function ClimatePage() {
  const m = useModelContext();
  return <ClimateControls key={m.profileScope + ':' + m.vehicleId} />;
}
function ClimateControls() {
  const model = useModelContext();
  const location = !model.simulated && !model.expired && model.canSee('location') ? model.current.location : null;
  const point = location && location.coordinate !== 'unknown' ? mapPoint(location) : null;
  const weather = useAmapWeather(point, amapVehicleScope(model.profileScope, model.vehicle), model.canResolveVehicleAddress);
  const c = useVehicleControls();
  const cabin = useCabinDraft();
  const settings = c.climate;
  const [schedule, setSchedule] = useState<ReturnType<typeof loadPreparationPresets>>();
  const [draft, setDraft] = useState<Partial<typeof settings>>({});
  const [chosenPreset, setChosenPreset] = useState<(typeof c.availablePresets)[number]>();
  const [power, setPower] = useState<boolean>();
  const [confirmedPreset, setConfirmedPreset] = useState<(typeof c.availablePresets)[number]>();
  const presetValues = confirmedPreset?.[2];
  const { climateTemp, climateFan } = model.current;
  const presetStillMatches = c.climateOn === true && presetValues !== undefined &&
    (climateTemp == null || climateTemp === presetValues.temp) && (climateFan == null || climateFan === presetValues.fan);
  // Live telemetry reports individual settings, but has no preset identifier.
  const activePreset = model.simulated ? settings.preset : presetStillMatches ? confirmedPreset?.[0] : undefined;
  useEffect(() => {
    if (!presetStillMatches && confirmedPreset) setConfirmedPreset(undefined);
  }, [confirmedPreset, presetStillMatches]);
  const values = { ...settings, ...chosenPreset?.[2], ...draft };
  const writable = model.cabin.action(170);
  const blocked = !!c.reason('climate');
  const temperature = model.vehicle?.hvac?.temperature ?? { min: 16, max: 32 };
  const fan = model.vehicle?.hvac?.fan ?? { min: 1, max: 7 };
  const reportedMode = c.climateOn ? (model.simulated ? settings.mode : model.current.climateMode) : null;
  const edited = Object.keys(draft).length > 0;
  const climateDirty = writable && (edited || !!chosenPreset || power !== undefined && power !== c.climateOn);
  const dirty = climateDirty || cabin.commands.length > 0;
  const displayPower = power ?? (chosenPreset || edited ? true : c.climateOn);
  const displayPreset = chosenPreset?.[0] ?? (!edited && displayPower ? activePreset : undefined);
  function edit<K extends keyof typeof settings>(key: K, value: (typeof settings)[K]) {
    const next = { ...chosenPreset && { temp: chosenPreset[2].temp, fan: chosenPreset[2].fan }, ...draft, [key]: value };
    setChosenPreset(undefined);
    setPower(undefined);
    if ((key === 'mode' ? reportedMode : settings[key]) === value) delete next[key];
    setDraft(next);
  }
  const target = draft.temp ?? chosenPreset?.[2].temp ?? c.targetTemp;
  const auto = model.cabin.fanControl === 'auto';
  const manual = model.cabin.fanControl === 'manual';
  const manualFan = manual && fan.min < fan.max;
  function apply() {
    const commands = [...cabin.commands];
    if (climateDirty) {
      const onComplete = () => {
        if (!model.simulated) setConfirmedPreset(chosenPreset);
        setDraft({}); setPower(undefined); setChosenPreset(undefined);
      };
      if (!commands.length && c.climateOn && !chosenPreset && power === undefined &&
          draft.temp !== undefined && Object.keys(draft).length === 1) {
        c.adjustTemperature(draft.temp, onComplete);
        return;
      }
      const description = [values.temp + '℃', auto ? '自动空调' : manualClimateModes.find(m => m[0] === values.mode)?.[1],
        manualFan && '风量 ' + values.fan + ' 档'].filter(Boolean).join(' · ');
      const climate = chosenPreset ? c.presetCommand(chosenPreset) : power !== undefined ? c.powerCommand(power) : c.climateCommand(draft, description);
      commands.unshift({ ...climate, onComplete });
    }
    c.askSettings(commands);
  }
  function openSchedule() {
    const key = 'preparation-presets:' + model.profileScope + ':' + model.vehicleId;
    setSchedule(loadPreparationPresets(readSetting(key, null), model.vehicle));
  }
  const scheduleAllowed = model.cabin.action(361);
  const hasCabin = c.hasComfort || model.cabin.fridge('front') || model.cabin.fridge('rear');
  const inside = <span className="climate-inside num">{model.current.inside == null ? '—' : model.current.inside}<small>℃</small></span>;
  return <><AppBar back="/home" className="climate-bar" title={<>
    <span className="sr-only">{model.name} · 空调</span>
    {weather ? <span className="climate-readings">
      <span>{inside}<span className="sub">车内温度</span></span>
      <span className="climate-weather" aria-label={'室外 ' + weather.temperature + '℃ ' + weather.weather}>
        <span className="climate-inside num">{weather.temperature}<small>℃</small></span>
        <span className="sub">{weather.weather}{weather.cached && <time dateTime={new Date(weather.at).toISOString()}>
          {' · ' + new Date(weather.at).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })}
        </time>}</span>
      </span>
    </span> : inside}
  </>} sub={weather ? undefined : '车内温度'} action={scheduleAllowed && <button className="climate-schedule" disabled={!!c.reason('prepareSchedule')}
    onClick={openSchedule}>预约备车</button>} />
    <div className="page no-nav climate-page">
      <ControlNotice />
      {hasCabin && <section className="climate-cabin" data-rows={model.cabin.rows} data-adjustable={writable || c.cabinWritable}
        data-editing={dirty} aria-label="座舱舒适控制"><CabinMap draft={cabin} /></section>}
      <section className="climate-deck" aria-label="空调设置" data-writable={writable} data-cabin={hasCabin}>
        <TemperatureSlider reading={target} value={values.temp} range={temperature} disabled={blocked}
          onChange={writable ? temp => edit('temp', temp) : undefined} />
        {writable ? <>
          {manualFan && <FanSlider range={fan} value={values.fan} disabled={blocked} onChange={v => edit('fan', v)} />}
          <div className="climate-quick" role="group" aria-label="常用空调控制">
            <button type="button" aria-label="空调电源" aria-pressed={displayPower ?? undefined} disabled={blocked}
              onClick={() => {
                const next = !displayPower;
                setPower(next !== c.climateOn ? next : undefined); setDraft({}); setChosenPreset(undefined);
              }}><i><Icon name="climateFan" size={25} /></i><span>{c.climateOn == null ? '空调状态未知' : '空调'}</span></button>
            {manual && manualClimateModes.map(([mode, label, icon]) => <button type="button" key={mode}
              aria-pressed={displayPower === true && (draft.mode ?? reportedMode) === mode} disabled={blocked} onClick={() => edit('mode', mode)}>
              <i><Icon name={icon} size={25} /></i><span>{label}</span></button>)}
            {c.availablePresets.map(p => <button type="button" key={p[2].mode} aria-pressed={displayPreset === p[0]}
              disabled={blocked} onClick={() => {
                setChosenPreset(chosenPreset === p ? undefined : p); setPower(undefined); setDraft({});
              }}><i><Icon name={climatePresetIcon(p)} size={25} /></i><span>{p[0]}</span></button>)}
          </div>
        </> : <p className="climate-caption">空调{c.climateOn == null ? '状态未知' : c.climateOn ? '已开启' : '已关闭'} · 只读</p>}
        {dirty && <div className="climate-send-dock">
          <button type="button" className="btn secondary climate-send" disabled={!!c.reason() || climateDirty && blocked} onClick={apply}>
            {cabin.commands.length ? '发送座舱设置' : '发送空调设置'}
          </button>
        </div>}
      </section>
    </div>
    {schedule && scheduleAllowed && <PreparationSchedules presets={schedule.presets} selected={schedule.selected} close={() => setSchedule(undefined)} />}
  </>;
}

function hasChargeSchedule({ start, end, days }: { start: string; end: string; days: number[] | null }) {
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  return days !== null && clock.test(start) && clock.test(end) && start !== end;
}

export function ChargingPage() {
  const m = useModelContext();
  return <ChargingControls key={m.profileScope + ':' + m.vehicleId} />;
}

function ChargingControls() {
  const refreshing = useVehicleRefreshing();
  const model = useModelContext();
  const { current, simulated } = model;
  const c = useVehicleControls();
  const s = c.settings;
  const plug = useDemoPlug();
  const blocked = !!c.reason('charge');
  const [panel, setPanel] = useState<'limit' | 'schedule' | 'plug'>();
  const [draftSchedule, setSchedule] = useState<{ schedule?: boolean; start?: string; end?: string; days?: number[] }>({});
  const chargingConfig = useChargingConfig();
  const plan = chargingConfig.data;
  const storedLimit = simulated ? s.limit : plan?.percent ?? null;
  const health = simulated ? s.health : model.canSee('control') ? current.healthCharging : null;
  const healthPending = c.pendingHealth !== null;
  const limitDisabled = blocked || storedLimit === null || health === true || healthPending;
  useEffect(() => {
    if (panel !== 'limit' || !limitDisabled) return;
    setPanel(undefined);
    const pending = c.command?.remote;
    if (!c.step && pending?.kind === 'charge' && 'plan' in pending && pending.plan.limit !== undefined) c.close();
  }, [panel, limitDisabled, c.command, c.step, c.close]);
  const scheduled = simulated ? s.schedule : plan?.enabled ?? null;
  const saved = { schedule: scheduled, start: simulated ? s.start : plan?.beginTime ?? '',
    end: simulated ? s.end : plan?.endTime ?? '', days: simulated ? s.days : plan?.days ?? null };
  const schedule = { ...saved, ...draftSchedule };
  const scheduleDisabled = blocked || scheduled === null || storedLimit === null;
  const scheduleChanged = schedule.schedule !== scheduled || schedule.start !== saved.start || schedule.end !== saved.end ||
    schedule.days?.join(',') !== saved.days?.join(',');
  const scheduleDescription = [schedule.start + '–' + schedule.end, schedule.days && repeatLabel(schedule.days)].filter(Boolean).join(' · ');
  function closeSchedule() { setSchedule({}); setPanel(undefined); }
  function toggleSchedule() {
    if (scheduleDisabled) return;
    if (!scheduled && !hasChargeSchedule(saved)) {
      setSchedule({ schedule: true });
      setPanel('schedule');
      return;
    }
    c.charging({ schedule: !scheduled }, scheduled ? '关闭预约充电' : '开启预约充电', scheduled ? undefined : scheduleDescription);
  }
  const chargeState = current.charging;
  const kind: ChargeControl = chargeState === 'charging' ? 'stopCharge' : 'unlockChargeConnector';
  const action = model.vehicle && (simulated || model.client) && model.canSee('control') &&
    permitsChargeControl(model.vehicle, kind) && chargeControlReady(kind, current) ? chargeActions[kind] : null;
  function controlCharging() {
    if (!action) return;
    const stopping = kind === 'stopCharge';
    void c.ask({ kind, title: action.title, icon: action.icon, remote: { kind },
      description: stopping ? '车辆将结束本次充电。' : '解锁后请在 60 秒内拔出充电枪。',
      apply: () => stopping ? plug.choose('stopped') : model.setDebug(state => ({ ...state, chargeUnlocked: true })),
      onComplete: stopping ? undefined : () => model.setToast('充电枪已解锁，请在 60 秒内拔枪'),
    });
  }
  return <><AppBar title="充电管理" back="/home" className="charge-bar" action={simulated ?
    <button type="button" className="iconbtn" aria-label="模拟插枪状态" aria-haspopup="dialog"
      disabled={model.scenario === 'offline' || model.scenario === 'stale'} onClick={() => setPanel('plug')}>
      <Icon name="more" size={21} /></button> :
    <button className="iconbtn" aria-label="刷新充电状态" aria-busy={refreshing} disabled={refreshing}
      onClick={() => { void model.refresh(true); if (model.client && model.canSee('control')) void chargingConfig.refetch(); }}>
      <Icon name="refresh" size={20} /></button>} />
    <div className="page no-nav charging-settings">
      <ControlNotice />
      <ChargeDisplay limit={storedLimit} action={simulated && model.debug.chargeUnlocked && model.canSee('control') ?
        <button type="button" className="btn secondary charge-status-action" disabled>充电枪已解锁</button> :
        action && <button type="button" className="btn secondary charge-status-action"
        disabled={!!c.reason(kind)} onClick={controlCharging}><Icon name={action.icon} size={17} />{action.title}</button>} />
      <ManualTripCard charging />
      <div className="charge-options">
        <button type="button" className="charge-option" aria-label="充电上限" disabled={limitDisabled} onClick={() => setPanel('limit')}
          aria-description={health ? '请先关闭健康充电，再调整充电上限' : undefined}>
          <span>充电上限</span><small>{health && '健康充电中 · '}{storedLimit === null ? '—' : storedLimit + '%'}</small>
          <Icon name={health ? 'lock' : 'chevron'} size={14} />
        </button>
        <div className="charge-option"><span>健康充电</span>
          {healthPending && <small role="status">{c.pendingHealth ? '正在开启' : '正在关闭'} · 等待车端</small>}
          {health === null ? <small>—</small> :
            <Switch checked={health} label="健康充电" disabled={blocked || healthPending} action={() => c.charging({ health: !health }, health ? '关闭健康充电' : '开启健康充电')} />}</div>
        <ChargeScheduleOption label="预约充电" checked={scheduled} disabled={scheduleDisabled}
          summary={scheduled === null ? '—' : !hasChargeSchedule(saved) ? '未设置' : scheduled ? saved.start + ' – ' + saved.end : '已关闭'}
          edit={() => setPanel('schedule')} toggle={toggleSchedule} />
        <BatteryPreheat />
      </div>
      {simulated && panel === 'plug' && <Sheet title="模拟插枪状态" close={() => setPanel(undefined)} showClose>
        {plug.states.map(state => <button type="button" key={state} className="charge-option" aria-pressed={state === plug.state}
          onClick={() => { plug.choose(state); setPanel(undefined); }}>
          <span>{demoPlugLabels[state]}</span>{state === plug.state && <Icon name="check" size={18} />}
        </button>)}
      </Sheet>}
      {panel === 'limit' && storedLimit !== null && <ChargeLimit key={storedLimit} current={storedLimit} disabled={limitDisabled} close={() => setPanel(undefined)}
        apply={limit => c.charging({ limit }, '将充电上限设为 ' + limit + '%', '当前上限为 ' + storedLimit + '%', () => setPanel(undefined))} />}
      {panel === 'schedule' && <Sheet title="预约充电" className="schedule-sheet" close={closeSchedule} showClose>
        <TimeRangePicker label="充电时段" start={schedule.start} end={schedule.end} disabled={scheduleDisabled}
          onChange={range => setSchedule({ ...draftSchedule, ...range })} />
        <WeekdaySelector days={schedule.days} label="充电重复日期" disabled={scheduleDisabled} change={days => setSchedule({ ...draftSchedule, days })} />
        <p className="muted schedule-note" role="status">{!schedule.start || !schedule.end ? '请选择开始和结束时间' :
          schedule.start === schedule.end ? '开始和结束时间不能相同' : schedule.days === null ? '请选择重复日期' :
          schedule.start + ' – ' + (schedule.start > schedule.end ? '次日 ' : '') + schedule.end + (!schedule.schedule ? ' · 保存后仍为关闭' : '')}</p>
        <button className="btn accent" disabled={!scheduleChanged || scheduleDisabled || !hasChargeSchedule(schedule)}
          onClick={() => c.charging(draftSchedule, draftSchedule.schedule ? '保存并开启预约充电' : '保存预约充电',
            scheduleDescription + (!schedule.schedule ? ' · 保存后仍为关闭' : ''), closeSchedule)}>
          {draftSchedule.schedule ? '保存并开启预约' : '保存预约'}
        </button>
      </Sheet>}
    </div></>;
}
export function DrivingLock() {
  return <><AppBar title="行驶中的控车限制" back="/home" /><div className="page no-nav">
    <Section title="安全限制"><p>行驶中仍可发送车门解锁和上锁指令。后备箱、车窗、空调、充电与寻车等远程操作需安全停车并挂入 P 挡后执行。</p></Section>
  </div></>;
}
