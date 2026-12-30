import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentProps, CSSProperties } from 'react';
import { favoriteIcon, useSetting } from '../../data/preferences';
import { kmBetween } from '../../data/ha/measurements';
import { Icon } from '../../ui/Icon';
import { useSystemTheme } from '../context';
import { useAmapKey } from './AmapKey';
import type { Favorite } from '../../data/preferences';
import { AppleMap } from './AppleMap';
import { AmapWebMap } from './AmapWebMap';
import { DemoRoads } from './DemoRoads';
import { maxTileZoom, project, tileSize as TILE, tileZoomFor, unproject } from './amapProjection';

import { mapTiles } from './mapSources';
import { headingAt, interpolateAt } from '../records/playbackMath';

export type MapStyle = 'vector' | 'satellite' | 'dark';
const mapChoices = ['vector', 'satellite', 'dark', 'system'] as const;
type MapChoice = typeof mapChoices[number];
const mapLabels: Record<MapChoice, string> = { vector: '日间', satellite: '卫星', dark: '深色', system: '跟随' };

export function useMapStyle() {
  const [choice, setChoice] = useSetting<MapChoice>('mapStyle', 'system');
  const systemColorScheme = useSystemTheme();
  const style = choice === 'system' ? systemColorScheme === 'dark' ? 'dark' : 'vector' : choice;
  return { choice, setChoice, style };
}

type RoutePoint = { lat: number; lon: number; at: number; speed?: number | null; gapBefore?: boolean };
type ScreenPoint = { x: number; y: number };
type Camera = { center: [number, number]; zoom: number };
const zoomLimit = (zoom: number) => Math.max(3, Math.min(maxTileZoom, zoom));
function spanBetween([a, b]: ScreenPoint[]) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, length: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
}
const speedColors = ['#2b86ae', '#229486', '#9fa14a', '#dd9545', '#cc6355'];
const defaultLocationZoom = 16.35;
const detailRouteZoomOffset = .35;
const reducedMotionQuery = '(prefers-reduced-motion: reduce)';

function fitRoute(route: { lat: number; lon: number }[], w: number, h: number, { padX = 47, padY = 36, zoomOffset = 0, insetTop = 0, insetBottom = 0 } = {}) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const point of route) {
    const { x, y } = project(point.lat, point.lon, 0);
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  // 全屏地图上头部与控制条会遮住上下边缘，把可用区域收进 insets 内并让路线中心落在可见区中心。
  const availH = Math.max(1, h - insetTop - insetBottom);
  const scale = Math.min(Math.max(1, w - 2 * padX) / Math.max(1e-8, right - left), Math.max(1, availH - 2 * padY) / Math.max(1e-8, bottom - top));
  const fitZoom = Math.log2(scale);
  const zoom = Math.max(3, Math.min(17, fitZoom, Math.floor(fitZoom) + zoomOffset));
  const world = 2 ** zoom;
  const shiftY = (insetTop - insetBottom) / 2;
  const [lat, lon] = unproject((left + right) / 2 * world, (top + bottom) / 2 * world - shiftY, zoom);
  return { center: [lat, lon] as [number, number], zoom };
}

function MapTile({ tile, style }: { tile: ReturnType<typeof mapTiles>[number]; style: CSSProperties }) {
  return <img src={tile.src} alt="" draggable={false} referrerPolicy="no-referrer" style={style} onError={e => {
    const img = e.currentTarget;
    if (img.dataset.fallback) return;
    img.dataset.fallback = '1';
    img.src = tile.fallback;
  }} />;
}

function tileClass(style: MapStyle, apple: boolean, illustrated: boolean, soft: boolean) {
  if (illustrated) return 'amap-tiles';
  if (apple) return 'amap-tiles apple-tiles';
  return soft && style !== 'satellite' ? 'amap-tiles amap-paper' : 'amap-tiles';
}

export const RouteThumbnail = memo(function RouteThumbnail({ runs, mapStyle, illustrated }: { runs: RoutePoint[][]; mapStyle: MapStyle; illustrated?: boolean }) {
  const w = 160, h = 90;
  const { key, useKeyForMap, appleMaps, ready, revision, palette } = useAmapKey();
  const demo = !!illustrated && !key && mapStyle !== 'satellite';
  const { center, zoom } = fitRoute(runs.flat(), w, h, { padX: 12, padY: 12 });
  const p = project(...center, zoom);
  const x = p.x - w / 2, y = p.y - h / 2;
  const tileZoom = tileZoomFor(zoom, window.devicePixelRatio || 1);
  const scale = 2 ** (zoom - tileZoom);
  const paths = runs.map(run => run.map((point, index) => {
    const pixel = project(point.lat, point.lon, zoom);
    return `${index && !point.gapBefore ? 'L' : 'M'}${(pixel.x - x).toFixed(1)} ${(pixel.y - y).toFixed(1)}`;
  }).join('')).join('');
  const view = { x, y, width: w, height: h, zoom };
  const tiles = () => mapTiles(mapStyle, tileZoom, x / scale, y / scale, w / scale, h / scale).map(tile =>
    <MapTile key={tile.src} tile={tile} style={{
      left: 100 * tile.left * scale / w + '%', top: 100 * tile.top * scale / h + '%',
      width: 100 * TILE * scale / w + '%', height: 100 * TILE * scale / h + '%',
    }} />);
  return <div className={'trip-thumbnail-map' + (mapStyle === 'dark' ? ' is-dark' : '')} aria-hidden="true">
    <div className={tileClass(mapStyle, appleMaps, demo, !useKeyForMap || palette === 'soft')}>
      {demo ? <DemoRoads /> : !ready ? null :
        appleMaps ? <AppleMap thumbnail view={view} dark={mapStyle === 'dark'} satellite={mapStyle === 'satellite'} /> :
        key && useKeyForMap && mapStyle !== 'satellite' ?
          <AmapWebMap key={revision} preview dragging={false} view={view} apiKey={key} fallback={tiles} /> : tiles()}
    </div>
    <svg className="amap-route trip-thumbnail-route" preserveAspectRatio="none" viewBox={`0 0 ${w} ${h}`} fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths} stroke="white" strokeWidth="5" />
      <path d={paths} stroke="#137cc5" strokeWidth="3" />
    </svg>
  </div>;
});

export const homeMapAnchor = { x: .65, y: .48 };
export type FavoriteMarker = { place: Favorite; point: { lat: number; lon: number } };

// Store local coordinates relative to the first point. Subtracting the
// origin before handing values to SVG avoids float precision loss at high zoom.
const routeZoom = 18;
export const AmapView = memo(function AmapView({ lat, lon, height = 240, marker = 'car', name = marker === 'charge' ? '' : '车辆位置', live = false, preview = false, illustrated: demo = false, favorites, locationTarget, onLocateVehicle, route, animateRoute = false, selectedAt, onRouteSelect, playbackAt, playbackFollow = false, fitSignal = 0, fitInsets }: {
  lat: number; lon: number; height?: CSSProperties['height']; name?: string; live?: boolean; preview?: boolean; illustrated?: boolean;
  favorites?: FavoriteMarker[]; locationTarget?: FavoriteMarker | 'vehicle'; onLocateVehicle?: () => void;
  marker?: 'car' | 'charge'; route?: RoutePoint[]; animateRoute?: boolean; selectedAt?: number | null; onRouteSelect?: (at: number | null) => void;
  playbackAt?: number | null; playbackFollow?: boolean; fitSignal?: number; fitInsets?: { top?: number; bottom?: number };
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const pointers = useRef(new Map<number, ScreenPoint>());
  const drag = useRef<{ start: ScreenPoint; camera: Camera; picking: boolean; moved: boolean; fromPinch?: boolean } | null>(null);
  const pinch = useRef<{ world: ScreenPoint; zoom: number; length: number } | null>(null);
  const [size, setSize] = useState({ w: 360, h: typeof height === 'number' ? height : 240 });
  const [view, setView] = useState<Camera>({ center: [lat, lon], zoom: route && !live ? 13 : defaultLocationZoom });
  const camera = useRef(view);
  camera.current = view;
  const [follow, setFollow] = useState(true);
  const { choice: mapChoice, setChoice: setMapChoice, style: mapStyle } = useMapStyle();
  const { key: apiKey, revision: keyRevision, useKeyForMap, appleMaps, ready: keyReady, palette } = useAmapKey();
  const illustrated = demo && !apiKey && mapStyle !== 'satellite';
  const supportsKeyMap = !illustrated && mapStyle !== 'satellite';
  const [dragging, setDragging] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsId = useId();
  const routeMaskId = useId().replace(/:/g, '');
  const [routeIntro, setRouteIntro] = useState(() => animateRoute && !matchMedia(reducedMotionQuery).matches);

  const toolBox = useRef<HTMLDivElement>(null);
  const toolButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!toolsOpen) return;
    const outside = (event: PointerEvent) => {
      if (!toolBox.current?.contains(event.target as Node)) setToolsOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [toolsOpen]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (w && h) setSize(previous => previous.w === w && previous.h === h ? previous : { w, h });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [height, preview, illustrated]);

  const focused = locationTarget === 'vehicle' ? undefined : locationTarget;
  const pins = focused && !favorites?.some(pin => pin.place === focused.place) ? [...(favorites ?? []), focused] : favorites;
  const fit = useMemo(() => !live && route?.length
    ? fitRoute(route, size.w, size.h, { zoomOffset: detailRouteZoomOffset, insetTop: fitInsets?.top, insetBottom: fitInsets?.bottom })
    : !locationTarget && favorites?.length ? fitRoute([{ lat, lon }, ...favorites.map(pin => pin.point)],
      size.w, size.h, { padX: 72, padY: 56, zoomOffset: .35 }) : null, [live, route, size.w, size.h, favorites, locationTarget, lat, lon, fitInsets]);
  useLayoutEffect(() => {
    if (!favorites) return;
    setFollow(true);
    if (locationTarget || !favorites.length) setView(current => ({ ...current, zoom: defaultLocationZoom }));
  }, [favorites, locationTarget]);
  useLayoutEffect(() => {
    if (!follow) return;
    setView(current => ({ center: fit?.center ?? [focused?.point.lat ?? lat, focused?.point.lon ?? lon], zoom: fit?.zoom ?? current.zoom }));
  }, [lat, lon, follow, fit, focused]);
  const lastFitSignal = useRef(fitSignal);
  useEffect(() => {
    if (fitSignal === lastFitSignal.current) return;
    lastFitSignal.current = fitSignal;
    setFollow(true);
    if (fit) updateCamera(fit);
  }, [fitSignal, fit]);

  const isDark = mapStyle === 'dark';
  const { zoom: z, center } = view;
  const p = project(center[0], center[1], z);
  const originX = p.x - size.w * (preview ? homeMapAnchor.x : .5);
  const originY = p.y - size.h * (preview ? homeMapAnchor.y : .5);
  const pixelRatio = window.devicePixelRatio || 1;
  const tileZoom = tileZoomFor(z, pixelRatio);
  const tileScale = 2 ** (z - tileZoom);
  function publicMap() {
    const tiles = illustrated || appleMaps ? [] : mapTiles(mapStyle, tileZoom, originX / tileScale, originY / tileScale, size.w / tileScale, size.h / tileScale);
    const alignPixel = (position: number) => Math.round(position * pixelRatio) / pixelRatio;
    return tiles.map(tile => {
      const left = alignPixel(tile.left * tileScale), top = alignPixel(tile.top * tileScale);
      return <MapTile key={tile.key + mapStyle} tile={tile} style={{ left, top,
        width: alignPixel((tile.left + TILE) * tileScale) - left,
        height: alignPixel((tile.top + TILE) * tileScale) - top }} />;
    });
  }
  const trajectory = useMemo(() => {
    const anchor = route?.[0] ? project(route[0].lat, route[0].lon, routeZoom) : { x: 0, y: 0 };
    const timeIndex = new Map<number, number>();
    let lo = Infinity, hi = -Infinity;
    const segments = route?.map((point, i) => {
      if (point.speed != null) { lo = Math.min(lo, point.speed); hi = Math.max(hi, point.speed); }
      if (!timeIndex.has(point.at)) timeIndex.set(point.at, i);
      const projected = project(point.lat, point.lon, routeZoom);
      const previous = route[i - 1];
      const gap = !!previous && (point.gapBefore || point.at - previous.at > 180_000 || kmBetween(previous, point) > 2);
      return { x: projected.x - anchor.x, y: projected.y - anchor.y, at: point.at, speed: point.speed, gap };
    }) ?? [];
    const withSpeed = Number.isFinite(lo);
    if (withSpeed && hi - lo < 10) { lo = Math.max(0, lo - 5); hi += 5; }
    const paths = new Map<string, string>();
    let solid = '', gaps = '', trace = '';
    segments.forEach((point, i) => {
      const end = point.x.toFixed(1) + ' ' + point.y.toFixed(1);
      if (animateRoute) trace += (i ? 'L' : 'M') + end;
      const last = segments[i - 1];
      if (!last) return;
      const line = 'M' + last.x.toFixed(1) + ' ' + last.y.toFixed(1) + 'L' + end;
      if (point.gap) { gaps += line; return; }
      solid += line;
      const speed = point.speed != null && last.speed != null ? (point.speed + last.speed) / 2 : null;
      const t = speed == null ? null : (speed - lo) / (hi - lo);
      const color = t === null ? withSpeed ? '#858b94' : '#0ca1ee' : speedColors[t < .2 ? 0 : t < .45 ? 1 : t < .7 ? 2 : t < .9 ? 3 : 4];
      paths.set(color, (paths.get(color) ?? '') + line);
    });
    return { anchor, segments, timeIndex, solid, gaps, trace, paths: [...paths], withSpeed, lo, hi,
      hasLength: segments.some(point => point.x !== 0 || point.y !== 0) };
  }, [route, animateRoute]);
  // Mercator zoom is a uniform scale. Pan and pinch reuse the same SVG paths.
  const { segments, anchor, timeIndex } = trajectory;
  const scale = 2 ** (z - routeZoom);
  const tx = anchor.x * scale - originX, ty = anchor.y * scale - originY;
  const transform = `translate(${tx} ${ty}) scale(${scale})`;
  const onScreen = (point: ScreenPoint) => ({ x: tx + point.x * scale, y: ty + point.y * scale });
  const end = segments.length ? onScreen(segments[segments.length - 1]) : null;
  const drawingRoute = animateRoute && routeIntro && selectedAt == null && trajectory.hasLength;
  useEffect(() => {
    if (!drawingRoute) return;
    const motion = matchMedia(reducedMotionQuery);
    const finishIfReduced = () => { if (motion.matches) setRouteIntro(false); };
    finishIfReduced();
    motion.addEventListener('change', finishIfReduced);
    return () => motion.removeEventListener('change', finishIfReduced);
  }, [drawingRoute]);
  const selectedIndex = selectedAt == null ? undefined : timeIndex.get(selectedAt);
  const picked = selectedIndex == null ? undefined : onScreen(segments[selectedIndex]);
  const selectedPoint = selectedIndex == null ? undefined : route?.[selectedIndex];
  // Interpolate a point along the route by timestamp for smooth playback.
  const playback = useMemo(() => {
    if (playbackAt == null || segments.length === 0) return undefined;
    const at = interpolateAt(segments, playbackAt);
    if (!at) return undefined;
    // 三角形顶角朝行车方向：用当前所在轨迹段的屏幕坐标求航向，端点回退到相邻段。
    return { screen: onScreen(at), speed: at.speed, heading: headingAt(segments, at.index) };
  }, [playbackAt, segments, tx, ty, scale]);
  // During playback, follow the moving car when it nears the edge of the viewport.
  useEffect(() => {
    if (!playbackFollow || !playback) return;
    const focus = playback.screen;
    if (Math.abs(focus.x - size.w / 2) > size.w / 2 - 56 || Math.abs(focus.y - size.h / 2) > size.h / 2 - 56) {
      const geo = unproject(focus.x + originX, focus.y + originY, camera.current.zoom);
      updateCamera({ ...camera.current, center: geo });
    }
  }, [playbackFollow, playback, size.w, size.h, originX, originY]);
  useEffect(() => {
    if (selectedAt != null) setRouteIntro(false);
    if (!selectedPoint) return;
    setView(current => {
      const focus = project(selectedPoint.lat, selectedPoint.lon, current.zoom);
      const from = project(...current.center, current.zoom);
      return Math.abs(focus.x - from.x) > size.w / 2 - 14 || Math.abs(focus.y - from.y) > size.h / 2 - 14
        ? { ...current, center: [selectedPoint.lat, selectedPoint.lon] } : current;
    });
  }, [selectedAt, selectedPoint, size.w, size.h]);
  const car = project(lat, lon, z);
  const carLeft = car.x - originX;
  const carTop = car.y - originY;
  const illustrationCenter = illustrated && focused ? project(focused.point.lat, focused.point.lon, z) :
    illustrated && fit ? project(...fit.center, z) : car;
  const pinTime = selectedAt == null ? '' : new Date(selectedAt).toLocaleTimeString('zh-CN', {
    hour: '2-digit', minute: '2-digit', second: marker === 'charge' ? '2-digit' : undefined, hourCycle: 'h23',
  });

  function finishRouteIntro() { setRouteIntro(false); }

  function updateCamera(next: Camera) {
    camera.current = next;
    setView(next);
  }
  function zoomBy(change: number) {
    if (fit) setFollow(false);
    updateCamera({ center, zoom: zoomLimit(z + change) });
  }

  function routeSampleAt(clientX: number, clientY: number, radius = 22) {
    const rect = box.current?.getBoundingClientRect();
    if (!rect || !onRouteSelect) return undefined;
    const x = (clientX - rect.left - tx) / scale, y = (clientY - rect.top - ty) / scale;
    let best = (radius / scale) ** 2, time: number | undefined;
    const check = (px: number, py: number, at: number) => {
      const distance = (px - x) ** 2 + (py - y) ** 2;
      if (distance <= best) { best = distance; time = at; }
    };
    segments.forEach((point, i) => {
      check(point.x, point.y, point.at);
      const last = segments[i - 1];
      if (!last || point.gap) return;
      const dx = point.x - last.x, dy = point.y - last.y;
      const length = dx * dx + dy * dy;
      if (!length) return;
      const t = ((x - last.x) * dx + (y - last.y) * dy) / length;
      if (t > 0 && t < 1) check(last.x + t * dx, last.y + t * dy, t < .5 ? last.at : point.at);
    });
    return time;
  }

  function endPointer(id: number, point?: ScreenPoint) {
    if (!pointers.current.delete(id)) return;
    const d = drag.current;
    if (point && d && !d.fromPinch) {
      if (d.picking) {
        const sample = routeSampleAt(point.x, point.y, 28);
        if (sample !== undefined) onRouteSelect?.(sample);
      } else if (!d.moved && Math.hypot(point.x - d.start.x, point.y - d.start.y) < 6) onRouteSelect?.(null);
    }
    pinch.current = null;
    const remaining = pointers.current.values().next().value;
    drag.current = remaining ? { start: remaining, camera: camera.current, picking: false, moved: false, fromPinch: true } : null;
    setDragging(!!remaining);
  }

  return (
    preview && illustrated ? <div className="amap-preview" data-map-zoom={z.toFixed(3)}><DemoRoads /></div> :
    <div className={'amap-view' + (isDark ? ' is-dark' : '') + (preview ? ' amap-preview' : '') + (preview ? '' : ' amap-record') + (route ? ' amap-trip' : '')}
      data-map-style={mapChoice} data-map-zoom={z.toFixed(3)}
      onPointerDownCapture={drawingRoute ? finishRouteIntro : undefined} onKeyDownCapture={drawingRoute ? finishRouteIntro : undefined}
      style={{ height }} ref={box}>
      <div className={tileClass(mapStyle, appleMaps, illustrated, !useKeyForMap || palette === 'soft')}>
        {illustrated && <div className="illustrated-map" style={preview ? undefined : {
          transform: `translate(${illustrationCenter.x - p.x}px, ${illustrationCenter.y - p.y}px) scale(${Math.max(.55, 2 ** (z - (fit?.zoom ?? defaultLocationZoom)))})`,
        }}><DemoRoads /></div>}
        {appleMaps && !illustrated ? <AppleMap view={{ zoom: z, x: originX, y: originY, width: size.w, height: size.h }}
          dark={isDark} satellite={mapStyle === 'satellite'} dragging={dragging} /> :
        apiKey && useKeyForMap && supportsKeyMap ? <AmapWebMap key={keyRevision} apiKey={apiKey}
          view={{ zoom: z, x: originX, y: originY, width: size.w, height: size.h }} preview={preview} dragging={dragging} fallback={publicMap} />
          : keyReady && publicMap()}
      </div>
      <div className="amap-tint" />
      {end && <svg className="amap-route" preserveAspectRatio="none" viewBox={`0 0 ${size.w} ${size.h}`} aria-label="行程轨迹">
        {drawingRoute && <defs><mask id={routeMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width={size.w} height={size.h}>
          <path className="amap-route-trace" d={trajectory.trace} transform={transform} pathLength="1" fill="none" stroke="white" strokeWidth={9 / scale} strokeLinejoin="round" />
        </mask></defs>}
        <g mask={drawingRoute ? `url(#${routeMaskId})` : undefined}>
          <g transform={transform}>
            <path vectorEffect="non-scaling-stroke" d={trajectory.solid} fill="none" stroke="white" strokeOpacity=".9" strokeWidth="6.5" strokeLinecap="round" />
            {trajectory.paths.map(([color, path]) => <path vectorEffect="non-scaling-stroke" className="amap-speed-path" key={color} d={path} fill="none" stroke={color} strokeWidth="4" strokeLinecap="round" />)}
            {trajectory.gaps && <path vectorEffect="non-scaling-stroke" d={trajectory.gaps} fill="none" stroke="#727781" strokeWidth="2.5" strokeDasharray="4 4" />}
          </g>
        </g>
        <circle aria-label="起点" cx={tx} cy={ty} r="6" fill="var(--trip-origin)" stroke="white" strokeWidth="2" />
        <circle className={drawingRoute ? 'amap-route-arrival' : undefined} onAnimationEnd={drawingRoute ? finishRouteIntro : undefined}
          aria-label={live ? '最新定位' : '终点'} data-sample-at={segments.at(-1)!.at} cx={end.x} cy={end.y} r="6" fill="var(--trip-destination)" stroke="white" strokeWidth="2" />
        {picked && <circle className="amap-route-cursor" data-sample-at={selectedAt} cx={picked.x} cy={picked.y} r="7" fill="var(--accent)" stroke="white" strokeWidth="3" />}
        {playback && !picked && <g className="amap-playback-car" transform={`translate(${playback.screen.x} ${playback.screen.y})`}>
          <g transform={`rotate(${playback.heading})`}>
            <path className="amap-playback-triangle" d="M0 -9 L8 8 L-8 8 Z" />
          </g>
          <g transform="translate(0 -32)">
            <rect className="amap-playback-pill" x="-31" y="-11" width="62" height="22" rx="11" />
            <text className="amap-playback-label" x="0" y="4" textAnchor="middle">{Math.round(playback.speed ?? 0)} km/h</text>
          </g>
        </g>}
      </svg>}
      {picked && <span aria-hidden="true" className="map-sample-time" style={{ left: picked.x, top: picked.y }}>{pinTime}</span>}
      {trajectory.withSpeed && segments.length > 1 && <div className="amap-speed-legend" aria-label="轨迹速度范围">
        <span>{Math.round(trajectory.lo)}</span><i /><span>{Math.round(trajectory.hi)} km/h</span>
      </div>}
      {pins?.map((favorite, i) => {
        const pin = project(favorite.point.lat, favorite.point.lon, z);
        const near = Math.hypot(pin.x - car.x, pin.y - car.y) < 36;
        const active = favorite.place === focused?.place;
        const type = favorite.place.locationPin ? 'amap-favorite' : 'amap-focus-pin';
        return <span key={i} className={type + (active ? ' is-focused' : '') + (near ? ' near-car' : '')}
          role="img" aria-label={favorite.place.name} style={{ left: pin.x - originX, top: pin.y - originY }}>
          <span><Icon name={favoriteIcon(favorite.place)} size={17} /></span>
        </span>;
      })}
      {!route && !preview && <button
        className={marker === 'charge' ? 'amap-car record-station' : 'amap-car'}
        style={{ left: carLeft, top: carTop }}
        onClick={() => { onLocateVehicle?.(); setFollow(true); updateCamera({ center: [lat, lon], zoom: z }); }}
        aria-label={name || '充电位置'}
        title={name || undefined}
      >
        <Icon name={marker === 'charge' ? 'bolt' : 'car'} size={15} />
        {marker === 'charge' && <span>{name}<time>{pinTime}</time></span>}
      </button>}
      {!preview && (
        <>
          <div className="amap-ctl" ref={toolBox} onKeyDown={e => {
            if (toolsOpen && e.key === 'Escape') { setToolsOpen(false); toolButton.current?.focus(); }
          }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setToolsOpen(false); }}>
            <button type="button" className={follow && !focused && (!favorites || !fit) ? 'on' : ''} onClick={() => {
              onLocateVehicle?.();
              setFollow(true); updateCamera(route && fit ? fit : { center: [lat, lon], zoom: defaultLocationZoom }); setToolsOpen(false);
            }} aria-label={live ? '跟随车辆' : route ? '回到路线' : marker === 'charge' ? '回到充电位置' : '跟随车辆'}><Icon name="locate" size={16} /></button>
            <button type="button" ref={toolButton} aria-label="地图设置" aria-expanded={toolsOpen} aria-controls={toolsId}
              onClick={() => setToolsOpen(!toolsOpen)}><Icon name="layers" size={16} /></button>
            {toolsOpen && <div className="amap-tools-panel" id={toolsId}>
              <div className="amap-zoom">
                <button type="button" onClick={() => zoomBy(1)} aria-label="放大"><Icon name="plus" size={15} /></button>
                <button type="button" onClick={() => zoomBy(-1)} aria-label="缩小"><Icon name="minus" size={15} /></button>
              </div>
              <button type="button" className="amap-style" onClick={() => setMapChoice(choice => mapChoices[(mapChoices.indexOf(choice) + 1) % mapChoices.length])}
                aria-label="切换底图" title={mapChoice === 'system' ? '跟随系统颜色' : undefined}>
                <span>底图</span>{mapLabels[mapChoice]}
              </button>
            </div>}
          </div>
          <span className="amap-attrib">{illustrated ? '示意地图' : appleMaps ? 'Apple 地图' : '© 高德地图'}</span>
          <div
            className={'amap-drag' + (dragging ? ' active' : '')}
            tabIndex={onRouteSelect ? 0 : undefined}
            role={onRouteSelect ? 'group' : undefined}
            aria-label={onRouteSelect ? '轨迹采样，左右方向键选点，Esc 清除选择' : undefined}
            onKeyDown={e => {
              if (!onRouteSelect || !segments.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(e.key)) return;
              e.preventDefault();
              if (e.key === 'Escape') { onRouteSelect(null); return; }
              const current = selectedIndex ?? -1;
              const index = e.key === 'Home' ? 0 : e.key === 'End' ? segments.length - 1 :
                Math.max(0, Math.min(segments.length - 1, current + (e.key === 'ArrowLeft' ? -1 : 1)));
              onRouteSelect(segments[index].at);
            }}
            onPointerDown={(e) => {
              if (e.button !== 0 || pointers.current.size >= 2 || e.pointerType !== 'touch' && pointers.current.size > 0) return;
              if (toolsOpen) setToolsOpen(false);
              const point = { x: e.clientX, y: e.clientY };
              pointers.current.set(e.pointerId, point);
              e.currentTarget.setPointerCapture(e.pointerId);
              const current = camera.current;
              if (pointers.current.size === 2) {
                const { x, y, length } = spanBetween([...pointers.current.values()]);
                const rect = e.currentTarget.getBoundingClientRect();
                const centerPixel = project(...current.center, current.zoom);
                pinch.current = { zoom: current.zoom, length, world: {
                  x: centerPixel.x + x - rect.left - size.w / 2,
                  y: centerPixel.y + y - rect.top - size.h / 2,
                } };
                drag.current = null;
                setFollow(false);
              } else {
                drag.current = { start: point, camera: current, picking: routeSampleAt(point.x, point.y) !== undefined, moved: false };
              }
              setDragging(true);
            }}
            onPointerMove={(e) => {
              if (!pointers.current.has(e.pointerId)) return;
              pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
              const pinchStart = pinch.current;
              if (pinchStart) {
                const { x, y, length } = spanBetween([...pointers.current.values()]);
                const rect = e.currentTarget.getBoundingClientRect();
                const zoom = zoomLimit(pinchStart.zoom + Math.log2(length / pinchStart.length));
                const scale = 2 ** (zoom - pinchStart.zoom);
                updateCamera({ zoom, center: unproject(pinchStart.world.x * scale - x + rect.left + size.w / 2,
                  pinchStart.world.y * scale - y + rect.top + size.h / 2, zoom) });
                return;
              }
              const d = drag.current;
              if (!d) return;
              if (d.picking) {
                const sample = routeSampleAt(e.clientX, e.clientY, 28);
                if (sample !== undefined) onRouteSelect?.(sample);
                return;
              }
              const dx = e.clientX - d.start.x;
              const dy = e.clientY - d.start.y;
              if (Math.abs(dx) + Math.abs(dy) < 2) return;
              d.moved = true;
              const zoom = d.camera.zoom;
              const base = project(...d.camera.center, zoom);
              setFollow(false);
              updateCamera({ zoom, center: unproject(base.x - dx, base.y - dy, zoom) });
            }}
            onPointerUp={e => endPointer(e.pointerId, { x: e.clientX, y: e.clientY })}
            onPointerCancel={e => endPointer(e.pointerId)}
            onLostPointerCapture={e => endPointer(e.pointerId)}
          />
        </>
      )}
    </div>
  );
});

// Keep the last frame while hidden. Apply new vehicle coordinates on return.
export const VehicleMap = memo(function VehicleMap({ active, ...props }: ComponentProps<typeof AmapView> & { active: boolean }) {
  return <AmapView {...props} />;
}, (_, next) => !next.active);
