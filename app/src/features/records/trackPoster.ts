import type { Trip } from '../../data/ha/measurements.ts';
import { cltcTripRangeMetrics, tripSampleGap, tripSampleMetrics, tripSocUsedText } from '../../data/tripSampleMetrics.ts';
import { TrackMapError, type TrackData, type TrackMapOptions } from './trackExport.ts';
import { mapPoint } from '../vehicle/mapPoint.ts';
import { project, tileSize, unproject } from '../vehicle/amapProjection.ts';

type Pen = CanvasRenderingContext2D;
const ink = '#192632', muted = '#5e6e7f', green = '#2b7767';
const speedColors = ['#2b86ae', '#229486', '#9fa14a', '#dd9545', '#cc6355'];
const laneColors = { speed: '#286bb5', power: '#228360', soc: '#8b5cf6', temp: '#d98200' };
const mapTop = 340, mapHeight = 674;
const endpointsTop = mapTop + mapHeight + 24, endpointsHeight = 312;
const laneHeight = 332;
const font = '-apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif';
const number = (n: number | null, digits = 1) => n == null || !Number.isFinite(n) ? '—' : n.toFixed(digits);
const compact = (n: number) => String(Number(n.toFixed(1)));
const pad = (n: number) => String(n).padStart(2, '0');
const time = (at: number, seconds = false) => {
  const d = new Date(at);
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + (seconds ? ':' + pad(d.getSeconds()) : '');
};

function text(c: Pen, title: string, x: number, y: number, size: number, color = ink, weight = 500,
  align: 'left' | 'right' | 'center' = 'left', width = 960) {
  c.font = weight + ' ' + size + 'px ' + font;
  c.fillStyle = color;
  const length = Math.min(width, c.measureText(title).width);
  const offset = align === 'right' ? length : align === 'center' ? length / 2 : 0;
  c.fillText(title, x - offset, y, width);
  return length;
}

function metric(c: Pen, x: number, y: number, name: string, value: string, unit: string, large = false) {
  text(c, name, x, y - (large ? 105 : 73), large ? 34 : 31, muted);
  const width = text(c, value, x, y, large ? 108 : 58, ink, 600, 'left', large ? 346 : 185);
  if (value !== '—') text(c, unit, x + width + (large ? 17 : 10), y, large ? 38 : 29, muted);
}

function disk(c: Pen, x: number, y: number, radius: number, color: string) {
  c.beginPath();
  c.arc(x, y, radius, 0, 2 * Math.PI);
  c.fillStyle = color;
  c.fill();
}

// Leave the shape as the current path so artwork can be clipped to the same corners.
function card(c: Pen, y: number, height: number, x = 52, width = 976, radius = 44) {
  const right = x + width, bottom = y + height;
  c.save();
  c.beginPath();
  c.moveTo(x + radius, y);
  c.arcTo(right, y, right, bottom, radius);
  c.arcTo(right, bottom, x, bottom, radius);
  c.arcTo(x, bottom, x, y, radius);
  c.arcTo(x, y, right, y, radius);
  c.closePath();
  c.shadowColor = '#253d571f';
  c.shadowBlur = 36;
  c.shadowOffsetY = 11;
  c.fillStyle = '#fff';
  c.fill();
  c.restore();
}

function heading(c: Pen, trip: Trip) {
  const sky = c.createLinearGradient(0, 0, 260, 1120);
  sky.addColorStop(0, '#d1e2f0');
  sky.addColorStop(.58, '#e7eff5');
  sky.addColorStop(1, '#f2f5f8');
  c.fillStyle = sky;
  c.fillRect(0, 0, 1080, c.canvas.height);
  card(c, 54, 66, 52, 66, 17);
  c.beginPath();
  c.moveTo(77, 72); c.lineTo(70, 95); c.quadraticCurveTo(68, 102, 75, 102); c.lineTo(99, 102);
  c.lineWidth = 5.6; c.strokeStyle = '#142c3a'; c.stroke();
  c.beginPath();
  c.moveTo(95, 73); c.lineTo(95, 87); c.moveTo(88, 80); c.lineTo(102, 80);
  c.strokeStyle = '#08796b'; c.stroke();
  text(c, '零控', 138, 102, 41, ink, 650, 'left', 208);
  text(c, '行程轨迹', 375, 100, 34, '#445d72');
  const date = new Date(trip.startedAt);
  const label = date.getFullYear() + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日';
  text(c, label, 1026, 100, 34, '#445d72', 500, 'right', 430);
  metric(c, 60, 291, '行驶里程', number(trip.distanceKm), 'km', true);
  metric(c, 560, 291, '行程耗时', number(trip.durationMin, 0), '分钟', true);
}

// Project only the poster copy. Keep CSV samples in their original coordinates.
export function projectTrack(route: TrackData['route']) {
  let west = Infinity, east = -Infinity, south = -Infinity, north = Infinity;
  let longitude = route[0].point.lon;
  const points = route.map(({ point, gap, speed }) => {
    const { lat, lon } = mapPoint(point);
    longitude += ((lon - longitude + 540) % 360 + 360) % 360 - 180;
    const { x, y } = project(lat, longitude, 0);
    west = Math.min(west, x); east = Math.max(east, x);
    north = Math.min(north, y); south = Math.max(south, y);
    return { x, y, gap, speed };
  });
  const midX = (east + west) / 2, midY = (north + south) / 2;
  const [lat] = unproject(midX, midY, 0);
  const metres = 2 * Math.PI * 6378137 * Math.cos(lat * Math.PI / 180) / tileSize;
  const ratio = Math.min(2 ** 20, 790 / Math.max(100 / metres, east - west), 444 / Math.max(60 / metres, south - north));
  const view = { x: midX * ratio - 488, y: midY * ratio - 344, width: 976, height: 674, zoom: Math.log2(ratio) };
  for (const p of points) {
    p.x = 540 + (p.x - midX) * ratio;
    p.y = 684 + (p.y - midY) * ratio;
  }
  // Suppress sub-pixel GPS jitter for the bitmap only. Keep both ends of
  // every segment, including a stationary point between two gaps.
  const visible: typeof points = [];
  points.forEach((p, i) => {
    const previous = visible[visible.length - 1];
    if (!previous || p.gap || !points[i + 1] || points[i + 1].gap || Math.hypot(previous.x - p.x, previous.y - p.y) >= 1) {
      visible.push(p);
    }
  });
  return { points: visible, scale: ratio / metres, view };
}

function mapGrid(c: Pen, scale: number, layer?: (c: Pen) => void) {
  if (layer) {
    c.save();
    c.beginPath();
    c.rect(52, 340, 976, 674);
    c.clip();
    c.translate(52, 340);
    c.save();
    layer(c);
    c.restore();
    const tint = c.createLinearGradient(0, 0, 0, 674);
    tint.addColorStop(0, '#ffffffed');
    tint.addColorStop(.18, '#ffffff18');
    tint.addColorStop(.84, '#ffffff18');
    tint.addColorStop(1, '#fffffffa');
    c.fillStyle = tint;
    c.fillRect(0, 0, 976, 674);
    c.restore();
  } else {
    const sky = c.createLinearGradient(70, 370, 970, 1000);
    sky.addColorStop(0, '#e2f1ec');
    sky.addColorStop(1, '#e1edfa');
    c.fillStyle = sky;
    c.fillRect(52, 340, 976, 674);
  }
  const base = 10 ** Math.floor(Math.log10(166 / scale));
  const distance = base * (5 * base * scale <= 166 ? 5 : 2 * base * scale <= 166 ? 2 : 1);
  const step = distance * scale;
  if (!layer) {
    c.beginPath();
    for (let x = 540 % step; x < 1028; x += step) { c.moveTo(x, 340); c.lineTo(x, 1014); }
    for (let y = 340 + 344 % step; y < 1014; y += step) { c.moveTo(52, y); c.lineTo(1028, y); }
    c.lineWidth = 2; c.strokeStyle = '#ffffff95'; c.stroke();
  }
  c.beginPath();
  c.moveTo(96, 959); c.lineTo(96, 973); c.lineTo(96 + step, 973); c.lineTo(96 + step, 959);
  c.strokeStyle = '#506777'; c.lineWidth = 4; c.stroke();
  text(c, distance >= 1000 ? distance / 1000 + ' km' : distance + ' m', 112 + step, 977, 26, '#506777');
  text(c, 'N', 960, 395, 24, '#42596b', 650, 'center');
  c.beginPath(); c.moveTo(960, 406); c.lineTo(976, 447); c.lineTo(960, 438); c.lineTo(944, 447);
  c.fillStyle = '#42596b'; c.fill();
}

async function map(c: Pen, data: TrackData, trip: Trip, options?: TrackMapOptions) {
  const { route } = data;
  const { points, scale, view } = projectTrack(route);
  const unknown = route.some(p => p.point.coordinate === 'unknown' || Math.abs(p.point.lat) > 85.0511);
  let layer: ((c: Pen) => void) | undefined;
  if (options) {
    if (unknown) throw new TrackMapError('坐标系未知或超出地图范围，无法准确叠加底图。');
    const { posterBasemap } = await import('./trackBasemap.ts');
    try { layer = await posterBasemap(view, options); }
    catch { throw new TrackMapError('地图加载失败，请检查网络后重试。'); }
  }
  card(c, mapTop, mapHeight);
  c.save();
  c.clip();
  mapGrid(c, scale, layer);
  const gap = trip.gap || route.some(p => p.gap);

  text(c, route.length + ' 个轨迹点' + (gap ? '  ·  采样有缺口' : '') + (unknown ? '  ·  坐标未校准' : !layer ? '  ·  无底图' : options?.illustrated ? '  ·  演示地图' : ''),
    96, 407, 30, '#415e69', 500, 'left', 770);
  let peak = 0;
  for (const p of route) peak = Math.max(peak, p.speed ?? 0);
  const buckets = points.map(p => p.speed == null ? (peak ? '#8797a6' : green) :
    speedColors[Math.min(4, Math.floor(5 * p.speed / (peak || 1)))]);
  // Batch by speed colour instead of issuing thousands of individual strokes.
  for (const color of [null, ...new Set(buckets)]) {
    c.beginPath();
    for (let i = 0; i < points.length; i++) {
      const p = points[i], prev = points[i - 1];
      if (color && buckets[i] !== color) continue;
      if (prev && !p.gap) { c.moveTo(prev.x, prev.y); c.lineTo(p.x, p.y); }
      else if (!points[i + 1] || points[i + 1].gap) { c.moveTo(p.x, p.y); c.lineTo(p.x + .01, p.y); }
    }
    c.lineWidth = color ? 14 : 23; c.strokeStyle = color ?? '#fff'; c.stroke();
  }
  if (peak) {
    const scaleColor = c.createLinearGradient(642, 0, 790, 0);
    speedColors.forEach((color, i) => scaleColor.addColorStop(i / 4, color));
    c.strokeStyle = scaleColor; c.lineWidth = 12;
    c.beginPath(); c.moveTo(642, 967); c.lineTo(790, 967); c.stroke();
    text(c, '速度', 532, 977, 26, '#506777', 500, 'left');
    text(c, '0', 621, 977, 26, '#506777', 500, 'right');
    text(c, compact(peak) + ' km/h', 812, 977, 26, '#506777', 500, 'left', 180);
  }
  const start = points[0], end = points[points.length - 1];
  const offset = Math.hypot(start.x - end.x, start.y - end.y) < 74 ? (start.x < end.x ? -42 : 42) : 0;
  const active = trip.endedAt == null;
  for (const [p, label, color, dx] of [[start, '起', green, offset], [end, active ? '现' : '终', ink, -offset]] as const) {
    disk(c, p.x, p.y, 11, color);
    disk(c, p.x + dx, p.y, 35, '#fff');
    disk(c, p.x + dx, p.y, 30, color);
    text(c, label, p.x + dx, p.y + 11, 31, '#fff', 600, 'center');
  }
  c.restore();
}

function clipText(c: Pen, title: string, size: number, weight: number, maxWidth: number) {
  c.font = weight + ' ' + size + 'px ' + font;
  if (c.measureText(title).width <= maxWidth) return title;
  let low = 0, high = title.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (c.measureText(title.slice(0, mid) + '…').width <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return title.slice(0, Math.max(1, low)) + '…';
}

function placeText(trip: Trip, data: TrackData, end: boolean) {
  const raw = (end ? trip.endLocation : trip.startLocation)?.trim();
  if (raw && !/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(raw)) return raw;
  const point = (end ? data.route[data.route.length - 1] : data.route[0])?.point;
  return point ? point.lat.toFixed(5) + ', ' + point.lon.toFixed(5) : '暂无地点';
}

function endpoints(c: Pen, trip: Trip, data: TrackData) {
  card(c, endpointsTop, endpointsHeight);
  const active = trip.endedAt == null;
  const from = new Date(trip.startedAt);
  const to = new Date(trip.endedAt ?? data.route[data.route.length - 1].point.at);
  const rows = [
    { label: '起点', date: from, place: placeText(trip, data, false), color: green, ring: true },
    { label: active ? '最新定位' : '终点', date: to, place: placeText(trip, data, true), color: ink, ring: false },
  ];
  rows.forEach((row, index) => {
    const top = endpointsTop + (index ? 152 : 0);
    disk(c, 110, top + 52, 15, row.color);
    if (row.ring) disk(c, 110, top + 52, 7, '#fff');
    text(c, row.label, 144, top + 64, 34, muted);
    const nextDay = row.date.toDateString() !== from.toDateString();
    const label = (nextDay ? (row.date.getMonth() + 1) + '/' + row.date.getDate() + ' ' : '') + time(+row.date);
    text(c, label, 984, top + 66, 42, ink, 600, 'right', 460);
    text(c, clipText(c, row.place, 44, 600, 840), 144, top + 124, 44, ink, 600, 'left', 840);
  });
  c.beginPath();
  c.moveTo(96, endpointsTop + 152);
  c.lineTo(984, endpointsTop + 152);
  c.lineWidth = 2; c.strokeStyle = '#e8edf1'; c.stroke();
}

type DetailItem = { label: string; value: string };

function detailPairs(trip: Trip, data: TrackData): DetailItem[][] {
  const { rangeStart, rangeEnd, achievement } = tripSampleMetrics(trip, trip.speeds);
  const cltc = cltcTripRangeMetrics(trip);
  const items: DetailItem[] = [];
  const add = (label: string, reading: string | null, unit = '') => {
    if (reading == null || reading === '—') return;
    items.push({ label, value: reading + (unit ? ' ' + unit : '') });
  };
  add('预估费用', trip.estimatedCostCny == null ? null : '¥' + number(trip.estimatedCostCny, 2));
  add('采样比例', trip.sampleRatioPct == null ? null : number(trip.sampleRatioPct, 1) + '%' +
    (trip.sampleCount != null && trip.expectedSampleCount != null ? ' (' + trip.sampleCount + '/' + trip.expectedSampleCount + ')' : ''));
  add('起始表显续航', rangeStart == null ? null : number(rangeStart, 0), 'km');
  add('结束表显续航', rangeEnd == null ? null : number(rangeEnd, 0), 'km');
  add('续航达成率', achievement == null ? null : number(achievement, 1), '%');
  add('CLTC 续航达成率', cltc.achievement == null ? null : number(cltc.achievement, 1), '%');
  add('CLTC 起始表显续航', cltc.start == null ? null : number(cltc.start, 0), 'km');
  add('CLTC 结束表显续航', cltc.end == null ? null : number(cltc.end, 0), 'km');
  const interior = (trip.interiorTempSamples ?? []).map(sample => sample.value)
    .filter((v): v is number => v != null && Number.isFinite(v));
  add('车内最低温', interior.length ? number(Math.min(...interior), 1) : null, '°C');
  add('车内最高温', interior.length ? number(Math.max(...interior), 1) : null, '°C');
  add('起点电量', trip.socStart == null ? null : number(trip.socStart, 1), '%');
  const pairs: DetailItem[][] = [];
  for (let i = 0; i < items.length; i += 2) pairs.push(items.slice(i, i + 2));
  return pairs;
}

function detailsHeight(pairs: DetailItem[][]) {
  return pairs.length ? 596 + (pairs.length - 1) * 62 : 536;
}

function details(c: Pen, trip: Trip, data: TrackData, top: number, pairs: DetailItem[][]) {
  card(c, top, detailsHeight(pairs));
  text(c, '行程数据', 96, top + 78, 36, ink, 650);
  const { highestSpeed, stoppedMs } = tripSampleMetrics(trip, trip.speeds);
  const idle = trip.idleWaitSec != null ? trip.idleWaitSec / 60 : stoppedMs == null ? null : stoppedMs / 60_000;
  const cells = [
    { name: '平均速度', value: number(trip.avgSpeedKmh), unit: 'km/h' },
    { name: trip.source === 'live' ? '估算耗电' : '耗电', value: number(trip.energyKwh), unit: 'kWh' },
    { name: '百公里电耗', value: number(trip.efficiency), unit: 'kWh/100km' },
    { name: '最高速度', value: number(trip.maxSpeedKmh ?? highestSpeed, 0), unit: 'km/h' },
    { name: 'SOC 消耗', value: tripSocUsedText(trip.socStart, trip.socEnd), unit: '' },
    { name: '静止等待', value: number(idle), unit: '分钟' },
  ];
  cells.forEach((cell, index) => {
    const x = [96, 405, 715][index % 3];
    const row = Math.floor(index / 3);
    text(c, cell.name, x, top + 152 + row * 192, 31, muted);
    const size = cell.value.length > 6 ? 44 : 58;
    const width = text(c, cell.value, x, top + 244 + row * 192, size, ink, 600, 'left', 250);
    if (cell.unit && cell.value !== '—') {
      text(c, cell.unit, x + width + 10, top + 244 + row * 192, cell.unit.length > 4 ? 26 : 29, muted, 500, 'left', 120);
    }
  });
  c.beginPath();
  c.moveTo(96, top + 492);
  c.lineTo(984, top + 492);
  c.lineWidth = 2; c.strokeStyle = '#e8edf1'; c.stroke();
  pairs.forEach((pair, row) => {
    pair.forEach((item, col) => {
      const x = col ? 570 : 96;
      const right = col ? 984 : 514;
      const labelWidth = text(c, item.label, x, top + 556 + row * 62, 31, muted, 450, 'left', 240);
      const room = Math.max(60, right - x - labelWidth - 18);
      text(c, item.value, right, top + 558 + row * 62, 32, ink, 550, 'right', room);
    });
  });
}

function chartData(data: TrackData) {
  const lanes = [
    { name: '速度', color: laneColors.speed, values: data.speed },
    { name: '功率', color: laneColors.power, values: data.power },
    { name: '电量', color: laneColors.soc, values: data.soc },
    { name: '电池温', color: laneColors.temp, values: data.temperature },
  ];
  return lanes.flatMap(({ name, color, values }) => {
    let min = Infinity, max = -Infinity, lastAt = -Infinity;
    const points: { at: number; value: number; gap: boolean }[] = [];
    for (const [at, value] of [...values].sort(([a], [b]) => a - b)) {
      if (value == null) { lastAt = -Infinity; continue; }
      min = Math.min(min, value); max = Math.max(max, value);
      points.push({ at, value, gap: at - lastAt > tripSampleGap });
      lastAt = at;
    }
    if (!points.length) return [];
    let low = Math.floor(min - .5), high = Math.ceil(max + .5);
    let summary = min === max ? compact(min) + ' °C' : compact(min) + ' 至 ' + compact(max) + ' °C';
    if (values === data.speed) {
      low = 0; high = Math.ceil(Math.max(1, max) / 10) * 10;
      summary = '最高 ' + compact(max) + ' km/h';
    } else if (values === data.power) {
      if (min >= 0) low = 0;
      summary = '峰值 ' + compact(max) + ' kW';
    } else if (values === data.soc) {
      low = Math.max(0, low); high = Math.min(100, high);
      summary = compact(points[0].value) + '%';
      if (points.length > 1) summary += '  →  ' + compact(points[points.length - 1].value) + '%';
    }
    return [{ name, color, summary, low, high, points }];
  });
}

function chart(c: Pen, lanes: ReturnType<typeof chartData>, trip: Trip, data: TrackData, top: number) {
  const start = trip.startedAt;
  const end = trip.endedAt ?? Math.max(data.route[data.route.length - 1].point.at,
    ...lanes.map(lane => lane.points[lane.points.length - 1].at));
  const left = 181, right = 978;
  const x = (at: number) => left + (right - left) * (start === end ? .5 : (at - start) / (end - start));
  const height = lanes.length * laneHeight;
  const laneTop = top + 110;
  card(c, top, height + 190);
  text(c, '轨迹曲线', 96, top + 76, 36, ink, 650);
  text(c, '速度 · 功率 · 电量 · 电池温', 984, top + 74, 30, muted, 500, 'right', 520);
  lanes.forEach(({ name, color, summary, low, high, points }, index) => {
    const y0 = laneTop + index * laneHeight;
    const bottom = y0 + 302;
    const y = (v: number) => bottom - (v - low) / (high - low) * 186;
    disk(c, 106, y0 + 57, 10, color);
    text(c, name, 136, y0 + 70, 37, ink, 600);
    text(c, summary, right, y0 + 70, 34, color, 550, 'right', 560);
    c.beginPath();
    for (const tick of [low, (low + high) / 2, high]) {
      c.moveTo(left, y(tick)); c.lineTo(right, y(tick));
      text(c, compact(tick), left - 20, y(tick) + 9, 26, muted, 450, 'right', 80);
    }
    c.lineWidth = 2; c.strokeStyle = '#e8edf1'; c.stroke();
    const tint = c.createLinearGradient(0, y(high), 0, bottom);
    tint.addColorStop(0, color + '39'); tint.addColorStop(1, color + '08');
    // Close each run separately. A null or long interval must leave a blank,
    // including underneath the line. Singleton samples are drawn as dots.
    for (const area of [true, false]) {
      c.beginPath();
      let firstX = 0;
      points.forEach((p, i) => {
        const px = x(p.at), py = y(p.value), last = !points[i + 1] || points[i + 1].gap;
        if (p.gap) { c.moveTo(px, py); firstX = px; }
        else c.lineTo(px, py);
        if (area && last) { c.lineTo(px, bottom); c.lineTo(firstX, bottom); c.closePath(); }
        if (!area && p.gap && last) c.lineTo(px + .01, py);
      });
      if (area) { c.fillStyle = tint; c.fill(); }
      else { c.lineWidth = 6; c.strokeStyle = color; c.stroke(); }
    }
  });
  const seconds = end - start < 60_000;
  const labels = end === start ? [start] : [start, (start + end) / 2, end];
  for (const at of labels) text(c, time(at, seconds), x(at), laneTop + height + 29, 26, muted, 450,
    labels.length === 1 ? 'center' : at === start ? 'left' : at === end ? 'right' : 'center');
}

function footer(c: Pen, count: number, top: number) {
  const now = new Date();
  text(c, count + ' 个轨迹点 · 生成于 ' + (now.getMonth() + 1) + '月' + now.getDate() + '日 ' + time(+now),
    60, top + 62, 26, muted, 450);
  text(c, '零控', 1020, top + 62, 26, muted, 550, 'right');
}

export async function drawTrackPoster(trip: Trip, data: TrackData, options?: TrackMapOptions): Promise<Blob> {
  const lanes = chartData(data);
  const pairs = detailPairs(trip, data);
  const dataTop = endpointsTop + endpointsHeight + 24;
  const dataHeight = detailsHeight(pairs);
  const chartTop = dataTop + dataHeight + 24;
  const contentBottom = lanes.length ? chartTop + lanes.length * laneHeight + 190 : dataTop + dataHeight;
  const canvas = document.createElement('canvas');
  // Bound the bitmap independently of track length and device pixel ratio.
  canvas.width = 1080;
  canvas.height = contentBottom + 110;
  try {
    const c = canvas.getContext('2d');
    if (!c) throw new Error('无法绘制轨迹长图。');
    c.lineJoin = c.lineCap = 'round';
    heading(c, trip);
    await map(c, data, trip, options);
    endpoints(c, trip, data);
    details(c, trip, data, dataTop, pairs);
    if (lanes.length) chart(c, lanes, trip, data, chartTop);
    footer(c, data.route.length, contentBottom);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('无法生成轨迹长图。')), 'image/png'));
  } finally {
    canvas.width = canvas.height = 0;
  }
}
