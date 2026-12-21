import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../ui/Icon';
import { Sheet, value } from '../../ui/components';
import { useModelContext } from '../context';
import { useVehicleControls } from './controls';

const degrees = (n: number | null) => value(n, 1).replace(/\.0$/, '');
// Paint the fade as part of each stroke. An outer CSS mask leaves stale tiles in some Android WebViews.
const air = <svg aria-hidden="true" className="air" viewBox="0 0 245 94" fill="none" stroke="url(#home-airflow)" strokeWidth=".68">
  <defs><linearGradient id="home-airflow" gradientUnits="userSpaceOnUse" x1="115" x2="181">
    <stop stopColor="currentColor" stopOpacity="0" /><stop offset="1" stopColor="currentColor" />
  </linearGradient></defs>
  {Array.from({ length: 20 }, (_, i) => {
    const a = i / 19;
    return <path key={i} opacity={.1 + Math.sin(a * Math.PI) * .33}
      d={`M-5 ${43+a*34} C49 ${98-a*26},68 ${-7+a*84},125 ${35+a*18} S180 ${75-a*37},250 ${3+a*36}`} />;
  })}
</svg>;

type Hold = { id: number; x: number; y: number; start: number; next: number; travel: number; timer: number };
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function sweepLight(button: HTMLElement) {
  const glass = button.querySelector('.fan-reflection');
  if (!glass || reducedMotion()) return;
  glass.getAnimations().forEach(a => a.cancel());
  glass.animate([
    { transform: 'translate(-18%,12%) rotate(-12deg)', opacity: 0, easing: 'cubic-bezier(.23,1,.32,1)' },
    { transform: 'translate(0,0) rotate(0deg)', opacity: .78, offset: .38 },
    { transform: 'translate(12%,-8%) rotate(12deg)', opacity: 0 },
  ], { duration: 280 });
}

export function HomeClimate({ active }: { active: boolean }) {
  const m = useModelContext();
  const c = useVehicleControls();
  const [preset, setPreset] = useState<HTMLButtonElement>();
  const [draft, setDraft] = useState<number>();
  const hold = useRef<Hold>();
  const suppress = useRef(false);
  const travel = useRef<HTMLDivElement>(null);
  const power = useRef<HTMLButtonElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const reading = useRef<HTMLSpanElement>(null);
  const previous = useRef<number>();
  const rangeId = useId();
  const writable = m.cabin.action(170);
  const blocked = !!c.reason('climate');
  const { min, max } = m.vehicle?.hvac?.temperature ?? { min: 16, max: 32 };
  const canAdjust = active && writable && !blocked && c.climateOn && max > min;
  const target = draft ?? c.targetTemp;
  const adjusting = draft != null;
  useLayoutEffect(() => {
    if (adjusting && !hold.current) slider.current?.focus({ preventScroll: true });
  }, [adjusting]);
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = draft;
    if (draft == null || last == null || !reading.current || reducedMotion()) return;
    const animation = reading.current.animate([
      { transform: draft > last ? 'translateY(3px)' : 'translateY(-3px)', opacity: .76 },
      { transform: 'translateY(0)', opacity: 1 },
    ], { duration: 115, easing: 'ease-out' });
    return () => animation.cancel();
  }, [draft]);
  function cancel() {
    window.clearTimeout(hold.current?.timer);
    hold.current = undefined;
    setDraft(undefined);
  }
  function finish(next: number, start: number) {
    cancel();
    if (canAdjust && next !== start) c.adjustTemperature(next);
  }
  useEffect(() => {
    if (!active || blocked || !writable) setPreset(undefined);
    if (!canAdjust) cancel();
    return () => window.clearTimeout(hold.current?.timer);
  }, [active, canAdjust, blocked, writable]);
  useEffect(() => {
    const blur = () => { cancel(); setPreset(undefined); };
    window.addEventListener('blur', blur);
    return () => window.removeEventListener('blur', blur);
  }, []);
  return <><section className="card climate" data-adjusting={adjusting || undefined}>
    <Link className="climate-link" to="/climate" aria-label={'车内空调，车内温度 ' + degrees(m.current.inside) + '℃，目标温度 ' + (target == null ? '未上报' : degrees(target) + '℃')}>
      {air}
      <span className="temp-main">{degrees(m.current.inside)}<i>℃</i></span>
      <span className="tile-title">车内空调<Icon name="chevron" size={13} /></span>
      <span className="temp-target">目标 <span className="temp-reading" ref={reading}>{degrees(target)}</span>℃</span>
    </Link>
    {writable && <button ref={power} className={'fan-btn' + (c.climateOn ? ' on' : '')} aria-label="空调开关" aria-pressed={!!c.climateOn}
      aria-controls={rangeId} aria-expanded={adjusting} aria-keyshortcuts={canAdjust ? 'ArrowDown' : undefined}
      aria-description={canAdjust ? '长按后上下滑动调温，或按向下键调温' : undefined} disabled={blocked}
      onKeyDown={e => {
        if (e.key === 'ArrowDown' && canAdjust && !hold.current) {
          e.preventDefault();
          setDraft(c.climate.temp);
        }
      }}
      data-no-tab-swipe onContextMenu={e => e.preventDefault()}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        suppress.current = false;
        if (!canAdjust) return;
        const start = c.climate.temp;
        const press: Hold = { id: e.pointerId, x: e.clientX, y: e.clientY, start, next: start, travel: 0, timer: 0 };
        hold.current = press;
        e.currentTarget.setPointerCapture(e.pointerId);
        sweepLight(e.currentTarget);
        press.timer = window.setTimeout(() => {
          if (hold.current !== press || !power.current || !travel.current) return;
          // Measure the actual thumb travel once. The track shortens on compact phones.
          press.travel = Math.max(1, travel.current.offsetHeight);
          suppress.current = true;
          sweepLight(power.current);
          setDraft(start);
        }, 200);
      }}
      onPointerMove={e => {
        const p = hold.current;
        if (!p || e.pointerId !== p.id) return;
        if (!p.travel) {
          if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 12) { suppress.current = true; cancel(); }
          return;
        }
        p.next = Math.max(min, Math.min(max, p.start + Math.round((p.y - e.clientY) * (max - min) / p.travel)));
        setDraft(p.next);
      }}
      onPointerUp={e => {
        const p = hold.current;
        if (p?.id !== e.pointerId) return;
        finish(p.next, p.start);
      }}
      onPointerCancel={cancel} onLostPointerCapture={cancel}
      onClick={e => { if (!suppress.current || e.detail === 0) c.toggleClimate(); suppress.current = false; }}>
      <span className="fan-face"><span className="fan-reflection" aria-hidden="true" /><Icon name="climateFan" size={23} /></span>
    </button>}
    <div className="preset-actions tile-actions">
      {writable && c.availablePresets.length > 0 && <button className="round-btn" disabled={blocked} onClick={e => setPreset(e.currentTarget)}
        aria-label="空调预设" aria-expanded={!!preset} data-on={c.climateOn && !!c.climate.preset || undefined}>
        <span><Icon name="presetList" size={18} />预设</span></button>}
      {c.hasComfort && <button className="round-btn" onClick={() => c.setSheet('seat')} aria-label="座椅与加热"
        data-on={c.climate.seat > 0 || c.climate.vent > 0 || undefined} data-warm={c.climate.seat > 0 || undefined}>
        <span><Icon name="seatComfort" size={18} />座椅</span></button>}
    </div>
    {active && preset && <Sheet title="空调预设选项" anchor={preset} className="preset-bubble" decorated={false} close={() => setPreset(undefined)}>
      {c.availablePresets.map(p => <button key={p[0]} className="preset-opt" disabled={blocked} aria-pressed={!!c.climateOn && c.climate.preset === p[0]}
        onClick={() => { setPreset(undefined); c.preset(p); }}><Icon name={p[1]} size={21} />{p[0]}</button>)}
    </Sheet>}
  </section>
    {writable && <div className="temp-popover">
      <div className="temp-travel" ref={travel}>
        <i className="temp-grip" style={{ top: (max > min ? (max - (draft ?? c.climate.temp)) / (max - min) * 100 : 0) + '%' }} />
      </div>
      <input id={rangeId} ref={slider} type="range" min={min} max={max} step={Number.isInteger(c.climate.temp) ? 1 : .5}
        disabled={!adjusting} value={draft ?? c.climate.temp} aria-label="快速调节目标温度" aria-orientation="vertical"
        aria-valuetext={target + ' 摄氏度'} aria-description="按回车确认，按退出键取消"
        onChange={e => setDraft(e.currentTarget.valueAsNumber)}
        onBlur={() => { if (!hold.current) cancel(); }}
        onKeyDown={e => {
          if (e.key !== 'Escape' && e.key !== 'Enter') return;
          e.preventDefault();
          power.current?.focus({ preventScroll: true });
          if (e.key === 'Enter') finish(e.currentTarget.valueAsNumber, c.climate.temp);
          else cancel();
        }} />
    </div>}
  </>;
}
