import { cabinCapabilities, cabinEvidence } from '../data/cabin';
import { cabinMemoryKey, rememberCabin, rememberedCabin } from '../data/cabinMemory';
import { recordingScope, recordingJournalScope, noteRecording, type RecordingEvent } from '../data/recordingDiagnostics';
import { validFrameTime } from '../data/cloud/records';
import { readRecordingOrCloud, supportsManualTrips, useDemoTripRecording, useIOSTripHistory, useIOSTripRecording } from '../platform/iosTrip';
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { focusManager, useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { demoActiveTrip, demoCabin, demoCapacityKwh, demoChargePowerKw, demoEnergy, demoInitialSoc, demoLocation, demoRecords, demoTires, demoVehicles, haVehicle } from '../data/demo';
import { dailyEnergy, drivingOf, numberOf } from '../data/ha/measurements';
import type { Charge, Trip } from '../data/ha/measurements';
import { normalizeRecordPeriod, type RecordPeriod } from '../data/recordPeriod';
import { combineCharges, combineTrips } from '../data/combinedRecords';
import { fetchModelScopeRecords, fetchModelScopeParkedDrains, fetchModelScopeLiveParkedDrain, fetchModelScopeHealthSnapshots,
  emptyLiveParkedDrain, clearModelScopeCache, readModelScopeCache, writeModelScopeCache,
  modelScopeConfig, readModelScopeStatus, writeModelScopeStatus,
  stopModelScopeCurrentTrip, type HealthSnapshot, type LiveParkedDrain, type ModelScopeStatus, type ModelScopeStopResult,
  type ParkedDrain } from '../data/modelsource';
import { useChargeFees } from './records/useChargeFees';
import { allGrants, defaultRecordSource, defaultTariff, sourceUsesHA, sourceUsesPhone, themeAccents, themeModes, useSetting } from '../data/preferences';
import type { Favorite, Grant, Source, ThemeAccent, ThemeMode } from '../data/preferences';
import { loadStateIdentity, saveStateIdentity } from '../platform/stateIdentity';
import type { StateIdentity } from '../data/cloud/stateIdentity';
import { observeRead, responseShape } from '../data/cloud/stateReadTrace';
import { CloudSessionExpired, mapState, nativeVehicleFailure, vehicleCredentialsRejected, vehicleRenewalDue } from '../data/cloud/LiveClient';
import type { LiveVehicleClient, LiveVehicles } from '../data/cloud/LiveClient';
import { applyConfirmedControls, awaitingControlEcho, confirmedStatePatch, controlEchoWindow } from '../data/cloud/remote';
import type { ConfirmedControl, RemoteCommand } from '../data/cloud/remote';
import { CloudRateLimited, newestState, readDuringVehicleStateRecovery, recordingTime, retryVehicleStateRead,
  transientVehicleStateFailure, VehiclePolling, vehicleStateRecoveryMs, vehicleStateRetryDelay } from '../data/cloud/polling';
import { clearAllCachedCarStates, isCarStateRefreshDue, readCachedCarState, saveCachedCarState } from '../data/cloud/stateCache';
import { preheatSchedulesKey } from '../data/cloud/preheat';
import { useCloudRecords } from '../data/cloud/useRecords';
import type { CarState, Powertrain, Vehicle } from '../data/types';
import { useAutoCheckIn } from './settings/useAutoCheckIn';
import { App as NativeApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { useHA } from '../data/useHA';
import { useBackgroundVehicleRecorder } from '../data/phone';
import { deleteDataset, readDataset, updateDataset } from '../data/localDatabase';
import { clearLegacyPhoneRecording, hasBackgroundRecorder, recorder } from '../platform/recorder';
import { failureFacts, failureLabels } from '../data/serviceFailure';
import { readFailure, rememberFailure } from '../data/readDiagnostics';
import { clearCloud, cloudClient, loadCloudSession, rememberCloudVehicles } from './account/session';
import { widgetBridge } from '../platform/widgets';
import { favoriteScope } from '../data/favoriteScope';
import { forgetOperationPin } from '../platform/operationAuth';
import { defaultVehicleEnergy } from '../data/vehicleEnergy';
import { vehicleBatteryPacks } from '../data/batteryPacks';
import { usePowertrain } from './vehicle/usePowertrain';
import { displayedRange } from '../data/powertrain';
import type { VehicleEnergySettings } from '../data/vehicleEnergy';

export type Mode = 'demo' | 'cloud' | 'ha';
export type Scenario = 'normal' | 'stale' | 'offline' | 'pending';
export type ChargeState = CarState['charging'];

function sameCloudCredentials(a: LiveVehicles, b: LiveVehicles) {
  return a.car.accessToken === b.car.accessToken && a.car.hkdfKeyHex === b.car.hkdfKeyHex &&
    a.car.userId === b.car.userId && a.car.expiresAt === b.car.expiresAt && a.account.token === b.account.token;
}
type RemovedNotice = { scope: string; label: '行程' | '充电'; restore: () => Promise<void> };
type Demobar = { scenario: Scenario; updated?: number; driving: boolean; charging: Exclude<ChargeState, 'unknown'> | 'stopped';
  chargeSoc?: number; chargeUnlocked?: boolean;
  powertrain: Powertrain; account: 'normal' | 'expired' | 'empty'; grants: Record<Grant, boolean>; updateAvailable: boolean };
const normalDemo: Demobar = { scenario: 'normal', charging: 'unplugged', driving: false, powertrain: 'bev', account: 'normal',
  grants: allGrants, updateAvailable: false };
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const subscribeToSystemTheme = (onChange: () => void) => {
  systemTheme.addEventListener('change', onChange);
  return () => systemTheme.removeEventListener('change', onChange);
};
const readSystemTheme = () => systemTheme.matches ? 'dark' : 'light';

function useRemovedRecords(keyPrefix: 'deleted-trips' | 'deleted-charges', scope: string, ownedLegacyScope = '') {
  return useQuery({ queryKey: [keyPrefix, scope], enabled: !!scope, staleTime: Infinity, networkMode: 'always',
    queryFn: async () => {
      const key = keyPrefix + ':' + scope;
      const current = await readDataset<string[]>(key);
      if (current !== undefined || !ownedLegacyScope) return current ?? [];
      const legacy = await readDataset<string[]>(keyPrefix + ':' + ownedLegacyScope);
      return legacy ? updateDataset<string[]>(key, prior => prior ?? legacy) : [];
    } });
}

type Notice = string | RemovedNotice;
const NoticeContext = createContext<Notice>('');
export function useSystemTheme() {
  return useSyncExternalStore(subscribeToSystemTheme, readSystemTheme);
}

function useModel(widgetControl: boolean, setToast: (notice: Notice) => void) {
  const route = useLocation();
  const viewingRecords = route.pathname === '/records';
  const [storedPeriod, setRecordPeriod] = useSetting<RecordPeriod>('recordPeriod', 'week');
  const recordPeriod = normalizeRecordPeriod(storedPeriod);
  useEffect(() => {
    if (storedPeriod !== recordPeriod) setRecordPeriod(recordPeriod);
  }, [storedPeriod, recordPeriod, setRecordPeriod]);
  const recordTab = viewingRecords ? (new URLSearchParams(route.search).get('tab') === 'charges' ? 'charges' : 'trips')
    : route.pathname.startsWith('/charges/') ? 'charges' : route.pathname.startsWith('/trips/') ? 'trips' : route.pathname === '/energy' ? 'energy' : null;
  const qc = useQueryClient();
  const [mode, setMode] = useSetting<Mode | null>('mode', null);
  const [cloud, setCloud] = useState<LiveVehicles | null>(null);
  const [booted, setBooted] = useState(mode !== 'cloud');
  const [cloudExpired, setCloudExpired] = useState(false);
  const [vehicleId, setVehicleId] = useSetting('activeVehicle', '');
  const [names, setNames] = useSetting<Record<string, string>>('names.v2', {});
  const [storedSource, setSource] = useSetting<Source>('source', defaultRecordSource);
  const [chosePhoneRecording, setChosePhoneRecording] = useSetting('chosePhoneRecording', false);
  const phoneRecordingAvailable = Capacitor.getPlatform() !== 'openharmony';
  const source = !phoneRecordingAvailable && sourceUsesPhone(storedSource)
    ? sourceUsesHA(storedSource) ? 'ha' : defaultRecordSource
    : storedSource;
  useEffect(() => {
    if (source === storedSource) return;
    setSource(source);
    setChosePhoneRecording(false);
  }, [source, storedSource, setSource, setChosePhoneRecording]);
  const [phoneSelection, setPhoneSelection] = useState<{ scope: string } | null>(null);
  const [savedTheme, setTheme] = useSetting<ThemeMode>('theme', 'system');
  const [savedAccent, setThemeAccent] = useSetting<ThemeAccent>('themeAccent', 'blue');
  const theme = Object.hasOwn(themeModes, savedTheme) ? savedTheme : 'system';
  const themeAccent = Object.hasOwn(themeAccents, savedAccent) ? savedAccent : 'blue';
  const preferredTheme = useSystemTheme();
  const colorScheme = theme === 'system' ? preferredTheme : theme;
  const [baseTariff, setTariff] = useSetting('tariff', defaultTariff);
  // A null entry records an explicit skip without fixing a calculated default.
  const [vehicleEnergySettings, setVehicleEnergySettings] = useSetting<Record<string, VehicleEnergySettings | null>>('vehicleEnergy', {});
  const [favoriteSets, setFavoriteSets] = useSetting<Record<string, Favorite[]>>('favorites.v2', {});
  const [paintSets, setPaintSets] = useSetting<Record<string, { hex: string; name: string }>>('paint', {});
  const [tireRanges, setTireRanges] = useSetting<Record<string, { min: number; max: number }>>('tireRanges', {});
  const defaultPaint = { hex: '#C4C4BC', name: '苔原灰' };
  const [debug, setDebug] = useState(normalDemo);
  useEffect(() => {
    if (!debug.chargeUnlocked) return;
    const timer = setTimeout(() => setDebug(s => ({ ...s, chargeUnlocked: false })), 60_000);
    return () => clearTimeout(timer);
  }, [debug.chargeUnlocked]);
  const [localRecords, setLocalRecords] = useState(true);
  const [demoRun, setDemoRun] = useState<{ vehicle: string; at: number; ended: boolean }>();
  const [finishedDemoTrips, setFinishedDemoTrips] = useState<Record<string, Trip[]>>({});

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = colorScheme;
    if (themeAccent === 'blue') {
      for (const property of ['--accent', '--accent-rgb', '--icon-outline', '--on-accent']) root.style.removeProperty(property);
    } else {
      const accent = themeAccents[themeAccent][colorScheme];
      const rgb = [1, 3, 5].map(offset => Number.parseInt(accent.slice(offset, offset + 2), 16)).join(', ');
      root.style.setProperty('--accent', accent);
      root.style.setProperty('--accent-rgb', rgb);
      root.style.setProperty('--icon-outline', accent);
      root.style.setProperty('--on-accent', colorScheme === 'dark' ? '#101820' : '#ffffff');
    }
    root.dataset.accent = themeAccent;
  }, [colorScheme, themeAccent]);
  useEffect(() => {
    if (mode !== 'cloud' || cloud) { setBooted(true); return; }
    let live = true, delay = 1000;
    let timer: ReturnType<typeof setTimeout>;
    async function restore() {
      try {
        const session = await loadCloudSession();
        if (live) { setCloud(session); setCloudExpired(!session); setBooted(true); }
      } catch (error) {
        if (!live) return;
        if (error instanceof CloudSessionExpired) { setCloudExpired(true); setBooted(true); return; }
        if (delay === 2000) { setBooted(true); setToast('暂时无法读取本机会话，稍后会自动重试。'); }
        timer = setTimeout(restore, delay);
        delay = Math.min(30_000, delay * 2);
      }
    }
    void restore();
    return () => { live = false; clearTimeout(timer); };
  }, [mode, cloud]);
  const client = useMemo(() => mode === 'cloud' && cloud ? cloudClient(cloud) : null, [mode, cloud]);
  const profileScope = mode === 'cloud' && cloud ? 'cloud:' + cloud.account.userId : mode ?? 'local';
  const cloudVehicles = useQuery({
    queryKey: ['cloud', 'vehicles', cloud?.deviceId, cloud?.account.userId],
    enabled: !!client, networkMode: 'always', queryFn: async ({ signal }) => {
      try { return await readCloudVehicle(signal, vehicleClient => vehicleClient.getVehicles()); }
      catch (error) { if (!signal.aborted) rememberFailure(profileScope, 'list', error); throw error; }
    }, retry: (failures, error) => failures < 1 && !(error instanceof CloudSessionExpired) && !vehicleCredentialsRejected(error) && !(error instanceof CloudRateLimited), staleTime: 60_000,
    refetchInterval: query => vehicleCredentialsRejected(query.state.error) ? 60_000 : false,
  });
  useEffect(() => {
    if (mode === 'cloud' && cloud && cloudVehicles.data) void rememberCloudVehicles(cloud, cloudVehicles.data).catch(() => {});
  }, [mode, cloud, cloudVehicles.data]);
  const vehicles = mode === 'cloud' ? cloudVehicles.data ?? cloud?.vehicles ?? [] : mode === 'ha' ? [haVehicle] : debug.account === 'empty' ? [] : demoVehicles;
  const vehicle = vehicles.find(v => v.id === vehicleId);
  const currentId = vehicle?.id ?? '';
  const sharedBase = vehicle?.shared === true;
  const grants = mode === 'demo' && !sharedBase ? debug.grants : sharedBase ? vehicle.grants ?? { control: false, location: false, mileage: false } : allGrants;
  const expired = mode === 'cloud' ? cloudExpired : mode === 'demo' && debug.account === 'expired';
  const checkInScope = mode === 'demo' ? 'demo' : mode === 'cloud' && cloud ? profileScope : '';
  const autoCheckIn = useAutoCheckIn(checkInScope, cloud?.account.userId ?? '',
    booted && !expired && !widgetControl && (mode === 'demo' || Capacitor.isNativePlatform()));
  const cloudKey = cloud && currentId ? cloud.account.userId + ':' + currentId : '';
  const [controlFeedback, setControlFeedback] = useState<{ key: string; items: ConfirmedControl[] }>();
  const vinScope = (car: Vehicle | undefined) => cloud && car?.vin ? JSON.stringify([cloud.account.userId, car.vin.toUpperCase()]) : '';
  const operationScope = vinScope(vehicle);
  const stateIdentityKey = ['cloud', 'state-identity', operationScope] as const;
  const stateIdentity = useQuery({ queryKey: stateIdentityKey, enabled: mode === 'cloud' && !!operationScope && !expired,
    queryFn: () => loadStateIdentity(cloud!.account.userId, vehicle!.vin), staleTime: Infinity });
  const readScope = useMemo(() => ({ account: cloud?.account.userId, vin: vehicle?.vin }),
    [cloud?.account.userId, cloud?.deviceId, vehicle?.vin, currentId, expired, mode]);
  const activeRead = useRef<{ scope: typeof readScope; controller: AbortController } | null>(null);
  useLayoutEffect(() => {
    const read = { scope: readScope, controller: new AbortController() };
    activeRead.current = read;
    return () => { read.controller.abort(); activeRead.current = null; };
  }, [readScope]);
  const controlFeedbackKey = mode === 'cloud' && !expired && operationScope ? JSON.stringify([cloudKey, operationScope]) : '';
  const usesPhone = sourceUsesPhone(source);
  const usesHA = sourceUsesHA(source);
  const readCloudHistory = !widgetControl && !!client && !!cloudKey && grants.mileage && !expired;
  const recordCloud = readCloudHistory && usesPhone;
  const recordingName = names[favoriteScope(mode, cloudKey, undefined, '', currentId)] || vehicle?.nickname || '我的车辆';
  const manualTrip = useIOSTripRecording(booted && !widgetControl, mode === 'cloud' && usesPhone && !expired,
    cloud?.account.userId ?? '', vehicles, vehicle, recordingName);
  const demoRecorder = useDemoTripRecording(mode === 'demo' && !widgetControl && !expired && grants.mileage && supportsManualTrips() ? currentId : '', recordingName, usesPhone);
  const vehiclePolling = useMemo(() => new VehiclePolling(), [cloudKey]);
  const ha = useHA({ vehicleId: currentId || haVehicle.id, cloudVin: mode === 'cloud' ? vehicle?.vin : undefined,
    standalone: mode === 'ha', enabled: !!currentId && usesHA, viewingSettings: route.pathname.startsWith('/ha'), viewingRecords, viewingTripDetail: route.pathname.startsWith('/trips/'), viewingLocation: route.pathname === '/location' || mode === 'ha' && route.pathname === '/home', viewingCharging: route.pathname === '/charging', recordTab, recordPeriod, suspended: widgetControl,
    location: !expired && !!vehicle && grants.location, mileage: !expired && !!vehicle && grants.mileage });
  const lastHABackgroundCheck = useRef({ url: '', at: 0 });
  const background = useBackgroundVehicleRecorder(recordCloud ? cloudKey : '', phoneSelection,
    source === 'phone' || chosePhoneRecording, recordCloud && vehicle && cloud ? {
      queue: recordingJournalScope(cloudKey, vehicle.vin), account: cloud.account.userId, device: cloud.deviceId, vehicle: currentId, vin: vehicle.vin, location: grants.location,
    } : null, booted && !widgetControl, report => {
    if (!vehicle) return;
    const next = mapState(currentId, vehicle.vin, report.payload, report.t03);
    showControlState(next);
    if (document.hidden && source === 'hybrid' && ha.connected && ha.config?.auto && !ha.expired) {
      const now = Date.now(), url = ha.config.url;
      if (lastHABackgroundCheck.current.url !== url || now - lastHABackgroundCheck.current.at >= 120_000) {
        lastHABackgroundCheck.current = { url, at: now };
        void ha.refresh().catch(() => {});
      }
    }
  }, reason => {
    if (reason === 'auth') setCloudExpired(true);
    if (reason === 'revoked' && cloud) {
      const listKey = ['cloud', 'vehicles', cloud.deviceId, cloud.account.userId];
      qc.setQueryData<Vehicle[]>(listKey, previous => (previous ?? cloud.vehicles).filter(item => item.id !== currentId));
      void qc.invalidateQueries({ queryKey: listKey, exact: true });
    }
  });
  const nativeSampling = manualTrip.state?.ownsSampling === true || background.active;
  async function readCloudVehicle<T>(signal: AbortSignal, read: (vehicleClient: LiveVehicleClient, afterCredentialRenewal: boolean) => Promise<T>, retryTransient = false) {
    const session = cloud!;
    let active = session;
    let vehicleClient = client!;
    const renew = async (force: boolean) => {
      const next = await loadCloudSession(force, undefined, active.car.accessToken, session);
      signal.throwIfAborted();
      if (!next) throw new CloudSessionExpired();
      if (!sameCloudCredentials(next, active)) {
        const previous = active;
        active = next;
        setCloud(current => current === previous || current === session ? next : current);
        vehicleClient = cloudClient(next);
      }
    };
    signal.throwIfAborted();
    if (vehicleRenewalDue(session.car, 60_000)) await renew(false);
    try { return await read(vehicleClient, false); }
    catch (error) {
      signal.throwIfAborted();
      const rejected = vehicleCredentialsRejected(error);
      if (rejected) await renew(true);
      else if (!retryTransient || error instanceof CloudRateLimited) throw error;
      return read(vehicleClient, rejected);
    }
  }
  async function controlClient(force = false) {
    if (!cloud) throw new CloudSessionExpired();
    const session = await loadCloudSession(force, undefined, cloud.car.accessToken, cloud);
    if (!session) throw new CloudSessionExpired();
    if (client && sameCloudCredentials(session, cloud)) return client;
    setCloud(current => current === cloud ? session : current);
    return cloudClient(session);
  }
  function showControlState(state: CarState) {
    if (state.vehicleId !== currentId) return;
    qc.setQueryData<CarState>(['cloud', 'state', cloudKey], existing =>
      newestState(existing, state));
  }
  function showConfirmedControl(command: RemoteCommand, before: CarState, sentAt: number) {
    const patch = confirmedStatePatch(command);
    if (!patch || !controlFeedbackKey || before.vehicleId !== currentId) return;
    if (!qc.getQueryData(['cloud', 'state', cloudKey])) showControlState(before);
    const confirmedAt = Date.now();
    setControlFeedback(previous => {
      const items = previous?.key === controlFeedbackKey ? previous.items.filter(item => awaitingControlEcho(undefined, item, confirmedAt) &&
        !Object.keys(confirmedStatePatch(item.command) ?? {}).some(field => Object.hasOwn(patch, field))) : [];
      return { key: controlFeedbackKey, items: [...items, { command, sentAt, confirmedAt }] };
    });
  }
  function refreshChargePlan() {
    void qc.invalidateQueries({ queryKey: ['cloud', 'charge-plan', cloudKey] });
  }
  const stateQueryKey = useMemo(() => ['cloud', 'state', cloudKey] as const, [cloudKey]);
  const stateEnabled = !!currentId && mode === 'cloud' && !!client && !expired && !nativeSampling;
  // 首页与充电管理共用同一个刷新动作：刷新车况时一并刷新充电上限、预约充电与电池预热预约，
  // 两处按钮只是位置不同，不再各自维护「刷新充电状态」的独立逻辑。
  const chargingRefreshEnabled = !!cloudKey && mode === 'cloud' && !!client && !expired && grants.control && !!vehicle;
  const refreshChargingConfig = useCallback(async () => {
    if (!chargingRefreshEnabled) return;
    await Promise.allSettled([
      qc.refetchQueries({ queryKey: ['cloud', 'charge-plan', cloudKey], exact: true }, { cancelRefetch: false }),
      qc.refetchQueries({ queryKey: preheatSchedulesKey(cloudKey), exact: true }, { cancelRefetch: false }),
    ]);
  }, [chargingRefreshEnabled, cloudKey, qc]);
  const recovery = useMemo(() => ({ deadline: 0 }), [cloudKey]);
  const homeRecovery = useRef(false);
  useLayoutEffect(() => {
    homeRecovery.current = route.pathname === '/home' && !widgetControl && !nativeSampling;
  }, [route.pathname, widgetControl, nativeSampling]);
  const canExtendRecovery = () => homeRecovery.current && focusManager.isFocused() && !document.hidden;

  async function fetchVehicleState(signal: AbortSignal) {
    if (recordCloud && vehicle && hasBackgroundRecorder()) {
      const result = await recorder.read({ scope: recordingScope(cloudKey), queue: recordingJournalScope(cloudKey, vehicle.vin), refresh: true }).catch(error => {
        throw nativeVehicleFailure(error);
      });
      signal.throwIfAborted();
      if (result.owned) {
        if (!result.report) throw new Error('等待原生服务首次车况上报');
        const nativeReport = result.report;
        if (cloud) observeRead(cloud.account.userId, vehicle.vin, () => ({
          operation: 'native-recorder', ...responseShape(nativeReport.payload, vehicle.vin),
        }));
        return newestState(qc.getQueryData<CarState>(['cloud', 'state', cloudKey]),
          mapState(currentId, vehicle.vin, nativeReport.payload, nativeReport.t03));
      }
    }
    const cached = () => qc.getQueryData<CarState>(['cloud', 'state', cloudKey]);
    const download = async () => {
      const diagnose = recordCloud && hasBackgroundRecorder();
      try { vehiclePolling.beforeRequest(); }
      catch (error) {
        if (diagnose) noteRecording(cloudKey, ['rateCooldown'], { error });
        throw error;
      }
      if (diagnose) noteRecording(cloudKey, ['attempt']);
      try {
        const report = await readCloudVehicle(signal, (vehicleClient, afterCredentialRenewal) => vehicleClient.getState(currentId, undefined, afterCredentialRenewal));
        if (diagnose && !signal.aborted) {
          const events: RecordingEvent[] = ['reply'];
          const at = recordingTime(report);
          if (!validFrameTime(at)) events.push('invalidTime');
          if (at && at <= (recordingTime(cached()) ?? 0)) events.push('repeat');
          if (report.charging === 'charging') events.push('charging');
          if (!report.charging || report.charging === 'unknown') events.push('unknownCharge');
          noteRecording(cloudKey, events, { reportedAt: at });
        }
        return report;
      }
      catch (error) {
        if (diagnose && !signal.aborted) noteRecording(cloudKey, ['readFailed'], { error });
        if (!signal.aborted) rememberFailure(cloudKey, 'state', error);
        if (error instanceof CloudRateLimited) vehiclePolling.rateLimit();
        throw error;
      }
    };
    const next = manualTrip.binding
      ? await readRecordingOrCloud(manualTrip.binding, signal, cached, download) : await download();
    signal.throwIfAborted();
    vehiclePolling.observe(next);
    const previous = qc.getQueryData<CarState>(['cloud', 'state', cloudKey]);
    return newestState(previous, next);
  }
  // 车况默认展示本机保存的上次状态；仅手动刷新，或打开 App / 回到前台时距上次刷新
  // 超过 1 小时才自动查询，1 小时内不自动请求，避免频繁唤醒车机。恢复网络不自动请求。
  const cachedState = useMemo(() => readCachedCarState(cloudKey), [cloudKey]);
  const cloudState = useQuery({
    queryKey: stateQueryKey, enabled: stateEnabled,
    initialData: cachedState?.state,
    initialDataUpdatedAt: cachedState?.fetchedAt,
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: false,
    queryFn: ({ signal }) => {
      const state = qc.getQueryState(stateQueryKey);
      if (!state?.fetchFailureCount) return fetchVehicleState(signal);
      const remaining = recovery.deadline - Date.now();
      if (!retryVehicleStateRead(state.fetchFailureCount - 1, state.fetchFailureReason, canExtendRecovery())) {
        throw state.fetchFailureReason;
      }
      return readDuringVehicleStateRecovery(signal, remaining, state.fetchFailureReason, fetchVehicleState);
    },
    networkMode: 'always', retryDelay: vehicleStateRetryDelay,
    retry: (failures, error) => {
      const now = Date.now();
      if (failures === 0) recovery.deadline = now + vehicleStateRecoveryMs;
      return now + vehicleStateRetryDelay(failures) < recovery.deadline && retryVehicleStateRead(failures, error, canExtendRecovery());
    },
  });
  useEffect(() => {
    if (cloudState.data && cloudState.dataUpdatedAt > 0) saveCachedCarState(cloudKey, cloudState.data, cloudState.dataUpdatedAt);
  }, [cloudKey, cloudState.data, cloudState.dataUpdatedAt]);
  // 每次打开 App（冷启动）或回到前台时检查上次刷新时间：超过 1 小时才自动刷新车况。
  const autoRefreshAvailable = stateEnabled && !widgetControl;
  const autoRefreshBusy = useRef(false);
  useEffect(() => {
    if (!autoRefreshAvailable) return;
    let active = true;
    const removeListener = () => {};
    let stopAppListener = removeListener;
    function checkAndRefresh() {
      if (!active || autoRefreshBusy.current) return;
      const state = qc.getQueryState(stateQueryKey);
      if (state?.fetchStatus === 'fetching') return;
      if (!isCarStateRefreshDue(state?.dataUpdatedAt)) return;
      autoRefreshBusy.current = true;
      void Promise.all([
        qc.refetchQueries({ queryKey: stateQueryKey, exact: true }).catch(() => {}),
        refreshChargingConfig(),
      ]).finally(() => { autoRefreshBusy.current = false; });
    }
    checkAndRefresh();
    const visible = () => { if (!document.hidden) checkAndRefresh(); };
    document.addEventListener('visibilitychange', visible);
    if (Capacitor.isNativePlatform()) {
      void NativeApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive && !document.hidden) checkAndRefresh();
      }).then(listener => {
        if (active) stopAppListener = () => { void listener.remove().catch(() => {}); };
        else void listener.remove().catch(() => {});
      }).catch(() => {});
    }
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', visible);
      stopAppListener();
    };
  }, [autoRefreshAvailable, stateQueryKey, qc, refreshChargingConfig]);
  const stateFailure = cloudState.failureReason ?? cloudState.error;
  const stateRecovering = mode === 'cloud' && !expired && !!stateFailure &&
    transientVehicleStateFailure(stateFailure) && cloudState.isFetching;
  function selectedRead() {
    if (!client || expired || !vehicle || activeRead.current?.scope !== readScope) throw new Error('请先选择已授权车辆');
    return activeRead.current;
  }
  async function readStateForDiagnostics() {
    const { signal } = selectedRead().controller;
    vehiclePolling.beforeRequest();
    try {
      const state = await readCloudVehicle(signal, (live, renewed) => live.getState(currentId, undefined, renewed), true);
      signal.throwIfAborted();
      showControlState(state);
      return { result: '成功' };
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof CloudRateLimited) vehiclePolling.rateLimit();
        rememberFailure(cloudKey, 'state', error);
      }
      throw error;
    }
  }
  async function changeStateIdentity(identity: StateIdentity) {
    const read = selectedRead();
    await saveStateIdentity(cloud!.account.userId, vehicle!.vin, identity);
    await qc.cancelQueries({ queryKey: stateIdentityKey, exact: true });
    qc.setQueryData(stateIdentityKey, identity);
    read.controller.signal.throwIfAborted();
    read.controller.abort();
    read.controller = new AbortController();
    const { signal } = read.controller;
    await qc.cancelQueries({ queryKey: ['cloud', 'state', cloudKey], exact: true }, { revert: false });
    signal.throwIfAborted();
    try {
      await readStateForDiagnostics();
      return '已保存，车况已更新';
    } catch (error) {
      signal.throwIfAborted();
      return '身份已保存。' + failureLabels[failureFacts(error).kind];
    }
  }
  async function readVehicleReport() {
    const result = await cloudState.refetch({ cancelRefetch: false });
    return result.isSuccess ? result.data : undefined;
  }
  const powertrainInfo = usePowertrain(mode === 'cloud' ? operationScope : '', vehicle, mode === 'cloud' ? cloudState.data : undefined);
  const batteryType = mode === 'cloud' && powertrainInfo.reason !== 'no-fuel-range-evidence' ? powertrainInfo.type : undefined;
  const batteryPacks = useMemo(() => vehicleBatteryPacks(vehicle, batteryType), [vehicle, batteryType]);
  function vehicleEnergyScope(car: Vehicle | undefined) {
    if (!car) return '';
    if (mode === 'demo') return 'demo:' + car.id;
    return cloud ? vinScope(car) || cloud.account.userId + ':' + car.id : '';
  }
  const energyScope = vehicleEnergyScope(vehicle);
  const energySettings = useMemo(() => {
    const saved = vehicleEnergySettings[energyScope];
    if (saved) return saved;
    const defaults = defaultVehicleEnergy(batteryPacks.preset, baseTariff);
    return mode === 'demo' && !batteryPacks.preset ? { ...defaults, capacityKwh: demoCapacityKwh } : defaults;
  }, [vehicleEnergySettings, energyScope, batteryPacks.preset, baseTariff, mode]);
  const tariff = useMemo(() => mode !== 'ha' ? {
    ac: { ...baseTariff.ac, efficiency: energySettings.acEfficiency },
    dc: { ...baseTariff.dc, efficiency: energySettings.dcEfficiency },
  } : baseTariff, [mode, baseTariff, energySettings]);
  const cloudRecords = useCloudRecords(readCloudHistory ? cloudKey : '', currentId, client, recordCloud, grants.location, cloudState.data, energySettings,
    cloudState.dataUpdatedAt, supportsManualTrips(), nativeSampling, vehiclePolling.delay(), vehicle?.vin);
  const historyIssue = useIOSTripHistory(readCloudHistory && booted && manualTrip.binding ? JSON.stringify(manualTrip.binding) : '',
    manualTrip.state?.lastSample, manualTrip.state?.phase, cloudRecords.importFrames);
  const stateExpired = cloudState.error instanceof CloudSessionExpired || cloudVehicles.error instanceof CloudSessionExpired;
  useEffect(() => { if (stateExpired && mode === 'cloud') setCloudExpired(true); }, [mode, stateExpired]);
  const sessionError = recordCloud && cloudRecords.error instanceof CloudSessionExpired ? cloudRecords.error : null;
  useEffect(() => {
    if (mode !== 'cloud' || !sessionError) return;
    let live = true;
    void loadCloudSession(true, undefined, cloud?.car.accessToken, cloud ?? undefined).then(session => {
      if (!live) return;
      if (session) { setCloud(session); setCloudExpired(false); void qc.invalidateQueries({ queryKey: ['cloud'] }); }
      else setCloudExpired(true);
    }).catch(error => { if (live && error instanceof CloudSessionExpired) setCloudExpired(true); });
    return () => { live = false; };
  }, [mode, sessionError]);
  function selectRecordSource(next: Source) {
    if (!phoneRecordingAvailable && sourceUsesPhone(next)) return;
    if (recordCloud && !sourceUsesPhone(next)) {
      const at = Math.max(Date.now(), (cloudRecords.frames.at(-1)?.at ?? 0) + 1);
      void cloudRecords.importFrames([{ at, tripBoundary: 'ended', chargeBoundary: true, changed: [], data: {} }])
        .catch(() => setToast('无法保存本次 App 后台记录的结束时间。'));
    }
    setSource(next);
    setChosePhoneRecording(sourceUsesPhone(next));
    if (sourceUsesPhone(next)) demoRecorder.start();
    setPhoneSelection(sourceUsesPhone(next) && cloudKey ? { scope: cloudKey } : null);
  }
  const handledIOSSelection = useRef<typeof phoneSelection>(null);
  useEffect(() => {
    if (!phoneSelection || handledIOSSelection.current === phoneSelection) return;
    if (!recordCloud || cloudKey !== phoneSelection.scope || stateExpired) {
      handledIOSSelection.current = phoneSelection;
      return;
    }
    if (!manualTrip.state || manualTrip.busy) return;
    handledIOSSelection.current = phoneSelection;
    if (!manualTrip.active) void manualTrip.toggle();
  }, [phoneSelection, recordCloud, cloudKey, stateExpired, manualTrip]);
  const simulated = mode === 'demo';
  useEffect(() => {
    if (!controlFeedback) return;
    const prune = () => setControlFeedback(current => {
      if (!current || current !== controlFeedback) return current;
      if (current.key !== controlFeedbackKey) return undefined;
      const items = current.items.filter(item => awaitingControlEcho(cloudState.data, item, Date.now()));
      return items.length === current.items.length ? current : items.length ? { ...current, items } : undefined;
    });
    prune();
    const expiring = controlFeedback.items.find(item => item.command.kind !== 'lock');
    if (!expiring) return;
    const timeout = setTimeout(prune, Math.max(0, expiring.confirmedAt + controlEchoWindow - Date.now()));
    return () => clearTimeout(timeout);
  }, [controlFeedbackKey, cloudState.data, controlFeedback]);
  const liveState = controlFeedback?.key === controlFeedbackKey ? applyConfirmedControls(cloudState.data, controlFeedback.items, Date.now()) : cloudState.data;
  const cabinReport = useMemo(() => simulated ? { ...demoCabin(currentId), mirrorHeat: currentId === 'demo-b10' ? null : false } :
    liveState?.vehicleId === currentId ? liveState : undefined, [currentId, simulated, liveState]);
  const memoryKey = mode === 'cloud' && vehicle && cloud ? cabinMemoryKey(cloud.account.userId, vehicle.vin) : '';
  const cabinVehicle = useMemo(() => vehicle && { ...vehicle,
    cabinEvidence: memoryKey ? rememberedCabin(memoryKey, cabinReport) : cabinEvidence(cabinReport) }, [vehicle, memoryKey, cabinReport]);
  useEffect(() => { if (memoryKey && cabinReport) rememberCabin(memoryKey, cabinReport); }, [memoryKey, cabinReport]);
  const cabin = useMemo(() => cabinCapabilities(cabinVehicle), [cabinVehicle]);
  const canSee = (grant: Grant) => !expired && !!vehicle && grants[grant];
  const vehicleReport = liveState?.reportedAt ?? liveState?.updatedAt;
  const statusTime = liveState?.updatedAt;
  const stale = !!statusTime && Date.now() - statusTime > 30 * 60_000;
  const demoSoc = debug.chargeSoc ?? demoInitialSoc;
  const demoRange = Math.round((debug.powertrain === 'reev' ? 362 : 195) * demoSoc / demoInitialSoc);
  const soc = simulated ? demoSoc : liveState?.soc ?? null;
  const powertrain = simulated ? debug.powertrain : powertrainInfo.type;
  const ranges = liveState?.rangeReadings;
  const range = displayedRange(powertrain, ranges);
  const rangeCycle = range.source === 'total' || range.source === 'combined' ? ranges?.cycles?.[range.source] : null;
  const haTemperature = usesHA || mode === 'ha' ? ha.batteryTemperature : null;
  const cloudTemperature = liveState?.batteryMinTempC == null ? null :
    { celsius: liveState.batteryMinTempC, at: vehicleReport, source: 'cloud' as const, heating: liveState.batteryHeating === true };
  const batteryTemperature = cloudTemperature && (!haTemperature || (cloudTemperature.at ?? 0) >= haTemperature.at)
    ? cloudTemperature : haTemperature;
  const current = {
    soc,
    powertrain,
    range: simulated ? demoRange + (powertrain === 'reev' ? 420 : 0) : range.km,
    electricRange: simulated ? demoRange : powertrain === 'bev' ? range.km : ranges?.ev ?? ranges?.live ?? null,
    rangeLabel: powertrain === 'reev' ? (simulated ? 'CLTC' : rangeCycle ?? '续航') : '续航',
    fuel: powertrain === 'bev' ? null : simulated ? 38 : liveState?.fuelPercent ?? null,
    fuelRange: powertrain === 'bev' ? null : simulated ? 420 : liveState?.fuelRangeKm ?? null,
    locked: simulated ? true : liveState?.locked ?? null,
    sentry: liveState?.sentry ?? null,
    trunkOpen: liveState?.trunkOpen ?? null,
    windowOpen: liveState?.windowOpen ?? null,
    windowPercent: liveState?.windowPercent,
    sunshadeOpen: liveState?.sunshadeOpen ?? null,
    inside: simulated ? 24 : liveState?.insideTempC ?? null,
    batteryTemperature: simulated ? { celsius: 23, at: undefined, source: 'demo' as const, heating: false } : batteryTemperature,
    charging: simulated ? debug.charging === 'stopped' ? 'plugged' as const : debug.charging : liveState?.charging ?? 'unknown',
    chargeStatusCode: simulated ? debug.charging === 'charging' ? 1 : debug.charging === 'done' ? 2 : debug.charging === 'stopped' ? 6 : null : liveState?.chargeStatusCode,
    chargeType: simulated ? 'ac' as const : liveState?.chargeType,
    chargeConnectorLocked: simulated ? !debug.chargeUnlocked && debug.charging !== 'unplugged' : liveState?.chargeConnectorLocked,
    power: simulated ? debug.charging === 'charging' ? demoChargePowerKw : 0 : liveState?.chargingPowerKw ?? null,
    remainingChargeMinutes: simulated ? null : liveState?.remainingChargeMinutes ?? null,
    healthCharging: liveState?.healthCharging ?? null,
    climateOn: simulated ? false : liveState?.climateOn ?? null,
    climateTemp: liveState?.climateTempC ?? null,
    climateFan: liveState?.climateFan ?? null,
    climateMode: liveState?.climateMode ?? null,
    seatHeat: liveState?.seatHeat ?? null,
    seatVent: liveState?.seatVent ?? null,
    steeringHeat: liveState?.steeringHeat ?? null,
    mirrorHeat: liveState?.mirrorHeat ?? null,
    driving: simulated ? debug.driving : mode === 'ha' && ha.currentReading ? drivingOf(ha.currentReading) : liveState?.isDriving ?? null,
    speedKmh: simulated ? debug.driving ? 48 : 0 : mode === 'ha' ? numberOf(ha.currentReading?.speed) : liveState?.speedKmh ?? null,
    tires: simulated ? demoTires : liveState?.tirePressureKpa ?? [],
    odometer: simulated ? 12345 : liveState?.odometer ?? null,
    at: simulated ? undefined : statusTime,
    reportedAt: vehicleReport,
    location: simulated ? demoLocation : mode === 'ha' ? ha.currentReading?.position ?? null : liveState?.latitude != null && liveState.longitude != null ?
      { lat: liveState.latitude, lon: liveState.longitude, at: liveState.reportedAt ?? liveState.updatedAt, coordinate: 'gcj02' as const } : null,
  };
  const demoDrivingVehicle = simulated && current.driving && canSee('mileage') ? currentId : '';
  useEffect(() => {
    const at = Date.now();
    setDemoRun(run => (run?.vehicle ?? '') === demoDrivingVehicle ? run :
      demoDrivingVehicle ? { vehicle: demoDrivingVehicle, at, ended: false } : undefined);
  }, [demoDrivingVehicle]);
  const demoTrip = useMemo(() => demoRun && !demoRun.ended && demoRun.vehicle === demoDrivingVehicle
    ? demoActiveTrip(current.soc, current.range, demoRun.at) : null, [current.soc, current.range, demoDrivingVehicle, demoRun]);
  function endDemoTrip(id: string) {
    if (!demoRun || demoTrip?.id !== id) return false;
    const completed = { ...demoTrip, endedAt: demoRun.at, complete: true, manuallyEnded: true };
    const vehicle = demoRun.vehicle;
    setDemoRun(run => run === demoRun ? { ...run, ended: true } : run);
    setFinishedDemoTrips(prior => ({ ...prior, [vehicle]: [completed, ...(prior[vehicle] ?? []).filter(row => row.id !== id)] }));
    return true;
  }
  const canResolveVehicleAddress = current.driving === false && (current.speedKmh ?? 0) <= 0 &&
    !(usesPhone && (cloudRecords.activeTrip || cloudRecords.restoringFrames)) &&
    !(usesHA && ha.connected && (ha.activeTrip || ha.restoringTrips || ha.currentReading && drivingOf(ha.currentReading) === true));
  const scenario = simulated ? debug.scenario : cloudState.isError ? 'offline' as const : stale ? 'stale' as const : 'normal' as const;
  const combinedTrips = useMemo(() => combineTrips(cloudRecords.trips, ha.records.trips), [cloudRecords.trips, ha.records.trips]);
  const combinedCharges = useMemo(() => combineCharges(cloudRecords.charges, ha.records.charges), [cloudRecords.charges, ha.records.charges]);

  const rawRecords = useMemo(() => {
    if (!grants.mileage || expired || !currentId) return { trips: [], charges: [] };
    if (simulated) {
      const sample = localRecords ? demoRecords() : { trips: [], charges: [] };
      return { ...sample, trips: [...(finishedDemoTrips[currentId] ?? []), ...sample.trips] };
    }
    return { trips: combinedTrips.trips, charges: combinedCharges.charges };
  }, [grants.mileage, expired, currentId, simulated, localRecords, finishedDemoTrips, combinedTrips.trips, combinedCharges.charges]);
  const phoneTripScope = canSee('mileage') && (simulated || readCloudHistory) ?
    JSON.stringify(simulated ? ['demo', currentId] : ['phone', cloudKey]) : '';
  const haTripScope = canSee('mileage') && ha.config?.localScope && ha.vin ? JSON.stringify(['ha', ha.config.localScope, ha.vin]) : '';
  const tripScope = JSON.stringify([phoneTripScope, haTripScope]);
  const favoriteKey = favoriteScope(mode, cloudKey, ha.config?.localScope, ha.vin, currentId);
  const preferenceKeyFor = (car: Vehicle) => favoriteScope(mode, cloud ? cloud.account.userId + ':' + car.id : '', ha.config?.localScope, ha.vin, car.id);
  const localVehicleName = (car: Vehicle) => names[preferenceKeyFor(car)];
  // Local annotations belong to the current account, while aliases still join data sources.
  const recordVehicleScope = (phoneTripScope || haTripScope) && favoriteKey ? JSON.stringify(['private-v2', favoriteKey]) : '';
  const ownedLegacyScope = mode === 'cloud' ? phoneTripScope : '';
  const chargeFees = useChargeFees(recordVehicleScope, combinedCharges?.aliases, ownedLegacyScope);
  const removedLocal = useRemovedRecords('deleted-trips', recordVehicleScope, ownedLegacyScope);
  const removedCharges = useRemovedRecords('deleted-charges', recordVehicleScope);
  const tripsLoading = removedLocal.isLoading || cloudRecords.restoringFrames || ha.restoringTrips;
  const chargesLoading = removedCharges.isLoading || cloudRecords.restoringFrames || cloudRecords.loading || ha.restoringCharges;
  const visibleCharges = useMemo(() => {
    const removed = new Set(removedCharges.data);
    return (rows: Charge[], aliases?: Map<string, string[]>) => removedCharges.isLoading ? [] : !removed.size ? rows : rows.filter(row =>
      !removed.has(row.id) && !(row.sampledId && removed.has(row.sampledId)) && !aliases?.get(row.id)?.some(id => removed.has(id)));
  }, [removedCharges.data, removedCharges.isLoading]);
  const records = useMemo(() => {
    const trips = new Set(removedLocal.data);
    return {
      trips: removedLocal.isLoading ? [] : !trips.size ? rawRecords.trips : rawRecords.trips.filter(trip =>
        !trips.has(trip.id) && !trip.formerIds?.some(id => trips.has(id)) && !combinedTrips?.aliases.get(trip.id)?.some(id => trips.has(id))),
      charges: visibleCharges(rawRecords.charges, combinedCharges?.aliases),
    };
  }, [removedLocal.data, removedLocal.isLoading, visibleCharges, rawRecords, combinedTrips, combinedCharges]);
  // 魔搭云端采集：作为唯一的行程/充电记录来源，只读拉取，不与本地记录合并。
  const [modelscopeRecords, setModelscopeRecords] = useState<{ trips: Trip[]; charges: Charge[] }>({ trips: [], charges: [] });
  const [modelscopeParkedDrains, setModelscopeParkedDrains] = useState<ParkedDrain[]>([]);
  const [modelscopeLiveParked, setModelscopeLiveParked] = useState<LiveParkedDrain>(emptyLiveParkedDrain);
  const [modelscopeHealthSnapshots, setModelscopeHealthSnapshots] = useState<HealthSnapshot[]>([]);
  const [modelscopeStatus, setModelscopeStatus] = useState<ModelScopeStatus>(readModelScopeStatus);
  const updateModelscopeStatus = useCallback((patch: Partial<ModelScopeStatus>) => {
    setModelscopeStatus(prev => writeModelScopeStatus({ ...prev, ...patch }));
  }, []);
  const modelscopeVin = (currentId && !simulated) ? (vehicle?.vin || currentId) : '';
  const refreshModelscope = useCallback(async () => {
    const configured = !!modelScopeConfig().baseUrl && !!modelScopeConfig().secret;
    if (!configured) {
      setModelscopeRecords({ trips: [], charges: [] });
      setModelscopeParkedDrains([]);
      setModelscopeLiveParked(emptyLiveParkedDrain);
      setModelscopeHealthSnapshots([]);
      updateModelscopeStatus({ configured: false, offline: false, lastError: '未配置魔搭服务' });
      return { trips: 0, charges: 0 };
    }
    // 四类记录逐项兜底：任一接口失败都保留该项离线快照，避免空响应覆盖历史缓存
    const cached = await readModelScopeCache(modelscopeVin).catch(() => undefined);
    const [tripRes, drainRes, liveRes, healthRes] = await Promise.allSettled([
      fetchModelScopeRecords(modelscopeVin),
      fetchModelScopeParkedDrains(modelscopeVin),
      fetchModelScopeLiveParkedDrain(modelscopeVin),
      fetchModelScopeHealthSnapshots(modelscopeVin),
    ]);
    const rows = tripRes.status === 'fulfilled' ? tripRes.value : cached?.records ?? { trips: [], charges: [] };
    const drains = drainRes.status === 'fulfilled' ? drainRes.value : cached?.parkedDrains ?? [];
    const liveParked = liveRes.status === 'fulfilled' ? liveRes.value : cached?.liveParked ?? emptyLiveParkedDrain;
    const healthSnapshots = healthRes.status === 'fulfilled' ? healthRes.value : cached?.healthSnapshots ?? [];
    const failed = [tripRes, drainRes, liveRes, healthRes].some(r => r.status === 'rejected');
    setModelscopeRecords(rows);
    setModelscopeParkedDrains(drains);
    setModelscopeLiveParked(liveParked);
    setModelscopeHealthSnapshots(healthSnapshots);
    await writeModelScopeCache(modelscopeVin, { records: rows, parkedDrains: drains, liveParked, healthSnapshots }).catch(() => {});
    const previous = readModelScopeStatus();
    updateModelscopeStatus({ configured: true,
      lastSyncAt: failed ? previous.lastSyncAt : Date.now(),
      cachedAt: failed ? previous.cachedAt ?? cached?.savedAt ?? null : Date.now(),
      offline: failed,
      tripCount: rows.trips.length, chargeCount: rows.charges.length,
      lastError: failed ? (cached ? '魔搭暂不可用，当前显示离线缓存' : '拉取魔搭记录失败') : null });
    if (failed) throw new Error('拉取魔搭记录失败');
    return { trips: rows.trips.length, charges: rows.charges.length };
  }, [modelscopeVin, updateModelscopeStatus]);
  useEffect(() => {
    if (!modelscopeVin) return;
    let cancelled = false;
    void (async () => {
      // 先恢复离线快照，保证魔搭下线或手机断网时仍可查看已同步的行程与充电
      const cached = await readModelScopeCache(modelscopeVin).catch(() => undefined);
      if (cancelled) return;
      if (cached) {
        setModelscopeRecords(cached.records);
        setModelscopeParkedDrains(cached.parkedDrains);
        setModelscopeLiveParked(cached.liveParked);
        setModelscopeHealthSnapshots(cached.healthSnapshots);
        updateModelscopeStatus({ configured: true, cachedAt: cached.savedAt, offline: true,
          tripCount: cached.records.trips.length, chargeCount: cached.records.charges.length });
      }
      await refreshModelscope().catch(() => {});
    })();
    return () => { cancelled = true; };
    // 车辆变化时恢复缓存并自动拉取一次魔搭记录
  }, [modelscopeVin, refreshModelscope, updateModelscopeStatus]);
  const stopModelscopeTrip = useCallback(async (): Promise<ModelScopeStopResult> => {
    const result = await stopModelScopeCurrentTrip();
    if (result.ok) await refreshModelscope().catch(() => {});
    return result;
  }, [refreshModelscope]);

  async function removeFromDevice(kind: 'deleted-trips' | 'deleted-charges', ids: string[]) {
    const queryKey = [kind, recordVehicleScope];
    await qc.cancelQueries({ queryKey, exact: true });
    const key = kind + ':' + recordVehicleScope;
    // An alias may already have been hidden. Undo only what this operation added.
    const added = new Set(ids);
    const saved = await updateDataset<string[]>(key, (prior = []) => {
      for (const id of prior) added.delete(id);
      return [...prior, ...added];
    });
    qc.setQueryData(queryKey, saved);
    setToast({
      scope: recordVehicleScope, label: kind === 'deleted-trips' ? '行程' : '充电',
      restore: async () => {
        await qc.cancelQueries({ queryKey, exact: true });
        const restored = await updateDataset<string[]>(key, (prior = []) => prior.filter(id => !added.has(id)));
        qc.setQueryData(queryKey, restored);
      },
    });
  }
  const canDeleteTrip = (id: string) => !!recordVehicleScope && !removedLocal.isError &&
    id !== cloudRecords.activeTrip?.id && id !== ha.activeTrip?.record.id &&
    !combinedTrips?.aliases.get(id)?.includes(cloudRecords.activeTrip?.id ?? '');
  async function deleteTrip(id: string) {
    const trip = records.trips.find(row => row.id === id);
    if (!trip || !canDeleteTrip(id)) throw new Error('这段行程暂时无法删除。');
    await removeFromDevice('deleted-trips', [id, ...(trip.formerIds ?? []), ...(combinedTrips?.aliases.get(id) ?? [])]);
  }
  const canDeleteCharge = (charge: Charge) => !!recordVehicleScope && !removedCharges.isError && !charge.active &&
    ![charge.id, charge.sampledId, ...(combinedCharges?.aliases.get(charge.id) ?? [])].some(id =>
      !!id && (id === cloudRecords.activeCharge?.id || id === ha.activeCharge?.id));
  async function deleteCharge(id: string) {
    const row = records.charges.find(charge => charge.id === id);
    if (!row || !canDeleteCharge(row)) throw new Error('这次充电暂时无法删除。');
    await removeFromDevice('deleted-charges', [id, ...(row.sampledId ? [row.sampledId] : []), ...(combinedCharges?.aliases.get(id) ?? [])]);
  }
  const favorites = useMemo<Favorite[]>(() => favoriteSets[favoriteKey] ?? (simulated ? [
    { name: '家', address: '上海市浦东新区花木路 · 世纪公园', point: { lat: 31.2158, lon: 121.5506 } }, { name: '公司', address: '上海市浦东新区张江 · 集电港', point: { lat: 31.2116, lon: 121.6272 } },
    { name: '常用充电站', address: '上海市浦东新区 · 龙阳路充电站', point: { lat: 31.2033, lon: 121.5578 } },
  ] : []), [favoriteSets, favoriteKey, simulated]);
  const paint = paintSets[currentId] ?? (simulated && vehicle?.model === 'C10' ? { hex: '#ADCEE9', name: '冰川蓝' } : defaultPaint);
  const name = names[favoriteKey] || vehicle?.nickname || '我的车辆';
  const tireRangeKey = cloudKey || currentId;
  const tireRange = tireRanges[tireRangeKey] ?? { min: 200, max: 270 };
  const tireAlerts = current.tires.map(pressure => pressure !== null && (pressure < tireRange.min || pressure > tireRange.max));

  async function logout() {
    if (mode === 'cloud') {
      if (hasBackgroundRecorder()) await recorder.stop({ reason: 'scope-change' });
      await clearCloud();
      if (cloud) {
        const vins = new Set([...vehicles, ...cloud.vehicles].map(item => item.vin.toUpperCase()).filter(Boolean));
        await Promise.allSettled([...vins].map(vin => forgetOperationPin(JSON.stringify([cloud.account.userId, vin]))));
      }
    qc.removeQueries({ queryKey: ['operation-auth'] });
    clearAllCachedCarStates();
  }
  if (mode === 'ha') await ha.disconnect();
    setCloud(null);
    setCloudExpired(false);
    setMode(null);
    setVehicleId('');
    qc.removeQueries({ queryKey: ['cloud'] });
    await widgetBridge.clear();
  }
  function chooseMode(next: Mode, session?: LiveVehicles) {
    setCloud(next === 'cloud' ? session ?? null : null);
    setCloudExpired(false);
    setMode(next);
    const nextVehicles = next === 'cloud' ? session?.vehicles ?? [] : next === 'ha' ? [haVehicle] : demoVehicles;
    if (!nextVehicles.some(v => v.id === vehicleId)) setVehicleId(next === 'ha' ? haVehicle.id : '');
    if (next === 'ha') setSource('ha');
    else if (next === 'demo') setDebug(normalDemo);
  }
  async function refresh(notify = false) {
    if (mode === 'cloud' && client && !expired) {
      const [result] = await Promise.all([
        cloudState.refetch({ cancelRefetch: false }),
        refreshChargingConfig(),
      ]);
      if (notify && !(result.error instanceof CloudSessionExpired)) {
        setToast(result.error ? failureLabels[failureFacts(result.error).kind] + (result.data ? '，显示上次车况' : '，暂无车况') : (result.data?.reportedAt ?? result.data?.updatedAt) === vehicleReport ? '已查询，车辆暂无新上报' : '车况已更新');
      }
      return;
    }
    if (simulated && scenario !== 'pending' && (scenario !== 'offline' || notify)) {
      const updated = Date.now();
      setDebug(s => ({ ...s, scenario: 'normal', updated }));
      if (notify) setToast('演示车况已更新');
    }
    else if (mode === 'ha' && notify) setToast('请登录零跑账号查看实时车况。');
  }
  async function refreshVehicles() {
    if (!client) { await refresh(); return; }
    const result = await cloudVehicles.refetch({ cancelRefetch: false });
    if (result.error) throw result.error;
  }
  async function clearLocal() {
    if (mode === 'cloud' && hasBackgroundRecorder()) noteRecording(cloudKey, ['disableForCleanup']);
    setSource('off');
    await qc.cancelQueries({ queryKey: ['cloud'], predicate: q => ['charges', 'cached-charges', 'energy'].includes(String(q.queryKey[1])) });
    if (hasBackgroundRecorder()) await recorder.stop({ reason: 'scope-change' });
    await manualTrip.clear();
    await Promise.all([ha.clearHistory(), cloudRecords.clear(), clearModelScopeCache(),
      ...(currentId ? [clearLegacyPhoneRecording(currentId), deleteDataset('phone:' + currentId)] : [])]);
    setModelscopeRecords({ trips: [], charges: [] });
    setModelscopeParkedDrains([]);
    setModelscopeHealthSnapshots([]);
    updateModelscopeStatus({ cachedAt: null, offline: false, tripCount: 0, chargeCount: 0 });
    qc.removeQueries({ queryKey: ['cloud'], predicate: q => ['charges', 'cached-charges', 'energy'].includes(String(q.queryKey[1])) });
    if (mode === 'cloud' && hasBackgroundRecorder()) noteRecording(cloudKey, ['historyCleared']);
    if (simulated) { setLocalRecords(false); setFinishedDemoTrips({}); }
  }

  return {
    mode, booted, vehicle: cabinVehicle, cabin, cabinReport, vehicles, vehicleId, setVehicleId, name, source, selectRecordSource, usesPhone, usesHA, phoneRecordingAvailable, theme, setTheme, themeAccent, setThemeAccent,
    profileScope, autoCheckIn, readVehicleReport, localVehicleName, accountMaskedPhone: cloud?.account.maskedPhone,
    colorScheme, systemColorScheme: preferredTheme, tariff, baseTariff, setTariff,
    batteryPacks, energySettings, powertrainInfo, rangeSource: range.source, rangeReadings: ranges,
    shouldGuideBatterySetup: (car: Vehicle) =>
      mode === 'cloud' && !!cloud && !expired && (!car.shared || car.grants?.mileage === true) &&
      !Object.hasOwn(vehicleEnergySettings, vehicleEnergyScope(car)),
    skipBatterySetup: () => {
      if (mode === 'cloud' && energyScope && !expired && grants.mileage) {
        setVehicleEnergySettings(values => Object.hasOwn(values, energyScope) ? values : { ...values, [energyScope]: null });
      }
    },
    setEnergySettings: (settings: VehicleEnergySettings) => {
      if (energyScope && currentId && !expired && grants.mileage) {
        setVehicleEnergySettings(values => ({ ...values, [energyScope]: settings }));
      }
    },
    demo: mode === 'demo', simulated, debug, setDebug, expired, canSee, grants, scenario, current, canResolveVehicleAddress, records, tripsLoading, chargesLoading, tripScope, canDeleteTrip, deleteTrip, canDeleteCharge, deleteCharge, ha, background, client, cloudKey, cloudRecords, manualTrip: demoRecorder.available ? demoRecorder : { ...manualTrip, issue: manualTrip.issue || historyIssue }, operationScope,
    chargeFees, visibleCharges,
    modelscope: { status: modelscopeStatus, records: modelscopeRecords, parkedDrains: modelscopeParkedDrains,
      liveParked: modelscopeLiveParked, healthSnapshots: modelscopeHealthSnapshots,
      syncNow: refreshModelscope, stopCurrentTrip: stopModelscopeTrip },
    demoTrip, endDemoTrip,
    findTrip: (id?: string) => records.trips.find(row => row.id === id || !!id && (row.formerIds?.includes(id) || combinedTrips?.aliases.get(row.id)?.includes(id)))
      ?? modelscopeRecords.trips.find(row => row.id === id),
    findCharge: (id?: string) => records.charges.find(row => row.id === id || !!id &&
      (row.sampledId === id || combinedCharges?.aliases.get(row.id)?.includes(id)))
      ?? modelscopeRecords.charges.find(row => row.id === id),
    recordPeriod, setRecordPeriod, favorites, paint, hasCustomPaint: !!paintSets[currentId], recordVehicleScope, setToast, refresh,
    stateRecovering, stateFailure: cloudState.isError ? failureLabels[failureFacts(cloudState.error).kind] : '',
    cloudDiagnostics: {
      listStatus: cloudVehicles.status, listLastSuccess: cloudVehicles.dataUpdatedAt, listFailure: () => readFailure(profileScope, 'list'),
      stateStatus: cloudState.status, stateLastSuccess: cloudState.dataUpdatedAt, stateFailure: () => readFailure(cloudKey, 'state'),
      readRegion: async () => {
        if (!vehicle) throw new Error('未选择车辆');
        return (await controlClient()).diagnosticRegion(vehicle.vin, vehicle.carType);
      },
      readList: async () => {
        const result = await cloudVehicles.refetch({ cancelRefetch: false, throwOnError: true });
        return { result: '成功 · ' + (result.data?.length ?? 0) + ' 辆授权车辆', selectedAuthorized: !!vehicle && !!result.data?.some(item => item.vin === vehicle.vin) };
      },
      readState: readStateForDiagnostics, identity: stateIdentity.data, identityLoadFailed: stateIdentity.isError, changeStateIdentity,
    },
    controlStateReady: cloudState.isSuccess,
    tireRange, tireAlerts, setTireRange: (range: typeof tireRange) => setTireRanges(all => ({ ...all, [tireRangeKey]: range })),
    readCloudVehicle, controlClient, showControlState, showConfirmedControl, refreshChargePlan, expireCloud: () => setCloudExpired(true),
    refreshVehicles, vehiclesLoading: cloudVehicles.isFetching, vehiclesError: cloudVehicles.isError, clearLocal, chooseMode, logout,
    rename: (model: Vehicle, name: string) => {
      const key = preferenceKeyFor(model);
      if (key) setNames(values => ({ ...values, [key]: [...name.trim()].slice(0, 10).join('') }));
    },
    setPaint: (hex: string, name: string) => setPaintSets(values => ({ ...values, [currentId]: { hex, name } })),
    setFavorites: (next: Favorite[] | ((current: Favorite[]) => Favorite[])) => {
      if (favoriteKey) setFavoriteSets(values => ({
        ...values, [favoriteKey]: typeof next === 'function' ? next(values[favoriteKey] ?? favorites) : next,
      }));
    },
    energyPlaceholder: (days: number) => mode === 'ha' ? dailyEnergy(ha.frames, days) : simulated ? demoEnergy(days) : dailyEnergy([], days),
  };
}
type Model = ReturnType<typeof useModel>;
const Context = createContext<Model | null>(null);
export const ModelSnapshot = Context.Provider;
// Notice expiry and the start of a background poll must not invalidate the
// entire vehicle model. Only the notice host and refresh controls subscribe.
const ModelState = memo(function ModelState({ children, widgetControl, setToast }: {
  children: ReactNode; widgetControl: boolean; setToast: (notice: Notice) => void;
}) {
  return <Context.Provider value={useModel(widgetControl, setToast)}>{children}</Context.Provider>;
});

export function ModelProvider({ children, widgetControl = false }: { children: ReactNode; widgetControl?: boolean }) {
  const [notice, setToast] = useState<Notice>('');
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setToast(''), typeof notice === 'string' ? 2500 : 6500);
    return () => clearTimeout(timer);
  }, [notice]);
  return <NoticeContext.Provider value={notice}>
    <ModelState widgetControl={widgetControl} setToast={setToast}>{children}</ModelState>
  </NoticeContext.Provider>;
}

export function useVehicleRefreshing() {
  const { cloudKey } = useModelContext();
  return useIsFetching({ queryKey: ['cloud', 'state', cloudKey], exact: true }) +
    useIsFetching({ queryKey: ['cloud', 'charge-plan', cloudKey], exact: true }) +
    useIsFetching({ queryKey: preheatSchedulesKey(cloudKey), exact: true }) > 0;
}

export function useNotice() {
  const { recordVehicleScope, canSee, setToast } = useModelContext();
  const notice = useContext(NoticeContext);
  const removal = typeof notice !== 'string' && notice.scope === recordVehicleScope && canSee('mileage') ? notice : undefined;
  const toast = typeof notice === 'string' ? notice : removal ? '已从本机删除' + removal.label + '记录' : '';
  const undoRemoval = removal && (async () => {
    setToast('');
    try {
      await removal.restore();
      setToast('已恢复' + removal.label + '记录');
    } catch {
      setToast('恢复失败，删除标记仍保留在本机');
    }
  });
  return { toast, undoRemoval };
}

export function useModelContext() {
  const context = useContext(Context);
  if (!context) throw new Error('缺少应用会话');
  return context;
}
