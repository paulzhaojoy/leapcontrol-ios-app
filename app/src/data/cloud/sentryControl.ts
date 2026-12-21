import type { Vehicle } from '../types';

export const sentryCommandId = 400;
const sentryRight = String(sentryCommandId);

export function sentryAccessIssue(vehicle?: Vehicle) {
  if (!vehicle || vehicle.source === 'ha') return '当前接入方式无法控制哨兵模式';
  if (!vehicle.boundOwner || vehicle.shared) return '仅绑定车主可使用哨兵模式';
  const carType = (vehicle.carType || vehicle.model).trim().toUpperCase();
  if (carType === 'T03' || carType === 'S01') return '未确认车辆支持哨兵模式';
  const hasRight = vehicle.commandRights?.includes(sentryRight);
  // The official car permission table maps ability 50 to command 400.
  const capable = vehicle.abilitySource === 'abilities'
    ? vehicle.abilities?.includes('50')
    : vehicle.abilities?.includes(sentryRight) || hasRight;
  if (!capable) return '未确认车辆支持哨兵模式';

  if (hasRight === false) return '当前账号没有哨兵模式授权';
}
