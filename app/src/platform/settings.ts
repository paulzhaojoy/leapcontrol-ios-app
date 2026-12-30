import { Capacitor, registerPlugin } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';

export type AppIcon = 'simple' | 'original';
export type BluetoothAvailability = 'ready' | 'off' | 'unauthorized' | 'unsupported' | 'unavailable';
export interface BluetoothCheck {
  state: BluetoothAvailability;
  permission?: 'granted' | 'requestable' | 'settings';
  permissionKind?: 'nearby' | 'location';
  locationEnabled?: boolean;
}

export interface AndroidBackgroundCheck {
  manufacturer: string;
  brand: string;
  sdk: number;
  release: string;
  notifications: boolean;
  timeoutNotifications: boolean;
  batteryUnrestricted: boolean;
  backgroundRestricted: boolean | null;
  powerSave: boolean;
  recording: boolean;
  recordingType?: 'specialUse' | 'dataSync';
}

export const nativeSettings = registerPlugin<{
  getAppIcon(): Promise<{ icon: AppIcon; canChange: boolean }>;
  setAppIcon(options: { icon: AppIcon }): Promise<void>;
  setEdgeBackEnabled(options: { enabled: boolean }): Promise<void>;
  setSystemBarAppearance(options: { dark: boolean; darkStatus: boolean; top: string; bottom: string }): Promise<void>;
  open(options: { target: string }): Promise<void>;
  openRelease(options: { url: string }): Promise<void>;
  diagnosticEnvironment(): Promise<{
    os: string; sdk: number; webViewVersion?: string; internetPermission?: boolean; activeNetwork?: boolean; networkInfoError?: number;
    wifi?: boolean; cellular?: boolean; ethernet?: boolean; vpn?: boolean; validated?: boolean; captivePortal?: boolean;
  }>;
  checkBluetooth(options?: { request: boolean }): Promise<BluetoothCheck>;
  checkBackground(): Promise<AndroidBackgroundCheck>;
  openAmap(options: { app: string; web: string }): Promise<void>;
  saveRewardImage(): Promise<{ saved: boolean }>;
  saveText(options: { name: string; text: string }): Promise<{ saved: boolean }>;
  saveCsv(options: { name: string; text: string }): Promise<{ saved: boolean }>;
  saveTripFile(options: { name: string; token: string; bytes: number }): Promise<{ saved: boolean }>;
  saveTripPhoto(options: { name: string; token: string; bytes: number }): Promise<{ saved: boolean; reason?: 'denied' | 'failed' }>;
}>('LeapSettings');

const trackFileName = /^leapmore-track-[0-9]{8}-[0-9]{6}\.(?:csv|png)$/;
const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];

export const tripPhotoAlbum = Capacitor.getPlatform() === 'ios';

export async function openAppSettings(): Promise<void> {
  await nativeSettings.open({ target: 'settings' });
}

export type TripPhotoResult = { saved: boolean; reason?: 'denied' | 'failed' };

export async function saveRecordsCsv(name: string, text: string): Promise<boolean> {
  if (!name.endsWith('.csv')) throw new Error('CSV 文件名无效');
  return saveTextFile(name, text);
}

async function validateTripPng(name: string, png: Blob) {
  if (!trackFileName.test(name) || !name.endsWith('.png') || png.type !== 'image/png' || png.size < 45) {
    throw new Error('行程图片名称或格式无效');
  }
  const header = new Uint8Array(await png.slice(0, pngHeader.length).arrayBuffer());
  if (!pngHeader.every((v, i) => header[i] === v)) throw new Error('行程图片格式无效');
}

export async function saveTripImage(name: string, png: Blob): Promise<boolean> {
  await validateTripPng(name, png);
  if (nativeTripExport()) return saveNativeTrip(name, png);
  return download(name, png);
}

export async function saveTripPhoto(name: string, png: Blob): Promise<TripPhotoResult> {
  await validateTripPng(name, png);
  if (!tripPhotoAlbum || !Capacitor.isPluginAvailable('LeapSettings')) return { saved: await saveTripImage(name, png) };
  try {
    return await withNativeTrip(name, png, options => nativeSettings.saveTripPhoto(options));
  } catch {
    return { saved: false, reason: 'failed' };
  }
}

function nativeTripExport() {
  return Capacitor.getPlatform() === 'ios' || Capacitor.getPlatform() === 'android';
}

// Never put the full route or screenshot in a picker call. Android saves that
// call in the activity state, which is shared with the rest of the app.
async function saveNativeTrip(name: string, blob: Blob): Promise<boolean> {
  return withNativeTrip(name, blob, async options => (await nativeSettings.saveTripFile(options)).saved);
}

async function withNativeTrip<T>(name: string, blob: Blob,
  send: (options: { name: string; token: string; bytes: number }) => Promise<T>): Promise<T> {
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const file = { directory: Directory.Cache, path: 'leapmore-export-' + token + name.slice(-4) };
  const chunkSize = 192 * 1024;
  try {
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const part = blob.slice(offset, offset + chunkSize);
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const url = String(reader.result);
          resolve(url.slice(url.indexOf(',') + 1));
        };
        reader.onerror = reader.onabort = () => reject(reader.error ?? new Error('无法读取行程文件'));
        reader.readAsDataURL(part);
      });
      if (offset === 0) await Filesystem.writeFile({ ...file, data });
      else await Filesystem.appendFile({ ...file, data });
    }
    return await send({ name, token, bytes: blob.size });
  } finally {
    await Filesystem.deleteFile(file).catch(() => {});
  }
}

export async function saveTextFile(name: string, text: string) {
  const track = name.startsWith('leapmore-track-');
  if (!/^[a-zA-Z0-9_-]+\.(?:csv|txt)$/.test(name) || typeof text !== 'string' || track && (!trackFileName.test(name) || !text)) {
    throw new Error('文件名或文本无效');
  }
  const plain = name.endsWith('.txt');
  if (track && nativeTripExport()) return saveNativeTrip(name, new Blob([text], { type: 'text/csv;charset=utf-8' }));
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LeapSettings')) {
    return (await (plain ? nativeSettings.saveText({ name, text }) : nativeSettings.saveCsv({ name, text }))).saved;
  }
  return download(name, new Blob([text], { type: plain ? 'text/plain;charset=utf-8' : 'text/csv;charset=utf-8' }));
}

function download(name: string, file: Blob): boolean {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  try {
    document.body.append(link);
    link.click();
    return true;
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
