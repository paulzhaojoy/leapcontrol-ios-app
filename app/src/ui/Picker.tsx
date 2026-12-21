import { Children, isValidElement, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { modelYear } from '../data/vehiclePicture';
import { Icon } from './Icon';
import { Sheet, SheetButtons } from './components';

type FieldProps = { 'aria-label': string; value: string; onValue: (value: string) => void; disabled?: boolean };
type FrameProps = { label: string; display: ReactNode; disabled?: boolean; className?: string;
  children: (close: () => void) => ReactNode };

function PickerFrame({ label, display, children, disabled, className = '' }: FrameProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const displayId = useId();
  function close() {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  return <><button type="button" ref={trigger} className={'choice-trigger ' + className} aria-label={label}
    aria-haspopup="dialog" aria-describedby={displayId} aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}>
    <span id={displayId}>{display}</span><Icon name="chevrond" size={15} /></button>
    {open && createPortal(<Sheet title={label} close={close} showClose className="choice-sheet">{children(close)}</Sheet>, document.body)}</>;
}

type Option = { value?: string | number; disabled?: boolean; children?: ReactNode };
type Columns = 1 | 2 | 3;
function OptionList({ children, columns = 1 }: { children: ReactNode; columns?: Columns }) {
  const ref = useRef<HTMLDivElement>(null);
  const count = Children.count(children);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const list = ref.current;
      const active = list?.querySelector<HTMLButtonElement>('[aria-pressed=true]');
      if (list && active) list.scrollTop = Math.max(0, active.offsetTop - (list.clientHeight - active.clientHeight) / 2);
    });
    return () => cancelAnimationFrame(frame);
  }, [count]);
  return <div ref={ref} className="choice-list" data-columns={columns} onKeyDown={e => {
    const move: Record<string, number> = { ArrowDown: columns, ArrowUp: -columns, ArrowLeft: -1, ArrowRight: 1 };
    if (!Object.hasOwn(move, e.key) && e.key !== 'Home' && e.key !== 'End') return;
    const choices = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
    const index = choices.indexOf(e.target as HTMLButtonElement);
    if (index === -1) return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? choices.length - 1 : index + move[e.key];
    choices[Math.max(0, Math.min(choices.length - 1, next))]?.focus();
  }}>{children}</div>;
}
function Choice({ value, active, disabled, choose, children }: { value: string; active: boolean; disabled?: boolean; choose: () => void; children: ReactNode }) {
  return <button type="button" className="choice-row" data-value={value} aria-pressed={active} disabled={disabled} onClick={choose}>
    <span>{children}</span>{active && <Icon name="check" size={17} />}</button>;
}
export function Picker({ value, onValue, children, className, columns, disabled, 'aria-label': label }: Omit<FieldProps, 'value'> & {
  value: string | number; children: ReactNode; className?: string; columns?: Columns;
}) {
  const options = Children.toArray(children).filter(isValidElement<Option>).map(({ props }) => ({
    value: String(props.value ?? props.children), label: props.children, disabled: props.disabled,
  }));
  return <PickerFrame label={label} display={options.find(row => row.value === String(value))?.label ?? '请选择'} disabled={disabled} className={className}>
    {close => <OptionList columns={columns}>{options.map(row => <Choice key={row.value} value={row.value} active={row.value === String(value)}
      disabled={row.disabled} choose={() => { onValue(row.value); close(); }}>{row.label}</Choice>)}</OptionList>}</PickerFrame>;
}

type YearOptions = { value: string; years: string[]; loading?: boolean };
export function YearPicker({ value, years, loading, onValue, disabled }: YearOptions & { onValue: (year: string) => void; disabled?: boolean }) {
  return <PickerFrame label="年款" display={value ? value + ' 款' : loading ? '正在读取…' : '选择年款'} disabled={disabled}>
    {close => <YearForm value={value} years={years} loading={loading} apply={year => { onValue(year); close(); }} />}</PickerFrame>;
}
function YearForm({ value, years, loading, apply }: YearOptions & { apply: (year: string) => void }) {
  // A delayed catalogue may supply a default, but never replace typed input.
  const [entry, setEntry] = useState<string>();
  const draft = entry ?? value;
  const year = modelYear(draft);
  return <><form className="choice-entry" onSubmit={e => { e.preventDefault(); if (year) apply(String(year)); }}>
    <input aria-label="输入年款" inputMode="numeric" placeholder="例如 24 或 2024" maxLength={4} value={draft}
      onFocus={e => e.currentTarget.select()} onChange={e => setEntry(e.target.value.replace(/\D/g, ''))} />
    <button className="btn accent sm" disabled={!year}>确定</button></form>
    {!years.length && <p className="choice-caption" role="status">{loading ? '正在读取商城年款…' : '暂无已收录的年款，可直接输入年款查询。'}</p>}
    {years.length > 0 && <><h3 className="choice-caption">商城年款</h3><OptionList columns={3}>{years.map(y =>
      <Choice key={y} value={y} active={y === value} choose={() => apply(y)}>{y} 款</Choice>)}</OptionList></>}</>;
}

const two = (n: number) => String(n).padStart(2, '0');
export function TimePicker(props: FieldProps) {
  return <PickerFrame label={props['aria-label']} display={props.value || '选择时间'} disabled={props.disabled}>
    {close => <TimeForm value={props.value} apply={props.onValue} close={close} />}</PickerFrame>;
}
const wheelStep = 40;
// Keep native scrolling and snap points. Only bend the numerals on screen.
function curveWheel(wheel: HTMLDivElement) {
  const center = wheel.scrollTop / wheelStep;
  const first = Math.max(0, Math.floor(center) - 3);
  const last = Math.min(wheel.childElementCount - 1, Math.ceil(center) + 3);
  for (let i = first; i <= last; i++) {
    const glyph = wheel.children[i].firstElementChild as HTMLElement;
    const angle = (i - center) * Math.PI / 9;
    const front = Math.max(0, Math.cos(angle));
    const scale = 4 / (5 - front);
    const offset = 113 * Math.sin(angle) - (i - center) * wheelStep;
    glyph.style.transform = 'translateY(' + offset + 'px) scale(' + scale + ',' + front * scale + ')';
    glyph.style.opacity = String(front ** 3.8);
  }
}
function TimeWheel({ label, count, current, choose }: { label: string; count: number; current: string; choose: (value: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const initial = useRef(Number(current));
  useLayoutEffect(() => {
    // A child layout effect runs before the parent dialog enters the top layer.
    const frame = requestAnimationFrame(() => {
      if (!ref.current) return;
      ref.current.scrollTop = initial.current * wheelStep;
      curveWheel(ref.current);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  function select(n: number) {
    const index = Math.min(count - 1, Math.max(0, n));
    ref.current!.scrollTop = index * wheelStep;
    choose(two(index));
  }
  return <div className="choice-list time-wheel" role="spinbutton" aria-label={label} aria-valuemin={0}
    aria-valuemax={count - 1} aria-valuenow={Number(current)} aria-valuetext={current + label} tabIndex={0} ref={ref}
    onScroll={e => {
      curveWheel(e.currentTarget);
      const index = Math.min(count - 1, Math.max(0, Math.round(e.currentTarget.scrollTop / wheelStep)));
      if (two(index) !== current) choose(two(index));
    }}
    onKeyDown={e => {
      const n = Number(current);
      const next: Record<string, number> = { ArrowUp: n - 1, ArrowDown: n + 1, PageUp: n - 5, PageDown: n + 5, Home: 0, End: count - 1 };
      if (Object.hasOwn(next, e.key)) { e.preventDefault(); select(next[e.key]); }
    }}>
    {Array.from({ length: count }, (_, i) => <button key={i} className="choice-row" type="button" tabIndex={-1}
      aria-hidden="true" data-value={two(i)} data-selected={two(i) === current || undefined} onClick={() => select(i)}><span>{two(i)}</span></button>)}
  </div>;
}
function TimeColumns({ time, setTime }: { time: string; setTime: React.Dispatch<React.SetStateAction<string>> }) {
  const fields = time.split(':');
  return <div className="time-columns" data-no-sheet-swipe style={{ '--wheel-step': wheelStep + 'px' } as React.CSSProperties}>
    {['小时', '分钟'].map((label, i) => <div key={label}>
      <TimeWheel label={label} current={fields[i]} count={i ? 60 : 24}
        choose={next => setTime(previous => previous.split(':').map((v, index) => i === index ? next : v).join(':'))} />
    </div>)}
  </div>;
}
function TimeForm({ value, apply, close }: { value: string; apply: FieldProps['onValue']; close: () => void }) {
  const [time, setTime] = useState(value || '00:00');
  return <><TimeColumns time={time} setTime={setTime} />
    <SheetButtons cancel={close} action={() => { apply(time); close(); }} label="确定" /></>;
}

type TimeRange = { start: string; end: string };
type RangeProps = TimeRange & { label: string; disabled?: boolean; onChange: (range: TimeRange) => void };
export function TimeRangePicker(props: RangeProps) {
  const { start, end, label, disabled } = props;
  const display = start && end ? start + ' – ' + end : '选择时段';
  return <PickerFrame label={label} display={display} className="time-range-trigger" disabled={disabled}>
    {close => <TimeRangeForm {...props} close={close} />}
  </PickerFrame>;
}

function TimeRangeForm({ start, end, onChange, close }: RangeProps & { close: () => void }) {
  const [from, setFrom] = useState(start || '00:00');
  const [until, setUntil] = useState(end || '00:00');
  return <>
    <div className="time-range-wheels">
      <div role="group" aria-label="开始时间"><b>开始</b><TimeColumns time={from} setTime={setFrom} /></div>
      <div role="group" aria-label="结束时间"><b>结束{until < from && ' · 次日'}</b><TimeColumns time={until} setTime={setUntil} /></div>
    </div>
    {from === until && <p className="time-range-error" role="status">开始和结束时间不能相同</p>}
    <SheetButtons cancel={close} disabled={from === until} action={() => { onChange({ start: from, end: until }); close(); }} label="确定" />
  </>;
}

const isoDay = (d: Date) => String(d.getFullYear()).padStart(4, '0') + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
type DateProps = FieldProps & { min?: string; max?: string };
export function DatePicker({ display, ...props }: DateProps & { display?: ReactNode }) {
  return <PickerFrame label={props['aria-label']} display={display ?? (props.value || '选择日期')} disabled={props.disabled}>
    {close => <Calendar {...props} close={close} />}</PickerFrame>;
}
function Calendar({ value, min, max, onValue, close }: DateProps & { close: () => void }) {
  const today = isoDay(new Date());
  const start = value || today;
  const initial = new Date((min && start < min ? min : max && start > max ? max : start) + 'T12:00:00');
  const [month, setMonth] = useState(() => new Date(initial.getFullYear(), initial.getMonth(), 1));
  const [draft, setDraft] = useState(value);
  const date = new Date(draft + 'T12:00:00');
  const allowed = (day: string) => (!min || day >= min) && (!max || day <= max);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(draft) && Number.isFinite(+date) && isoDay(date) === draft && allowed(draft);
  const shift = (n: number) => new Date(month.getFullYear(), month.getMonth() + n, 1);
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  return <><div className="calendar-heading"><button type="button" className="iconbtn" aria-label="上个月"
      disabled={!!min && isoDay(month) <= min} onClick={() => setMonth(shift(-1))}><Icon name="back" size={17} /></button>
    <b aria-live="polite">{month.getFullYear()} 年 {month.getMonth() + 1} 月</b><button type="button" className="iconbtn" aria-label="下个月"
      disabled={!!max && isoDay(shift(1)) > max} onClick={() => setMonth(shift(1))}><Icon name="chevron" size={17} /></button></div>
    <div className="calendar-grid">{Array.from('一二三四五六日', d => <small key={d}>{d}</small>)}
      {Array.from({ length: (month.getDay() + 6) % 7 }, (_, i) => <span key={'blank' + i} />)}
      {Array.from({ length: days }, (_, i) => { const day = isoDay(new Date(month.getFullYear(), month.getMonth(), i + 1));
        return <button type="button" key={day} aria-label={day} aria-current={day === today ? 'date' : undefined}
          disabled={!allowed(day)} aria-pressed={day === draft} onClick={() => setDraft(day)}>{i + 1}</button>; })}</div>
    <input className="choice-input" aria-label="输入日期" aria-invalid={draft.length === 10 && !valid} placeholder="YYYY-MM-DD" maxLength={10} value={draft} onChange={e => {
      const next = e.target.value; setDraft(next);
      const parsed = new Date(next + 'T12:00:00');
      if (/^\d{4}-\d{2}-\d{2}$/.test(next) && Number.isFinite(+parsed) && isoDay(parsed) === next && allowed(next)) setMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
    }} /><SheetButtons cancel={close} disabled={!valid} action={() => { onValue(draft); close(); }} label="确定" /></>;
}

export function ColorPicker(props: FieldProps & { compact?: boolean }) {
  return <PickerFrame label={props['aria-label']} disabled={props.disabled} className={props.compact ? 'choice-palette' : undefined}
    display={<><i className="choice-swatch" style={{ background: props.value }} /><span className={props.compact ? 'sr-only' : undefined}>{props.value.toUpperCase()}</span></>}>
    {close => <ColorForm value={props.value} apply={props.onValue} close={close} />}</PickerFrame>;
}
function ColorForm({ value, apply, close }: { value: string; apply: FieldProps['onValue']; close: () => void }) {
  const [hex, setHex] = useState(value);
  const valid = /^#[0-9a-f]{6}$/i.test(hex);
  const channels = [1, 3, 5].map(start => parseInt((valid ? hex : value).slice(start, start + 2), 16));
  return <><div className="color-preview" style={{ background: valid ? hex : value }} />
    {['红', '绿', '蓝'].map((label, i) => <label key={label} className="color-channel">{label}<input type="range" aria-label={label} min={0} max={255} value={channels[i]}
      onChange={e => setHex('#' + channels.map((v, j) => (i === j ? e.target.valueAsNumber : v).toString(16).padStart(2, '0')).join(''))} /><span>{channels[i]}</span></label>)}
    <input className="choice-input" aria-label="十六进制颜色" aria-invalid={hex.length === 7 && !valid} value={hex} maxLength={7} onChange={e => setHex(e.target.value)} />
    <SheetButtons cancel={close} disabled={!valid} action={() => { apply(hex.toLowerCase()); close(); }} label="确定" /></>;
}
