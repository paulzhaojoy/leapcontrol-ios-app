import { useEffect, useState } from 'react';
import { appleMap } from '../../platform/appleMap';
import { unproject } from './amapProjection';
import type { Viewport } from './AmapWebMap';

type Frame = Viewport & { image: string; factorX: number; factorY: number; originX: number; originY: number };

// Keep the last native frame under the user's finger. Only ask MapKit for a
// new snapshot once the camera settles, never once per pointermove.
export function AppleMap({ view, dark, satellite, dragging = false, thumbnail = false }: {
  view: Viewport; dark: boolean; satellite: boolean; dragging?: boolean; thumbnail?: boolean;
}) {
  const [frame, setFrame] = useState<Frame>();
  const [failed, setFailed] = useState(false);
  const { zoom } = view;
  const x = view.x + view.width / 2, y = view.y + view.height / 2;
  const pad = thumbnail ? 0 : 160;
  const width = Math.min(1280, Math.ceil(view.width) + pad);
  const height = Math.min(1280, Math.ceil(view.height) + pad);
  useEffect(() => {
    if (dragging || width <= pad || height <= pad) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const [lat, lon] = unproject(x, y, zoom);
      setFailed(false);
      void appleMap.snapshot({ lat, lon, width, height, zoom, dark, satellite }).then(result => {
        if (!active) return;
        setFrame({ x, y, width: result.width, height: result.height, zoom, image: 'data:image/jpeg;base64,' + result.image,
          factorX: result.factorX, factorY: result.factorY, originX: result.x, originY: result.y });
      }).catch(() => { if (active) setFailed(true); });
    }, thumbnail ? 280 : 100);
    return () => { active = false; clearTimeout(timer); };
  }, [dragging, x, y, zoom, width, height, pad, thumbnail, dark, satellite]);

  if (failed) return thumbnail ? null : <span className="apple-map-error">系统地图暂不可用</span>;
  if (!frame || !view.width || !view.height) return null;
  const zoomRatio = 2 ** (zoom - frame.zoom);
  const scaleX = zoomRatio / frame.factorX, scaleY = zoomRatio / frame.factorY;
  const left = frame.x * zoomRatio - view.x - frame.originX * scaleX;
  const top = frame.y * zoomRatio - view.y - frame.originY * scaleY;
  return <img className="apple-map-image" draggable={false} alt="" src={frame.image} style={{
    left: 100 * left / view.width + '%', top: 100 * top / view.height + '%',
    width: 100 * frame.width * scaleX / view.width + '%', height: 100 * frame.height * scaleY / view.height + '%',
  }} />;
}
