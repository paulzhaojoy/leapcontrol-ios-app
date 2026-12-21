import { Capacitor, registerPlugin } from '@capacitor/core';

type Point = { lat: number; lon: number };
export const hasAppleMaps = Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('LeapMap');
export const appleMap = registerPlugin<{
  snapshot(options: Point & { zoom: number; width: number; height: number; satellite: boolean; dark: boolean }):
    Promise<{ image: string; factorX: number; factorY: number; width: number; height: number; x: number; y: number }>;
  address(options: Point): Promise<{ address: string }>;
  search(options: Partial<Point> & { keyword: string }): Promise<{ places: { name: string; address: string; point: Point }[] }>;
  navigate(options: Point & { title: string; mode: 'walk' | 'drive' }): Promise<void>;
}>('LeapMap');
