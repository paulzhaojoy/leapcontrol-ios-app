export type TrackPoint = { at: number; x: number; y: number; speed?: number | null };
export type Interpolated = { x: number; y: number; speed: number | null | undefined; index: number; t: number };

// Find the point on a polyline at a given timestamp, interpolating between
// neighbouring samples so the playback car moves smoothly instead of jumping.
export function interpolateAt(points: TrackPoint[], at: number): Interpolated | undefined {
  if (!points.length) return undefined;
  let i: number;
  if (at <= points[0].at) {
    const p = points[0];
    return { x: p.x, y: p.y, speed: p.speed, index: 0, t: 0 };
  } else if (at >= points[points.length - 1].at) {
    const p = points[points.length - 1];
    const last = points.length - 1;
    return { x: p.x, y: p.y, speed: p.speed, index: last, t: 0 };
  } else {
    let lo = 0, hi = points.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid].at <= at) lo = mid; else hi = mid;
    }
    i = lo;
  }
  const a = points[i], b = points[Math.min(i + 1, points.length - 1)];
  const span = b.at - a.at;
  const t = span > 0 ? Math.max(0, Math.min(1, (at - a.at) / span)) : 0;
  const speed = a.speed != null && b.speed != null ? a.speed + (b.speed - a.speed) * t : a.speed ?? b.speed;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, speed, index: i, t };
}
