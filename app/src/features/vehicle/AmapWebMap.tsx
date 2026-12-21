import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { requestCenter, staticMapUrl } from './mapSources';
import { project } from './amapProjection';

export type Viewport = { zoom: number; x: number; y: number; width: number; height: number };
const padding = 192;
const grid = 64;
const imageLimit = 1024;
// Request zoom 16 is the highest level at which scale=2 doubles the pixel density.
const maxImageZoom = 17;

function imagePlacement(image: Viewport, view: Viewport) {
  const scale = 2 ** (view.zoom - image.zoom);
  return { left: image.x * scale - view.x, top: image.y * scale - view.y,
    width: image.width * scale, height: image.height * scale };
}

function covers(image: ReturnType<typeof imagePlacement>, view: Viewport) {
  return image.left <= 0 && image.top <= 0 && image.left + image.width >= view.width && image.top + image.height >= view.height;
}

export function AmapWebMap({ apiKey, view, preview, dragging, fallback }: {
  apiKey: string; view: Viewport; preview: boolean; dragging: boolean; fallback: () => ReactNode;
}) {
  const [loaded, setLoaded] = useState<Viewport>();
  const [pending, setPending] = useState<Viewport>();
  const [retryAt, setRetryAt] = useState(0);
  // Small zoom increases keep the same source level so the street labels get larger too.
  const zoom = Math.min(maxImageZoom, Math.round(view.zoom));
  const scale = 2 ** (zoom - view.zoom);
  const w = view.width * scale, h = view.height * scale;
  const width = Math.min(imageLimit, Math.ceil((w + padding) / grid) * grid);
  const height = Math.min(imageLimit, Math.ceil((h + padding) / grid) * grid);
  const centerX = view.x * scale + w / 2, centerY = view.y * scale + h / 2;
  const x = (width - w >= grid ? Math.round(centerX / grid) * grid : centerX) - width / 2;
  const y = (height - h >= grid ? Math.round(centerY / grid) * grid : centerY) - height / 2;
  const visible = !!loaded && Math.abs(loaded.zoom - view.zoom) <= 1 && covers(imagePlacement(loaded, view), view);
  const awaitingViewport = !visible || loaded?.zoom !== zoom;
  const canRequest = view.width > 0 && view.height > 0 && view.zoom - zoom <= .5 && w <= imageLimit && h <= imageLimit;
  const showFallback = !visible && (!canRequest || retryAt > 0 || (!preview && !!loaded));

  useEffect(() => {
    if (dragging || !canRequest || !awaitingViewport || pending || (preview && retryAt)) return;
    const timer = window.setTimeout(() => setPending({ zoom, x, y, width, height }), Math.max(300, retryAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [dragging, canRequest, awaitingViewport, pending, preview, retryAt, zoom, x, y, width, height]);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(retryLater, preview ? 4_000 : 12_000);
    return () => window.clearTimeout(timer);
  }, [pending, preview]);

  function retryLater() {
    setPending(undefined);
    setRetryAt(Date.now() + 60_000);
  }

  function placement(image: Viewport) {
    // Match the rounded request center and the SVG's fractional CSS dimensions.
    const { lat, lon } = requestCenter(image);
    const center = project(Number(lat), Number(lon), image.zoom);
    const box = imagePlacement({ ...image, x: center.x - image.width / 2, y: center.y - image.height / 2 }, view);
    return { left: box.left * 100 / view.width + '%', top: box.top * 100 / view.height + '%',
      width: box.width * 100 / view.width + '%', height: box.height * 100 / view.height + '%' };
  }

  return <>
    {showFallback && fallback()}
    {[loaded, pending].map(image => image && <img key={`${image.zoom}/${image.x}/${image.y}/${image.width}/${image.height}`}
      className="amap-key-image" src={staticMapUrl(image, apiKey)} alt="" draggable={false} referrerPolicy="no-referrer"
      style={{ ...placement(image), visibility: image === loaded && visible ? 'visible' : 'hidden' }}
      onLoad={event => {
        if (image !== pending) return;
        const { naturalWidth, naturalHeight } = event.currentTarget;
        if (naturalWidth !== image.width * 2 || naturalHeight !== image.height * 2) { retryLater(); return; }
        setLoaded(image);
        setPending(undefined);
      }} onError={() => { if (image === pending) retryLater(); }} />)}
  </>;
}
