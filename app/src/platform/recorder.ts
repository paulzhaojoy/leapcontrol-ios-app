import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

import type { Frame } from '../data/ha/measurements';

export type RecorderBinding = { queue: string; account: string; device: string; vehicle: string; vin: string; location: boolean };
export type NativeReport = { queue?: string; payload: Record<string, unknown>; t03: boolean; received: number; delay: number };
export type JournalRow = { frame: Frame } | NativeReport;
export interface RecorderSession {
  startedAt: number; stoppedAt?: number; reason?: string; ticks: number; lastTickAt?: number;
  processExitAt?: number; processExitReason?: number;
  lastFailure?: string; lastFailureAt?: number; maxGapMs?: number; maxGapEndedAt?: number; delayMs: number; hours: { at: number; ticks: number; replies?: number; committed?: number; repeat?: number; invalidTime?: number }[];
}
interface RecorderPlugin {
  requestRecordingNotifications(): Promise<void>;
  getDiagnostics(options: { scope: string }): Promise<{ running: boolean; paused?: string; lastSuccess?: number; lastReport?: number; lastWrite?: number; pending?: number; sessions: RecorderSession[] }>;
  start(options: { binding: RecorderBinding; scope: string }): Promise<void>;
  stop(options?: { reason: 'scope-change' }): Promise<void>;
  reconcile(options: { scope: string; binding: RecorderBinding }): Promise<void>;
  read(options: { scope: string; queue: string; refresh: boolean }): Promise<{ owned: boolean; report?: NativeReport }>;
  stage(options: { scope: string; frames: Frame[] }): Promise<void>;
  batch(options: { scope: string }): Promise<{ cursor: number; rows: JournalRow[] }>;
  ack(options: { scope: string; cursor: number }): Promise<void>;
  clearScope(options: { scope: string }): Promise<void>;
  clear(options: { vehicle: string }): Promise<void>;
  addListener(event: 'sample', callback: (tick: { scope: string; report: NativeReport }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'status', callback: (status: { running: boolean; reason: string; scope?: string }) => void): Promise<PluginListenerHandle>;
}
export const recorder = registerPlugin<RecorderPlugin>('LeapRecorder');
export const harmonyPhoneRecordingIssue = '鸿蒙版无法在后台持续采集车况。';
export const hasBackgroundRecorder = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('LeapRecorder');
export async function clearLegacyPhoneRecording(vehicle: string) {
  if (Capacitor.isPluginAvailable('LeapRecorder')) await recorder.clear({ vehicle });
}
