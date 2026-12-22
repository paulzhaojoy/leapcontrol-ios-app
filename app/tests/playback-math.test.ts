import test from 'node:test';
import assert from 'node:assert/strict';
import { headingAt, interpolateAt, type TrackPoint } from '../src/features/records/playbackMath.ts';

const points: TrackPoint[] = [
  { at: 0, x: 0, y: 0, speed: 10 },
  { at: 1000, x: 100, y: 0, speed: 20 },
  { at: 2000, x: 100, y: 100, speed: 30 },
];

test('空轨迹返回 undefined', () => {
  assert.equal(interpolateAt([], 500), undefined);
});

test('早于首点/晚于末点钳制到端点', () => {
  assert.deepEqual(interpolateAt(points, -500), { x: 0, y: 0, speed: 10, index: 0, t: 0 });
  const last = interpolateAt(points, 99999)!;
  assert.equal(last.x, 100);
  assert.equal(last.y, 100);
  assert.equal(last.speed, 30);
});

test('落在两点之间线性插值位置与速度', () => {
  const mid = interpolateAt(points, 1500)!;
  assert.equal(mid.index, 1);
  assert.ok(Math.abs(mid.t - 0.5) < 1e-9);
  assert.equal(mid.x, 100);
  assert.equal(mid.y, 50);
  assert.equal(mid.speed, 25);
});

test('恰在采样点上不偏移', () => {
  const exact = interpolateAt(points, 1000)!;
  assert.equal(exact.x, 100);
  assert.equal(exact.y, 0);
  assert.equal(exact.speed, 20);
});

test('速度缺失时回退到有值的一侧', () => {
  const sparse: TrackPoint[] = [
    { at: 0, x: 0, y: 0, speed: 12 },
    { at: 1000, x: 100, y: 0, speed: null },
  ];
  assert.equal(interpolateAt(sparse, 500)!.speed, 12);
  const sparse2: TrackPoint[] = [
    { at: 0, x: 0, y: 0, speed: null },
    { at: 1000, x: 100, y: 0, speed: 18 },
  ];
  assert.equal(interpolateAt(sparse2, 500)!.speed, 18);
});

test('时间相同的点不产生除零 NaN', () => {
  const same: TrackPoint[] = [
    { at: 0, x: 5, y: 5, speed: 8 },
    { at: 0, x: 5, y: 5, speed: 8 },
  ];
  const r = interpolateAt(same, 0)!;
  assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y));
});

test('车标顶角按行车方向旋转，末点沿用上一段', () => {
  assert.equal(headingAt(points, 0), 90);   // 向东
  assert.equal(headingAt(points, 1), 180);  // 向南
  assert.equal(headingAt(points, 2), 180);  // 末点无后续段
  assert.equal(headingAt([points[0]], 0), 0);
});
