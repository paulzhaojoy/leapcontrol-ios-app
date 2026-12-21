import { requestBinary } from '../../data/cloud/liveHttp';
import roads from '../../data/roadIllustration.json';
import { appleMap } from '../../platform/appleMap';
import { mapTiles, requestCenter, staticMapUrl } from '../vehicle/mapSources';
import { maxTileZoom, project, tileSize, unproject } from '../vehicle/amapProjection';
import type { Viewport } from '../vehicle/AmapWebMap';
import type { TrackMapOptions } from './trackExport';

type Layer = (c: CanvasRenderingContext2D) => void;

// Drawing cross-origin <img> elements directly would make canvas.toBlob fail.
// Decode app-owned bytes instead. Only the viewport or tile indices leave the app.
async function decode(src: string) {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

async function loadImage(url: string) {
  const bytes = await requestBinary(url, { timeoutMs: 5000 });
  const src = URL.createObjectURL(new Blob([bytes]));
  try { return await decode(src); }
  finally { URL.revokeObjectURL(src); }
}

async function snapshot(view: Viewport, options: TrackMapOptions): Promise<Layer> {
  const { width, height, zoom } = view;
  const cx = view.x + width / 2, cy = view.y + height / 2;
  if (options.illustrated) {
    return c => {
      const ratio = Math.max(width / 354, height / 198);
      c.translate((width - 354 * ratio) / 2, (height - 198 * ratio) / 2);
      c.scale(ratio, ratio);
      for (const road of roads) {
        const path = new Path2D(road.path);
        c.strokeStyle = c.fillStyle = road.light;
        if (road.width) { c.lineWidth = road.width; c.stroke(path); }
        else c.fill(path);
      }
    };
  }
  if (options.appleMaps) {
    const [lat, lon] = unproject(cx, cy, zoom);
    const frame = await appleMap.snapshot({ lat, lon, zoom: zoom - 1, width: width / 2 + 24, height: height / 2 + 24,
      dark: false, satellite: options.satellite });
    const image = await decode('data:image/jpeg;base64,' + frame.image);
    const sx = 2 / frame.factorX, sy = 2 / frame.factorY;
    const left = width / 2 - frame.x * sx, top = height / 2 - frame.y * sy;
    if (left > 0 || top > 0 || left + frame.width * sx < width || top + frame.height * sy < height) throw Error();
    return c => c.drawImage(image, left, top, frame.width * sx, frame.height * sy);
  }
  // Use a single high-density image when available. Its requested centre is
  // rounded to six decimals, just like the interactive map.
  const level = Math.min(17, Math.floor(zoom));
  if (options.key && !options.satellite && level >= 2 && cx >= 0 && cx < tileSize * 2 ** zoom) {
    const ratio = 2 ** (zoom - level);
    const w = Math.ceil(width / ratio) + 2, h = Math.ceil(height / ratio) + 2;
    const target = { zoom: level, x: cx / ratio - w / 2, y: cy / ratio - h / 2, width: w, height: h };
    const image = await loadImage(staticMapUrl(target, options.key)).catch(() => null);
    if (image && image.naturalWidth === w * 2 && image.naturalHeight === h * 2) {
      const center = requestCenter(target);
      const p = project(+center.lat, +center.lon, zoom);
      return c => c.drawImage(image, p.x - view.x - w * ratio / 2, p.y - view.y - h * ratio / 2, w * ratio, h * ratio);
    }
  }
  // Stay in the same coordinate system if the static image cannot be loaded.
  const z = Math.max(0, Math.min(maxTileZoom, Math.round(zoom - 1)));
  const scale = 2 ** (zoom - z);
  const tiles = mapTiles(options.satellite ? 'satellite' : 'vector', z, view.x / scale, view.y / scale, width / scale, height / scale);
  if (!tiles.length || view.y < 0 || view.y + height > tileSize * 2 ** zoom) throw Error();
  const images = await Promise.all(tiles.map(tile => loadImage(tile.src)));
  return c => tiles.forEach((tile, i) => {
    const x = Math.round(tile.left * scale), y = Math.round(tile.top * scale);
    c.drawImage(images[i], x, y, Math.round((tile.left + tileSize) * scale) - x, Math.round((tile.top + tileSize) * scale) - y);
  });
}

export async function posterBasemap(view: Viewport, options: TrackMapOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([snapshot(view, options), new Promise<never>((_, reject) => {
      timer = setTimeout(reject, 12000);
    })]);
  } finally { clearTimeout(timer); }
}
