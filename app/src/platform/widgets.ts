import type { PreparationPreset } from '../data/cloud/preparation';
import { Capacitor, registerPlugin } from '@capacitor/core';

interface DesktopState {
  vehicle: string;
  vehicleName: string;
  directTarget?: string;
  directActions?: Record<string, string>;
  soc: string;
  range: string;
  rangeLabel: string;
  fuel: string;
  state: string;
  sentry: boolean;
  charging: string;
  chargeStatus: string;
  power: string;
  inside: string;
  locked: string;
  odometer: string;
  colorScheme: 'light' | 'dark';
  climateOn: boolean;
  trunkOpen: boolean;
  lockAction: string;
  climateAction: string;
  trunkAction: string;
  findAction: string;
  simulated: boolean;
  canLocate: boolean;
  mapImage?: string;
  mapSource?: string;
  canLock: boolean;
  canControl: boolean;
  canTrunk: boolean;
  canFind: boolean;
}
export type WidgetControlRequest = { action: string; vehicle: string };
type QuickTarget = { id: string; title: string; preset: boolean };
type QuickCatalog = { targets: QuickTarget[]; tiles: Record<string, QuickTarget> };
type WidgetLaunch = { action?: string; target?: string };
export type DemoQuickEffect = { action: string; vehicleId: string; preset?: PreparationPreset };
const plugin = registerPlugin<{
  hasLargeWidget(): Promise<{ active: boolean }>;
  pin(options: { size: string; columns: number }): Promise<{ requested: boolean }>;
  update(options: { summary: DesktopState }): Promise<void>;
  clear(): Promise<void>;
  take(): Promise<WidgetLaunch>;
  takeDemo(): Promise<{effects: string}>;
  publishQuick(options: QuickCatalog): Promise<void>;
  addTile(options: { slot: string }): Promise<{ message: string }>;
  controlCenterStatus(): Promise<{ available: boolean; kinds?: string[] }>;
  closeControl(): Promise<void>;
  directAvailable(): Promise<{ available: boolean }>;
}>('LeapWidget');
export const widgetBridge = {
  async hasLargeWidget() { return (await plugin.hasLargeWidget()).active; },
  async pin(size: string, columns: number) {
    try { return (await plugin.pin({ size, columns })).requested; } catch { return false; }
  },
  async takeDemo(): Promise<DemoQuickEffect[]> {
    if (!['android','ios'].includes(Capacitor.getPlatform())) return [];
    return JSON.parse((await plugin.takeDemo()).effects);
  },
  async publishQuick(catalog: QuickCatalog) {
    if (['ios', 'android'].includes(Capacitor.getPlatform())) await plugin.publishQuick(catalog).catch(() => {});
  },
  async addTile(slot: string) { return (await plugin.addTile({ slot })).message; },
  controlCenterStatus: () => plugin.controlCenterStatus(),
  async update(state: DesktopState) { if (Capacitor.isPluginAvailable('LeapWidget')) await plugin.update({ summary: state }).catch(() => {}); },
  async take(): Promise<WidgetLaunch> { return ['openharmony', 'ios'].includes(Capacitor.getPlatform()) ? plugin.take() : {}; },
  async clear() { if (Capacitor.isPluginAvailable('LeapWidget')) await plugin.clear().catch(() => {}); },
  async closeControl() { await plugin.closeControl().catch(() => {}); },
  async directAvailable() {
    const platform = Capacitor.getPlatform();
    if (platform === 'ios') return (await plugin.directAvailable()).available;
    return platform === 'android' || platform === 'openharmony';
  },
};

export function androidWidgetControl(): WidgetControlRequest | null {
  if (Capacitor.getPlatform() !== 'android') return null;
  const params = new URLSearchParams(location.search);
  const action = params.get('widget-control');
  const vehicle = params.get('vehicle');
  return action && vehicle && ['lock', 'climate', 'trunk', 'find'].includes(action) ? { action, vehicle } : null;
}
