import { MotionValue } from './MotionValue';
import { useId, useState } from 'react';
import type { Trip, Charge } from '../../data/ha/measurements';
import type { LiveParkedDrain, ParkedDrain } from '../../data/modelsource';
import { periodTitles, type RecordPeriod } from '../../data/recordPeriod';
import { chargeCostTotals } from '../../data/tariff';
import { value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useSavedPageView } from '../../ui/pageNavigation';
import { useModelContext } from '../context';
import { expenseReadings } from './Expenses';

export function chargeMinutes(row: Charge) {
  // 补录的充电时长以详情口径为准（ext.durationMin），不按起止壁钟时间或列表时长推算
  if (row.ext?.durationMin != null && row.ext.durationMin > 0) return row.ext.durationMin;
  const end = row.endedAt ?? row.powerTimeline?.at(-1)?.at;
  return end == null || end < row.startedAt ? null : (end - row.startedAt) / 60_000;
}

function sum(values: (number | null)[]) {
  const known = values.filter((v): v is number => v != null);
  const total = known.length ? known.reduce((a, b) => a + b, 0) : null;
  return { total, partial: !!known.length && known.length < values.length, mean: total === null ? null : total / known.length };
}

type Reading = readonly [label: string, number: string, unit?: string, partial?: boolean];

function Summary({ title, metrics, more, charging = false }: { title: string; metrics: Reading[]; more: Reading[]; charging?: boolean }) {
  const saved = useSavedPageView();
  const [expanded, setExpanded] = useState(!!saved?.folds['record-summary']);
  const details = useId();
  const content = metrics.map(([label, amount, unit, partial], i) => <span key={i}>
    <span className="record-summary-label">{label}{partial && ' · 已知'}</span>
    <span className="record-reading num" data-length={amount.length > 6 ? 'long' : amount.length > 4 ? 'mid' : 'short'}>
      <b><MotionValue text={amount} index={i} /></b>{unit && <small>{' ' + unit}</small>}
    </span>
  </span>);
  return <section className="period-summary" aria-label={title + '统计'}>
    <button type="button" className="record-summary-top" data-page-fold="record-summary" aria-expanded={expanded} aria-controls={details}
      data-charging={charging || undefined} onClick={() => setExpanded(!expanded)}>
      {content}
    </button>
    <dl className="record-summary-metrics" id={details} hidden={!expanded}>
      {more.map(([label, amount, unit], i) => <div key={i}><dt>{label}</dt>
        <dd className="num"><MotionValue text={amount} index={metrics.length + i} />{unit && <small>{' ' + unit}</small>}</dd></div>)}
    </dl>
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

const liveDateTime = (ts: number | null) => {
  if (ts == null) return '—';
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
};
const liveSoc = (v: number | null) => v == null ? '—' : `${value(v, 1)}%`;
const liveRange = (v: number | null) => v == null ? '—' : `${value(v, 0)} km`;
const liveDrop = (v: number | null, unit: string, digits: number) => v == null ? '' :
  ` ${v >= 0 ? '-' : '+'}${value(Math.abs(v), digits)}${unit}`;

/** 展开后展示魔搭实时驻车观察，仅展示不写库、不计入归档。 */
function LiveParkedCard({ live }: { live: LiveParkedDrain }) {
  if (live.error) {
    return <div className="parked-live-card">
      <div className="parked-live-title"><span className="live-dot" />当前驻车实时掉电（观察中）<small>仅展示 · 不计入归档</small></div>
      <p className="parked-live-empty">实时驻车观察暂不可用：{live.error}</p>
    </div>;
  }
  if (!live.active || !live.watch) {
    return <div className="parked-live-card">
      <div className="parked-live-title"><span className="live-dot idle" />当前驻车实时掉电（观察中）<small>仅展示 · 不计入归档</small></div>
      <p className="parked-live-empty">当前无驻车实时观察。车辆行驶中、正在充电或云端尚未开始驻车观察时，不会显示实时观测。</p>
    </div>;
  }
  const w = live.watch;
  const socDrop = liveDrop(w.socDropPct, '%', 1);
  const rangeDrop = liveDrop(w.rangeDropKm, ' km', 0);
  return <div className="parked-live-card">
    <div className="parked-live-title"><span className="live-dot" />当前驻车实时掉电（观察中）<small>仅展示 · 不计入归档</small></div>
    <div className="parked-live-grid">
      <div><span>驻车起点</span><b>{liveDateTime(w.startTsMs)}</b></div>
      <div><span>已驻车时长</span><b>{value(w.durationHours, 1)} h</b></div>
      <div><span>SOC 变化</span><b>{liveSoc(w.startSoc)} → {liveSoc(w.currentSoc)} <em className={w.socDropPct != null && w.socDropPct < 0 ? 'gain' : 'drop'}>{socDrop}</em></b></div>
      <div><span>剩余续航变化</span><b>{liveRange(w.startRangeKm)} → {liveRange(w.currentRangeKm)} <em className={w.rangeDropKm != null && w.rangeDropKm < 0 ? 'gain' : 'drop'}>{rangeDrop}</em></b></div>
      <div><span>驻车最低电池温</span><b>{w.minBatteryTempC != null ? `${value(w.minBatteryTempC, 1)} °C` : '—'}</b></div>
      <div><span>哨兵占比</span><b>{Math.round(w.sentryActiveRatio * 100)}%</b></div>
    </div>
    <p className="parked-live-note">实时观察不写库；累计掉电达到 0.1% SOC 且满足时长门槛后，才会写入下方归档表。{w.rangeBaselineIncomplete && '起点剩余续航自本次升级后首次采样开始记录，此前变化无法回溯。'}</p>
  </div>;
}

/** 驻车汇总行：三列等宽居中，点击可展开/收起魔搭驻车实时掉电观测详情。 */
export function ParkedSummary({ rows, period }: { rows: ParkedDrain[]; period: RecordPeriod }) {
  const prefix = periodTitles[period];
  const { modelscope } = useModelContext();
  const saved = useSavedPageView();
  const [expanded, setExpanded] = useState(!!saved?.folds['parked-live']);
  const details = useId();
  const energy = sum(rows.map(row => row.energyKwh));
  const rates = rows.map(row => row.durationHours > 0 ? row.socDropPct / row.durationHours * 24 : null)
    .filter((v): v is number => v != null);
  const avgRate = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
  const content = ([
    ['归档次数', String(rows.length), '次'],
    ['累计待机耗电', value(energy.total, 1), 'kWh', energy.partial],
    ['日均掉电率', value(avgRate, 1), '%/天'],
  ] as Reading[]).map(([label, amount, unit, partial], i) => <span key={i}>
    <span className="record-summary-label">{label}{partial && ' · 已知'}</span>
    <span className="record-reading num" data-length={amount.length > 6 ? 'long' : amount.length > 4 ? 'mid' : 'short'}>
      <b><MotionValue text={amount} index={i} /></b>{unit && <small>{' ' + unit}</small>}
    </span>
  </span>);
  return <section className="period-summary" aria-label={prefix + '驻车统计'}>
    <button type="button" className="record-summary-top" data-parked aria-expanded={expanded} aria-controls={details}
      onClick={() => setExpanded(!expanded)}>
      {content}
      <span className="parked-fold-hint" aria-hidden="true"><Icon name="chevrond" size={14} /></span>
    </button>
    <div id={details} hidden={!expanded} className="parked-live-wrap">
      <LiveParkedCard live={modelscope.liveParked} />
    </div>
  </section>;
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
