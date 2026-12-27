import type { IconName } from '../../ui/Icon';
import type { EnergyPeriod } from '../../data/energyComposition';

type CardSize = 'small' | 'wide' | 'chart';
type CardInfo = { label: string; icon: IconName; size: CardSize; period?: EnergyPeriod; metric?: 'km' | 'kwh' };

export const energyCards = {
  dayKm: { label: '今日里程', icon: 'route', size: 'small', period: 'day', metric: 'km' },
  dayKwh: { label: '今日能耗', icon: 'bolt', size: 'small', period: 'day', metric: 'kwh' },
  weekKm: { label: '本周行驶', icon: 'route', size: 'small', period: 'week', metric: 'km' },
  weekRangeAchievement: { label: '本周续航达成率', icon: 'batterybar', size: 'small' },
  efficiency: { label: '平均能耗', icon: 'bolt', size: 'small' },
  monthKmSmall: { label: '本月里程', icon: 'route', size: 'small', period: 'month', metric: 'km' },
  monthKwh: { label: '本月能耗', icon: 'bolt', size: 'small', period: 'month', metric: 'kwh' },
  sinceChargeKm: { label: '上次充电后里程', icon: 'route', size: 'small' },
  totalKm: { label: '累计里程', icon: 'gauge', size: 'small' },
  totalKwh: { label: '累计能耗', icon: 'battery', size: 'small' },
  totalDays: { label: '累计天数', icon: 'calendar', size: 'small' },
  rank: { label: '近 6 周能耗排名', icon: 'trophy', size: 'small' },

  dayKmWide: { label: '今日里程', icon: 'route', size: 'wide', period: 'day', metric: 'km' },
  dayKwhWide: { label: '今日能耗', icon: 'bolt', size: 'wide', period: 'day', metric: 'kwh' },
  weekKmWide: { label: '本周里程', icon: 'route', size: 'wide', period: 'week', metric: 'km' },
  weekKwhWide: { label: '本周能耗', icon: 'bolt', size: 'wide', period: 'week', metric: 'kwh' },
  monthKm: { label: '本月行驶', icon: 'calendar', size: 'wide', period: 'month', metric: 'km' },
  monthKwhWide: { label: '本月能耗', icon: 'bolt', size: 'wide', period: 'month', metric: 'kwh' },

  trend: { label: '里程与能耗', icon: 'chart', size: 'chart' },
  composition: { label: '行驶能耗构成', icon: 'layers', size: 'chart' },
  breakdown: { label: '上周能耗构成', icon: 'layers', size: 'chart' },
  breakdownRing: { label: '上周能耗占比', icon: 'donut', size: 'chart' },
  monthDriveMap: { label: '近三月行驶图', icon: 'calendar', size: 'chart' },
  cost: { label: '充电费用估算', icon: 'wallet', size: 'chart' },
  officialCharges: { label: '官方充电记录', icon: 'bolt', size: 'chart' },
} as const satisfies Record<string, CardInfo>;

export type EnergyCard = keyof typeof energyCards;
export const cardGroupOptions = [['small', '小号 1×1'], ['wide', '横向 1×3'], ['chart', '图表与明细']] as const;
export const catalogOrder = Object.keys(energyCards) as EnergyCard[];

export function statTone(card: EnergyCard) {
  if (['rank', 'totalDays', 'breakdown', 'breakdownRing'].includes(card)) return 'purple';
  if (['totalKm', 'weekRangeAchievement', 'sinceChargeKm', 'trend', 'officialCharges'].includes(card)) return 'blue';
  if (card.includes('Kwh') || card === 'efficiency' || card === 'cost') return 'orange';
  return 'green';
}
