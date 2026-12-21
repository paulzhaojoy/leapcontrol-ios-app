import { useEffect, useRef, useState } from 'react';
import type { Point } from '../../data/ha/measurements';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { mapPoint } from '../vehicle/Location';
import { useAmapAddress } from '../vehicle/amapServices';

function ChargeAddress({ point, fallback, detail }: { point: Point; fallback: string; detail: boolean }) {
  const { mode, canResolveVehicleAddress } = useModelContext();
  // A list can become visible just from swiping between tabs while the car is moving.
  const { data } = useAmapAddress(mapPoint(point), detail || mode === 'ha' || canResolveVehicleAddress);
  return <>{data || fallback}</>;
}

export function ChargePlace({ point, detail = false }: { point?: Point; detail?: boolean }) {
  const { simulated } = useModelContext();
  const line = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(detail);
  useEffect(() => {
    if (visible || !line.current || !point || simulated || point.coordinate === 'unknown') return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); observer.disconnect(); }
    });
    observer.observe(line.current);
    return () => observer.disconnect();
  }, [point, simulated, visible]);
  const coordinates = point ? `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}` : '暂无定位';
  return <span className={'charge-place' + (detail ? ' charge-place-detail' : '')} ref={line}>
    <Icon name="locate" size={detail ? 16 : 12} /><span className="sr-only">充电位置</span>
    <span className="charge-place-value">{point && point.coordinate !== 'unknown' && visible && !simulated ?
      <ChargeAddress point={point} fallback={coordinates} detail={detail} /> : coordinates}</span>
  </span>;
}
