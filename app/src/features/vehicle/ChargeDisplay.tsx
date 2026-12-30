import { useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { Sheet, stamp, Switch, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { demoChargeMetrics } from '../../data/demo';
import { chargeEstimate, chargeEstimateDuration } from '../../data/chargeEstimate';
import { useModelContext } from '../context';

function minutes(start: number, end: number) {
  return Math.max(0, Math.round((end - start) / 60000));
}

export function ChargeDisplay({ action, limit = null }: { action?: ReactNode; limit?: number | null }) {
  const m = useModelContext();
  const { batteryTemperature: temp, power, soc, electricRange, charging, at } = m.current;
  const level = Math.min(100, Math.max(0, soc ?? 0));
  const live = charging === 'charging';
  const fresh = m.scenario === 'normal' && !m.expired;
  const estimate = live && fresh ? chargeEstimate({ remainingChargeMinutes: m.current.remainingChargeMinutes, soc, power }, limit, m.energySettings.capacityKwh) : null;
  const { hours, minutes: remainder } = chargeEstimateDuration(estimate?.minutes ?? 0);
  const demo = m.simulated && m.canSee('mileage') && soc != null && live
    ? demoChargeMetrics(soc, m.energySettings.capacityKwh ?? undefined) : null;
  const recording = (m.usesPhone && m.cloudRecords.activeCharge) || (m.usesHA && m.ha.activeCharge);
  const session = !m.simulated && live && m.canSee('mileage') && recording ? m.findCharge(recording.id) : null;
  const elapsed = demo?.elapsed ?? (session && at ? minutes(session.startedAt, at) : null);
  const added = demo?.kwh ?? session?.kwh ?? (recording && live && m.canSee('mileage') ? recording.kwh : null);
  const reading = (n: number | null | undefined, unit: string, digits = 1) => <>{value(n, digits)} <small>{unit}</small></>;
  return <>
    <section className="charging-status" aria-label="电量与充电数据" data-live={live} data-fill={!level ? 'empty' : level === 100 ? 'full' : 'partial'}>
      <div className="uc-pool" aria-hidden="true">
        <div className="uc-liquid" style={{ height: 'calc(' + level + '% + 12px)' }}>
          <svg className="uc-wave uc-wave-back" viewBox="0 0 200 20" preserveAspectRatio="none">
            <path d="M0 9C15 3 33 1 50 9S82 17 100 9C115 3 133 1 150 9S182 17 200 9V20H0Z" />
          </svg>
          <svg className="uc-wave uc-wave-front" viewBox="0 0 200 20" preserveAspectRatio="none">
            <path d="M0 10C18 3 34 3 50 10S83 17 100 10C118 3 134 3 150 10S183 17 200 10V20H0Z" />
          </svg>
          <div className="uc-pool-body" />
        </div>
        <div className="uc-veil" />
      </div>
      <div className="uc-content">
        <div className="uc-reading">
          {live && <div className="uc-state"><span className="uc-status" role="status">充电中</span>
            <span className="uc-source">{m.simulated ? '交流慢充 · 演示' : at ? stamp(at) + ' 更新' : ''}</span>
          </div>}
          <div className="uc-soc" aria-label="电池电量"><b>{value(soc)}</b>{soc != null && <small>%</small>}</div>
          <div className="uc-range">纯电续航<b>{reading(electricRange, 'km', 0)}</b></div>
        </div>
        <dl className="uc-metrics">
          {live && <div><dt>充电功率</dt><dd>{reading(power, 'kW')}</dd></div>}
          <div className="uc-temperature"><dt>电池最低温</dt><dd>{reading(temp?.celsius, '°C')}</dd></div>
          {live && <>
            <div><dt>充电时长</dt><dd>{reading(elapsed, '分钟', 0)}</dd></div>
            <div><dt>本次充入</dt><dd>{reading(added, 'kWh', 2)}</dd></div>
          </>}
        </dl>
        {live && <div className="uc-estimate">
          <div>
            <span>预计还需</span>
            <strong>{estimate?.minutes ? <>
              {hours > 0 && <>{hours}<small>小时</small></>}
              {remainder > 0 && <>{remainder}<small>分钟</small></>}
            </> : estimate ? '已达上限' : '—'}</strong>
          </div>
          <div>
            {estimate?.target != null && <b>充至 {estimate.target}%</b>}
            <span className={estimate?.source === 'vehicle' ? 'uc-estimate-tag' : undefined}>{!fresh ? '等待车况更新' : !estimate ? '暂时无法估算' :
              estimate.source === 'vehicle' ? '车辆上报' : estimate.source === 'power' ? '按当前功率估算' : '等待车辆结束充电'}</span>
          </div>
        </div>}
      </div>
    </section>
    {action}
  </>;
}

export function ChargeScheduleOption({ label, summary, checked, disabled, edit, toggle }: {
  label: string; summary: string; checked: boolean | null; disabled: boolean; edit: () => void; toggle: () => void;
}) {
  return <div className="charge-option charge-schedule">
    <button type="button" className="charge-schedule-edit" aria-label={label} aria-description={summary + '，设置时间和重复日期'}
      aria-haspopup="dialog" disabled={disabled} onClick={edit}>
      <span>{label}</span><small>{summary}</small><Icon name="edit" size={16} />
    </button>
    <Switch label={'启用' + label} checked={checked === true} disabled={disabled || checked === null} action={toggle} />
  </div>;
}

function point(e: PointerEvent<HTMLDivElement>) {
  const box = e.currentTarget.getBoundingClientRect();
  const x = e.clientX - box.left - box.width / 2, y = e.clientY - box.top - box.height / 2;
  return { angle: Math.atan2(x, -y) * 180 / Math.PI, radius: Math.hypot(x, y) / box.width };
}
const clampAngle = (angle: number) => Math.max(-128, Math.min(128, angle));
const angleOf = (percent: number) => -128 + (percent - 50) * 256 / 50;

export function ChargeLimit({ current, disabled, close, apply }: {
  current: number; disabled: boolean; close: () => void; apply: (percent: number) => void;
}) {
  const [draft, setDraft] = useState(current);
  const [angle, setAngle] = useState<number>();
  const drag = useRef<{ id: number; start: number; last: number; angle: number }>();
  function turn(degrees: number) {
    setAngle(degrees);
    setDraft(50 + 5 * Math.round((degrees + 128) / 25.6));
  }
  function release(cancel: boolean) {
    if (!drag.current) return;
    if (cancel) setDraft(drag.current.start);
    drag.current = undefined;
    setAngle(undefined);
  }
  // The hit region, live progress and thumb all use the same circular arc.
  const degrees = angle ?? angleOf(draft);
  const rad = 128 * Math.PI / 180;
  const x = 96 * Math.sin(rad), y = 120 - 96 * Math.cos(rad);
  const arc = `M${120 - x} ${y} A96 96 0 1 1 ${120 + x} ${y}`;
  return <Sheet title="充电上限" showClose close={close}>
    <div className="uc-dial" role="slider" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-label="充电上限" aria-valuemin={50} aria-valuemax={100}
      aria-valuenow={draft} aria-valuetext={draft + '%'} aria-description="沿弧线滑动，每档 5 个百分点" data-turning={angle !== undefined || undefined}
      onPointerDown={e => {
        if (disabled || !e.isPrimary || e.button !== 0 || drag.current) return;
        const p = point(e);
        if (p.radius < .29 || p.radius > .51 || Math.abs(p.angle) > 142) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, start: draft, last: p.angle, angle: clampAngle(p.angle) };
        turn(drag.current.angle);
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (disabled || d?.id !== e.pointerId) return;
        const a = point(e).angle;
        d.angle = clampAngle(d.angle + ((a - d.last + 540) % 360 - 180));
        d.last = a;
        turn(d.angle);
      }}
      onPointerUp={e => { if (drag.current?.id === e.pointerId) release(disabled); }}
      onPointerCancel={e => { if (drag.current?.id === e.pointerId) release(true); }}
      onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) release(true); }}
      onKeyDown={e => {
        if (disabled || drag.current) return;
        const values: Record<string, number> = { ArrowUp: draft + 5, ArrowRight: draft + 5, ArrowDown: draft - 5, ArrowLeft: draft - 5, Home: 50, End: 100 };
        if (!Object.hasOwn(values, e.key)) return;
        e.preventDefault();
        setDraft(Math.max(50, Math.min(100, Math.round(values[e.key] / 5) * 5)));
      }}>
      <svg viewBox="0 0 240 240" aria-hidden="true">
        <path className="uc-arc-track" d={arc} />
        <path className="uc-arc-fill" d={arc} pathLength="256" strokeDasharray="256" strokeDashoffset={128 - degrees} />
        <g className="uc-arc-thumb" style={{ transform: 'rotate(' + degrees + 'deg)' }}>
          <circle cx="120" cy="24" r="13" fill="var(--dial-ink)" />
          <circle cx="120" cy="24" r="9" fill="var(--card)" />
        </g>
      </svg>
      <div className="uc-dial-reading"><strong>{draft}<small>%</small></strong><small>目标电量</small></div>
      <span className="uc-dial-min">50%</span><span className="uc-dial-max">100%</span>
    </div>
    <button type="button" className="btn accent" disabled={disabled || current === draft || angle != null}
      onClick={() => { if (!disabled && !drag.current && current !== draft) apply(draft); }}>应用上限</button>
  </Sheet>;
}
