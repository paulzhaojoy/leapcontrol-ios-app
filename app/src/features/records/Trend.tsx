import { Fragment, useState } from 'react';
import { Seg, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import type { EnergyDay } from '../../data/types';
import { useDailyPlot } from './useDailyPlot';
import { MotionValue } from './MotionValue';
import { useChartReveal } from './useChartReveal';
import { StatIcon, dateCaption } from './PeriodMetric';

const metrics = [
  { key: 'km', label: '里程', unit: 'km', color: 'var(--stat-blue)' },
  { key: 'kwh', label: '耗电', unit: 'kWh', color: 'var(--stat-green)' },
  { key: 'efficiency', label: '百公里能耗', unit: 'kWh/100km', color: 'var(--stat-orange)' },
] as const;

type Period = 'current' | 'week' | 'month';

export function Trend({ active, period, choose, rows, loading, mileageLoading }: {
  active: boolean; period: Period; choose: (period: Period) => void; rows: EnergyDay[]; loading: boolean; mileageLoading: boolean;
}) {
  const [series, setSeries] = useState(0);
  const [line, setLine] = useState(false);
  const metric = metrics[series];
  const pending = metric.key === 'km' ? mileageLoading : loading;
  const values = rows.map(row => pending ? null : row[metric.key]);
  const numbers = values.filter((v): v is number => v !== null);
  const reveal = useChartReveal<SVGGElement>(numbers.length ? [metric.key, period, line, ...values].join(',') : null);
  const paired = rows.filter(r => r.km !== null && r.km > 0 && r.kwh !== null);
  const knownKm = paired.reduce((s, r) => s + r.km!, 0);
  const total = !numbers.length ? null : metric.key === 'efficiency'
    ? knownKm ? 100 * paired.reduce((s, r) => s + r.kwh!, 0) / knownKm : null
    : numbers.reduce((sum, n) => sum + n, 0);
  const max = Math.max(1, ...numbers);
  const step = 10 ** Math.floor(Math.log10(max));
  const topTick = Math.ceil(max / (step / 2)) * step / 2;
  const left = 30, right = 349, top = 10, bottom = 63;
  const { bindings, guide, index, spacing, x } = useDailyPlot(rows, 350, left, right, active,
    numbers.length ? values.indexOf(Math.max(...numbers)) : rows.length - 1);
  const y = (v: number) => bottom - v * (bottom - top) / topTick;
  const week = period !== 'month';
  const weekdays = '一二三四五六日';
  const width = Math.min(19, spacing * .62);
  let path = '';
  values.forEach((v, i) => {
    if (v !== null) path += (i > 0 && values[i - 1] !== null ? 'L' : 'M') + x(i) + ' ' + y(v) + ' ';
  });
  return <div className="card chart-card trend-card" style={{ '--series': metric.color } as React.CSSProperties}>
    <div className="chart-head"><h3><StatIcon icon="chart" />里程与能耗</h3>
      <div className="trend-controls">
        <Seg options={[[ 'current', '本周'], ['week', '上周'], ['month', '上月']]} current={period} choose={choose} label="时间范围" />
        <button type="button" className="chart-style" aria-label={line ? '切换为柱状图' : '切换为折线图'} onClick={() => setLine(!line)}>
          <Icon name={line ? 'lineChart' : 'barChart'} size={18} />
        </button>
      </div>
    </div>
    <div className="trend-overview">
      <div className="trend-total num"><b><MotionValue pending={pending} text={value(total, 1)} /></b> {metric.unit}</div>
      <div className="series-chips" role="group" aria-label="趋势指标">{metrics.map((m, i) =>
        <button type="button" className="schip" aria-pressed={series === i} key={m.key} onClick={() => setSeries(i)}>{m.label}</button>)}
      </div>
    </div>
    <div {...bindings} className={'energy-plot' + (guide ? ' show-guide' : '')} role="group" tabIndex={0}
      aria-label={metric.label + '趋势，左右拖动或按方向键查看日期'}>
      <svg className="chart-svg" viewBox="0 0 350 84" role="img" aria-label={metric.label + ' · ' + metric.unit}>
        {[0, topTick / 2, topTick].map(n => <Fragment key={n}>
          <line x1={left} x2={right} y1={y(n)} y2={y(n)} stroke="var(--line-strong)" />
          {!pending && <text x={23} y={y(n) + 4} textAnchor="end" fontSize={12} fill="var(--text2)">{n}</text>}
        </Fragment>)}
        {!!numbers.length && <g className="plot-series" key={metric.key + period + line} ref={reveal}>
          {line && <path data-trace="" pathLength="1" d={path} fill="none" strokeWidth={2.2} stroke={metric.color} strokeLinejoin="round" />}
          {values.map((n, i) => n === null ? null : line ?
            <circle data-land="" key={i} cx={x(i)} cy={y(n)} r={i === index ? 3.75 : 2.5} fill={metric.color} stroke="var(--card)" /> :
            <rect data-grow="Y" key={i} x={x(i) - width / 2} y={y(n)} width={width} height={Math.max(1, bottom - y(n))} rx={week ? 4 : 2}
              fill={metric.color} opacity={i === index ? 1 : .46} />)}
        </g>}
        {index >= 0 && <line className="energy-guide" y1={top} y2={bottom} x1={x(index)} x2={x(index)} />}
        {rows.map((r, i) => (week || i % 5 === 0 && rows.length - i > 3 || i === rows.length - 1) &&
          <text key={r.day} x={Math.min(341, x(i))} y="80" textAnchor="middle" fontSize="12"
            fill={i === index ? metric.color : 'var(--text2)'}>{week ? weekdays[i] : Number(r.day.slice(-2))}</text>)}
      </svg>
    </div>
    {rows.length > 0 && <div className="energy-trend-footer">
      <span>{dateCaption(rows[0].day)} – {dateCaption(rows[rows.length - 1].day)}</span>
      <span role="status" id="energy-day-reading">{week ? '周' + weekdays[index] : dateCaption(rows[index].day)}
        {' '}<b className="num"><MotionValue pending={pending} text={value(values[index], 1)} /> {metric.unit}</b></span>
    </div>}
    <p className="composition-note" role="status">{pending ? '正在读取统计数据…' :
      !rows.length ? '本周尚无已结束的完整日期' :
      numbers.length < rows.length && <>空白日期缺少{metric.label}采样，仅统计已读取的数据。</>}</p>
  </div>;
}
