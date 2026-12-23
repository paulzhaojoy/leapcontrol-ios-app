import { MotionValue } from './MotionValue';
import { useId, useState } from 'react';
import type { Trip, Charge } from '../../data/ha/measurements';
import type { ParkedDrain } from '../../data/modelsource';
import { periodTitles, type RecordPeriod } from '../../data/recordPeriod';
import { chargeCostTotals } from '../../data/tariff';
import { value } from '../../ui/components';
import { useSavedPageView } from '../../ui/pageNavigation';
import { useModelContext } from '../context';
import { expenseReadings } from './Expenses';

export function chargeMinutes(row: Charge) {
  const end = row.endedAt ?? row.powerTimeline?.at(-1)?.at;
  return end == null || end < row.startedAt ? null : (end - row.startedAt) / 60_000;
}

function sum(values: (number | null)[]) {
  const known = values.filter((v): v is number => v != null);
  const total = known.length ? known.reduce((a, b) => a + b, 0) : null;
  return { total, partial: !!known.length && known.length < values.length, mean: total === null ? null : total / known.length };
}

type Reading = readonly [label: string, number: string, unit?: string, partial?: boolean];

function Summary({ title, metrics, more, charging = false, parked = false }: { title: string; metrics: Reading[]; more: Reading[]; charging?: boolean; parked?: boolean }) {
  const saved = useSavedPageView();
  const [expanded, setExpanded] = useState(!!saved?.folds['record-summary']);
  const details = useId();
  // 驻车没有额外展开指标，纯展示三列汇总，点击无效。
  const content = metrics.map(([label, amount, unit, partial], i) => <span key={i}>
    <span className="record-summary-label">{label}{partial && ' · 已知'}</span>
    <span className="record-reading num" data-length={amount.length > 6 ? 'long' : amount.length > 4 ? 'mid' : 'short'}>
      <b><MotionValue text={amount} index={i} /></b>{unit && <small>{' ' + unit}</small>}
    </span>
  </span>);
  return <section className="period-summary" aria-label={title + '统计'}>
    {parked ? <div className="record-summary-top" data-parked>{content}</div> : <>
      <button type="button" className="record-summary-top" data-page-fold="record-summary" aria-expanded={expanded} aria-controls={details}
        data-charging={charging || undefined} onClick={() => setExpanded(!expanded)}>
        {content}
      </button>
      <dl className="record-summary-metrics" id={details} hidden={!expanded}>
        {more.map(([label, amount, unit], i) => <div key={i}><dt>{label}</dt>
          <dd className="num"><MotionValue text={amount} index={metrics.length + i} />{unit && <small>{' ' + unit}</small>}</dd></div>)}
      </dl>
    </>}
  </section>;
}

export function RecordSummary({ tab, trips, charges, period }: {
  tab: number; trips: Trip[]; charges: Charge[]; period: RecordPeriod;
}) {
  const model = useModelContext();
  return tab === 0 ? tripSummary(trips, period) : chargeSummary(charges, period, model);
}

function tripSummary(selected: Trip[], period: RecordPeriod) {
  const prefix = periodTitles[period];
  const distance = sum(selected.map(row => row.distanceKm));
  const minutes = sum(selected.map(row => row.durationMin));
  const energy = sum(selected.map(row => row.energyKwh));
  const paired = selected.filter(row => row.distanceKm != null && row.distanceKm > 0 && row.energyKwh != null);
  const pairedKm = sum(paired.map(row => row.distanceKm)).total;
  const efficiency = pairedKm ? 100 * (sum(paired.map(row => row.energyKwh)).total ?? 0) / pairedKm : null;
  return <Summary title={prefix + '行程'} metrics={[
    [prefix + '行驶', value(distance.total, 1), 'km', distance.partial],
    ['行程次数', String(selected.length), '段'],
    ['累计用时', value(minutes.total), '分钟', minutes.partial],
    ['行程耗电', value(energy.total, 1), 'kWh', energy.partial],
  ]} more={[
    ['平均单段', value(distance.mean, 1), 'km'],
    ['平均用时', value(minutes.mean), '分钟'],
    ['百公里能耗', value(efficiency, 1), 'kWh/100km'],
  ]} />;
}

function chargeSummary(selected: Charge[], period: RecordPeriod, { tariff, chargeFees }: ReturnType<typeof useModelContext>) {
  const prefix = periodTitles[period];
  const energy = sum(selected.map(row => row.kwh));
  const minutes = sum(selected.map(chargeMinutes));
  const costs = chargeCostTotals(selected, tariff, chargeFees.get, chargeFees.rate.get);
  const feeTitle = !costs.manualCount ? '预估电费' : costs.manualCount === costs.count ? '实付电费' : '合计电费';
  return <Summary charging title={prefix + '充电'} metrics={[
    [prefix + '充入', value(energy.total, 1), 'kWh', energy.partial],
    ['充电次数', String(selected.length), '次'],
    ['累计用时', value(minutes.total), '分钟', minutes.partial],
    [feeTitle, value(costs.total, 2), '元', !!costs.count && costs.count < selected.length],
  ]} more={[['平均单次', value(energy.mean, 1), 'kWh'], ...expenseReadings(costs).slice(1)]} />;
}

/** 驻车汇总行：与行程/充电共用同一条统计栏，口径与驻车明细一致。 */
export function ParkedSummary({ rows, period }: { rows: ParkedDrain[]; period: RecordPeriod }) {
  const prefix = periodTitles[period];
  const energy = sum(rows.map(row => row.energyKwh));
  const rates = rows.map(row => row.durationHours > 0 ? row.socDropPct / row.durationHours * 24 : null)
    .filter((v): v is number => v != null);
  const avgRate = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
  return <Summary parked title={prefix + '驻车'} metrics={[
    ['归档次数', String(rows.length), '次'],
    ['累计待机耗电', value(energy.total, 1), 'kWh', energy.partial],
    ['日均掉电率', value(avgRate, 1), '%/天'],
  ]} more={[]} />;
}

export function DayTotals({ rows }: { rows: (Trip | Charge)[] }) {
  const trips = 'distanceKm' in rows[0];
  const amount = sum(rows.map(row => 'distanceKm' in row ? row.distanceKm : row.kwh));
  const minutes = sum(rows.map(row => 'durationMin' in row ? row.durationMin : chargeMinutes(row)));
  return <span className="trip-day-totals num">
    <span>{amount.partial && '已知 '}{value(amount.total, 1)} {trips ? 'km' : 'kWh'}</span>
    <span>{minutes.partial && '已知 '}{value(minutes.total)} 分钟</span>
  </span>;
}
