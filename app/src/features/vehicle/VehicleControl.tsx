import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CabinHandset } from './CabinHandset';
import { useNavigate } from 'react-router-dom';
import { proximityFeatures, useVehicleBluetooth } from './vehicleBluetooth';
import { BluetoothKeyCard } from './BluetoothKeyCard';
import type { VehicleBluetooth } from './vehicleBluetooth';
import { readSetting, saveSetting } from '../../data/localDatabase';
import { allowsPreparationContent, planExpired, preparationContent, preparationKey } from '../../data/cloud/preparation';
import type { PreparationPlan, PreparationPreset } from '../../data/cloud/preparation';
import { Icon } from '../../ui/Icon';
import { AppBar, Row, Section, Sheet } from '../../ui/components';
import { useModelContext } from '../context';
import { ControlNotice } from './commands';
import { VehicleShortcuts, useVehicleControls } from './controls';
import { initialPresets, PresetEditor, presetSummary, loadPreparationPresets } from './PreparationPresets';
import { PreparationSchedules } from './PreparationSchedules';
import { SentryControl } from './Sentry';

export function VehicleControl({ close }: { close?: () => void }) {
  const m = useModelContext();
  const scope = m.profileScope + ':' + m.vehicleId;
  const bluetooth = useVehicleBluetooth();
  const panelKey = scope + ':' + bluetooth.shared;
  if (close) return <ControlPanel key={panelKey} scope={scope} bluetooth={bluetooth} close={close} />;
  return <><AppBar title="车辆控制" back="/home" action={
    <span className={'ble-status' + (!bluetooth.demo && bluetooth.connected ? ' connected' : '')} role="status">
      {!bluetooth.demo && <Icon name="bluetooth" size={14} />}{bluetooth.label}</span>} />
    <ControlPanel key={panelKey} scope={scope} bluetooth={bluetooth} /></>;
}

function ControlPanel({ scope, bluetooth, close }: { scope: string; bluetooth: VehicleBluetooth; close?: () => void }) {
  const [panel, setPanel] = useState<'menu' | 'key' | 'prepare' | 'handset' | 'more'>('menu');
  const queries = useQueryClient();
  const m = useModelContext();
  const navigate = useNavigate();
  const cmd = useVehicleControls();
  const construction = () => m.setToast('正在施工');
  const [manager, showManager] = useState(false);
  const storageKey = 'preparation-presets:' + scope;
  const [saved, setSaved] = useState(() => loadPreparationPresets(readSetting(storageKey, null), m.vehicle));
  useEffect(() => { saveSetting(storageKey, saved); window.dispatchEvent(new Event('quick-controls-changed')); }, [storageKey, saved]);
  const [editor, setEditor] = useState<PreparationPreset>();
  const [schedules, showSchedules] = useState(false);
  const canEdit = m.canSee('control') && (m.simulated || !!m.client) && (m.cabin.action(360) || m.cabin.action(361));
  const prepareBlock = cmd.reason('prepare');
  const scheduleBlock = cmd.reason('prepareSchedule');
  const options = saved.presets.map(preset => {
    try {
      const content = m.vehicle && preparationContent(preset, m.vehicle);
      if (content && m.vehicle && allowsPreparationContent(m.vehicle, content, false, m.canSee('location'), m.cabinReport)) return { preset, content };
    } catch {
      // An invalid saved preset can still be corrected in the editor.
    }
    return { preset, content: null };
  });
  function newPreset() {
    setEditor({ ...initialPresets[0], id: Array.from(crypto.getRandomValues(new Uint32Array(2)), n => n.toString(36)).join('-'), name: '' });
  }
  function savePreset(updated: PreparationPreset) {
    setSaved(prev => ({ ...prev, presets: prev.presets.some(p => p.id === updated.id)
      ? prev.presets.map(p => p.id === updated.id ? updated : p) : [...prev.presets, updated], selected: updated.id }));
    setEditor(undefined);
    showManager(false);
  }
  const canPrepare = m.cabin.action(360) || m.cabin.action(361);
  const presets = <Section className="prepare-card" title={!close && <>一键备车<button className="link more" disabled={!canEdit} onClick={() => showManager(true)}><Icon name="climatePresets" size={16} />管理预设</button></>}>
      <div className={close ? 'control-menu-list preset-menu' : 'prepare-options'} aria-label="备车预设" role="group">
        {options.map(({ preset, content }) => {
          const summary = presetSummary(preset, m.vehicle);
          return <button type="button" key={preset.id} disabled={!!prepareBlock || !content} onClick={() => {
            if (!content) return;
            setSaved(prev => ({ ...prev, selected: preset.id }));
            void cmd.ask({ kind: 'prepare', title: '立即备车', icon: 'spark', description: preset.name + ' · ' + summary,
              remote: { kind: 'prepare', content }, apply: () => cmd.applyPreparation(preset) });
          }}>{!close && <Icon name="spark" size={16} />}<span>{preset.name}</span>
            {close && <><small>{summary}</small><Icon name="chevron" size={16} /></>}
          </button>;
        })}
        {close && !options.length && <p className="muted">暂无备车预设。</p>}
      </div>
      {options.some(option => !option.content) && canEdit && <p className="control-help">当前车辆或账号不支持预设中的部分操作。</p>}
      {prepareBlock && !cmd.reason() && <p className="control-help">{prepareBlock[0]}</p>}
      {close && <button className="btn ink-button" disabled={!canEdit} onClick={() => showManager(true)}>管理预设</button>}
    </Section>;
  const editors = <>
    {manager && !editor && <Sheet title="管理备车预设" close={() => showManager(false)} showClose>
      {saved.presets.map(p => <Row key={p.id} icon="spark" label={'编辑' + p.name} title={p.name} right={<Icon name="edit" size={15} />} onClick={() => setEditor(p)} />)}
      <button className="btn accent prep-add" onClick={newPreset}><Icon name="plus" size={17} />新建预设</button>
    </Sheet>}
    {editor && <PresetEditor initial={editor} save={savePreset} close={() => setEditor(undefined)} remove={saved.presets.some(p => p.id === editor.id) ? () => {
      setSaved(prev => { const presets = prev.presets.filter(p => p.id !== editor.id); return { ...prev, presets, selected: prev.selected === editor.id ? presets[0]?.id ?? '' : prev.selected }; });
      setEditor(undefined);
    } : undefined} />}
    {schedules && <PreparationSchedules presets={saved.presets} selected={saved.selected} close={() => showSchedules(false)} />}
  </>;
  if (close) {
    if (editor || manager || schedules) return editors;
    if (cmd.command) return null;
    const back = () => setPanel('menu');
    if (panel === 'key') return <Sheet key="key" title="蓝牙钥匙" sub={bluetooth.demo ? undefined : bluetooth.label}
      showClose close={close} back={back} className="control-subpanel">
      <BluetoothKeyCard key={String(bluetooth.keyLive)} bluetooth={bluetooth} scope={scope} compact />
    </Sheet>;
    if (bluetooth.demo && (panel === 'handset' || panel === 'more')) {
      const compact = panel === 'handset';
      return <Sheet key="handset" title="中控手机遥控器" showClose close={close} back={compact ? back : () => setPanel('handset')}
        className="handset-sheet">
        <div className={compact ? 'handset-summary' : 'cabin-remote-page'}>
          <CabinHandset compact={compact} threeRows={m.vehicle?.seatLayout === 1} />
          {compact && <div className="handset-more">
            <span>模拟车机状态，不连接蓝牙或播放音乐。</span>
            <button type="button" className="link" onClick={() => setPanel('more')}>更多控制</button>
          </div>}
        </div>
      </Sheet>;
    }
    if (panel === 'prepare') return <Sheet key="prepare" title="一键备车" showClose close={close} back={back} className="control-subpanel">
      {presets}
    </Sheet>;
    const plans = m.simulated ? readSetting<PreparationPlan[]>('demo-preparation:' + m.vehicleId, [])
      : queries.getQueryData<PreparationPlan[]>(preparationKey(m.cloudKey));
    const count = plans?.filter(p => p.enable && !planExpired(p)).length;
    const enabled = bluetooth.demo ? readSetting<{ enabled?: boolean }>('demo-bluetooth-key:' + scope, {}).enabled ?? true
      : bluetooth.keyConfig?.enabled;
    const keyStatus = enabled == null ? bluetooth.keyLive ? '读取中' : '不可用' :
      !enabled ? '已关闭' : bluetooth.keySession ? '已连接' : bluetooth.keyConfig?.pending ? '已开启 · 待连接' : '已开启';
    return <Sheet key="menu" title="车辆控制" showClose close={close} className="control-menu">
      <ControlNotice />
      <VehicleShortcuts compact />
      <SentryControl compact />
      <div className="control-menu-list">
        {m.cabin.action(120) && <button type="button" disabled={!!cmd.reason('find')} onClick={cmd.find}>
          鸣笛寻车<Icon name="chevron" size={16} /></button>}
        <button type="button" aria-label="蓝牙钥匙" onClick={() => setPanel('key')}>
          蓝牙钥匙<small>{keyStatus}</small><Icon name="chevron" size={16} /></button>
        {bluetooth.demo && <button type="button" aria-label="中控手机遥控器" onClick={() => setPanel('handset')}>
          中控手机遥控器<small>{bluetooth.label}</small><Icon name="chevron" size={16} /></button>}
        {canPrepare && <button type="button" aria-label="一键备车" onClick={() => setPanel('prepare')}>
          一键备车<small>{saved.presets.length} 个预设</small><Icon name="chevron" size={16} /></button>}
        {m.cabin.action(361) && <button type="button" aria-label="预约备车" disabled={!!scheduleBlock} onClick={() => showSchedules(true)}>
          预约备车<small>{scheduleBlock?.[0] ?? (count == null ? '' : count ? count + ' 条已开启' : '未开启')}</small><Icon name="chevron" size={16} /></button>}
      </div>
    </Sheet>;
  }
  return <div className="page no-nav vehicle-controls">
    <ControlNotice />
    <BluetoothKeyCard key={String(bluetooth.keyLive)} bluetooth={bluetooth} scope={scope} />
    <SentryControl />
    {m.demo && <Section>
      <div className="proximity-controls" role="group" aria-label="蓝牙控制">{proximityFeatures.map(([id, title, icon]) =>
      <button key={id} type="button" aria-disabled={id === 'remote' ? !bluetooth.allowed : true}
        onClick={id === 'remote' ? () => { if (bluetooth.allowed) navigate('/control/remote'); } : construction}>
        <Icon name={icon} size={23} /><span>{title}</span></button>)}</div>
    </Section>}
    {canPrepare && presets}
    {m.cabin.action(361) && <Section className="schedule-entry"><Row icon="clock" title="预约备车" sub={scheduleBlock?.[0]} disabled={!!scheduleBlock} onClick={() => showSchedules(true)} /></Section>}
    {editors}
  </div>;
}
