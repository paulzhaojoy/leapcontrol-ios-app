import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { Sheet } from '../../ui/components';
import { useModelContext } from '../context';
import { Icon } from '../../ui/Icon';
import garage from './garage.svg';

export function ParkingPhoto({ close }: { close: () => void }) {
  const m = useModelContext();
  const allowed = m.canSee('location');
  const photo = useQuery({
    queryKey: ['cloud', 'parking-photo', m.profileScope, m.vehicleId],
    queryFn: () => m.client!.getParkingPhoto(m.vehicleId),
    enabled: !!m.client && allowed, retry: false, gcTime: 0,
  });
  const [ratio, setRatio] = useState<number>();
  const [failed, setFailed] = useState('');
  const [zoom, setZoom] = useState(false);
  const view = useRef<HTMLDivElement>(null);
  const remote = photo.data?.url?.startsWith('https://') ? photo.data.url : '';
  const source = allowed ? remote || (m.simulated ? garage : '') : '';
  const visible = source && failed !== source;
  const title = m.simulated ? 'B1 层 · C 区 036 号' : m.name;
  const zoomLabel = zoom ? '还原' : '放大';

  useLayoutEffect(() => {
    const el = view.current;
    if (!el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoom, ratio]);

  return <Sheet close={close} title="驻车照片" showClose className="parking-photo-sheet">
    {visible ? <>
      <div className="parking-view" ref={view} data-zoom={zoom || undefined}
        style={ratio ? { aspectRatio: String(ratio), maxWidth: (62 * ratio) + 'vh' } : undefined}>
        <button type="button" aria-label={zoomLabel + '驻车照片'} aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
          <img alt={m.simulated ? '模拟停车场，B1 层 C 区 036 号' : '车辆驻车照片'}
            src={source} referrerPolicy="no-referrer" onError={() => setFailed(source)}
            onLoad={({ currentTarget: img }) => {
              if (img.naturalWidth && img.naturalHeight) setRatio(img.naturalWidth / img.naturalHeight);
            }} />
        </button>
      </div>
      <div className="parking-heading"><h3>{title}</h3>
        <button type="button" className="iconbtn" aria-label={zoomLabel} onClick={() => setZoom(!zoom)}><Icon name={zoom ? 'minus' : 'plus'} size={21} /></button></div>
      {m.simulated && <p className="parking-description">世纪公园 · 模拟停车场景</p>}
    </> : <p className="confirm-desc" role="status">{!allowed ? '车辆定位未授权。' : photo.isFetching ? '正在读取驻车照片…'
      : failed || photo.isError ? '驻车照片暂时无法加载。' : '当前数据源暂无驻车照片。'}</p>}
  </Sheet>;
}
