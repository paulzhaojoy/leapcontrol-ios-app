import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { demoEnergyComposition } from '../../data/demo';
import { energyWindow, sumEnergyComposition } from '../../data/energyComposition';
import type { EnergyPeriod } from '../../data/energyComposition';
import type { EnergyDay } from '../../data/types';
import { StatIcon } from './PeriodMetric';
import { Seg, value } from '../../ui/components';
import { useModelContext } from '../context';
import { MotionValue } from './MotionValue';
import { useChartReveal } from './useChartReveal';

const categories = [
  ['drive', '驱动', 'var(--stat-part-1)'], ['climate', '空调', 'var(--stat-part-2)'], ['other', '其它', 'var(--stat-part-3)'],
] as const;
type Readings = Record<typeof categories[number][0], number | null>;
export function CompositionReadings({ parts, total, percentages = false }: {
  parts?: Readings | null; total: number | null; percentages?: boolean;
}) {
  const reveal = useChartReveal<HTMLDivElement>(total ? categories.map(([key]) => parts?.[key]).join(',') : null);
  return <>
    <div className="stackbar" data-grow="X" ref={reveal}>{total !== null && total > 0 && categories.map(([key, , color]) =>
      <i key={key} style={{ width: (parts?.[key] ?? 0) / total * 100 + '%', background: color }} />)}</div>
    <div className="energy-readings">{categories.map(([key, name, color], i) => {
      const n = parts?.[key];
      return <div key={key}><span className="energy-reading-label"><i style={{ background: color }} />{name}</span>
        <b className="energy-reading-value"><MotionValue text={value(n, 1)} index={i} /> kWh</b>
        {percentages && <small className="composition-percent">{total !== null && total > 0 && n != null
          ? <><MotionValue text={value(n * 100 / total, 1)} index={i} />%</> : '—'}</small>}
      </div>;
    })}</div>
  </>;
}

const periods = [['day', '日'], ['week', '周'], ['month', '月']] as const;
export function useCloudComposition(from: string, through: string, active: boolean) {
  const m = useModelContext();
  return useQuery({
    queryKey: ['cloud', 'energy-composition', m.cloudKey, from, through],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getEnergyComposition(m.vehicleId, from, through)),
    enabled: active && !!m.client && m.canSee('mileage') && !m.expired,
    staleTime: 5 * 60_000, retry: false,
  });
}

export function EnergyCompositionCard({ active, today, haDays, haLoading, haError }: {
  active: boolean; today: string; haDays?: EnergyDay[]; haLoading: boolean; haError: boolean;
}) {
  const m = useModelContext();
  const [period, setPeriod] = useState<EnergyPeriod>('day');
  const range = energyWindow(period, today);
  const haOnly = m.mode === 'ha';
  const cloud = useCloudComposition(range.from, range.through, active);
  const ha = haOnly ? sumEnergyComposition(haDays ?? [], range.from, range.through) : null;
  const parts = m.simulated ? demoEnergyComposition(range.from, range.through) : haOnly ? ha?.parts : cloud.data;
  const total = parts ? parts.drive + parts.climate + parts.other : null;
  const loading = haOnly ? haLoading : cloud.isFetching;
  const failed = haOnly ? haError : cloud.isError;
  const partial = !!ha && ha.count > 0 && ha.count < range.days;
  return <section className="card chart-card composition-card">
    <div className="chart-head"><div className="composition-heading"><h3><StatIcon icon="layers" />行驶能耗构成</h3>
      <b className="num composition-total" aria-live="polite">{partial && <small>小计 </small>}<MotionValue text={value(total, 1)} /> <small>kWh</small></b></div>
      <Seg options={periods} current={period} choose={setPeriod} label="能耗构成周期" /></div>
    <CompositionReadings parts={parts} total={total} percentages />
    {(!parts || ha && ha.count < range.days) && <p className={loading && !parts ? 'sr-only' : 'composition-note'} role="status">{parts && ha ? '已有 ' + ha.count + ' / ' + range.days + ' 天的完整分项'
      : loading ? '正在读取能耗构成…' : failed ? '暂时无法读取该时段的能耗构成。' : '该时段暂无能耗分项数据。'}</p>}
  </section>;
}

export function CompositionRing({ parts, total }: {
  parts?: Readings | null; total: number | null;
}) {
  const [selected, setSelected] = useState(0);
  const reveal = useChartReveal<SVGSVGElement>(total ? categories.map(([key]) => parts?.[key]).join(',') : null);
  const slices = categories.map(([key, label, color]) => {
    const reading = parts?.[key];
    return { key, label, color, reading, share: total && reading != null ? reading * 100 / total : null };
  });
  const current = slices[selected];
  return <div className="composition-ring">
    <div className="ring-plot">
      <svg viewBox="0 0 120 120" aria-hidden="true" data-land="" ref={reveal}>
        <circle cx="60" cy="60" r="50" fill="none" stroke="var(--card-2)" strokeWidth={9} />
        {slices.map(({ key, color, share }, i) => {
          if (!share) return null;
          const offset = slices.slice(0, i).reduce((sum, part) => sum + (part.share ?? 0), 0);
          const gap = share === 100 ? 0 : Math.min(share * .2, .6);
          return <circle key={key} cx="60" cy="60" r="50" pathLength="100" fill="none"
            stroke={color} strokeWidth={selected === i ? 12 : 9} strokeDasharray={(share - gap) + ' 100'} strokeDashoffset={-offset}
            onClick={() => setSelected(i)} />;
        })}
      </svg>
      <span aria-live="polite"><b><MotionValue text={current.share == null ? '—' : value(current.share, 1) + '%'} /></b>{current.label}占比</span>
    </div>
    <div className="ring-legend" role="group" aria-label="选择能耗分项">
      {slices.map(({ key, label, color, reading, share }, i) => <button type="button" key={key}
        aria-pressed={i === selected} onClick={() => setSelected(i)}>
        <span><i style={{ background: color }} />{label}</span>
        <b><MotionValue text={share == null ? '—' : value(share, 1) + '%'} index={i} /></b>
        <span><MotionValue text={value(reading, 1)} index={i} /> kWh</span>
      </button>)}
    </div>
  </div>;
}
