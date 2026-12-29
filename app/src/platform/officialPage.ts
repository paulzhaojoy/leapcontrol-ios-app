import { Capacitor, registerPlugin } from '@capacitor/core';

const plugin = registerPlugin<{
  officialPageOpen(options: { url: string; title: string; autoDraw?: boolean }): Promise<void>;
  officialPageClose(): Promise<void>;
}>('LeapOfficialPage');

export const officialPage = {
  available: Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('LeapOfficialPage'),
  open: (options: { url: string; title: string; autoDraw?: boolean }) => plugin.officialPageOpen(options),
  close: () => plugin.officialPageClose(),
};

export const myEnergyURL = 'https://apptec.leapmotor.cn/lpv/my-energy.html?LPCloseDownRefresh=NO&APPFullScreen=true';
export const signInURL = 'https://user-growth.leapmotor.com/sign-in?APPFullScreen=true';
// 官方 htmlUrlStr.json 中 MyAppoint 的入口，包含售前试驾与售后维保预约
export const myReservationsURL = 'https://lptestdrive.leapmotor.com/my-reservation-list?platform=app&APPFullScreen=true';
// 官方 htmlUrlStr.json 中 MyEquity 的入口（我的权益）
export const myEquityURL = 'https://apptec.leapmotor.com/lpv/equity.html?source=app&APPFullScreen=true';
// 官方 htmlUrlStr.json 中 CarCalendar 的入口（我的维保，服务工单/保养记录）
export const myMaintenanceURL = 'https://lptestdrive.leapmotor.com/service-order-list?APPFullScreen=true&isCloseWebview=true&active=0';
