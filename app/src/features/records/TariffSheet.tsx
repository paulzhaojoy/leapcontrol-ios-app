import { useState } from 'react';
import { splitPeriod, validPeriods } from '../../data/tariff';
import type { TariffPeriod } from '../../data/types';
import { Icon } from '../../ui/Icon';
import { TimeRangePicker } from '../../ui/Picker';
import { Seg, Sheet, SheetButtons } from '../../ui/components';
import { useModelContext } from '../context';
import './tariff.css';

function Stepper({ label, value, change, efficiency = false }: {
  label: string; value: number; change: (value: number) => void; efficiency?: boolean;
}) {
  const min = efficiency ? 50 : 0, max = efficiency ? 100 : Infinity;
  const step = efficiency ? .1 : .01;
  const adjust = (delta: number) => change(Math.min(max, Math.max(min,
    Number(((Number.isFinite(value) ? value : min) + delta).toFixed(6)))));
  return <div className="tariff-stepper">
    <button type="button" aria-label={'降低' + label} disabled={value <= min} onClick={() => adjust(-step)}><Icon name="minus" size={16} /></button>
    <input type="number" inputMode="decimal" aria-label={label} min={min} max={efficiency ? max : undefined} step="any"
      value={Number.isFinite(value) ? value : ''} onFocus={e => e.target.select()} onChange={e => change(e.target.valueAsNumber)} />
    <button type="button" aria-label={'提高' + label} disabled={value >= max} onClick={() => adjust(step)}><Icon name="plus" size={16} /></button>
  </div>;
}

function Periods({ type, rows, update }: { type: string; rows: TariffPeriod[]; update: (rows: TariffPeriod[]) => void }) {
  function edit(index: number, fields: Partial<TariffPeriod>) {
    update(rows.map((p, i) => i === index ? { ...p, ...fields } : p));
  }
  function remove(index: number) {
    const removed = rows[index];
    update(rows.filter((_, i) => i !== index).map(p => p.end === removed.start ? { ...p, end: removed.end } : p));
  }
  return <div className="tariff-periods">
    {rows.map(({ start, end, price }, i) => {
      const label = type + '时段 ' + (i + 1);
      return <div className="period-row" key={i}>
        <TimeRangePicker label={label} start={start} end={end} onChange={range => edit(i, range)} />
        <Stepper label={label + ' 单价'} value={price} change={price => edit(i, { price })} />
        {rows.length > 2 && <button type="button" className="del-period" aria-label={'删除' + label} onClick={() => remove(i)}>
          <Icon name="trash" size={16} /></button>}
      </div>;
    })}
    <button type="button" className="link add-period" aria-label={'添加' + type + '时段'}
      onClick={() => update(splitPeriod(rows))}><Icon name="plus" size={16} />添加时段</button>
  </div>;
}

export function TariffSheet({ close }: { close: () => void }) {
  const m = useModelContext();
  const [draft, setDraft] = useState(m.baseTariff);
  const [type, setType] = useState<'ac' | 'dc'>('ac');
  const [issue, setIssue] = useState('');
  const editEfficiency = m.mode === 'ha';
  const { ac, dc } = draft;
  const peakValley = [
    { start: ac.valleyEnd, end: ac.valleyStart, price: ac.peak },
    { start: ac.valleyStart, end: ac.valleyEnd, price: ac.valley },
  ];
  const custom = ac.mode === 'periods';
  function save() {
    for (const kind of ['ac', 'dc'] as const) {
      const name = kind === 'ac' ? '交流' : '直流';
      const rows = kind === 'dc' ? dc.periods : custom ? ac.periods ?? [] : peakValley;
      const efficiency = draft[kind].efficiency;
      const error = rows.some(p => !Number.isFinite(p.price) || p.price < 0) ? name + '电价须为非负数。' :
        !validPeriods(rows) ? name + '时段须覆盖全天且互不重叠。' :
        editEfficiency && !(efficiency >= 50 && efficiency <= 100) ? name + '效率须为 50%–100%。' : '';
      if (error) { setType(kind); setIssue(error); return; }
    }
    // Switching modes can leave an empty input in the hidden editor.
    const previous = m.baseTariff.ac;
    const periods = !custom && ac.periods && (!validPeriods(ac.periods) ||
      ac.periods.some(p => !Number.isFinite(p.price) || p.price < 0)) ? previous.periods : ac.periods;
    m.setTariff({ ...draft, ac: { ...ac, periods,
      peak: Number.isFinite(ac.peak) && ac.peak >= 0 ? ac.peak : previous.peak,
      valley: Number.isFinite(ac.valley) && ac.valley >= 0 ? ac.valley : previous.valley,
    } });
    close();
  }
  return <Sheet title="电价设置" close={close} showClose className="tariff-sheet">
    <Seg label="充电类型" options={[['ac', '交流慢充'], ['dc', '直流快充']]} current={type} choose={kind => { setType(kind); setIssue(''); }} />
    <div className="tariff-section" key={type} onChange={() => setIssue('')}>
      {type === 'ac' && <Seg label="交流计价方式" options={[['peak', '峰谷电价'], ['periods', '分时电价']]}
        current={ac.mode ?? 'peak'} choose={mode => {
          setIssue('');
          setDraft({ ...draft, ac: { ...ac, mode, periods: mode === 'periods' ? ac.periods ?? peakValley : ac.periods } });
        }} />}
      <div className="tariff-head"><b>{type === 'ac' && !custom ? '电价' : '时段与单价'}</b><span>元/kWh</span></div>
      {type === 'ac' && !custom ? <>
        {([['peak', '峰电价'], ['valley', '谷电价']] as const).map(([key, label]) =>
          <div className="tariff-field" key={key}>{label}<Stepper label={label} value={ac[key]}
            change={price => setDraft({ ...draft, ac: { ...ac, [key]: price } })} /></div>)}
        <div className="tariff-field">谷电时段<TimeRangePicker label="谷电时段" start={ac.valleyStart} end={ac.valleyEnd}
          onChange={({ start, end }) => { setIssue(''); setDraft({ ...draft, ac: { ...ac, valleyStart: start, valleyEnd: end } }); }} /></div>
      </> : <Periods type={type === 'ac' ? '交流' : '直流'} rows={type === 'ac' ? ac.periods ?? peakValley : dc.periods}
        update={periods => { setIssue(''); setDraft({ ...draft, [type]: { ...draft[type], periods } }); }} />}
      {editEfficiency && <div className="tariff-field">充电效率 %<Stepper label={type === 'ac' ? '交流效率' : '直流效率'} efficiency
        value={draft[type].efficiency} change={efficiency => setDraft({ ...draft, [type]: { ...draft[type], efficiency } })} /></div>}
    </div>
    {issue && <p role="alert">{issue}</p>}
    <SheetButtons cancel={close} action={save} label="保存电价" />
  </Sheet>;
}
