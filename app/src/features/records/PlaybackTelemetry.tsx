import { useMemo, type PointerEvent } from 'react';
import type { TrackSample } from '../../data/ha/measurements';
import { value } from '../../ui/components';

type NumericField = 'value' | 'power' | 'batteryTemp' | 'voltage' | 'current' | 'interiorTemp' | 'soc' | 'distanceKm';

const clockSeconds = (at: number) => new Date(at).toLocaleTimeString('zh-CN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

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

function Sparkline({ samples, field, at, color, label, unit, onSeek, digits = 1 }: {
  samples: TrackSample[]; field: NumericField; at: number; color: string;
  label: string; unit: string; onSeek: (at: number) => void; digits?: number;
}) {
  const start = samples[0]?.at ?? 0;
  const end = samples[samples.length - 1]?.at ?? start;
  const span = Math.max(1, end - start);
  const chart = useMemo(() => {
    const points = samples.flatMap(sample => {
      const v = sample[field];
      return typeof v === 'number' && Number.isFinite(v) ? [{ at: sample.at, v }] : [];
    });
    if (!points.length) return null;
    const values = points.map(p => p.v);
    const min = Math.min(...values), max = Math.max(...values);
    const pad = (max - min) * 0.18 || Math.max(1, Math.abs(max) * 0.1);
    const low = min - pad, high = max + pad;
    const x = (at: number) => 2 + (at - start) / span * 316;
    const y = (v: number) => 4 + (1 - (v - low) / (high - low)) * 33;
    const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
    return { path, x, min, max };
  }, [samples, field, start, span]);
  const current = readingAt(samples, at, field);
  // 在任意曲线上按下/拖动，按横向位置换算时间并同步地图车标与实时读数。
  const seekFrom = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    onSeek(start + ratio * (end - start));
  };
  return <div className="trip-chart-row">
    <div className="trip-chart-head">
      <span className="trip-chart-label"><i style={{ background: color }} aria-hidden="true" />{label}</span>
      <b className="num" style={{ color }}>{value(current, digits)}<small> {unit}</small></b>
      <span className="trip-chart-range">{chart ? `${value(chart.min, digits)}–${value(chart.max, digits)}` : '—'}</span>
    </div>
    <svg className="trip-chart-svg" viewBox="0 0 320 41" preserveAspectRatio="none" role="img" aria-label={`${label}曲线，可拖动选点`}
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); seekFrom(event); }}
      onPointerMove={event => { if (event.buttons) seekFrom(event); }}
      onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
      onPointerCancel={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}>
      <line className="trip-chart-baseline" x1="0" y1="37" x2="320" y2="37" />
      {chart && <>
        <path d={chart.path} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        <line className="trip-chart-cursor" x1={chart.x(at)} y1="2" x2={chart.x(at)} y2="39" />
      </>}
    </svg>
  </div>;
}

/** 行程回放的曲线区：速度/功率/电量/电池温度走曲线，其余读数统一在进度条下方。 */
export function PlaybackTelemetry({ samples, at, onSeek }: { samples: TrackSample[]; at: number; onSeek: (at: number) => void }) {
  // 与进度条下方重复的读数不再展示，只保留未重复的补充数据。
  const board = useMemo(() => [
    { label: '车内温度', reading: value(readingAt(samples, at, 'interiorTemp'), 1), unit: '°C' },
    { label: '时刻', reading: clockSeconds(at), unit: '' },
  ], [samples, at]);
  return <section className="trip-telemetry" aria-label="行程回放数据">
    <div className="trip-telemetry-head"><b>轨迹曲线</b><span>速度 · 功率 · 电量 · 电池温度</span></div>
    <Sparkline samples={samples} at={at} field="value" color="var(--accent)" label="速度" unit="km/h" onSeek={onSeek} digits={0} />
    <Sparkline samples={samples} at={at} field="power" color="var(--success)" label="功率" unit="kW" onSeek={onSeek} digits={1} />
    <Sparkline samples={samples} at={at} field="soc" color="#8b5cf6" label="电量" unit="%" onSeek={onSeek} digits={1} />
    <Sparkline samples={samples} at={at} field="batteryTemp" color="var(--warning)" label="电池温度" unit="°C" onSeek={onSeek} digits={1} />
    <dl className="trip-telemetry-board">
      {board.map(row => <div key={row.label}><dt>{row.label}</dt><dd className="num">{row.reading}<small>{row.unit}</small></dd></div>)}
    </dl>
  </section>;
}
