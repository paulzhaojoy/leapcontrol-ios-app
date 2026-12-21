import { useEffect } from 'react';
import { App as NativeApp } from '@capacitor/app';
import { useMutation, useQuery } from '@tanstack/react-query';
import { nativeSettings } from '../../platform/settings';
import { Hint } from '../../ui/components';

type SettingsAction = 'app' | 'bluetooth' | 'location' | 'permission';
type Issue = { message: string; action?: SettingsAction; label?: string };
const checkOptions = { retry: false, networkMode: 'always', refetchOnMount: 'always', refetchInterval: 4000 } as const;
const androidBackgroundHelp = '请在应用电池设置中为 LeapMore 选择「无限制」，或关闭该应用的电池优化。若手机提供「自启动」或「应用启动管理」，请允许 LeapMore 自启动。';

export function BluetoothKeyWarning({ android, operation, waitingForRuntime }: {
  android: boolean; operation: string; waitingForRuntime: boolean;
}) {
  const bluetooth = useQuery({ ...checkOptions, queryKey: ['key-bluetooth-check'], queryFn: () => nativeSettings.checkBluetooth() });
  const background = useQuery({ ...checkOptions, queryKey: ['key-android-background-check'], queryFn: () => nativeSettings.checkBackground(), enabled: android });
  const { refetch: refetchBluetooth } = bluetooth;
  const { refetch: refetchBackground } = background;
  useEffect(() => {
    const listener = NativeApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) return;
      void refetchBluetooth({ cancelRefetch: false });
      if (android) void refetchBackground({ cancelRefetch: false });
    }).catch(() => undefined);
    return () => { void listener.then(handle => handle?.remove()).catch(() => {}); };
  }, [android, refetchBluetooth, refetchBackground]);

  const action = useMutation({
    mutationFn: async (target: SettingsAction) => {
      if (target === 'permission') {
        await nativeSettings.checkBluetooth({ request: true });
        await refetchBluetooth();
      } else {
        await nativeSettings.open({ target });
      }
    },
    networkMode: 'always',
  });
  const status = bluetooth.data;
  const issues: Issue[] = [];
  if (status?.state === 'off') {
    issues.push(android
      ? { message: `开启手机蓝牙才能使用${operation}。`, action: 'bluetooth', label: '打开蓝牙设置' }
      : { message: `在系统设置中开启蓝牙才能使用${operation}。` });
  }
  if (status?.state === 'unsupported') {
    issues.push({ message: `此设备缺少低功耗蓝牙支持，无法使用${operation}。` });
  }
  if (status?.state === 'unauthorized' || status?.permission === 'requestable' || status?.permission === 'settings') {
    const permission = status.permissionKind === 'nearby' ? '附近设备权限' : status.permissionKind === 'location' ? '定位权限' : '蓝牙权限';
    issues.push({ message: `授予${permission}后才能使用${operation}。`,
      action: status.permission === 'requestable' ? 'permission' : 'app',
      label: status.permission === 'requestable' ? `允许${permission}` : '打开应用设置' });
  }
  if (status?.locationEnabled === false) {
    issues.push({ message: `开启手机定位才能使用${operation}。`, action: 'location', label: '打开定位设置' });
  }
  if (android && background.data?.backgroundRestricted === true) {
    issues.push({ message: `系统限制了 LeapMore 后台运行，可能影响${operation}。${androidBackgroundHelp}`, action: 'app', label: '打开应用设置' });
  }
  if (issues.length === 0 && waitingForRuntime && status?.state === 'ready') {
    issues.push(android
      ? { message: `后台蓝牙钥匙尚未运行。请重新打开 LeapMore，再锁屏或切到后台。若${operation}反复失效，${androidBackgroundHelp}`,
        action: 'app', label: '打开应用设置' }
      : { message: `后台蓝牙钥匙尚未运行。开启蓝牙后，请重新打开 LeapMore，并将 App 保留在后台才能使用${operation}。` });
  }
  const actions = new Map<SettingsAction, string>();
  for (const { action: target, label } of issues) {
    if (target && label && !actions.has(target)) actions.set(target, label);
  }
  return issues.length > 0 && <div className="bluetooth-key-warning">
    <Hint kind="warn" icon="alert">
      <ul role="status">{issues.map(issue => <li key={issue.message}>{issue.message}</li>)}</ul>
      {actions.size > 0 && <div className="bluetooth-key-warning-actions">{[...actions].map(([target, label]) =>
        <button type="button" key={target} className="link" disabled={action.isPending}
          onClick={() => action.mutate(target)}>{label}</button>)}</div>}
      {action.isError && <p className="control-help" role="status">无法打开设置，请在系统设置中检查 LeapMore 的权限。</p>}
    </Hint>
  </div>;
}
