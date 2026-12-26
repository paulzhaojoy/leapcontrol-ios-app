import { Fragment, useMemo, useState, type PointerEvent } from 'react';
import type { TrackSample } from '../../data/ha/measurements';
import { value } from '../../ui/components';

type NumericField = 'value' | 'power' | 'batteryTemp' | 'voltage' | 'current' | 'interiorTemp' | 'soc' | 'distanceKm';
type TrackKey = 'value' | 'power' | 'soc' | 'batteryTemp';
type TrackDef = { key: TrackKey; label: string; unit: string; color: string; digits: number };
type BuiltTrack = TrackDef & { points: { at: number; v: number }[]; min: number; max: number };

const TRACKS: TrackDef[] = [
  { key: 'value', label: '速度', unit: 'km/h', color: 'var(--accent)', digits: 0 },
  { key: 'power', label: '功率', unit: 'kW', color: 'var(--success)', digits: 1 },
  { key: 'soc', label: '电量', unit: '%', color: '#8b5cf6', digits: 1 },
  { key: 'batteryTemp', label: '电池温', unit: '°C', color: 'var(--warning)', digits: 1 },
];
const plot = { left: 36, right: 332, top: 8, bottom: 124 };
const chartWidth = 340, chartHeight = 132;
const hm = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function readingAt(samples: TrackSample[], at: number, field: NumericField): number | null {
  if (!samples.length) return null;
  if (at <= samples[0].at) return samples[0][field] ?? null;
  const last = samples[samples.length - 1];
  if (at >= last.at) return last[field] ?? null;
  let lo = 0, hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].at <= at) lo = mid; else hi = mid;
  }
  const a = samples[lo], b = samples[hi];
  const av = a[field] ?? null, bv = b[field] ?? null;
  if (av == null) return bv;
  if (bv == null) return av;
  const span = b.at - a.at;
  const t = span > 0 ? (at - a.at) / span : 0;
  return av + (bv - av) * t;
}

/** 行程回放合并曲线：速度/功率/电量/电池温共享绘图区，各自归一化，点击图例开关并拖动联动车标。 */
export function PlaybackTelemetry({ samples, at, onSeek }: { samples: TrackSample[]; at: number; onSeek: (at: number) => void }) {
  const [shown, setShown] = useState<Record<TrackKey, boolean>>({ value: true, power: true, soc: true, batteryTemp: true });
  const start = samples[0]?.at ?? 0;
  const end = samples[samples.length - 1]?.at ?? start;
  const span = Math.max(1, end - start);
  const x = (ts: number) => plot.left + (ts - start) / span * (plot.right - plot.left);
  const tracks = useMemo<BuiltTrack[]>(() => TRACKS.map(def => {
    const points = samples.flatMap(sample => {
      const v = sample[def.key];
      return typeof v === 'number' && Number.isFinite(v) ? [{ at: sample.at, v }] : [];
    });
    const vals = points.map(p => p.v);
    const min = vals.length ? Math.min(...vals) : 0;
    const max = vals.length ? Math.max(...vals) : 1;
    const pad = (max - min) * 0.18 || Math.max(1, Math.abs(max) * 0.1);
    return { ...def, points, min: def.key === 'value' ? Math.min(0, min) : min - pad, max: max + pad };
  }), [samples]);
  const active = tracks.filter(t => shown[t.key] && t.points.length > 0);
  const y = (t: BuiltTrack) => (v: number) =>
    plot.bottom - (v - t.min) / Math.max(0.0001, t.max - t.min) * (plot.bottom - plot.top);
  const pathFor = (t: BuiltTrack) =>
    t.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(1)} ${y(t)(p.v).toFixed(1)}`).join(' ');
  const seekFrom = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const px = (event.clientX - rect.left) / rect.width * chartWidth;
    const ratio = Math.max(0, Math.min(1, (px - plot.left) / (plot.right - plot.left)));
    onSeek(start + ratio * span);
  };
  const main = tracks[0];
  return <section className="trip-telemetry" aria-label="行程回放数据">
    <div className="trip-telemetry-head"><b>轨迹曲线</b><span>速度 · 功率 · 电量 · 电池温</span></div>
    <div className="trip-legend" role="group" aria-label="曲线开关">
      {tracks.map(t => <button type="button" key={t.key} className={shown[t.key] && t.points.length ? 'on' : ''}
        disabled={!t.points.length} aria-pressed={shown[t.key] && t.points.length > 0}
        onClick={() => setShown(prev => ({ ...prev, [t.key]: !prev[t.key] }))}>
        <i style={{ background: t.color }} />{t.label}
      </button>)}
    </div>
    <div className="trip-readout num">
      {active.map((t, i) => <Fragment key={t.key}>{i ? ' · ' : ''}
        <em style={{ color: t.color }}>{t.label} {value(readingAt(samples, at, t.key), t.digits)} {t.unit}</em>
      </Fragment>)}
    </div>
    <svg className="trip-merged-svg" viewBox={`0 0 ${chartWidth} ${chartHeight}`} preserveAspectRatio="none"
      role="img" aria-label="速度、功率、电量、电池温度合并曲线，可拖动选点"
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); seekFrom(event); }}
      onPointerMove={event => { if (event.buttons) seekFrom(event); }}
      onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
      onPointerCancel={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}>
      <rect className="trip-plot-bg" x={plot.left} y={plot.top} width={plot.right - plot.left} height={plot.bottom - plot.top} />
      {[0, 0.25, 0.5, 0.75, 1].map((f, i) => {
        const tick = main.min + f * (main.max - main.min);
        return <g key={i}>
          <line className="trip-gridline" x1={plot.left} y1={y(main)(tick)} x2={plot.right} y2={y(main)(tick)} />
          <text x={plot.left - 4} y={y(main)(tick) + 3} textAnchor="end">{Number(tick.toFixed(0))}</text>
        </g>;
      })}
      {active.map(t => <path key={t.key} d={pathFor(t)} fill="none" stroke={t.color}
        strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />)}
      <line className="trip-cursor" x1={x(at)} x2={x(at)} y1={plot.top} y2={plot.bottom} />
      {active.map(t => {
        const v = readingAt(samples, at, t.key);
        return v != null ? <circle key={t.key} cx={x(at)} cy={y(t)(v)} r="3.4" fill={t.color} /> : null;
      })}
    </svg>
    <div className="trip-axis num"><span>{hm.format(start)}</span><span>左右拖动查看 · 点击图例开关</span><span>{hm.format(end)}</span></div>
  </section>;
}
