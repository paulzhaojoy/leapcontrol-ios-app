import { CapacitorHttp } from '@capacitor/core';
import { appleMap } from '../../platform/appleMap';
import { mapTiles } from './mapSources';
import { project } from './amapProjection';

async function decode(encoded: string) {
  const image = new Image();
  image.src = 'data:image/png;base64,' + encoded;
  await image.decode();
  return image;
}

// Publish one small raster. The launcher doesn't need coordinates, a Key or a network connection.
export async function widgetMapSnapshot(lat: number, lon: number, apple: boolean, dark: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  let x = 128, y = 128;
  if (apple) {
    const shot = await appleMap.snapshot({ lat, lon, zoom: 16, width: 256, height: 256, satellite: false, dark });
    ctx.drawImage(await decode(shot.image), 0, 0, 256, 256);
    x = shot.x * 256 / shot.width;
    y = shot.y * 256 / shot.height;
  } else {
    const center = project(lat, lon, 16);
    const tiles = mapTiles('vector', 16, Math.round(center.x) - x, Math.round(center.y) - y, 255, 255);
    await Promise.all(tiles.map(async tile => {
      const reply = await CapacitorHttp.get({ url: tile.src, responseType: 'arraybuffer', connectTimeout: 5000, readTimeout: 6000 });
      if (reply.status !== 200 || typeof reply.data !== 'string') throw new Error('地图暂不可用');
      ctx.drawImage(await decode(reply.data), tile.left, tile.top, 256, 256);
    }));
  }
  for (const [radius, color] of [[24, '#1766ca33'], [14, '#ffffff'], [10, '#1166d6']] as const) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  return canvas.toDataURL('image/jpeg', .86).split(',')[1];
}
