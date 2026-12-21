import { useState } from 'react';
import type { RefObject } from 'react';
import { asset, hasLocalCarAssets } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { demoPaintPreview } from '../appearance/demoPaints';

export function VehicleChoices({ selected, choose, manage, disableSelected }: {
  selected?: string; choose: (id: string) => void; manage?: boolean; disableSelected?: boolean;
}) {
  const model = useModelContext();
  return <>{model.vehicles.map(car => {
    const current = selected === car.id;
    const label = car.id === model.vehicleId ? model.name : model.localVehicleName(car) || car.nickname;
    const source = car.source === 'ha' ? 'Home Assistant' : car.boundOwner && !car.shared ? '车主账号' : '授权账号';
    const role = manage ? source : car.shared ? '共享车辆' : current ? '当前车辆' : '授权车辆';
    return <button type="button" key={car.id} className={'vcard' + (current ? ' selected' : '')}
      aria-pressed={current} aria-description={manage ? [car.model, car.year, car.vin?.slice(-4), role].filter(Boolean).join(' · ') : undefined} disabled={disableSelected && current} onClick={() => choose(car.id)}>
      {model.simulated && car.model === 'C10' ? <img className="vehicle-landscape" src={demoPaintPreview(car.id === model.vehicleId ? model.paint : undefined)} alt="" /> :
        hasLocalCarAssets && ['C10','B10'].includes(car.model) ? <img src={asset(car.model === 'B10' ? 'b10.png' : 'c10.png')} alt="" /> :
        <span className="vcard-icon"><Icon name="car" size={30} /></span>}
      <span className="info"><span className="name">{label}</span>
        {!manage && <><span className="meta">{car.model} {car.year || ''}{car.vin && ' · ••••' + car.vin.slice(-4)}</span>
        <span className="meta">{role}</span></>}{manage && model.vehicles.some(other => other.id !== car.id && (model.localVehicleName(other) || other.nickname) === label) && car.vin && <span> · {car.vin.slice(-4)}</span>}</span>
      <span className="vehicle-check" aria-hidden="true">{current && <Icon name="check" size={14} />}</span>
    </button>;
  })}</>;
}

export function VehicleNameForm({ close, field }: { close: () => void; field?: RefObject<HTMLInputElement> }) {
  const { vehicle, name, rename } = useModelContext();
  const [draft, setDraft] = useState(name);
  const valid = !!draft.trim() && [...draft.trim()].length <= 10;
  return <form onSubmit={event => {
    event.preventDefault();
    if (!vehicle || !valid) return;
    rename(vehicle, draft);
    close();
  }}>
    <label className="profile-field">车辆昵称<span className="field"><input ref={field} aria-label="车辆昵称"
      value={draft} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close(); } }}
      onChange={event => setDraft([...event.target.value].slice(0, 10).join(''))} /></span></label>
    <p>最多 10 个字。昵称仅保存在本机当前账号和车辆下。</p>
    <button type="submit" disabled={!valid || !vehicle} className="btn ink-button">保存昵称</button>
  </form>;
}
