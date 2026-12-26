import { Fragment, useMemo, useState } from 'react';
import type { Charge } from '../../data/ha/measurements';
import { cloudChargeCost, displayedChargeFee } from '../../data/tariff';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { ChargePlace } from './ChargePlace';
import { EditChargeFee } from './EditChargeFee';
import { chargeDurationText, chargeTimeWindow } from './ChargeBriefRow';
import { chargeMinutes } from './RecordSummary';
import { usePlotScrub } from './usePlotScrub';
import './chargeDetail.css';

const hm = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hms = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const num = (v: number | null | undefined, digits = 0) =>
  v == null || !Number.isFinite(v) ? '—' : Number(v).toFixed(digits).replace(/\.0+$/, '');
const plot = { left: 36, right: 332, top: 8, bottom: 124 };
const chartWidth = 340, chartHeight = 132;

type CurvePoint = { at: number; v: number };
type TrackKey = 'power' | 'temp' | 'range';
type Track = { key: TrackKey; label: string; unit: string; color: string; points: CurvePoint[]; min: number; max: number };

function bounds(points: CurvePoint[], zeroBase: boolean) {
  if (!points.length) return { min: 0, max: 10 };
  const vals = points.map(p => p.v);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  if (zeroBase) return { min: 0, max: Math.max(1, Math.ceil(hi / 5) * 5) };
  const pad = Math.max(1, (hi - lo) * 0.2);
  return { min: Math.floor(lo - pad), max: Math.ceil(hi + pad) };
}

function closestPoint(points: CurvePoint[], at: number, tolerance = 20 * 60_000): number | null {
  let best: CurvePoint | null = null;
  let dist = Infinity;
  for (const p of points) {
    const d = Math.abs(p.at - at);
    if (d < dist) { dist = d; best = p; }
  }
  return best && dist <= tolerance ? best.v : null;
}

/** 三轨合并单图充电曲线：功率 / 电池温度 / 动态续航共享绘图区，各自归一化，支持图例开关与滑动联动读数。 */
function ChargeTripleChart({ charge }: { charge: Charge }) {
  const ext = charge.ext;
  const tracks = useMemo<Track[]>(() => {
    const slicePower: CurvePoint[] = (charge.energySlices ?? []).map(s => {
      const hours = (s.e - s.s) / 3_600_000;
      return hours > 0 ? { at: (s.s + s.e) / 2, v: s.kwh / hours } : null;
    }).filter((p): p is CurvePoint => !!p && Number.isFinite(p.v) && p.v > 0).sort((a, b) => a.at - b.at);
    const power = slicePower.length ? slicePower : (charge.powerTimeline?.length ? charge.powerTimeline : charge.powers ?? [])
      .filter(p => p.value != null && Number.isFinite(p.value)).map(p => ({ at: p.at, v: p.value as number }))
      .sort((a, b) => a.at - b.at);
    const temp = (ext?.tempSamples?.length ? ext.tempSamples : (charge.batteryTemperatures ?? []).map(s => ({ t: s.at, v: s.value })))
      .filter(p => p.v != null && Number.isFinite(p.v)).map(p => ({ at: p.t, v: p.v as number }))
      .sort((a, b) => a.at - b.at);
    const range = (ext?.rangeSamples?.length ? ext.rangeSamples : ext?.cltcSamples ?? [])
      .filter(p => p.v != null && Number.isFinite(p.v)).map(p => ({ at: p.t, v: p.v as number }))
      .sort((a, b) => a.at - b.at);
    const pBounds = bounds(power, true), tBounds = bounds(temp, false), rBounds = bounds(range, false);
    return [
      { key: 'power', label: '充电功率', unit: 'kW', color: 'var(--cc-power)', points: power, ...pBounds },
      { key: 'temp', label: '电池温度', unit: '℃', color: 'var(--cc-temp)', points: temp, ...tBounds },
      { key: 'range', label: ext?.rangeSamples?.length ? '动态续航' : 'CLTC 续航', unit: 'km', color: 'var(--cc-range)', points: range, ...rBounds },
    ];
  }, [charge.energySlices, charge.powerTimeline, charge.powers, charge.batteryTemperatures, ext]);

  const [shown, setShown] = useState<Record<TrackKey, boolean>>({ power: true, temp: true, range: true });
  const timeline = useMemo(() => [...new Set(tracks.flatMap(t => t.points.map(p => p.at)))].sort((a, b) => a - b), [tracks]);
  const start = Math.min(charge.startedAt, timeline[0] ?? charge.startedAt);
  const end = Math.max(charge.endedAt ?? charge.startedAt, timeline.at(-1) ?? charge.startedAt);
  const span = Math.max(1, end - start);
  const [selectedAt, setSelectedAt] = useState<number | null>(null);
  const at = selectedAt ?? start + span * 0.5;
  const x = (time: number) => plot.left + (end === start ? .5 : (time - start) / span) * (plot.right - plot.left);
  const activeTracks = tracks.filter(t => shown[t.key] && t.points.length > 0);
  const hasCurve = tracks.some(t => t.points.length > 0);

  const scrub = usePlotScrub((el, clientX) => {
    if (!timeline.length) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width) return;
    const px = (clientX - rect.left) / rect.width * chartWidth;
    const fraction = Math.max(0, Math.min(1, (px - plot.left) / (plot.right - plot.left)));
    const target = start + span * fraction;
    let best = timeline[0], bestDist = Infinity;
    for (const t of timeline) {
      const d = Math.abs(t - target);
      if (d < bestDist) { bestDist = d; best = t; }
    }
    setSelectedAt(best);
  });

  if (!hasCurve) return <div className="cc-chart card">
    <div className="cc-card-title"><Icon name="lineChart" size={16} />充电过程曲线</div>
    <div className="cc-empty"><b>该次充电无逐点采样曲线，合并图留空</b>
      <span>云端采集到功率、电池温度与动态续航逐点数据后将在此展示。</span></div>
  </div>;

  const y = (track: Track) => (v: number) =>
    plot.bottom - (v - track.min) / Math.max(0.0001, track.max - track.min) * (plot.bottom - plot.top);
  const pathFor = (track: Track) => {
    const toY = y(track);
    return track.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(2)} ${toY(p.v).toFixed(2)}`).join('');
  };

  return <div className="cc-chart card">
    <div className="cc-card-title"><Icon name="lineChart" size={16} />充电过程曲线</div>
    <div className="cc-legend" role="group" aria-label="曲线开关">
      {tracks.map(t => <button type="button" key={t.key} className={shown[t.key] && t.points.length ? 'on' : ''}
        disabled={!t.points.length} aria-pressed={shown[t.key] && t.points.length > 0}
        onClick={() => setShown(prev => ({ ...prev, [t.key]: !prev[t.key] }))}>
        <i style={{ background: t.color }} />{t.label}
      </button>)}
    </div>
    <div className="cc-readout num" data-at={at}>
      <time>{selectedAt == null ? '滑动查看过程' : hms.format(at)}</time>
      <span>{activeTracks.map((t, i) => {
        const v = closestPoint(t.points, at);
        return <Fragment key={t.key}>{i ? ' · ' : ''}<em style={{ color: t.color }}>{t.label} {v == null ? '—' : num(v, 1) + ' ' + t.unit}</em></Fragment>;
      })}</span>
    </div>
    <div className="cc-chart-touch" {...scrub} role="slider" tabIndex={0} aria-label="充电曲线时间轴"
      aria-valuemin={start} aria-valuemax={end} aria-valuenow={Math.round(at)}
      aria-valuetext={hms.format(at)}
      onKeyDown={event => {
        if (!timeline.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const index = timeline.findIndex(t => t >= at);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? timeline.length - 1 :
          Math.max(0, Math.min(timeline.length - 1, (index < 0 ? timeline.length - 1 : index) + (event.key === 'ArrowLeft' ? -1 : 1)));
        setSelectedAt(timeline[next]);
      }}>
      <svg className="cc-merged-svg" viewBox={`0 0 ${chartWidth} ${chartHeight}`} preserveAspectRatio="none"
        aria-label="充电功率、电池温度、动态续航合并曲线">
        <rect className="cc-plot-bg" x={plot.left} y={plot.top} width={plot.right - plot.left} height={plot.bottom - plot.top} />
        {[0, 0.25, 0.5, 0.75, 1].map((f, i) => {
          const main = tracks[0];
          const tick = main.min + f * (main.max - main.min);
          return <g key={i}>
            <line className="cc-gridline" x1={plot.left} y1={y(main)(tick)} x2={plot.right} y2={y(main)(tick)} />
            <text x={plot.left - 4} y={y(main)(tick) + 3} textAnchor="end">{Number(tick.toFixed(1))}</text>
          </g>;
        })}
        {tracks.map(t => shown[t.key] && t.points.length > 1 &&
          <path key={t.key} className="cc-line" d={pathFor(t)} stroke={t.color} />)}
        <line className="cc-cursor" x1={x(at)} x2={x(at)} y1={plot.top} y2={plot.bottom} />
        {activeTracks.map(t => {
          const v = closestPoint(t.points, at, 60 * 60_000);
          return v != null ? <circle key={t.key} cx={x(at)} cy={y(t)(v)} r="3.4" fill={t.color} /> : null;
        })}
      </svg>
      <div className="cc-axis num"><span>{hm.format(start)}</span><span>左右滑动查看 · 点击图例开关</span><span>{hm.format(end)}</span></div>
    </div>
  </div>;
}

function Field({ label, val, unit }: { label: string; val: string; unit?: string }) {
  return <div className="cc-field"><span>{label}</span><b className="num">{val}{unit && !!val && val !== '—' && <small> {unit}</small>}</b></div>;
}

/** 魔搭口径充电详情页：简要摘要 + 三轨曲线 + 明细，适配小屏单列。 */
export function ChargeDetailContent({ charge, loading = false }: { charge?: Charge; loading?: boolean }) {
  const m = useModelContext();
  const ext = charge?.ext;
  const manual = charge && m.chargeFees.get(charge);
  const rate = charge && m.chargeFees.rate.get(charge);
  const fee = charge && displayedChargeFee(charge, m.tariff, manual, rate);
  const cloud = charge ? cloudChargeCost(charge) : null;
  const editable = charge && !charge.active && cloud == null;
  const editorKey = JSON.stringify([m.chargeFees.scope, charge?.id]);
  const minutes = charge ? chargeMinutes(charge) : null;
  const dyn = ext?.dynamicRangeStartKm != null || ext?.dynamicRangeEndKm != null
    ? `${num(ext.dynamicRangeStartKm, 1)} → ${num(ext.dynamicRangeEndKm, 1)}` : '—';
  const cltc = ext?.cltcStartKm != null || ext?.cltcEndKm != null
    ? `${num(ext.cltcStartKm, 1)} → ${num(ext.cltcEndKm, 1)}` : '—';
  const odo = ext?.prevOdometerKm != null || ext?.currentOdometerKm != null
    ? `${num(ext.prevOdometerKm, 1)} → ${num(ext.currentOdometerKm, 1)}` : '—';
  const powerTriple = ext?.maxPowerKw != null || ext?.minPowerKw != null || ext?.avgPowerKw != null
    ? `${num(ext.maxPowerKw, 1)} / ${num(ext.minPowerKw, 1)} / ${num(ext.avgPowerKw, 1)}` : '—';
  const typeLabel = charge?.type === 'dc' ? '直流快充' : charge?.type === 'ac' ? '交流慢充' : '—';
  const priceSource = ext?.manualPriceCny != null ? '本次手填单价' : '按电价设置自动计算';

  return <div className="cc-detail" aria-busy={loading}>
    <section className="cc-head card">
      <div className="cc-head-time num">{charge ? chargeTimeWindow(charge.startedAt, charge.endedAt) : '正在读取…'}</div>
      <div className="cc-head-sub">
        <span>{chargeDurationText(minutes)}</span><i>·</i><span>{typeLabel}</span>
        {charge?.source === 'live' && <><i>·</i><span>魔搭云端</span></>}
      </div>
      {charge && m.canSee('location') && (ext?.locationText || charge.position) &&
        <ChargePlace detail point={charge.position} fallbackText={ext?.locationText} />}
    </section>

    <section className="cc-summary card">
      <h3>充电概览</h3>
      <div className="cc-grid">
        <Field label="充入电量" val={num(charge?.kwh, 1)} unit="kWh" />
        <Field label="SOC 变化" val={charge?.socStart != null || charge?.socEnd != null ? `${num(charge?.socStart)}% → ${num(charge?.socEnd)}%` : '—'} />
        <Field label="充电价格" val={fee?.amount != null ? num(fee.amount, 2) : '—'} unit="元" />
        <Field label="充后行驶" val={ext?.drivenAfterKm != null ? num(ext.drivenAfterKm, 1) : '—'} unit="km" />
        <Field label="CLTC 增量" val={ext?.cltcGainKm != null ? '+' + num(ext.cltcGainKm) : '—'} unit="km" />
        <Field label="动态续航增程" val={ext?.dynamicRangeGainKm != null ? '+' + num(ext.dynamicRangeGainKm) : '—'} unit="km" />
        <Field label="SOH 估算" val={num(ext?.sohPct, 1)} unit="%" />
        <Field label="折合电价" val={num(fee?.unitPrice, 3)} unit="元/kWh" />
        <Field label="每公里成本" val={num(ext?.costPerKmCny, 3)} unit="元/km" />
      </div>
      {(ext?.pricePerKwh != null || fee?.amount != null) && <div className="cc-price-note">
        <Icon name="wallet" size={14} />
        <span>{priceSource}{ext?.manualPriceCny != null ? ` ${num(ext.manualPriceCny, 3)} 元/kWh` : ''}
          {cloud == null && editable ? ' · 可在下方修改本次电价' : ' · 电价可在魔搭 PC 端设置或修改'}</span>
        {editable && <EditChargeFee key={editorKey} charge={charge!} rate />}
      </div>}
    </section>

    {charge && <ChargeTripleChart key={charge.id} charge={charge} />}

    <section className="cc-details card">
      <h3>详细信息</h3>
      <div className="cc-grid">
        <Field label="动态续航" val={dyn} unit="km" />
        <Field label="CLTC 续航" val={cltc} unit="km" />
        <Field label="补能速度" val={num(ext?.replenishSpeedKmh, 1)} unit="km/h" />
        <Field label="最高 / 最低 / 平均功率" val={powerTriple} unit="kW" />
        <Field label="最长功率持续" val={ext?.longestPowerMin != null ? chargeDurationText(ext.longestPowerMin) : '—'} />
        <Field label="高功率占比" val={num(ext?.highPowerRatioPct, 1)} unit="%" />
        {ext?.sampleRatioPct != null && <Field label="采样比例" val={num(ext.sampleRatioPct, 1) + '%'
          + (ext.sampleCount != null && ext.expectedSampleCount != null
            ? ' (' + ext.sampleCount + '/' + ext.expectedSampleCount + ')' : '')} />}
        <Field label="上次 / 本次总里程" val={odo} unit="km" />
        <Field label="SOH 单次 / 样本" val={ext?.sohSinglePct != null ? `${num(ext.sohSinglePct, 1)}% / ${num(ext.sohSamples)} 次` : '—'} />
      </div>
      {ext?.sohPct != null && <p className="cc-note">SOH 按安时积分法（充入电量 ÷ ΔSOC ÷ 标称容量 {num(ext.sohNominalKwh, 0)} kWh）自动估算，受温度与 SOC 精度影响，仅供参考。</p>}
      {ext?.highPowerRatioPct != null && <p className="cc-note">高功率占比：相邻两点功率均达到峰值 98% 及以上的时间占总时长比例，间隔超过 15 分钟的片段不计入。</p>}
      {ext?.sourceNote && <p className="cc-note">{ext.sourceNote}</p>}
    </section>
  </div>;
}
