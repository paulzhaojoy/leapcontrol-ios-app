import { Capacitor, registerPlugin } from '@capacitor/core';

const plugin = registerPlugin<{
  reservationOpen(): Promise<void>;
  reservationClose(): Promise<void>;
}>('LeapReservation');

export const reservation = {
  available: Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('LeapReservation'),
  open: () => plugin.reservationOpen(),
  close: () => plugin.reservationClose(),
};
