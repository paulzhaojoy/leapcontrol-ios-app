import { useRef, useState } from 'react';
import { Section, Sheet } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { sentryAccessIssue } from '../../data/cloud/sentryControl';
import { useModelContext } from '../context';
import { useVehicleControls } from './controls';

export function SentryIndicator() {
  const { keepSentry } = useVehicleControls();
  return <span className="sentry-indicator">{keepSentry ? '保持哨兵' : '哨兵模式'}</span>;
}

function SentrySlider({ disabled }: { disabled: boolean }) {
  const c = useVehicleControls();
  const mode = c.keepSentry ? 2 : c.sentry ? 1 : 0;
  const [position, setPosition] = useState<number>();
  const drag = useRef<{ id: number; start: number; moved: boolean }>();
  const suppress = useRef(false);
  const choose = (next: number) => {
    if (!disabled && next !== mode) c.toggleSentry(next > 0, next === 2);
  };
  const offset = (x: number) => Math.max(0, Math.min(66, x));
  function cancel() {
    drag.current = undefined;
    setPosition(undefined);
  }
  const preview = position == null ? mode : Math.round(position / 33);
  return <button type="button" className="sentry-slider" role="slider" aria-label="哨兵模式" disabled={disabled}
    aria-valuemin={0} aria-valuemax={2} aria-valuenow={preview} aria-valuetext={['已关闭', '单次开启', '保持哨兵'][preview]}
    aria-description="轻点开关，拖至最右保持哨兵" data-mode={preview} data-dragging={position != null || undefined}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return;
      suppress.current = false;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id: e.pointerId, start: e.clientX, moved: false };
    }}
    onPointerMove={e => {
      const p = drag.current;
      if (p?.id !== e.pointerId || (!p.moved && Math.abs(e.clientX - p.start) < 5)) return;
      p.moved = true;
      setPosition(offset(mode * 33 + e.clientX - p.start));
    }}
    onPointerUp={e => {
      const p = drag.current;
      if (p?.id !== e.pointerId) return;
      if (p.moved) {
        suppress.current = true;
        choose(Math.round(offset(mode * 33 + e.clientX - p.start) / 33));
      }
      cancel();
    }}
    onLostPointerCapture={e => { if (e.target === e.currentTarget) cancel(); }} onPointerCancel={cancel}
    onKeyDown={e => {
      const keys: Record<string, number> = { Home: 0, End: 2, ArrowLeft: mode - 1, ArrowDown: mode - 1, ArrowRight: mode + 1, ArrowUp: mode + 1 };
      if (!Object.hasOwn(keys, e.key)) return;
      e.preventDefault();
      choose(Math.max(0, Math.min(2, keys[e.key])));
    }}
    onClick={e => { if (!suppress.current || e.detail === 0) choose(mode ? 0 : 1); suppress.current = false; }}>
    <span aria-hidden="true"><i /><i /><i /><b style={{ transform: 'translateX(' + (position ?? mode * 33) + 'px)' }} /></span>
  </button>;
}

export function SentryControl({ compact = false }: { compact?: boolean }) {
  const m = useModelContext();
  const c = useVehicleControls();
  const [info, setInfo] = useState<HTMLButtonElement>();
  if (sentryAccessIssue(m.vehicle)) return null;
  const blocked = c.reason('sentry');
  const status = blocked?.[0] ?? (c.keepSentry ? c.sentry ? '保持哨兵' : '保持哨兵 · 本次未开启' : c.sentry ? '仅本次开启' : '已关闭');
  const row = <div className={compact ? 'sentry-compact' : 'sentry-row' + (blocked ? ' unavailable' : '')}>
    {!compact && <span className="control-icon"><Icon name="shield" size={22} /></span>}
    <div className="sentry-label"><div className="sentry-compact-head"><strong>哨兵模式</strong>
      <button type="button" aria-label="哨兵模式说明" aria-expanded={!!info} onClick={e => setInfo(e.currentTarget)}><Icon name="info" size={16} /></button>
    </div><small>{status}</small></div>
    <SentrySlider disabled={!!blocked} />
    {info && <Sheet title="哨兵模式说明" className="sentry-explanation" anchor={info} close={() => setInfo(undefined)} decorated={false}>
      <p><b>哨兵模式</b> 轻点开关，开启或关闭本次驻车监测。</p>
      <p><b>保持哨兵</b> 拖至最右，{m.simulated ? '重新打开应用时保留演示状态。' :
        '每次打开 App 或回到前台时，若车辆已挂 P 挡且哨兵关闭，将按控车验证设置尝试开启。'}</p>
      <p>拖回中间只保留本次开启。驻车监测会消耗车辆电量。</p>
      {!m.simulated && c.keepSentry && <button type="button" className="link" onClick={() => {
        c.cancelKeepSentry();
        setInfo(undefined);
      }}>取消保持，不改变车端状态</button>}
    </Sheet>}
  </div>;
  return compact ? row : <Section>{row}</Section>;
}
