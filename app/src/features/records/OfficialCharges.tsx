import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { localDay } from '../../data/ha/measurements';
import { fetchOfficialCharges, type OfficialChargeItem } from '../../data/modelsource';
import { useModelContext } from '../context';
import { StatIcon } from './PeriodMetric';
import { Seg } from '../../ui/components';
import { useDailyPlot } from './useDailyPlot';
import { MotionValue } from './MotionValue';
import { useChartReveal } from './useChartReveal';

const kwh = (value: number | null) => value == null ? '—' : value.toFixed(1);
const chargeType = (type: string) => type.toUpperCase() === 'QUICK' ? '快充' : type.toUpperCase() === 'SLOW' ? '慢充' : type || '充电';
const chargeTime = (ms: number) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** 官方充电记录卡片：数据只读魔搭 /api/official-charges，含按日图表与逐条明细。 */
export function OfficialChargesCard({ active }: { active: boolean }) {
  const m = useModelContext();
  const [days, setDays] = useState(30);
  const [expanded, setExpanded] = useState(false);
  const vin = m.vehicles.find(v => v.id === m.vehicleId)?.vin || m.vehicleId;
  const query = useQuery({
    queryKey: ['official-charges', m.cloudKey, vin],
    queryFn: () => fetchOfficialCharges(vin),
    enabled: !m.simulated && m.modelscope.status.configured && active,
    staleTime: 5 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000,
    networkMode: 'offlineFirst',
    retry: false,
  });
  const items = query.data?.items ?? [];
  const loading = query.isLoading;
  const start = Date.now() - days * 86400_000;
  const rows = useMemo(() => items.filter(item => item.start_time_ms >= start && item.start_time_ms <= Date.now()), [items, start]);
  const { samples, totalKwh, matchedCount } = useMemo(() => {
    const byDay = new Map<string, OfficialChargeItem[]>();
    for (const item of rows) {
      const day = localDay(item.start_time_ms);
      const list = byDay.get(day);
      if (list) list.push(item);
      else byDay.set(day, [item]);
    }
    const date = new Date(start);
    const samples = Array.from({ length: days }, () => {
      const day = localDay(date.getTime());
      date.setDate(date.getDate() + 1);
      const list = byDay.get(day) ?? [];
      return { day, kwh: list.reduce((sum, item) => sum + (item.energy_kwh ?? 0), 0), count: list.length };
    });
    return {
      samples,
      totalKwh: rows.reduce((sum, item) => sum + (item.energy_kwh ?? 0), 0),
      matchedCount: rows.filter(item => item.source === 'official' && item.matched).length,
    };
  }, [rows, days, start]);
  const reveal = useChartReveal<SVGGElement>(rows.length ? samples.map(day => day.kwh.toFixed(2)).join(',') : null);
  const left = 14, right = 306, top = 12, bottom = 75;
  const { bindings, guide, index, spacing, x } = useDailyPlot(samples, 320, left, right, active);
  const selected = samples[index];
  const maximum = Math.max(1, ...samples.map(day => day.kwh));
  const barWidth = Math.max(1, Math.min(18, spacing * .6));
  const visibleRows = expanded ? rows : rows.slice(0, 6);
  const isFallback = query.data?.source === 'local_ledger';

  return <section className="card chart-card expense-card official-charges-card" id="official-charges-statistics" tabIndex={-1}>
    <div className="chart-head"><h3><StatIcon icon="bolt" />官方充电记录</h3>
      <Seg options={[[7, '7 天'], [30, '30 天'], [90, '90 天']]} current={days} choose={setDays} label="官方充电统计范围" />
    </div>
    <div className="expense-totals">
      <div><span className="tiny muted">充电次数</span><b className="num"><MotionValue pending={loading} text={String(rows.length)} index={0} /></b></div>
      <div><span className="tiny muted">充电电量</span><b className="num"><MotionValue pending={loading} text={kwh(totalKwh)} index={1} /> <small>kWh</small></b></div>
      <div><span className="tiny muted">账本一致</span><b className="num"><MotionValue pending={loading} text={`${matchedCount}/${rows.length}`} index={2} /></b></div>
    </div>
    <div {...bindings} className={'energy-plot expense-day-plot' + (guide ? ' show-guide' : '')} role="group" tabIndex={0}
      aria-label="官方充电记录，左右拖动或按方向键查看日期">
      <svg className="chart-svg expense-plot" viewBox="0 0 320 98" role="img" aria-label={`近 ${days} 天官方充电电量柱状图`}>
        {[top, 43, bottom].map(y => <line key={y} x1={left} x2={right} y1={y} y2={y} stroke="var(--line-strong)" />)}
        {rows.length > 0 && <g className="plot-series" ref={reveal}>{samples.map(({ day, kwh: value }, i) => {
          if (value <= 0) return null;
          const height = Math.max(1, (bottom - top) * value / maximum);
          return <rect data-grow="Y" key={day} data-day={day} x={x(i) - barWidth / 2} y={bottom - height} width={barWidth} height={height} rx="1" fill="var(--accent)">
            <title>{day + ' · ' + kwh(value) + ' kWh'}</title>
          </rect>;
        })}</g>}
        {selected && <line className="energy-guide" x1={x(index)} x2={x(index)} y1={top} y2={bottom} />}
        {[0, Math.floor(days / 2), days - 1].map((i, tick) => <text key={i} x={[left, 160, right][tick]} y="92"
          textAnchor={(['start', 'middle', 'end'] as const)[tick]} fontSize="11" fill="var(--text2)">{samples[i].day.slice(5)}</text>)}
      </svg>
      {!rows.length && <span className="expense-plot-status tiny muted" role="status">
        {loading ? '正在读取官方充电记录…' : query.isError ? '官方充电记录读取失败，可刷新重试。' : '该时段暂无官方充电记录。'}
      </span>}
    </div>
    {selected && <div className="energy-trend-footer expense-day-details" role="status" id="official-charges-day-reading" data-day={selected.day}>
      <b className="num">{selected.day.slice(5).replace('-', '月')}日 · <MotionValue pending={loading} text={kwh(selected.kwh)} /> <small>kWh</small></b>
      <span className="tiny muted">{selected.count} 次充电</span>
    </div>}
    {rows.length > 0 && <div className="official-charges-detail">
      <div className="official-charges-detail-head"><span className="tiny muted">充电明细</span>
        <span className="tiny muted">{isFallback ? '魔搭账本兜底' : '零跑官方'}</span></div>
      {visibleRows.map(item => <div className={'official-charge-row' + (selected && localDay(item.start_time_ms) === selected.day ? ' selected' : '')}
        key={String(item.charge_id) + '-' + item.start_time_ms}>
        <div className="official-charge-info"><b>{chargeTime(item.start_time_ms)}</b>
          <span className="tiny muted">{chargeType(item.charge_type)}{item.soc_start != null && item.soc_end != null ? ` · ${Math.round(item.soc_start)}%→${Math.round(item.soc_end)}%` : ''}</span></div>
        <div className="official-charge-value num"><b>{kwh(item.energy_kwh)}</b><small>kWh</small></div>
      </div>)}
      {rows.length > 6 && <button type="button" className="official-charges-more" onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起明细' : `展开全部 ${rows.length} 条`}</button>}
    </div>}
    {query.data?.note && <p className="tiny muted official-charges-note">{query.data.note}</p>}
  </section>;
}
