export const tileSize = 256;
export const maxTileZoom = 18;

export function project(lat: number, lon: number, zoom: number) {
  const scale = tileSize * 2 ** zoom;
  const sin = Math.sin(Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180);
  return { x: (lon + 180) / 360 * scale, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale };
}

export function unproject(x: number, y: number, zoom: number): [number, number] {
  const scale = tileSize * 2 ** zoom;
  const n = Math.PI - 2 * Math.PI * y / scale;
  return [180 / Math.PI * Math.atan(Math.sinh(n)), x / scale * 360 - 180];
}

export function tileZoomFor(zoom: number, pixelRatio: number) {
  // A fractional zoom below half a level enlarges the existing labels on standard-density screens.
  return Math.min(maxTileZoom, pixelRatio >= 2 ? Math.floor(zoom) + 1 : Math.round(zoom));
}
