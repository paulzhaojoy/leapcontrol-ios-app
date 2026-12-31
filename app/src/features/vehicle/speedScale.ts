/**
 * 行程轨迹车速色阶，与魔搭工作台 web_ui.py 的 speedColor() 完全一致：
 * 按绝对车速（km/h）分 5 档，慢=红、快=深绿。
 */
export const SPEED_COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#16a34a', '#15803d'] as const;

export const SPEED_BANDS = [
  { color: SPEED_COLORS[0], label: '0 ~ 15' },
  { color: SPEED_COLORS[1], label: '15 ~ 30' },
  { color: SPEED_COLORS[2], label: '30 ~ 55' },
  { color: SPEED_COLORS[3], label: '55 ~ 95' },
  { color: SPEED_COLORS[4], label: '> 95' },
] as const;

/** 与魔搭 speedColor(spd) 同阈值：>95 深绿、>=55 绿、>=30 浅绿、>=15 琥珀，其余红色。 */
export function speedColor(speed: number | null | undefined): string | null {
  if (speed == null || !Number.isFinite(speed)) return null;
  if (speed > 95) return SPEED_COLORS[4];
  if (speed >= 55) return SPEED_COLORS[3];
  if (speed >= 30) return SPEED_COLORS[2];
  if (speed >= 15) return SPEED_COLORS[1];
  return SPEED_COLORS[0];
}

/** 图例两端的固定刻度：0 km/h 与最高档 95+ km/h。 */
export const SPEED_LEGEND_MIN = 0;
export const SPEED_LEGEND_MAX = 95;
