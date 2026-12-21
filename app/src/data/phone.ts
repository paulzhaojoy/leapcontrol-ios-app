import { recordingScope } from './recordingDiagnostics';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { focusManager } from '@tanstack/react-query';
import { hasBackgroundRecorder, recorder, type NativeReport, type RecorderBinding } from '../platform/recorder';

export function useBackgroundVehicleRecorder(scope: string, selection: { scope: string } | null, chosePhoneRecording: boolean,
  binding: RecorderBinding | null, ready: boolean, onSample: (report: NativeReport) => void, onStop: (reason: string) => void) {
  const [activeScope, setActiveScope] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastPoll, setLastPoll] = useState<{ scope: string; at: number }>();
  const supported = hasBackgroundRecorder();
  const current = useRef({ scope, binding, onSample, onStop });
  useLayoutEffect(() => { current.current = { scope, binding, onSample, onStop }; });
  const handled = useRef<typeof selection>(null);
  const rev = useRef(0);
  const actions = useRef(Promise.resolve());
  const [foreground, setForeground] = useState(0);
  const previous = useRef('');
  const identity = binding ? JSON.stringify(binding) : '';

  useEffect(() => {
    if (!supported) return;
    const sub = focusManager.subscribe(active => { if (active) setForeground(n => n + 1); });
    const sample = recorder.addListener('sample', event => {
      const { scope, binding, onSample } = current.current;
      if (!scope || event.scope !== recordingScope(scope) || event.report.queue !== binding?.queue) return;
      setLastPoll({ scope, at: event.report.received });
      onSample(event.report);
    });
    const status = recorder.addListener('status', event => {
      const { scope } = current.current;
      if (!scope || event.scope !== recordingScope(scope)) return;
      if (!event.running) current.current.onStop(event.reason);
      setActiveScope(event.running ? scope : '');
      setNotice(event.running ? '' : event.reason === 'timeout' ? '已达到系统后台运行时限，返回前台后继续。' :
        event.reason === 'auth' ? '登录已失效，请重新登录后继续记录。' :
        event.reason === 'revoked' ? '当前车辆已失去行程授权。' : '后台车况轮询已停止。');
    });
    return () => { sub(); for (const listener of [sample,status]) void listener.then(l => l.remove()).catch(() => {}); };
  }, [supported]);

  const enqueue = useCallback((action: () => Promise<void>) => {
    const next = actions.current.then(action);
    actions.current = next.catch(() => {});
    return next;
  }, []);
  const setActive = useCallback(async (value: boolean) => {
    const { scope, binding } = current.current;
    if (!supported || !scope || !binding) return;
    const version = ++rev.current;
    setBusy(true);
    try {
      await enqueue(async () => {
        if (version !== rev.current) return;
        if (value) {
          await recorder.start({ scope: recordingScope(scope), binding });
          void recorder.requestRecordingNotifications().catch(() => {});
        } else await recorder.stop();
      });
      if (version === rev.current && !value) setActiveScope('');
    } catch { if (version === rev.current) setNotice('无法切换后台记录，请回到前台重试。'); }
    finally { if (version === rev.current) setBusy(false); }
  }, [enqueue, supported]);

  useEffect(() => {
    if (!supported || !ready) return;
    const version = ++rev.current;
    setBusy(false);
    const old = previous.current;
    const selected = selection?.scope === scope && selection !== handled.current;
    void enqueue(async () => {
      if (version !== rev.current) return;
      if (!scope || old && old !== identity) {
        await recorder.stop({ reason: 'scope-change' });
        setActiveScope('');
      }
      previous.current = identity;
      if (!scope || !identity || version !== rev.current) return;
      const binding = JSON.parse(identity) as RecorderBinding;
      await recorder.reconcile({ scope: recordingScope(scope), binding });
      if (version !== rev.current) return;
      const state = await recorder.getDiagnostics({ scope: recordingScope(scope) });
      if (version !== rev.current) return;
      const last = state.sessions.at(-1);
      if (state.lastSuccess) setLastPoll({ scope, at: state.lastSuccess });
      setActiveScope(state.running ? scope : '');
      handled.current = selection;
      const userExit = !last?.stoppedAt && last?.processExitReason === 10;
      // Older versions persisted a pause on an ordinary swipe from Recents.
      const paused = (!!state.paused && state.paused !== 'task-removed') ||
        ['user','notification','revoked','auth','binding'].includes(last?.reason ?? '') || userExit;
      if (state.running) {
        const { report } = await recorder.read({ scope: recordingScope(scope), queue: binding.queue, refresh: false });
        if (report && version === rev.current) current.current.onSample(report);
      } else if (selected || (chosePhoneRecording || last) && !paused) {
        await recorder.start({ scope: recordingScope(scope), binding });
      } else if (userExit) {
        setNotice('系统记录到用户操作导致应用退出，可手动继续记录。');
      }
      if (selected && version === rev.current) void recorder.requestRecordingNotifications().catch(() => {});
    }).catch(() => { if (version === rev.current) setNotice('暂时无法恢复后台记录，请回到前台重试。'); });
    return () => { rev.current++; };
  }, [ready, scope, identity, selection, chosePhoneRecording, foreground, enqueue, supported]);

  return { active: !!scope && activeScope === scope, busy, notice, supported, setActive,
    lastPollAt: lastPoll?.scope === scope ? lastPoll?.at : undefined };
}
