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
export const signInURL = 'https://apptec.leapmotor.cn/lpv/user-level/my-level.html?APPFullScreen=true';
