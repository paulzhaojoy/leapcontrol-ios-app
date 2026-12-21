import { useMemo } from 'react';
import type { Charge } from '../../data/ha/measurements';
import { Icon } from '../../ui/Icon';
import { chargeTimeline } from './Timeline';

function series(charge: Charge, combined: boolean) {
  const samples = combined ? chargeTimeline(charge) : [];
  const lanes = [
    { name: '功率', icon: 'bolt', points: charge.powerTimeline?.length ? charge.powerTimeline : charge.powers },
    { name: '电量', icon: 'battery', points: samples.filter(p => p.soc !== undefined).map(p => ({ at: p.at, value: p.soc ?? null })) },
    { name: '温度', icon: 'thermometer', points: charge.batteryTemperatures ?? [] },
  ] as const;
  const start = charge.startedAt;
  const end = charge.endedAt ?? Math.max(...lanes.map(row => row.points.at(-1)?.at ?? start));
  const duration = Math.max(1, end - start);
  // Share a time axis, but scale each measurement separately so all three trends remain visible.
  return lanes.slice(0, combined ? 3 : 1).flatMap(({ name, icon, points }) => {
    const valid = points.filter(p => p.value != null && Number.isFinite(p.value));
    if (valid.length < 2) return [];
    const low = icon === 'bolt' ? 0 : valid.reduce((n, p) => Math.min(n, p.value!), Infinity);
    const high = valid.reduce((n, p) => Math.max(n, p.value!), -Infinity);
    const stride = Math.ceil(points.length / 96);
    let path = '', move = true;
    points.forEach(({ at, value }, i) => {
      if (value == null || !Number.isFinite(value)) { move = true; return; }
      if (i % stride && i !== points.length - 1 && !move) return;
      const x = 4 + 80 * (at - start) / duration;
      const y = high === low ? 19 : 33 - 28 * (value - low) / (high - low);
      path += (move ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
      move = false;
    });
    return [{ name, icon, path }];
  });
}

export function ChargeThumbnail({ charge, combined }: { charge: Charge; combined: boolean }) {
  const lanes = useMemo(() => series(charge, combined), [charge, combined]);
  if (!lanes.length) {
    const soc = charge.socStart != null && charge.socEnd != null
      ? Math.round(charge.socStart) + '→' + Math.round(charge.socEnd) + '%' : '';
    return <div className="charge-thumbnail" role="img" aria-label={soc ? '充电电量 ' + soc : '充电记录'}>
      <Icon name="plug" size={18} />{soc && <small>{soc}</small>}</div>;
  }
  return <div className="charge-thumbnail" role="img" aria-label={'充电' + lanes.map(l => l.name).join('、') + '缩略图'}>
    <svg viewBox="0 0 88 38" aria-hidden="true" preserveAspectRatio="none">
      {lanes.map(({ icon, path }) => <path key={icon} data-series={icon} d={path} fill="none" stroke="currentColor"
        strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />)}
    </svg>
    {combined && <span className="charge-legend">{lanes.map(({ icon, name }) =>
      <span key={icon} data-series={icon} title={name}><Icon name={icon} size={16} /></span>)}</span>}
  </div>;
}
