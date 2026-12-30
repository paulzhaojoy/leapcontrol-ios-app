import { climateFanControl, climateFanLevel, seats, seatInfo, validClimate } from '../../data/cabin';
import { useState } from 'react';
import { FanSlider, TemperatureSlider } from './ClimateSliders';
import { availableClimatePresets, findClimatePreset, climatePresetIcon, manualClimateModes } from '../../data/cloud/climatePresets';
import { defaultPreparationCircle, permitsPreparationAction, presetSeats } from '../../data/cloud/preparation';
import type { PreparationPreset } from '../../data/cloud/preparation';
import type { Vehicle } from '../../data/types';
import { useModelContext } from '../context';
import { Icon } from '../../ui/Icon';
import { Picker } from '../../ui/Picker';
import { Row, Seg, Sheet, Switch } from '../../ui/components';
import { PlaceSearchSheet } from './PlaceSearchSheet';
import { resolveDestination } from './navigationDestination';

export const initialPresets: PreparationPreset[] = [
  { id: 'commute', name: '日常通勤', destination: null, climate: true, temperature: 24, fan: 2, seat: 'none', steering: false, mirrors: false },
  { id: 'summer', name: '夏日出行', destination: null, climate: true, temperature: 20, fan: 4, seat: 'none', steering: false, mirrors: false },
];
type SavedPresets = { presets: PreparationPreset[]; selected: string; defaultsVersion?: number };

export function loadPreparationPresets(stored: SavedPresets | null, vehicle?: Vehicle) {
  const saved = stored ?? { presets: initialPresets, selected: initialPresets[0].id };
  if (saved.defaultsVersion === 2 || saved.presets.some(p => p.id === 'winter' || p.name === '冬日温暖')) {
    return { ...saved, defaultsVersion: 2 };
  }
  const seatHeat = vehicle && permitsPreparationAction(vehicle, 301);
  const winter: PreparationPreset = { ...initialPresets[0], id: 'winter', name: '冬日温暖', temperature: 26, fan: 3,
    seat: seatHeat ? 'heat' : 'none' };
  return { ...saved, defaultsVersion: 2, presets: [...saved.presets, winter] };
}

export function presetSummary(p: PreparationPreset, vehicle: Vehicle | undefined) {
  const fan = climateFanControl(vehicle);
  const mode = fan === 'manual' && manualClimateModes.find(([key]) => key === p.manualMode);
  const setting = [(mode ? mode[1] : '空调') + ' ' + p.temperature + '℃', fan === 'auto' ? '自动风量' : fan === 'manual' && '风量 ' + p.fan + ' 档'].filter(Boolean).join(' · ');
  const air = (findClimatePreset(p.climatePreset)?.[0] ?? setting) + ' · ' + ((p.circle ?? defaultPreparationCircle(p)) === 'in' ? '内循环' : '外循环');
  return [p.destination?.name, p.climate && air,
    ...presetSeats(p).map(s => seatInfo(s.position).label + '座椅' + (s.feature === 'heat' ? '加热' : '通风') + ' ' + s.level + ' 档'), p.steering && '方向盘加热', p.mirrors && '后视镜加热'].filter(Boolean).join('、');
}

export function PreparationFields({ draft, patch, scheduled = false }: {
  draft: PreparationPreset; patch: (update: Partial<PreparationPreset>) => void; scheduled?: boolean;
}) {
  const m = useModelContext();
  const [picking, setPicking] = useState(false);
  const supports = m.cabin.action;
  const selectedSeats = presetSeats(draft);
  const availableSeats = seats.map(seat => ({
    ...seat, modes: (['heat', 'vent'] as const).filter(feature => m.cabin.seat(seat.position, feature).writable),
  })).filter(seat => seat.modes.length);
  const canClimate = supports(scheduled ? 171 : 170) || !scheduled && supports(171);
  const temp = m.vehicle?.hvac?.temperature ?? { min: 16, max: 32 };
  const fan = m.vehicle?.hvac?.fan ?? { min: 1, max: 7 };
  const manualFan = m.cabin.fanControl === 'manual' && fan.min < fan.max;
  const canLocation = m.canSee('location') && supports(180);
  const presets = availableClimatePresets(m.vehicle);
  const selected = presets.find(p => p[2].mode === draft.climatePreset);
  const temperature = selected?.[2].temp ?? draft.temperature;
  const fanLevel = climateFanLevel(m.vehicle, selected?.[2].fan ?? draft.fan);
  const circle = draft.circle ?? defaultPreparationCircle(draft);
  function adjust(update: Partial<PreparationPreset>) {
    patch({ climatePreset: undefined, temperature, fan: fanLevel, circle, ...update });
  }
  const wheel = supports(320), mirrors = supports(440);
  return <>
      {canLocation && <div className="prep-group">
        <Row icon="locate" title="导航目的地" right={draft.destination?.name || '选择地点'} disabled={!canLocation} onClick={() => setPicking(true)} />
        {draft.destination && <button className="link prep-remove-dest" onClick={() => patch({ destination: null })}>移除目的地</button>}
      </div>}
      {canClimate && <div className="prep-group">
        <div className="cRow"><Icon name="climateFan" size={18} /><strong className="cL">空调</strong>
          <Switch checked={draft.climate} label="预设空调" disabled={!draft.climate && (scheduled ? !supports(171) : !supports(170) && !supports(171))} action={() => patch({ climate: !draft.climate })} /></div>
        {draft.climate && <div className="prep-air-controls">
          <TemperatureSlider range={temp} value={temperature} reading={temperature} step={1} onChange={temperature => adjust({ temperature })} />
          {manualFan && <FanSlider range={fan} value={fanLevel} onChange={fan => adjust({ fan })} />}
          <div className="climate-quick" role="group" aria-label="备车空调预设">
            {m.cabin.fanControl === 'manual' && manualClimateModes.map(([mode, label, icon]) =>
              <button type="button" key={mode} aria-pressed={!selected && draft.manualMode === mode}
                onClick={() => adjust({ manualMode: draft.manualMode === mode && !selected ? undefined : mode })}>
                <i><Icon name={icon} size={21} /></i><span>{label}</span></button>)}
            {presets.map(p => <button type="button" key={p[2].mode} aria-pressed={selected === p}
              onClick={() => patch({ climatePreset: selected === p ? undefined : p[2].mode, circle: undefined })}>
              <i><Icon name={climatePresetIcon(p)} size={21} /></i><span>{p[0]}</span></button>)}
          </div>
          <div className="cRow prep-circle"><Icon name="airRecirculate" size={18} /><span className="cL">空气循环</span>
            <Seg label="空气循环" options={[['in', '内循环'], ['out', '外循环']]} current={circle}
              choose={next => patch({ circle: next })} /></div>
        </div>}
      </div>}
      {availableSeats.length > 0 && <section className="prep-group prep-seats" aria-label="座椅设置">
        <h3>座椅</h3>
        {availableSeats.map(({ position, label, modes }) => {
          const current = selectedSeats.find(s => s.position === position);
          const options = modes.flatMap(feature => [1, 2, 3].map(level => ({
            position, feature, level, key: feature + level, label: (feature === 'heat' ? '加热' : '通风') + ' ' + level + ' 档',
          })));
          return <div className="cRow" key={position}><Icon name="seatComfort" size={18} /><span className="cL">{label}</span>
            <Picker aria-label={label + '座椅设置'} value={current ? current.feature + current.level : 'skip'} onValue={key => {
              const next = selectedSeats.filter(s => s.position !== position);
              const option = options.find(o => o.key === key);
              if (option) next.push({ position, feature: option.feature, level: option.level });
              patch({ seatSettings: next });
            }}><option value="skip">跳过</option>{options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}</Picker>
          </div>;
        })}
      </section>}
      {(wheel || mirrors) && <div className="prep-group">
        {wheel && <div className="cRow"><Icon name="steering" size={18} /><span className="cL">方向盘加热</span>
          <Switch checked={draft.steering} label="方向盘加热" action={() => patch({ steering: !draft.steering })} /></div>}
        {mirrors && <div className="cRow"><Icon name="sideMirror" size={18} /><span className="cL">后视镜加热</span>
          <Switch checked={draft.mirrors} label="后视镜加热" action={() => patch({ mirrors: !draft.mirrors })} /></div>}
      </div>}
      {picking && canLocation && <PlaceSearchSheet close={() => setPicking(false)} choose={async (place, key, signal) => {
        const destination = await resolveDestination(place, key, m.vehicle?.abilities, signal);
        if (!signal.aborted) { patch({ destination }); setPicking(false); }
      }} />}
  </>;
}

export function PresetEditor({ initial, save, remove, close }: {
  initial: PreparationPreset; save: (preset: PreparationPreset) => void; remove?: () => void; close: () => void;
}) {
  const m = useModelContext();
  const [edited, setDraft] = useState(initial);
  const can = m.cabin.action;
  const draft: PreparationPreset = { ...edited, destination: can(180) && m.canSee('location') ? edited.destination : null,
    climate: edited.climate && (can(170) || can(171)), steering: edited.steering && can(320), mirrors: edited.mirrors && can(440),
    seatSettings: presetSeats(edited).filter(s => m.cabin.seat(s.position, s.feature).writable) };
  const settings = findClimatePreset(draft.climatePreset)?.[2];
  const fan = m.cabin.fanControl === 'auto' ? climateFanLevel(m.vehicle, draft.fan) : draft.fan;
  const valid = !draft.climate || (settings ? availableClimatePresets(m.vehicle).some(([, , p]) => p.mode === settings.mode)
    : validClimate(m.vehicle, draft.temperature, fan));
  const [deleting, setDeleting] = useState(false);
  return <Sheet title={remove ? '编辑备车预设' : '新建备车预设'} close={close} showClose className="prep-editor">
    <div className="prep-edit-body">
      <label className="prep-field">预设名称<input aria-label="预设名称" placeholder="为这套备车设置命名" maxLength={20} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
      <PreparationFields draft={draft} patch={update => setDraft(previous => ({ ...previous, ...update }))} />
    </div>
    <footer className="prep-actions">{remove && <button className="link" onClick={() => setDeleting(true)}>删除预设</button>}
      <button className="btn accent" disabled={!valid || !draft.name.trim() || !presetSummary(draft, m.vehicle)} onClick={() => save({ ...draft, name: draft.name.trim() })}>保存预设</button></footer>
    {deleting && <Sheet title="删除这个预设？" sub="已保存的预约会继续使用各自的配置。" close={() => setDeleting(false)} showClose>
      <button className="btn danger" onClick={remove}>确认删除预设</button></Sheet>}
  </Sheet>;
}
