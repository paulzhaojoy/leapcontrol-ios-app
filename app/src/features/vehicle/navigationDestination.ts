import { mapPoint } from './mapPoint';
import type { Point } from '../../data/ha/measurements';
import type { Favorite } from '../../data/preferences';
import { appleMap, hasAppleMaps } from '../../platform/appleMap';
import { request } from '../../platform/network';
import { parseAmapPoint } from './amapServices';

export { mapPoint } from './mapPoint';

export async function resolveDestination(fav: Favorite, key: string | undefined, abilities: string[] | undefined, signal: AbortSignal) {
  const reply = fav.point || !key ? null : await request<{ status: string; geocodes?: { location: string; formatted_address?: string }[] }>(
    'https://restapi.amap.com/v3/geocode/geo?' + new URLSearchParams({ address: fav.address, key }), { signal });
  const match = reply?.geocodes?.[0];
  const place = !fav.point && !key && hasAppleMaps ? (await appleMap.search({ keyword: fav.address })).places[0] : undefined;
  signal.throwIfAborted();
  const point = fav.point ?? place?.point ?? (reply?.status === '1' ? parseAmapPoint(match?.location) : undefined);
  if (!point) throw new Error('无法解析地址');
  const destination = { name: fav.name, address: match?.formatted_address || place?.address || fav.address, ...point };
  if (abilities?.includes('39')) {
    for (let i = 0; i < 3; i++) {
      const mapped = mapPoint({ lat: destination.lat, lon: destination.lon, at: 0, coordinate: 'wgs84' });
      destination.lat += point.lat - mapped.lat;
      destination.lon += point.lon - mapped.lon;
    }
  }
  return destination;
}
