import { useId, useState } from 'react';
import { Icon } from '../../ui/Icon';
import { Sheet, value } from '../../ui/components';
import { useModelContext } from '../context';
import './tires.css';

const positions = ['左前', '右前', '左后', '右后'];
const labels = { normal: '', low: '偏低', high: '偏高', missing: '未上报' };
type PressureState = keyof typeof labels;

function pressureState(reading: number | null, min: number, max: number): PressureState {
  return reading == null ? 'missing' : reading < min ? 'low' : reading > max ? 'high' : 'normal';
}

function PressureStatus({ states, preview = false }: { states: PressureState[]; preview?: boolean }) {
  const outside = states.filter(s => s === 'low' || s === 'high').length;
  const missing = states.filter(s => s === 'missing').length;
  const state = outside ? (states.includes('high') ? 'high' : 'low') : missing ? 'missing' : 'normal';
  const message = outside ? outside + (preview ? ' 个轮胎将触发提醒' : ' 个轮胎超出范围') :
    missing === positions.length ? '暂无胎压数据' : missing ? '胎压未完整上报' : '均在提醒范围内';
  return <span className="pressure-status" data-pressure-state={state} role="status">
    <Icon name={outside ? 'alert' : missing ? 'info' : 'check'} size={15} />{message}
  </span>;
}

function TopView({ states }: { states: PressureState[] }) {
  return <svg className="tire-car" viewBox="0 0 148 228" role="img" aria-label="车辆顶视图，车头朝上">
    <g className="tire-body" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
      <path d="M67 11L74 5L81 11" strokeWidth="2" />
      <path d="M74 19C42 19 27 28 27 57V182Q27 211 53 211H95Q121 211 121 182V57C121 28 106 19 74 19Z"
        fill="var(--card)" fillOpacity=".55" strokeWidth="1.6" />
      <path d="M38 68Q74 52 110 68L103 90Q74 82 45 90ZM45 163Q74 169 103 163L108 179Q74 190 40 179Z"
        fill="currentColor" fillOpacity=".24" stroke="none" />
      <path d="M38 93V155M110 93V155" strokeWidth="1.5" opacity=".55" />
    </g>
    {states.map((state, index) => <g key={index} className="tire-wheel" data-pressure-state={state}
      transform={'translate(' + (index % 2 ? 126 : 22) + ' ' + (index < 2 ? 57 : 171) + ')'}>
      <path d={index % 2 ? 'M5 0H21' : 'M-5 0H-21'} stroke="currentColor" opacity=".52" />
      <rect x="-5" y="-15" width="10" height="30" rx="5" fill="currentColor" />
    </g>)}
  </svg>;
}

function PressureField({ title, amount, invalid, update }: {
  title: string; amount: string; invalid: boolean; update: (next: string) => void;
}) {
  const id = useId();
  const number = Number(amount);
  const adjust = (delta: number) => update(String(Math.max(1, Math.round(number) + delta)));
  return <div className="pressure-field">
    <label htmlFor={id}>{title}</label>
    <div className="pressure-stepper">
      <button type="button" aria-label={'降低' + title} disabled={number <= 1} onClick={() => adjust(-1)}><Icon name="minus" size={17} /></button>
      <input id={id} type="number" aria-label={title + '（kPa）'} aria-invalid={invalid}
        inputMode="numeric" min={1} step={1} value={amount} onChange={e => update(e.currentTarget.value)} />
      <small>kPa</small>
      <button type="button" aria-label={'提高' + title} disabled={number >= Number.MAX_SAFE_INTEGER} onClick={() => adjust(1)}><Icon name="plus" size={17} /></button>
    </div>
  </div>;
}

export function Tires({ close }: { close: () => void }) {
  const { current, tireRange, setTireRange } = useModelContext();
  const [draft, setDraft] = useState<{ min: string; max: string }>();
  const min = draft ? Number(draft.min) : tireRange.min, max = draft ? Number(draft.max) : tireRange.max;
  // Keep all four positions even when the vehicle has not reported its first frame.
  const states = positions.map((_, i) => pressureState(current.tires[i] ?? null, min, max));
  if (draft) {
    const lowValid = Number.isSafeInteger(min) && min > 0;
    const highValid = Number.isSafeInteger(max) && max > 0;
    const valid = lowValid && highValid && min < max;
    const changed = min !== tireRange.min || max !== tireRange.max;
    return <Sheet key="range" title="胎压提醒范围" close={close} back={() => setDraft(undefined)} showClose>
      <form className="tire-range" onSubmit={e => {
        e.preventDefault();
        if (valid && changed) { setTireRange({ min, max }); setDraft(undefined); }
      }}>
        <PressureField title="最低胎压" amount={draft.min} invalid={!lowValid || highValid && min >= max}
          update={next => setDraft({ ...draft, min: next })} />
        <PressureField title="最高胎压" amount={draft.max} invalid={!highValid || lowValid && min >= max}
          update={next => setDraft({ ...draft, max: next })} />
        {valid ? <PressureStatus states={states} preview /> :
          <span className="pressure-status" data-pressure-state="high" role="status">
            <Icon name="alert" size={15} />{lowValid && highValid ? '最低胎压需小于最高胎压。' : '请输入大于零的整数。'}
          </span>}
        <button type="submit" className="btn ink-button" disabled={!valid || !changed}>保存范围</button>
      </form>
    </Sheet>;
  }
  return <Sheet key="pressure" title="胎压" close={close} showClose className="tire-sheet">
    <div className="tire-overview">
      <div className="tire-summary"><span>四轮胎压 · kPa</span><PressureStatus states={states} /></div>
      <div className="tire-diagram">
        <TopView states={states} />
        {positions.map((label, index) => {
          const reading = current.tires[index], state = states[index];
          const alert = state === 'low' || state === 'high';
          return <div className={'tire tire-point tire-' + index} key={label} data-pressure-state={state}
            data-pressure-alert={alert || undefined} role="group" aria-label={label + '轮，' + (reading == null ?
              '未上报' : value(reading) + ' kPa' + (alert ? '，' + labels[state] : ''))}>
            <span aria-hidden="true">{label}{alert && <small>{labels[state]}</small>}</span>
            {reading == null ? <span className="tire-unknown" aria-hidden="true">未上报</span> :
              <b className="num" aria-hidden="true">{value(reading)}</b>}
          </div>;
        })}
      </div>
    </div>
    <button type="button" className="tire-footer" aria-label="设置范围" aria-description={min + '–' + max + ' kPa'}
      onClick={() => setDraft({ min: String(min), max: String(max) })}>
      提醒范围<small>{min}–{max} kPa</small><Icon name="edit" size={16} /></button>
    <p className="tiny muted">以车辆铭牌标注的冷胎压力为准。</p>
  </Sheet>;
}
