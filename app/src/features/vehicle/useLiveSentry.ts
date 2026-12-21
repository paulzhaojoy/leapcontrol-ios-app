import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { focusManager } from '@tanstack/react-query';
import { readSetting, saveSetting } from '../../data/localDatabase';
import { sentryAccessIssue } from '../../data/cloud/sentryControl';
import { needsParkingSentry } from '../../data/cloud/remote';
import { useModelContext } from '../context';
import { useCommands } from './commands';

const changed = 'leapmore-sentry-changed';
function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener(changed, notify);
    window.removeEventListener('storage', notify);
  };
}

export function useLiveSentry() {
  const m = useModelContext();
  // Require a new opt-in. Old always-sentry flags predate the current owner check.
  const key = m.mode === 'cloud' && m.client && m.canSee('control') && m.operationScope && !sentryAccessIssue(m.vehicle)
    ? 'keep-sentry.v2:' + m.operationScope : '';
  const enabled = useSyncExternalStore(subscribe, () => !!key && readSetting<boolean>(key, false) === true);
  function save(value: boolean) {
    if (!key) return;
    try {
      saveSetting(key, value);
      window.dispatchEvent(new Event(changed));
    } catch { m.setToast('未能保存保持哨兵设置，请重试'); }
  }
  return { key, enabled, save };
}

// One check per foreground session. Never start it from a widget or a shortcut.
export function SentryCheck({ allowed }: { allowed: boolean }) {
  const m = useModelContext();
  const cmd = useCommands();
  const { key, enabled } = useLiveSentry();
  const latest = useRef({ m, cmd, allowed, key, enabled });
  latest.current = { m, cmd, allowed, key, enabled };
  const wake = useRef<() => void>();
  const [pending, setPending] = useState<{ valid: () => boolean; at: number }>();
  useEffect(() => {
    if (!key || !enabled) return;
    let generation = 0;
    let checked = false;
    const visible = () => !document.hidden && focusManager.isFocused();
    const check = () => {
      const { cmd, allowed } = latest.current;
      if (!visible()) {
        ++generation;
        checked = false;
        if (cmd.command?.kind === 'sentry' && cmd.command.stillRequested && !cmd.step && !cmd.verifying) cmd.close();
        return;
      }
      if (checked || !allowed) return;
      checked = true;
      if (cmd.command || cmd.lockPending) return;
      const turn = ++generation;
      const valid = () => generation === turn && visible() && latest.current.allowed &&
        latest.current.key === key && latest.current.enabled && readSetting<boolean>(key, false) === true;
      // The parent query observer binds to the selected car after child effects run.
      // Join that refresh instead of reading the previous (or empty) query on cold start.
      queueMicrotask(async () => {
        if (!valid()) return;
        const { m } = latest.current;
        const report = await m.readVehicleReport().catch(() => undefined);
        if (valid() && report?.vehicleId === m.vehicleId && needsParkingSentry(report)) {
          setPending({ valid, at: report.reportedAt! });
        }
      });
    };
    wake.current = check;
    const unsubscribe = focusManager.subscribe(check);
    document.addEventListener('visibilitychange', check);
    check();
    return () => {
      ++generation;
      wake.current = undefined;
      unsubscribe();
      document.removeEventListener('visibilitychange', check);
    };
  }, [key, enabled, m.vehicleId]);
  useEffect(() => { wake.current?.(); }, [allowed]);
  useEffect(() => {
    if (!pending) return;
    if (pending.valid() && !cmd.command && !cmd.lockPending) {
      // React Query may publish the new report one render after refetch resolves.
      if ((m.current.reportedAt ?? 0) < pending.at) return;
      if (m.current.sentry === false && !cmd.reason('sentry')) {
        void cmd.ask({ kind: 'sentry', icon: 'shield', title: '开启哨兵模式',
          description: '已设置保持哨兵。本次驻车的哨兵模式已关闭，开启后会消耗车辆电量。',
          remote: { kind: 'sentry', on: true, onlyWhenParkedOff: true }, stillRequested: pending.valid });
      }
    }
    setPending(undefined);
  }, [pending, cmd, m]);
  return null;
}
