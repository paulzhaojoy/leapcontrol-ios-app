import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { VehicleChoices, VehicleNameForm } from '../account/VehicleChoices';
import { useModelContext } from '../context';
import { Icon } from '../../ui/Icon';
import { Sheet } from '../../ui/components';

export function HomeFleet({ active }: { active: boolean }) {
  const model = useModelContext();
  const navigate = useNavigate();
  const [panel, setPanel] = useState<'fleet' | 'rename' | 'fleet-rename'>();
  const pending = useRef<number>();
  const field = useRef<HTMLInputElement>(null);
  function cancelTap() {
    window.clearTimeout(pending.current);
    pending.current = undefined;
  }
  function close() {
    cancelTap();
    setPanel(undefined);
  }
  useEffect(() => {
    if (!active) setPanel(undefined);
    return cancelTap;
  }, [active]);
  useLayoutEffect(() => {
    if (panel === 'rename' || panel === 'fleet-rename') {
      field.current?.focus({ preventScroll: true });
      field.current?.select();
    }
  }, [panel]);
  function rename() {
    cancelTap();
    setPanel('rename');
  }
  function choose(id: string) {
    const car = model.vehicles.find(entry => entry.id === id);
    if (!car || model.expired) return;
    close();
    model.setVehicleId(car.id);
    if (model.shouldGuideBatterySetup(car)) navigate('/vehicles?setting=capacity');
    else model.setToast('已切换至' + (model.localVehicleName(car) || car.nickname));
  }
  return <>
    <div className="name">
      <button type="button" className="name-btn" aria-haspopup="dialog" aria-description="切换车辆，双击修改昵称"
        onDoubleClick={rename} onClick={event => {
          if (!event.detail) { cancelTap(); setPanel('fleet'); return; }
          if (pending.current !== undefined || event.detail === 2) { rename(); return; }
          pending.current = window.setTimeout(() => {
            pending.current = undefined;
            if (!document.querySelector('dialog[open]')) setPanel('fleet');
          }, 260);
        }}>{model.name}</button>
      <button type="button" className="name-chev" aria-label="切换车辆" aria-haspopup="dialog"
        onClick={() => { cancelTap(); setPanel('fleet'); }}><Icon name="chevrond" size={17} /></button>
    </div>
    {active && panel === 'fleet' && <Sheet title="我的车辆" close={close} showClose className="fleet-sheet">
      <div className="settings-detail">
        <VehicleChoices selected={model.vehicleId} choose={choose} disableSelected />
      </div>
      <div className="fleet-option"><span>当前车型</span><small>{model.vehicle?.model} {model.vehicle?.year}</small></div>
      <button className="fleet-option" type="button" onClick={() => setPanel('fleet-rename')}>
        <span>修改昵称</span><small>{model.name}</small><Icon name="chevron" size={14} />
      </button>
    </Sheet>}
    {active && (panel === 'rename' || panel === 'fleet-rename') && <Sheet title="修改昵称" className="fleet-rename" close={close}
      back={panel === 'fleet-rename' ? () => setPanel('fleet') : undefined} showClose>
      <VehicleNameForm field={field} close={close} />
    </Sheet>}
  </>;
}
