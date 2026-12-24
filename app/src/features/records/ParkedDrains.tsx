import { useId, useMemo, useState } from 'react';
import type { ParkedDrain } from '../../data/modelsource';
import { periodStart, type RecordPeriod } from '../../data/recordPeriod';
import { AppBar, Hint, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useSavedPageView } from '../../ui/pageNavigation';
import { useModelContext } from '../context';
import { MotionValue } from './MotionValue';
import { ParkedSummary } from './RecordSummary';

const clock = (ts: number) => new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const monthDay = (ts: number) => {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${clock(ts)}`;
};

/** 折算日掉电率：掉电幅度 ÷ 静置小时 × 24。 */
function dailyRate(row: ParkedDrain): number | null {
  return row.durationHours > 0 ? row.socDropPct / row.durationHours * 24 : null;
}

/** 按当前时间范围筛选驻车记录；「最近一次」只取最新一段。 */
export function visibleParkedDrains(drains: ParkedDrain[], period: RecordPeriod): ParkedDrain[] {
  const from = periodStart(period);
  const sorted = drains.filter(row => row.endedAt >= from).sort((a, b) => b.startedAt - a.startedAt);
  return period === 'recent' ? sorted.slice(0, 1) : sorted;
}

function DrainCard({ row, price, initiallyOpen }: { row: ParkedDrain; price: number | null; initiallyOpen: boolean }) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  const details = useId();
  const rate = dailyRate(row);
  const label = row.sentryRatio >= 0.5 ? '哨兵开启' : '休眠静置';
  const cost = price != null && row.energyKwh > 0 ? row.energyKwh * price : null;
  return <section className="parked-card" aria-label={`驻车 ${monthDay(row.startedAt)} 至 ${monthDay(row.endedAt)}`}>
    <button type="button" className="parked-card-toggle" data-page-fold={'parked-card-' + row.id}
      aria-expanded={expanded} aria-controls={details} onClick={() => setExpanded(!expanded)}>
      <div className="parked-card-head">
        <b>{monthDay(row.startedAt)} <Icon name="chevron" size={12} /> {monthDay(row.endedAt)}</b>
        <span className="parked-tag">{label}</span>
      </div>
      <div className="parked-card-line">
        静置 {value(row.durationHours, 1)}h · 哨兵占比 {Math.round(row.sentryRatio * 100)}%
        {!expanded && row.minBatteryTempC != null && ` · ${value(row.minBatteryTempC, 1)} ℃`}
        <span className="parked-card-fold" aria-hidden="true"><Icon name="chevrond" size={14} /></span>
      </div>
    </button>
    <div id={details} className="parked-card-body" hidden={!expanded}>
      <div className="parked-card-detail">
        <div><span>SOC 变化</span><b>{socText(row.socStart)} → {socText(row.socEnd)} <em className="drop">{(row.socDropPct > 0 ? '-' : '') + value(row.socDropPct, 1)}%</em> <small>({value(row.energyKwh, 2)} kWh)</small></b></div>
        <div><span>剩余续航变化</span><b>{rangeText(row.startRangeKm, row.endRangeKm)}</b></div>
        <div><span>驻车最低电池温</span><b>{row.minBatteryTempC != null ? `${value(row.minBatteryTempC, 1)} °C` : '—'}</b></div>
      </div>
      <dl className="parked-card-metrics">
        <div><dt>掉电幅度</dt><dd className="num drop"><b><MotionValue text={(row.socDropPct > 0 ? '-' : '') + value(row.socDropPct, 1)} /></b> <small>%</small></dd></div>
        <div><dt>待机耗电</dt><dd className="num kwh"><b><MotionValue text={value(row.energyKwh, 2)} /></b> <small>kWh{cost != null ? ` · ≈¥${value(cost, 2)}` : ''}</small></dd></div>
        <div><dt>折算日掉电</dt><dd className="num rate"><b><MotionValue text={value(rate, 1)} /></b> <small>%/天</small></dd></div>
      </dl>
    </div>
  </section>;
}

const socText = (soc: number | null) => soc == null ? '—' : `${value(soc, 1)}%`;

const rangeText = (start: number | null, end: number | null) => {
  if (start == null && end == null) return '—';
  const s = start == null ? '—' : `${value(start, 0)} km`;
  const e = end == null ? '—' : `${value(end, 0)} km`;
  if (start == null || end == null) return `${s} → ${e}`;
  const drop = start - end;
  return `${s} → ${e} ${drop >= 0 ? '-' : '+'}${value(Math.abs(drop), 0)} km`;
};

/** 驻车掉电内容，供独立页与记录页第三个 tab 复用。 */
export function ParkedDrainsContent() {
  const m = useModelContext();
  const drains = m.modelscope.parkedDrains;
  const period = m.recordPeriod;
  // 与行程/充电共用顶部时间范围：最近一次只看最新一段，其余按周一起点过滤。
  const rows = useMemo(() => visibleParkedDrains(drains, period), [drains, period]);
  // 均价取交流峰谷均值，仅用于“≈¥”估算展示。
  const price = useMemo(() => {
    const ac = m.tariff?.ac;
    return ac ? (Number(ac.peak) + Number(ac.valley)) / 2 : null;
  }, [m.tariff]);
  const savedView = useSavedPageView();
  const folds = savedView?.folds;
  return <>
    <ParkedSummary rows={rows} period={period} />
    {!m.modelscope.status.configured && <Hint>先在「记录设置 → 魔搭云端采集」里填服务地址和密码，即可查看驻车掉电记录。</Hint>}
    {m.modelscope.status.configured && !drains.length && <Hint>云端暂无驻车掉电记录。车辆长时间锁车静置、且电量下降后会自动归档。</Hint>}
    {m.modelscope.status.configured && drains.length > 0 && !rows.length && <Hint>该时段暂无驻车记录。</Hint>}
    {rows.length > 0 && <h2 className="parked-list-title">驻车记录</h2>}
    {rows.map(row => <DrainCard key={row.id} row={row} price={price} initiallyOpen={!!folds?.['parked-card-' + row.id]} />)}
  </>;
}

/** 独立页（兼容旧链接）；主入口已改为记录页第三个 tab。 */
export function ParkedDrains() {
  const m = useModelContext();
  return <>
    <AppBar title="驻车掉电" back="/records" returnToOrigin
      action={<button type="button" className="appbar-action icon-action" aria-label="刷新驻车记录"
        onClick={() => void m.modelscope.syncNow().catch(() => m.setToast('刷新失败'))}><Icon name="refresh" size={21} /></button>} />
    <div className="page parked-page"><ParkedDrainsContent /></div>
  </>;
}
