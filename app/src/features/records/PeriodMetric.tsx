import { MotionValue } from './MotionValue';
import { useChartReveal } from './useChartReveal';
import type { ReactNode } from 'react';
import type { EnergyPeriod } from '../../data/energyComposition';
import type { EnergyDay } from '../../data/types';
import { value } from '../../ui/components';
import { Icon, type IconName } from '../../ui/Icon';

export const dateCaption = (day: string) => Number(day.slice(5, 7)) + '月' + Number(day.slice(-2)) + '日';

export function statNumber(n: number | null | undefined, digits = 1) {
  return n == null ? '—' : n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function StatIcon({ icon }: { icon: IconName }) {
  return <span className="stat-icon"><Icon name={icon} size={15} /></span>;
}

export function MetricCard({ icon, label, reading, unit, note, children, pending }: {
  icon: IconName; label: string; reading: string; unit?: string; note?: string; children?: ReactNode; pending?: boolean;
}) {
  return <div className="card stat energy-metric">
    <div className="k metric-label"><StatIcon icon={icon} />{label}</div>
    <strong className="v num" data-digits={pending ? 'short' : reading.length >= 8 ? 'long' : reading.length >= 6 ? 'mid' : 'short'}>
      <MotionValue text={reading} pending={pending} />
    </strong>
    {unit && <div className="energy-unit">{unit}</div>}
    <div className="stat-foot">{children}{note && <span>{note}</span>}</div>
  </div>;
}

type Metric = 'km' | 'kwh';
export type Readings = Record<Metric, number | null>;

export function MiniPlot({ points, slots = points.length, line = false, label }: {
  points: (number | null)[]; slots?: number; line?: boolean; label: string;
}) {
  const values = points.flatMap(point => point ?? []);
  const reveal = useChartReveal<SVGSVGElement>(values.length ? [label, line, slots, ...points].join(',') : null);
  if (!values.length) return null;
  const min = line ? Math.min(...values) : 0;
  const range = Math.max(.1, Math.max(...values) - min);
  const step = 160 / slots;
  const x = (i: number) => line ? 4 + 152 * i / Math.max(1, slots - 1) : (i + .5) * step;
  const y = (v: number) => 38 - 32 * (v - min) / range;
  const barWidth = Math.min(19, step * .67);
  const last = points.lastIndexOf(values.at(-1)!);
  let path = '';
  points.forEach((n, i) => {
    if (n !== null) path += (i && points[i - 1] !== null ? 'L' : 'M') + x(i) + ' ' + y(n);
  });
  return <svg ref={reveal} className="stat-mini-plot" viewBox="0 0 160 44" preserveAspectRatio="none" role="img" aria-label={label}>
    {line ? <>
      <path data-trace="" pathLength="1" d={path} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      {points.map((v, i) => v !== null && (i === last || points[i - 1] == null && points[i + 1] == null) &&
        <circle data-land="" key={i} cx={x(i)} cy={y(v)} r="4.5" fill="currentColor" />)}
    </> : Array.from({ length: slots }, (_, i) => {
      const amount = points[i], height = amount == null ? 1.5 : Math.max(2, 42 * amount / range);
      return <rect data-grow={amount == null ? undefined : 'Y'} key={i} x={x(i) - barWidth / 2} y={43 - height} height={height}
        width={barWidth} rx={Math.min(3, barWidth / 5)} fill="currentColor" opacity={amount == null ? .15 : i === last ? 1 : .56} />;
    })}
  </svg>;
}

export function PeriodMetric({ label, icon, period, metric, wide, loading, rows, hours, officialTotal }: {
  label: string; icon: IconName; period: EnergyPeriod; metric: Metric; wide: boolean; loading: boolean;
  rows: EnergyDay[]; hours: Readings[]; officialTotal?: number | null;
}) {
  const known = rows.flatMap(row => row[metric] === null ? [] : [row[metric]]);
  const total = officialTotal ?? (known.length ? known.reduce((sum, n) => sum + n, 0) : null);
  const partial = known.length < rows.length && (officialTotal != null ? wide : known.length > 0);
  const note = partial ? (officialTotal != null ? '图表 ' : '小计 ') + known.length + '/' + rows.length + ' 天' : undefined;
  const unit = metric === 'km' ? 'km' : 'kWh';
  const hourly = period === 'day';
  const points = hourly ? hours.map(hour => hour[metric]) : rows.map(row => row[metric]);
  const hasPoints = points.some(n => n !== null);
  const slots = hourly ? 24 : period === 'week' ? 7 : rows.length;
  const chartLabel = hourly ? '按出发小时' : period === 'week' ? '本周逐日' : '本月逐日';
  const plot = <MiniPlot points={points} slots={slots} label={chartLabel + (metric === 'km' ? '里程' : '能耗')} />;
  if (!wide) return <MetricCard icon={icon} label={label} reading={statNumber(total)} pending={loading} unit={unit} note={loading ? undefined : note}>
    {!loading && !note && plot}
  </MetricCard>;
  const average = total !== null && !hourly ? '日均 ' + value(total / rows.length, 1) + ' ' + unit : undefined;
  return <div className={'card period-metric metric-' + metric}>
    <div className="period-reading"><span className="k"><StatIcon icon={icon} />{label}</span>
      <strong className="num" data-length={statNumber(total).length > 7 ? 'long' : 'short'}>
        <MotionValue text={statNumber(total)} pending={loading} /><small className="energy-unit"> {unit}</small>
      </strong>
      <small>{loading ? '正在读取…' : note ?? average ?? (hourly ? '已记录行程' : '暂无数据')}</small>
    </div>
    {!loading && (hasPoints ? <div className="period-plot">
      <small>{chartLabel}</small>{plot}
      <div><small>{hourly ? '0 时' : dateCaption(rows[0].day)}</small><small>{hourly ? '23 时' : dateCaption(rows[rows.length - 1].day)}</small></div>
    </div> : hourly && total !== null && <small className="period-no-detail">仅有当日汇总</small>)}
  </div>;
}
