import { shortcutRight } from '../../data/cabin';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useMatch } from 'react-router-dom';
import { ChildPageLink } from '../../ui/pageNavigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useModelContext } from '../context';
import { Hint, Sheet, SheetButtons } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import type { IconName } from '../../ui/Icon';
import { CloudSessionExpired, vehicleCredentialsRejected } from '../../data/cloud/LiveClient';
import { requiresSeatReadback, matchesReportedCommand, reportedWindowPosition, seatCommandFeedback, OperationPinRejected, RemoteCommandError } from '../../data/cloud/remote';
import { chargeControlReady, permitsChargeControl } from '../../data/cloud/chargeControl';
import { sentryAccessIssue } from '../../data/cloud/sentryControl';
import { controlWaitMs, doorLockPanelWaitMs, doorLockSendWaitMs, waitForControlFeedback } from '../../data/cloud/doorLockFeedback';
import type { RemoteCommand } from '../../data/cloud/remote';
import { confirmsPreparation, permitsCommand, preparationKey } from '../../data/cloud/preparation';
import { allowsPreheat, preheatSchedulesKey, samePreheatPlan } from '../../data/cloud/preheat';
import { biometricAvailabilityKey, defaultOperationAuth, forgetOperationPin, operationAuth, operationAuthKey, readOperationPin, rememberOperationPin, validOperationPin } from '../../platform/operationAuth';
import { hasSurfacePin, readSurfacePin, removeSurfacePin, surfacePinQueryKey } from '../../platform/operationAuth';
import type { OperationMode } from '../../platform/operationAuth';
import { biometricsAvailable } from '../../platform/secure';

export type Command = { kind: RemoteCommand['kind']; title: string; description?: string; icon: IconName;
  stillRequested?: () => boolean; remote?: RemoteCommand; apply?: () => void; onComplete?: () => void };
type CabinOperation = Extract<RemoteCommand, { kind: 'climate' | 'seat' | 'cabinHeat' }>;
export type CabinCommand = Command & { kind: CabinOperation['kind']; remote: CabinOperation };
type Request = Command & { settings?: CabinCommand[]; shortcut?: boolean; directVerification?: boolean };
type Success = 'confirmed' | 'saved' | 'preheatSaved' | 'preparationSaved';
const status = {
  sending: '正在发送', accepted: '云端已受理', waiting: '等待车辆确认',
  confirmed: '操作成功 · 车端已确认', saved: '云端充电计划已更新', preheatSaved: '云端预热预约已更新', preparationSaved: '预约备车已更新',
  unconfirmed: '车辆未确认', failed: '指令发送失败',
} as const;
type Step = keyof typeof status;
type AuthMethod = 'password' | 'saved' | 'biometrics';
type SendProgress = 'submitted' | 'accepted';

function temperatureOnly(request: Request) {
  const remote = request.remote;
  return !request.settings && !request.shortcut && request.kind === 'climate' && remote?.kind === 'climate' &&
    remote.temperatureOnly && remote.on && !remote.preset && !remote.checkMode;
}

function useCommandModel(onClose?: () => void) {
  const model = useModelContext();
  const qc = useQueryClient();
  const scope = model.operationScope;
  const widgetLink = useMatch('/widget-action');
  const quickLink = useMatch('/quick-action');
  const auth = useQuery({ queryKey: operationAuthKey(scope), enabled: !!scope, queryFn: () => operationAuth(scope), staleTime: Infinity });
  const biometrics = useQuery({ queryKey: biometricAvailabilityKey, enabled: !!scope, queryFn: biometricsAvailable, staleTime: 0 });
  const latest = useRef(model);
  latest.current = model;
  const [command, setCommand] = useState<Request | null>(null);
  const [partIndex, setPartIndex] = useState(0);
  const [step, setStep] = useState<Step | null>(null);
  const [message, setMessage] = useState('');
  const [pin, setPin] = useState('');
  const [manual, setManual] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [authNote, setAuthNote] = useState('');
  const { mode, saved: savedPin, biometric: savedBioPin } = auth.data ?? defaultOperationAuth;
  const shortcutAuth = useQuery({ queryKey: surfacePinQueryKey('shortcut', scope),
    enabled: !!scope && !!command?.shortcut, queryFn: () => hasSurfacePin('shortcut', scope),
    retry: false, networkMode: 'always' });
  const useSaved = (command?.shortcut ? shortcutAuth.data === true : mode !== 'verify' && savedPin) && !manual;
  const useBiometrics = !command?.shortcut && mode === 'verify' && savedBioPin && !!biometrics.data && !manual;
  const authLoading = command?.shortcut ? shortcutAuth.isLoading : auth.isLoading;
  const [checking, setChecking] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const operation = useRef<AbortController | null>(null);
  const lockOperation = useRef<AbortController | null>(null);
  const [lockPending, setLockPending] = useState(false);
  const healthOperation = useRef<AbortController | null>(null);
  const [pendingHealth, setPendingHealth] = useState<boolean | null>(null);
  const vehicle = model.vehicle?.id;
  const session = useRef({ scope, vehicle, mode: model.mode });
  const sameVehicle = () => latest.current.operationScope === scope && latest.current.vehicle?.id === vehicle && latest.current.mode === model.mode;
  const clear = () => {
    operation.current?.abort();
    operation.current = null;
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => () => { clear(); lockOperation.current?.abort(); healthOperation.current?.abort(); }, []);
  useLayoutEffect(() => {
    const before = session.current;
    if (before.scope === scope && before.vehicle === vehicle && before.mode === model.mode && !(model.expired && (lockOperation.current || healthOperation.current))) return;
    session.current = { scope, vehicle, mode: model.mode };
    lockOperation.current?.abort();
    lockOperation.current = null;
    setLockPending(false);
    healthOperation.current?.abort();
    healthOperation.current = null;
    setPendingHealth(null);
    clear(); setCommand(null); setStep(null); setPin(''); setChecking(false); setVerifying(false);
  }, [scope, vehicle, model.mode, model.expired]);

  function reason(kind?: Command['kind']) {
    const m = latest.current;
    if (m.expired) return ['会话已失效', '/login', '重新登录'] as const;
    if (!m.vehicle) return ['没有已授权的车辆', '/vehicle-access', '查看车辆授权'] as const;
    if (m.scenario === 'offline') return [m.simulated ? '网络不可用，显示缓存车况' : m.stateFailure + (m.current.at ? '，显示上次车况' : '，暂无车况'), '/states', '查看诊断'] as const;
    if (kind !== 'lock' && m.current.driving) return ['行驶中，部分远程操作需停车挂 P 后执行', '/driving-lock', '查看原因'] as const;
    if (kind === 'lock' && lockOperation.current) return ['车门指令已发送，车辆待确认', '/states', '查看状态'] as const;
    if (kind !== 'lock' && !m.canSee('control')) return ['车辆控制未授权', '/vehicle-access', '查看车辆授权'] as const;
    const right = shortcutRight(kind);
    if (right && !m.cabin.action(right)) return ['此项操作未授权', '/vehicle-access', '查看车辆授权'] as const;
    if (kind === 'sentry') {
      const issue = sentryAccessIssue(m.vehicle);
      if (issue) return [issue, '/vehicle-access', '查看车辆授权'] as const;
      if (!m.simulated && (m.current.sentry == null || !m.current.at || m.scenario === 'stale')) return ['哨兵状态待确认，请刷新车况', '/states', '查看状态'] as const;
    }
    if ((kind === 'prepare' || kind === 'prepareSchedule') && !permitsCommand(m.vehicle, kind === 'prepare' ? 360 : 361)) return ['备车功能未授权', '/vehicle-access', '查看车辆授权'] as const;
    if (kind === 'preheat' && !allowsPreheat(m.vehicle)) return ['电池预热预约未授权', '/vehicle-access', '查看车辆授权'] as const;
    if (kind === 'stopCharge' || kind === 'unlockChargeConnector') {
      if (!permitsChargeControl(m.vehicle, kind)) return ['此项充电操作未授权', '/vehicle-access', '查看车辆授权'] as const;
      if (m.scenario === 'stale' || !chargeControlReady(kind, m.current)) return ['充电状态已变化，请刷新车况', '/states', '查看状态'] as const;
    }
    if (kind === 'navigation' && !m.canSee('location')) return ['车辆定位未授权', '/vehicle-access', '查看车辆授权'] as const;
    if (!m.simulated && !m.client) return ['当前车况为只读接入', '/states', '查看状态'] as const;
    return null;
  }
  function askSettings(settings: CabinCommand[]) {
    if (!settings.length) return;
    if (settings.length === 1) return ask(settings[0]);
    return ask({ kind: settings[0].kind, icon: 'seatComfort', title: '发送座舱设置', settings,
      description: settings.map(item => [item.title, item.description].filter(Boolean).join(' · ')).join('；') });
  }
  async function ask(next: Request) {
    if (operation.current || !sameVehicle() || next.stillRequested && (command || !next.stillRequested())) return;
    if (healthOperation.current && next.remote?.kind === 'charge' && ('health' in next.remote || next.remote.plan.limit !== undefined)) return;
    const blocked = reason(next.kind);
    if (blocked) { latest.current.setToast(blocked[0]); return; }
    if (!latest.current.simulated && !next.remote && !next.settings?.length) return;
    clear();
    setPin('');
    setManual(false);
    setAuthNote('');
    setMessage('');
    setPartIndex(0);
    setChecking(false);
    setStep(null);
    if (quickLink) { setCommand({ ...next, shortcut: true }); return; }
    const directTemperature = !onClose && !widgetLink && temperatureOnly(next);
    if (latest.current.simulated || !scope) {
      setCommand(next);
      if (latest.current.simulated && directTemperature) sendSimulated(next);
      return;
    }

    const controller = new AbortController();
    operation.current = controller;
    // Another app window may have changed this vehicle's preference since it was opened.
    const prefs = await qc.fetchQuery({ queryKey: operationAuthKey(scope), queryFn: () => operationAuth(scope),
      staleTime: 0, retry: false, networkMode: 'always' }).catch(() => null);
    if (controller.signal.aborted || !sameVehicle()) return;
    if (next.stillRequested && !next.stillRequested()) { close(); return; }
    // Only a deliberate in-app action can immediately request biometrics.
    // Keep external links and automatic parking reminders on the review path.
    const inApp = !onClose && !widgetLink && !(next.kind === 'sentry' && next.stillRequested);
    if (inApp && prefs?.mode === 'verify') {
      const request = { ...next, directVerification: true };
      setCommand(request);
      if (prefs.biometric && biometrics.data !== false) {
        await authorizeSend(request, controller, 'biometrics', prefs.mode);
      } else {
        setManual(true);
        operation.current = null;
      }
      return;
    }
    setCommand(next);
    // Public widget URLs open a review sheet. Opening a URL alone is not a control-button tap.
    if (!onClose && !widgetLink && prefs?.saved && (prefs.mode === 'instant' || directTemperature && prefs.mode === 'reuse')) {
      setStep('sending');
      await authorizeSend(next, controller, 'saved', prefs.mode);
    } else {
      if (!prefs) setManual(true);
      operation.current = null;
    }
  }
  function close() { clear(); setPin(''); setStep(null); setCommand(null); setVerifying(false); onClose?.(); }
  const after = (delay: number, action: () => void) => timers.current.push(setTimeout(action, delay));
  function complete(next: Command, step: Success) {
    next.onComplete?.();
    setStep(step);
    after(880, close);
  }
  async function sendLive(next: Command, password: string, saved: boolean, authMode: OperationMode, shortcut: boolean, signal: AbortSignal,
    onProgress?: (progress: SendProgress) => void): Promise<Success | undefined> {
    const m = latest.current;
    const remote = next.remote!;
    let submitted = false;
    let accepted = false;
    const submit = async (force: boolean) => {
      signal.throwIfAborted();
      const client = await m.controlClient(force);
      signal.throwIfAborted();
      const receipt = await client.sendCommand(m.vehicleId, remote, password, signal, () => {
        if (next.stillRequested && !next.stillRequested()) throw new RemoteCommandError(
          next.kind === 'charge' ? '请先关闭健康充电，再调整充电上限。' : '本次哨兵检查已结束。');
        submitted = true;
        onProgress?.('submitted');
      },
        !saved && !shortcut ? async () => {
          try {
            const prefs = await rememberOperationPin(scope, authMode, password);
            if (!signal.aborted) qc.setQueryData(operationAuthKey(scope), prefs);
          } catch { if (!signal.aborted) m.setToast('本机未能保存操作密码。'); }
        } : undefined, m.vehicle?.vin, force);
      return { client, receipt };
    };
    try {
      const { client, receipt } = await submit(false).catch(error => {
        if (!submitted && (error instanceof CloudSessionExpired || vehicleCredentialsRejected(error))) return submit(true);
        throw error;
      });
      signal.throwIfAborted();
      accepted = true;
      onProgress?.('accepted');
      const readReceipt = receipt.msgId ? (pollSignal: AbortSignal) => client.queryCommand(receipt, pollSignal) : undefined;
      const readFeedbackState = async (pollSignal: AbortSignal) => {
        const frame = await client.getState(receipt.vehicleId, 3_000);
        if (pollSignal.aborted || !sameVehicle()) return null;
        m.showControlState(frame);
        return frame;
      };
      if (remote.kind === 'charge' && 'health' in remote && !onClose) {
        // Acceptance of the dedicated health endpoint is not a vehicle acknowledgement.
        // Keep the readback independent of the next foreground command.
        const controller = operation.current!;
        healthOperation.current = controller;
        operation.current = null;
        setPendingHealth(remote.health);
        setCommand(null);
        setStep(null);
        try {
          const result = await waitForControlFeedback(signal, readReceipt, async pollSignal => {
            const frame = await readFeedbackState(pollSignal);
            return frame && matchesReportedCommand(remote, receipt.before, frame, receipt.sentAt) ? 'observed' : 'pending';
          });
          if (signal.aborted || !sameVehicle() || result === 'cancelled') return;
          if (result === 'confirmed') m.showConfirmedControl(remote, receipt.before, receipt.sentAt);
          const action = remote.health ? '开启' : '关闭';
          m.setToast(result === 'confirmed' || result === 'observed' ? '健康充电已' + action :
            result === 'failed' ? '车辆未能' + action + '健康充电' : '健康充电指令已发送，尚未确认，请刷新车况核对');
        } finally {
          if (healthOperation.current === controller) {
            healthOperation.current = null;
            setPendingHealth(null);
          }
        }
        return;
      }
      setStep('accepted');
      after(650, () => setStep(current => current === 'accepted' ? 'waiting' : current));
      if (remote.kind === 'lock') {
        const controller = operation.current!;
        lockOperation.current = controller;
        let background = false;
        const panelTimer = onClose ? undefined : setTimeout(() => {
          if (signal.aborted || !sameVehicle() || operation.current !== controller) return;
          background = true;
          operation.current = null;
          setLockPending(true);
          setCommand(null);
          setStep(null);
        }, doorLockPanelWaitMs);

        try {
          const result = await waitForControlFeedback(signal, readReceipt, async pollSignal => {
            const frame = await readFeedbackState(pollSignal);
            return frame && matchesReportedCommand(remote, receipt.before, frame, receipt.sentAt) ? 'observed' : 'pending';
          }, receipt.sendType);
          if (signal.aborted || !sameVehicle() || result === 'cancelled') return;
          const success = result === 'confirmed' || result === 'observed';
          if (result === 'confirmed') m.showConfirmedControl(remote, receipt.before, receipt.sentAt);
          const label = remote.locked ? '已上锁' : '已解锁';
          const text = success ? label + ' · 车端已确认' :
            result === 'failed' ? '车辆未能执行' + (remote.locked ? '上锁' : '解锁') : '车门指令已发送，车辆未确认';
          if (background) {
            setLockPending(false);
            m.setToast(text);
          } else {
            setMessage(text);
            if (success) return 'confirmed';
            setStep(result === 'failed' ? 'failed' : 'unconfirmed');
          }
          return;
        } finally {
          clearTimeout(panelTimer);
          if (lockOperation.current === controller) lockOperation.current = null;
        }
      }
      const stopCharge = remote.kind === 'stopCharge';
      const unlockCharge = remote.kind === 'unlockChargeConnector';
      if (!receipt.preheatTarget && !receipt.preparationTarget && !receipt.planPatch && !stopCharge && !unlockCharge && !requiresSeatReadback(remote)) {
        const openingWindow = remote.kind === 'window' && remote.position !== 'closed' && receipt.before.windowOpen === false;
        let windowReportedAt = receipt.before.reportedAt ?? 0;
        let windowOpenWithoutPosition = false;
        const result = await waitForControlFeedback(signal, readReceipt, async pollSignal => {
          const frame = await readFeedbackState(pollSignal);
          if (!frame) return 'pending';
          const reportedAt = frame.reportedAt ?? 0;
          if (openingWindow && reportedAt >= receipt.sentAt - 5_000 && reportedAt > windowReportedAt) {
            windowReportedAt = reportedAt;
            windowOpenWithoutPosition = frame.windowOpen === true && reportedWindowPosition(frame.windowPercent) === null;
          }
          return matchesReportedCommand(remote, receipt.before, frame, receipt.sentAt) ? 'observed' : 'pending';
        }, receipt.sendType);
        if (signal.aborted || !sameVehicle() || result === 'cancelled') return;
        if (result === 'failed') throw new RemoteCommandError('车辆未能执行本次操作。');
        if (result === 'confirmed') m.showConfirmedControl(remote, receipt.before, receipt.sentAt);
        if (result === 'confirmed' || result === 'observed') return 'confirmed';
        setMessage(windowOpenWithoutPosition ? '车况显示车窗已打开，具体开度待确认。' : '云端已受理，车辆暂未确认。');
        setStep('unconfirmed');
        return;
      }
      const deadline = Date.now() + controlWaitMs;
      const wait = (delay = 1_600) => new Promise<void>((resolve) => {
        const finish = () => { signal.removeEventListener('abort', finish); clearTimeout(timer); resolve(); };
        const timer = setTimeout(finish, delay);
        signal.addEventListener('abort', finish, { once: true });
      });
      if (receipt.preheatTarget || receipt.preparationTarget) {
        const preparation = receipt.preparationTarget;
        const key = preparation ? preparationKey(m.cloudKey) : preheatSchedulesKey(m.cloudKey);
        const readBack = async () => {
          if (preparation) {
            const plans = await client.getPreparationSchedules(m.vehicleId, 6_000);
            signal.throwIfAborted();
            qc.setQueryData(key, plans);
            return confirmsPreparation(plans, preparation);
          }
          const plans = await client.getPreheatSchedules(m.vehicleId, 6_000);
          signal.throwIfAborted();
          qc.setQueryData(key, plans);
          const target = receipt.preheatTarget!;
          return plans.some(plan => plan.id === target.id && samePreheatPlan(plan, target));
        };
        for (const delay of [1_600, 4_000, 8_000]) {
          await wait(delay);
          signal.throwIfAborted();
          const [result, matched] = await Promise.all([client.queryCommand(receipt).catch(() => 'pending'), readBack().catch(() => false)]);
          signal.throwIfAborted();
          if (result === 'failed') throw new RemoteCommandError('车辆未能保存预约。');
          if (matched) return preparation ? 'preparationSaved' : 'preheatSaved';
        }
        void qc.invalidateQueries({ queryKey: key });
        setMessage('云端已受理，暂未读到一致的预约。');
        setStep('unconfirmed');
        return;
      }
      let delay = 650;
      let chargeAcknowledged = false;
      let nextChargeRead = 0;
      if (stopCharge || unlockCharge) delay = 1_600;
      do {
        await wait(delay);
        delay = stopCharge || unlockCharge ? 2_000 : 1_600;
        signal.throwIfAborted();
        const ack: Promise<'confirmed' | 'failed' | 'pending'> = chargeAcknowledged
          ? Promise.resolve('confirmed') : client.queryCommand(receipt, signal).catch(() => 'pending' as const);
        if (receipt.planPatch) {
          const [result, configured] = await Promise.all([ack, client.confirmChargePlan(m.vehicleId, receipt.planPatch, receipt.plan).catch(() => false)]);
          signal.throwIfAborted();
          if (result === 'failed') throw new RemoteCommandError('车辆未能执行本次操作。');
          if (configured || result === 'confirmed') {
            m.refreshChargePlan();
            return configured ? 'saved' : 'confirmed';
          }
          continue;
        }
        const readState = () => client.getState(m.vehicleId, 5_000).then(frame => {
          if (signal.aborted) return false;
          m.showControlState(frame);
          return matchesReportedCommand(remote, receipt.before, frame, receipt.sentAt);
        }).catch(() => false);
        if (stopCharge || unlockCharge) {
          const read = Date.now() >= nextChargeRead && (stopCharge || receipt.before.chargeConnectorLocked === true);
          if (read) nextChargeRead = Date.now() + 4_000;
          const [result, matched] = await Promise.all([ack, read ? readState() : false]);
          signal.throwIfAborted();
          if (result === 'failed') throw new RemoteCommandError('车辆未能执行本次操作。');
          if (matched || unlockCharge && result === 'confirmed') return 'confirmed';
          chargeAcknowledged = result === 'confirmed';
          continue;
        }
        const [receiptResult, matched] = await Promise.all([ack, readState()]);
        const result = seatCommandFeedback(remote, receiptResult, matched);
        signal.throwIfAborted();
        if (result === 'failed') throw new RemoteCommandError('车辆未能执行本次操作。');
        if (result === 'observed') return 'confirmed';
      } while (Date.now() < deadline);
      if (receipt.planPatch) m.refreshChargePlan();
      setMessage(stopCharge ? '云端已受理，车况暂未确认已停止充电。' :
        unlockCharge ? '解锁指令已下发，请在车旁确认充电枪是否解锁。' : '云端已受理，车辆暂未确认。');
      setStep('unconfirmed');
    } catch (error) {
      if (signal.aborted) return;
      if (saved && error instanceof OperationPinRejected) {
        if (shortcut) {
          await removeSurfacePin('shortcut', scope).catch(() => {});
          if (!signal.aborted) qc.setQueryData(surfacePinQueryKey('shortcut', scope), false);
        } else {
          try {
            const prefs = await forgetOperationPin(scope);
            if (!signal.aborted) qc.setQueryData(operationAuthKey(scope), prefs);
          } catch {
            if (!signal.aborted) qc.setQueryData(operationAuthKey(scope), { mode: authMode, saved: false, biometric: false });
          }
        }
        if (signal.aborted) return;
      }
      if (error instanceof CloudSessionExpired) m.expireCloud();
      if (remote.kind === 'prepareSchedule') void qc.invalidateQueries({ queryKey: preparationKey(m.cloudKey) });
      if (remote.kind === 'preheat') void qc.invalidateQueries({ queryKey: preheatSchedulesKey(m.cloudKey) });
      const known = error instanceof RemoteCommandError || error instanceof CloudSessionExpired || vehicleCredentialsRejected(error);
      if (submitted && !accepted && !known) {
        setMessage('连接中断，无法确认零跑是否收到操作。请先查询车况。');
        setStep('unconfirmed');
      } else {
        setMessage(saved && error instanceof OperationPinRejected ? '已保存的操作密码失效，请重新输入。' : known ? error.message : '连接零跑失败，请稍后再试。');
        setStep('failed');
      }
    }
  }
  async function authorizeSend(next: Request, controller: AbortController, method: AuthMethod, authMode: OperationMode) {
    const { signal } = controller;
    setAuthNote('');
    setVerifying(method !== 'password');
    const door = next.remote?.kind === 'lock' ? next.remote : undefined;
    let submitted = false;
    const startDeadline = () => door && setTimeout(() => {
      if (signal.aborted || operation.current !== controller || !sameVehicle()) return;
      controller.abort();
      operation.current = null;
      setVerifying(false);
      const action = door.locked ? '上锁' : '解锁';
      setMessage(submitted ? '等待云端响应超时，无法确认零跑是否收到' + action + '指令。请先查询车况。'
        : '准备控车超时，' + action + '指令未发送。');
      setStep(submitted ? 'unconfirmed' : 'failed');
    }, doorLockSendWaitMs);
    let deadline = method === 'biometrics' ? undefined : startDeadline();
    const stopDeadline = () => clearTimeout(deadline);
    if (door) signal.addEventListener('abort', stopDeadline, { once: true });
    try {
      let password: string | null = pin;
      try {
        if (method !== 'password') {
          password = next.shortcut ? await readSurfacePin('shortcut', scope) : await readOperationPin(scope, method, next.title);
        }
      } catch (error) {
        if (signal.aborted || !sameVehicle()) return;
        if (method === 'biometrics' && (error as { code?: string } | null)?.code === 'BIOMETRIC_CANCELLED') {
          close();
          return;
        }
        if (method !== 'biometrics') setAuthNote('无法读取本机密码，请重新输入。');
        password = null;
      }
      if (signal.aborted || !sameVehicle()) return;
      setVerifying(false);
      if (!password || !validOperationPin(password)) {
        setManual(true);
        setStep(null);
        operation.current = null;
        return;
      }
      if (next.stillRequested && !next.stillRequested()) { close(); return; }
      const blocked = reason(next.kind);
      if (blocked) { setMessage(blocked[0]); setStep('failed'); return; }
      if (method === 'biometrics') deadline = startDeadline();
      setStep('sending');
      setPin('');
      const parts = next.settings ?? [next];
      for (const [index, part] of parts.entries()) {
        if (signal.aborted || !sameVehicle()) return;
        setPartIndex(index);
        const denied = reason(part.kind);
        if (denied) { setMessage(denied[0]); setStep('failed'); return; }
        setStep('sending');
        const result = await sendLive(part, password, method !== 'password', authMode, !!next.shortcut, signal, door ? progress => {
          if (progress === 'submitted') submitted = true;
          else stopDeadline();
        } : undefined);
        if (!result || signal.aborted || !sameVehicle()) return;
        if (next.settings) part.onComplete?.();
        if (index === parts.length - 1) complete(next, result);
      }
    } finally {
      stopDeadline();
      if (door) signal.removeEventListener('abort', stopDeadline);
    }
  }
  function send(method: AuthMethod = useSaved ? 'saved' : 'password') {
    if (!command || step || operation.current) return;
    if (command.stillRequested && !command.stillRequested()) { close(); return; }
    const blocked = reason(command.kind);
    if (blocked) { setMessage(blocked[0]); setStep('failed'); return; }
    const simulation = latest.current.simulated;
    if (!simulation && ((!command.remote && !command.settings) || authLoading || method === 'biometrics' && !useBiometrics || method === 'password' && !validOperationPin(pin))) return;
    if (simulation) { sendSimulated(command); return; }
    const controller = new AbortController();
    operation.current = controller;
    void authorizeSend(command, controller, method, mode);
  }
  function sendSimulated(command: Request) {
    operation.current = new AbortController();
    setStep('sending');
    const confirm = () => {
      if (command.stillRequested && !command.stillRequested()) { close(); return; }
      if (latest.current.scenario === 'pending' || reason(command.kind)) { setStep('unconfirmed'); return; }
      for (const [index, item] of (command.settings ?? [command]).entries()) {
        setPartIndex(index);
        if (reason(item.kind)) { setStep('failed'); return; }
        item.apply?.();
        if (command.settings) item.onComplete?.();
      }
      complete(command, command.kind === 'prepareSchedule' ? 'preparationSaved' : command.kind === 'preheat' ? 'preheatSaved' : 'confirmed');
    };
    after(450, () => {
      setStep('accepted');
      after(530, () => { setStep('waiting'); after(1070, confirm); });
    });
  }
  async function check() {
    setChecking(true);
    const m = latest.current;
    const { signal } = operation.current ??= new AbortController();
    try {
      if (m.client && !m.simulated) {
        const client = await m.controlClient();
        if (command?.kind === 'prepareSchedule') {
          const plans = await client.getPreparationSchedules(m.vehicleId);
          if (signal.aborted) return;
          qc.setQueryData(preparationKey(m.cloudKey), plans);
          m.setToast('已重新读取预约备车');
          close();
          return;
        }
        if (command?.kind === 'preheat') {
          const plans = await client.getPreheatSchedules(m.vehicleId);
          if (signal.aborted) return;
          qc.setQueryData(preheatSchedulesKey(m.cloudKey), plans);
          m.setToast('已重新读取预热预约');
          close();
          return;
        }
        const state = await client.getState(m.vehicleId);
        if (signal.aborted) return;
        m.showControlState(state);
        m.refreshChargePlan();
      } else {
        await m.refresh();
        if (signal.aborted || m.scenario === 'pending' || m.scenario === 'offline') return;
      }
      m.setToast('已刷新车况，请核对车辆状态');
      close();
    } catch {
      if (!signal.aborted) setMessage(command?.kind === 'preheat' ? '暂时无法读取电池预热预约，请稍后再查。' : '暂时无法读取车辆状态，请稍后再查。');
    } finally {
      if (!signal.aborted) setChecking(false);
    }
  }

  return { ask, askSettings, reason, command, step, send, close, check, checking, pin, setPin, message, partIndex, lockPending, pendingHealth,
    useSaved, useBiometrics, showPassword: () => { setManual(true); setAuthNote(''); }, authNote, verifying,
    loadingAuth: authLoading || !manual && !command?.shortcut && mode === 'verify' && savedBioPin && biometrics.isLoading,
    confirmDisabled: authLoading || verifying || !useSaved && !validOperationPin(pin),
    saveOnVerify: !command?.shortcut && (mode !== 'verify' && !savedPin || mode === 'verify' && !!biometrics.data && !savedBioPin) };
}

const Context = createContext<ReturnType<typeof useCommandModel> | null>(null);
export function CommandProvider({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  const run = useCommandModel(onClose);
  const model = useModelContext();
  const { command: c, step, send, close } = run;
  const verifyTemperature = c && temperatureOnly(c) && !model.simulated && !run.useSaved;
  const passwordPrompt = c?.directVerification && !step && !run.verifying && !run.loadingAuth;
  const pinInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (passwordPrompt) pinInput.current?.focus({ preventScroll: true });
  }, [passwordPrompt]);
  return <Context.Provider value={run}>{children}{c && (step ?
    <Sheet title={c.title} className="cmd-sheet" decorated={false} state={step === 'saved' || step === 'preheatSaved' || step === 'preparationSaved' ? 'confirmed' : step} close={step === 'unconfirmed' || step === 'failed' ? close : undefined}>
      <div className="cmd-circle" aria-hidden="true"><span className="cmd-track" /><span className="cmd-spin" />
        <span className="cmd-symbol cmd-source"><Icon name={c.icon} size={26} /></span><span className="cmd-symbol cmd-check"><Icon name="check" size={32} /></span>
        <span className="cmd-symbol cmd-alert"><Icon name="alert" size={27} /></span><span className="cmd-symbol cmd-error"><Icon name="x" size={30} /></span>
      </div><h2>{c.title}</h2><p className="cmd-status" role="status">{c.settings && step !== 'confirmed' &&
        <>{'已完成 ' + run.partIndex + '/' + c.settings.length + ' · ' + c.settings[run.partIndex].title}<br /></>}{run.message || status[step]}</p>
      {step === 'unconfirmed' || step === 'failed' ? <div className="confirm-btns"><button className="btn ghost" onClick={close}>关闭</button>
        {step === 'unconfirmed' && <button className="btn accent" onClick={() => void run.check()} disabled={run.checking}>{c.kind === 'preheat' || c.kind === 'prepareSchedule' ? '查询预约' : '查询车况'}</button>}</div> : null}
    </Sheet> :
    c.directVerification && !passwordPrompt ? null :
    <Sheet title={verifyTemperature ? '调温前验证身份' : passwordPrompt ? c.title : '确认' + c.title + '？'}
      close={close} showClose={!passwordPrompt} className={passwordPrompt ? 'command-auth-sheet' : 'confirm-sheet'}>
      {c.description && <p className="confirm-desc">{c.description}</p>}
      {!model.simulated && run.useBiometrics && <button type="button" className="link command-password-entry" disabled={run.verifying}
        onClick={run.showPassword}>输入密码</button>}
      {!model.simulated && <>
        {run.loadingAuth ? <p className="confirm-desc">读取本机控车设置…</p> :
          run.useBiometrics || run.useSaved ? null :
            <><div className="field command-pin"><input ref={pinInput} type="password" inputMode="numeric" autoComplete="off"
              maxLength={6} aria-label="零跑操作密码" placeholder="输入零跑操作密码" value={run.pin}
              onChange={e => run.setPin(e.target.value.replace(/\D/g, ''))} /></div>
              {run.saveOnVerify && <p className="confirm-desc">验证通过后加密保存到本机。</p>}</>}
        {run.authNote && <p className="confirm-desc" role="status">{run.authNote}</p>}
      </>}
      {!model.simulated && run.useBiometrics ? <div className="confirm-btns">
        <button type="button" className="btn ghost" onClick={close}>取消</button>
        <button type="button" className="btn accent" disabled={run.verifying} onClick={() => send('biometrics')}>
          <Icon name="fingerprint" size={17} />{run.verifying ? '验证中…' : '指纹或面容解锁'}
        </button>
      </div> : <SheetButtons cancel={close} action={() => send()} label={run.verifying ? '验证中…' : verifyTemperature || passwordPrompt ? '验证并发送' : '确认发送'}
        disabled={!model.simulated && (run.loadingAuth || run.confirmDisabled)} />}
    </Sheet>)}</Context.Provider>;
}
export function useCommands() { return useContext(Context)!; }
export function ControlNotice() {
  const { reason } = useCommands();
  const blocked = reason();
  if (blocked?.[1] === '/driving-lock') return <p className="driving-notice" role="status"><Icon name="alert" size={15} /><span>{blocked[0]}</span><Link className="link" to={blocked[1]}>{blocked[2]}</Link></p>;
  if (!blocked) return null;
  const Destination = blocked[1] === '/vehicle-access' ? ChildPageLink : Link;
  return <Hint kind="warn" icon="alert"><span>{blocked[0]}</span> <Destination className="link" to={blocked[1]}>{blocked[2]}</Destination></Hint>;
}
