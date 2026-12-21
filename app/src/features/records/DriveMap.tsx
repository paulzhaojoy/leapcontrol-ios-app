import { MotionValue } from './MotionValue';
import { useChartReveal } from './useChartReveal';
import { useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import type { EnergyDay } from '../../data/types';
import type { drivingCalendar } from '../../data/energyComposition';
import { DatePicker } from '../../ui/Picker';
import { dateCaption, StatIcon, statNumber } from './PeriodMetric';

const levels = (km?: number | null) => km == null ? 'missing' : km === 0 ? 0 : km < 80 ? 1 : km < 100 ? 2 : km < 120 ? 3 : 4;
const directions = new Map([['ArrowLeft', -7], ['ArrowRight', 7], ['ArrowUp', -1], ['ArrowDown', 1]]);

export function DriveMap({ calendar, today, rows, loading }: {
  calendar: ReturnType<typeof drivingCalendar>; today: string; rows: EnergyDay[]; loading: boolean;
}) {
  const [selection, setSelection] = useState('');
  const { offset, weeks, days, elapsed } = calendar;
  const first = days[0];
  const selected = selection >= first && selection <= today ? selection : today;
  const values = new Map(rows.filter(row => row.day >= first && row.day <= today && row.km != null)
    .map(row => [row.day, row.km!]));
  const total = values.size ? Array.from(values.values()).reduce((sum, km) => sum + km, 0) : null;
  const reveal = useChartReveal<HTMLDivElement>(values.size ? Array.from(values).join(',') : null);
  const month = (day: string) => Number(day.slice(5, 7)) + '月';
  const caption = (day: string) => dateCaption(day) + ' · 周' + '日一二三四五六'[new Date(day).getUTCDay()];
  const partial = values.size < elapsed;
  function read(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const col = Math.floor((e.clientX - box.left) * weeks / box.width);
    const row = Math.floor((e.clientY - box.top) * 7 / box.height);
    const index = col * 7 + row - offset;
    if (row >= 0 && row < 7 && col >= 0 && col < weeks && index >= 0 && index < elapsed) setSelection(days[index]);
  }
  return <section className="card drive-map">
    <div className="drive-map-info">
      <h3 className="k"><StatIcon icon="calendar" />近三月行驶图</h3>
      <div className="drive-map-total">
        <span>{month(first)}至{month(today)}{partial ? '小计' : '累计'}</span>
        <b className="num"><MotionValue pending={loading} text={statNumber(total)} /> <small>km</small></b>
      </div>
      <DatePicker aria-label="选择行驶日期" min={first} max={today} value={selected} onValue={setSelection}
        display={<span className="drive-map-date" aria-live="polite">
          <span>{caption(selected)}</span><b><MotionValue text={statNumber(values.get(selected))} /> <small>km</small></b></span>} />
      <div className="drive-map-scale" role="img" aria-label="每日里程（公里），从浅至深为 0、低于 80、80 至 100、100 至 120、120 及以上">
        少{[0, 1, 2, 3, 4].map(level => <i key={level} data-level={level} />)}多
      </div>
    </div>
    <div className="drive-map-matrix" ref={reveal} data-land="" style={{ '--weeks': weeks } as CSSProperties}>
      <div className="drive-months" aria-hidden="true">{days.map((day, index) => day.endsWith('-01') &&
        <span key={day} style={{ gridColumn: Math.floor((index + offset) / 7) + 1 }}>{month(day)}</span>)}</div>
      <div className="drive-weekdays" aria-hidden="true"><span>一</span><span>四</span><span>日</span></div>
      <div className="drive-grid" role="group" aria-label="逐日里程，每列一周。滑动或用方向键选择日期" data-no-tab-swipe
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          read(e);
        }}
        onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) read(e); }}
        onKeyDown={e => {
          const delta = directions.get(e.key);
          if (!delta) return;
          e.preventDefault();
          const next = days.indexOf(selected) + delta;
          if (next < 0 || next >= elapsed) return;
          setSelection(days[next]);
          e.currentTarget.querySelectorAll('button')[next]?.focus({ preventScroll: true });
        }}>
        {Array.from({ length: offset }, (_, i) => <span key={i} />)}
        {days.map(day => day > today ? <span key={day} className="future-date" aria-hidden="true" /> :
          <button type="button" key={day} data-day={day} data-level={levels(values.get(day))}
            aria-current={day === today ? 'date' : undefined}
            aria-label={day + '，' + (values.has(day) ? statNumber(values.get(day)) + ' 公里' : '暂无记录')}
            aria-pressed={day === selected} tabIndex={day === selected ? 0 : -1} onClick={() => setSelection(day)} />)}
      </div>
    </div>
    <span className="drive-map-note" role="status">{partial && loading ? '正在读取里程…' :
      values.size ? '已记录 ' + values.size + ' 天' + (partial ? '，斜线表示暂无数据' : '') : '近三个月暂无里程记录'}</span>
  </section>;
}
