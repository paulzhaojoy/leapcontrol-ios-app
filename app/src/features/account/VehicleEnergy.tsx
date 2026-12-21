import { useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Navigate } from 'react-router-dom';
import { capacityLimits, formatBatteryCapacity, validChargeEfficiency } from '../../data/vehicleEnergy';
import { Icon } from '../../ui/Icon';
import { Section, Sheet, SheetButtons } from '../../ui/components';
import { useReturnToParent } from '../../ui/pageNavigation';
import { useModelContext } from '../context';
import { SettingsPage } from '../settings/SettingsPage';
import './vehicle-energy.css';

type Setup = { onSave: () => void; close: () => void };

function Efficiency({ title, label, value, change }: {
  title: string; label: string; value: number; change: (next: number) => void;
}) {
  const id = useId();
  const adjust = (delta: number) => change(Number.isFinite(value)
    ? Math.min(100, Math.max(50, (Math.round(value * 10) + delta) / 10)) : 90);
  return <div className="efficiency-row">
    <label htmlFor={id}>{title}</label>
    <div className="efficiency-control">
      <button type="button" aria-label={'降低' + label} disabled={value <= 50} onClick={() => adjust(-1)}><Icon name="minus" size={18} /></button>
      <input id={id} aria-label={label} type="number" inputMode="decimal" min={50} max={100} step="0.1"
        value={Number.isFinite(value) ? value : ''} onChange={e => change(e.currentTarget.valueAsNumber)} />
      <span>%</span>
      <button type="button" aria-label={'提高' + label} disabled={value >= 100} onClick={() => adjust(1)}><Icon name="plus" size={18} /></button>
    </div>
  </div>;
}

export function VehicleEnergy({ setup }: { setup?: Setup }) {
  const model = useModelContext();
  const back = useReturnToParent('/vehicle-manage');
  const [draft, setDraft] = useState(model.energySettings);
  const [issue, setIssue] = useState('');
  const choices = model.batteryPacks.choices;
  const [open, setOpen] = useState(!!setup);
  const choosing = open && choices.length > 0;
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const capacityInput = useRef<HTMLInputElement>(null);
  const preset = choices.find(pack => pack.kwh === draft.capacityKwh && pack.basis === draft.capacityBasis);
  useLayoutEffect(() => {
    if (!choosing || !setup) return;
    const panel = list.current;
    const selected = panel?.querySelector<HTMLButtonElement>('[aria-pressed=true]');
    if (panel && selected && selected.offsetTop + selected.offsetHeight > panel.clientHeight) {
      panel.scrollTop = selected.offsetTop - (panel.clientHeight - selected.offsetHeight) / 2;
    }
  }, [choosing]);
  function save() {
    const { capacityKwh, acEfficiency, dcEfficiency } = draft;
    if (setup && (capacityKwh === null || (choosing && !preset))) {
      setIssue(choices.length ? '请选择车型容量或手动填写。' : '请填写电池可用容量。');
    } else if (capacityKwh !== null && !(capacityKwh >= capacityLimits.min && capacityKwh <= capacityLimits.max)) {
      setIssue(`电池可用容量须为 ${capacityLimits.min}–${capacityLimits.max} kWh。`);
    } else if (!validChargeEfficiency(acEfficiency) || !validChargeEfficiency(dcEfficiency)) {
      setIssue('交流和直流充电效率须为 50%–100%。');
    } else {
      model.setEnergySettings(draft);
      if (setup) setup.onSave();
      else { model.setToast('电池与充电设置已保存'); back(); }
    }
  }
  if (!setup && (model.mode === 'ha' || !model.canSee('mileage'))) return <Navigate to="/vehicle-manage" replace />;
  function editCapacity() {
    // Keep focus in the originating tap so iOS can show its decimal keyboard.
    flushSync(() => { setIssue(''); setOpen(false); });
    capacityInput.current?.focus();
    capacityInput.current?.select();
  }
  const capacity = <div className="battery-picker" onKeyDown={event => {
    if (!choosing || event.key !== 'Escape') return;
    event.preventDefault();
    setOpen(false);
    trigger.current?.focus();
  }}>
    {!setup && <div className="capacity-caption">{model.name} · {model.simulated ? '模拟电池容量' : '电池容量'}</div>}
    {choices.length > 0 && <div className="capacity-method" role="group" aria-label="设置方式">
      <button type="button" className="battery-picker-trigger" ref={trigger} aria-expanded={choosing} aria-controls={listId}
        aria-label="车型容量参考" onClick={() => {
          setIssue('');
          if (!choosing) flushSync(() => setOpen(true));
          const options = list.current;
          (options?.querySelector<HTMLButtonElement>('[aria-pressed=true]') ?? options?.querySelector('button'))?.focus();
        }}>
        {choosing ? '按车型选择' : '选择车型配置'}
        {!choosing && <Icon name="chevrond" size={16} />}
      </button>
      <button type="button" className="capacity-edit" onClick={editCapacity}>
        <Icon name="edit" size={16} />手动填写
      </button>
    </div>}
    <div className="battery-picker-options" id={listId} ref={list} hidden={!choosing} role="group" aria-label="车型配置">
      {choices.map(pack => {
        const [variant, year] = pack.label.split(' · ');
        return <button type="button" className="battery-picker-option" key={pack.label} aria-pressed={pack === preset}
          onClick={() => {
            setDraft(current => ({ ...current, capacityKwh: pack.kwh, capacityBasis: pack.basis }));
            setIssue('');
            if (!setup) {
              setOpen(false);
              trigger.current?.focus({ preventScroll: true });
            }
          }}>
          <span className="capacity-variant"><b>{variant}</b>
            <small>{year && year + ' · '}{pack.basis === 'published' ? '公开容量' : '可用容量参考'}</small>
          </span>
          <span className="capacity-kwh">{formatBatteryCapacity(pack.kwh)} <small>kWh</small></span>
          <span className="battery-picker-check">{pack === preset && <Icon name="check" size={14} />}</span>
        </button>;
      })}
    </div>
    <label className="capacity-reading" hidden={choosing}>
      <span className="capacity-label">
        {preset && <span className="capacity-confirmed"><Icon name="check" size={15} />已选</span>}
        {preset?.label ?? '电池可用容量'}
      </span>
      <span className="capacity-value">
        <input ref={capacityInput} type="number" inputMode="decimal" enterKeyHint="done" step="0.01"
          min={capacityLimits.min} max={capacityLimits.max} placeholder="—" aria-label="电池容量（kWh）"
          value={draft.capacityKwh ?? ''} onChange={e => {
            setIssue('');
            setDraft({ ...draft, capacityKwh: e.currentTarget.value ? e.currentTarget.valueAsNumber : null, capacityBasis: undefined });
          }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        <span>kWh</span>
      </span>
      <small>{preset ? (preset.basis === 'published' ? '公开容量，仅供估算' : '可用容量参考') :
        `可填写 ${capacityLimits.min}–${capacityLimits.max} kWh`}</small>
    </label>
  </div>;
  const error = issue && <p className="capacity-error" role="alert">{issue}</p>;
  if (setup) return <Sheet title="选择电池容量" sub={model.name} close={setup.close}
    className={'vehicle-energy-sheet' + (choosing ? ' is-choosing' : '')}>
    {capacity}
    {error || <p className="capacity-hint">用于估算耗电和充电量，可在车辆管理中修改。</p>}
    <SheetButtons cancel={setup.close} action={save} cancelLabel="稍后设置" label="保存并进入" />
  </Sheet>;
  return <SettingsPage title="电池与充电" back="/vehicle-manage" parent="车辆管理" className="vehicle-energy-page">
    {capacity}
    <Section title="充电效率">
      <Efficiency title="交流慢充" label="交流充电效率" value={draft.acEfficiency}
        change={acEfficiency => { setIssue(''); setDraft({ ...draft, acEfficiency }); }} />
      <Efficiency title="直流快充" label="直流充电效率" value={draft.dcEfficiency}
        change={dcEfficiency => { setIssue(''); setDraft({ ...draft, dcEfficiency }); }} />
      <p>可填 50% 至 100%。按本车的充电效率估算电网取电量和电费。</p>
    </Section>
    {error}
    <button type="button" className="btn ink-button" onClick={save}>保存设置</button>
  </SettingsPage>;
}
