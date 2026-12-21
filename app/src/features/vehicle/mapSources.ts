import { unproject, tileSize as TILE } from './amapProjection';
import type { MapStyle } from './AmapView';
import type { Viewport } from './AmapWebMap';

const VECTOR = 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}';
const SATELLITE = 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}';
const FALLBACK = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

function tileUrl(tpl: string, z: number, x: number, y: number) {
  const s = ((x + y) % 4) + 1;
  return tpl.replace('{s}', String(s)).replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
}

export function mapTiles(mapStyle: MapStyle, z: number, originX: number, originY: number, w: number, h: number) {
  const n = 2 ** z;
  const tiles = [];
  const tpl = mapStyle === 'satellite' ? SATELLITE : VECTOR;
  for (let x = Math.floor(originX / TILE); x <= Math.floor((originX + w) / TILE); x++) {
    for (let y = Math.max(0, Math.floor(originY / TILE)); y <= Math.min(n - 1, Math.floor((originY + h) / TILE)); y++) {
      const tx = ((x % n) + n) % n;
      tiles.push({ key: z + '/' + x + '/' + y, left: x * TILE - originX, top: y * TILE - originY,
        src: tileUrl(tpl, z, tx, y), fallback: tileUrl(FALLBACK, z, tx, y) });
    }
  }
  return tiles;
}

export function requestCenter(image: Viewport) {
  const [lat, lon] = unproject(image.x + image.width / 2, image.y + image.height / 2, image.zoom);
  return { lat: lat.toFixed(6), lon: lon.toFixed(6) };
}
export function staticMapUrl(image: Viewport, apiKey: string) {
  const { lat, lon } = requestCenter(image);
  // Request level n renders at Mercator zoom n + 1. Below the service cap,
  // scale=2 doubles the pixel density without changing the image bounds.
  const params = new URLSearchParams({ key: apiKey, location: `${lon},${lat}`,
    zoom: String(image.zoom - 1), size: `${image.width}*${image.height}`, scale: '2' });
  return 'https://restapi.amap.com/v3/staticmap?' + params;
}
