import { Picker } from '../../ui/Picker';
import { supportsManualTrips } from '../../platform/iosTrip';
import { harmonyPhoneRecordingIssue } from '../../platform/recorder';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { aboutPath } from './AppUpdates';
import { SettingsHeader, SettingsPage } from './SettingsPage';
import { demoPlugLabels, useDemoPlug } from '../vehicle/controls';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { clearCloud3DCache, cloud3DCacheBytes } from '../../data/cloud/modelCache';
import { useModelContext, useVehicleRefreshing } from '../context';
import { clearAmapAddressCache } from '../vehicle/amapServices';
import { AmapKeyForm, useAmapKey } from '../vehicle/AmapKey';
import { biometricsAvailable, secureGet, secureRemove, secureSet } from '../../platform/secure';
import { biometricAvailabilityKey, forgetOperationPin, operationAuth, operationAuthKey, setOperationAuth } from '../../platform/operationAuth';
import { nativeSettings } from '../../platform/settings';
import type { AndroidBackgroundCheck, AppIcon } from '../../platform/settings';
import type { OperationMode } from '../../platform/operationAuth';
import { themeAccents, themeModes, useSetting } from '../../data/preferences';
import { readSetting } from '../../data/localDatabase';
import type { ThemeAccent, ThemeMode } from '../../data/preferences';
import { AppBar, Hint, Row, Section, Seg, Sheet, SheetButtons, Switch, asset, stamp } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { ChildPageLink, useSavedPageView } from '../../ui/pageNavigation';
import { defaultStateIdentity, stateIdentityLabels, type StateIdentity } from '../../data/cloud/stateIdentity';
import { Diagnostics } from './Diagnostics';
import { useHomeTileButtons } from '../appearance/VehicleModel';
import { AccountProfile } from './AccountProfile';
import { reservation } from '../../platform/reservation';
import { myEnergyURL, myEquityURL, myMaintenanceURL, myReservationsURL, officialPage, signInURL } from '../../platform/officialPage';
import { checkLuckyDraw } from '../../data/cloud/luckyDraw';
import { fetchMyEnergy } from '../../data/cloud/myEnergy';
import { cloudDay } from '../../data/cloud/records';

const appIcons = [
  ['simple', '白底简洁版', 'leaplink-icon-simple.png'], ['original', '原版', 'leaplink-icon.png'],
] as const;

function AppIconSettings() {
  const qc = useQueryClient();
  const queryKey = ['app-icon'];
  const native = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LeapSettings');
  const current = useQuery({ queryKey, queryFn: () => nativeSettings.getAppIcon(), enabled: native, retry: false });
  const change = useMutation({ mutationFn: (icon: AppIcon) => nativeSettings.setAppIcon({ icon }),
    onSuccess: (_, icon) => qc.setQueryData(queryKey, { icon, canChange: true }) });
  const selected = current.data?.icon ?? 'simple';
  return <Section title="应用图标">
    <div className="app-icon-options" role="group" aria-label="应用图标" aria-busy={change.isPending || current.isFetching}>
      {appIcons.map(([icon, label, image]) => <button key={icon} type="button" className="app-icon-option" aria-pressed={selected === icon}
        disabled={!current.data?.canChange || change.isPending} onClick={() => { if (selected !== icon) change.mutate(icon); }}>
        <img src={asset(image)} alt="" width="48" height="48" /><span>{label}</span>
        {selected === icon && <Icon name="check" size={16} />}
      </button>)}
    </div>
    {current.isError || change.isError ? <p className="tiny muted" role="status">暂时无法更换应用图标，请重试。</p> :
      !native ? <p className="tiny muted">在手机 App 中切换桌面图标。</p> :
      current.data?.canChange === false && <p className="tiny muted">当前系统不支持更换桌面图标。</p>}
  </Section>;
}

export function Experiments({ liquidGlass, setLiquidGlass }: { liquidGlass: boolean; setLiquidGlass: (enabled: boolean) => void }) {
  const { autoCheckIn, mode, expired } = useModelContext();
  const [autoLuckyDraw, setAutoLuckyDraw] = useSetting('experiments.autoLuckyDraw', false);
  const [lastShown, setLastShown] = useSetting('experiments.luckyDrawLastShown', '');
  const [drawStatus, setDrawStatus] = useState('');
  const [energy, setEnergy] = useState<number | null>(null);
  const busy = useRef(false);
  const cloudReady = mode === 'cloud' && !expired && officialPage.available;
  const signedToday = autoCheckIn.status === '今日已签到';
  const note = mode === 'ha' ? '登录零跑账号后可使用自动签到。' : expired ? '请重新登录零跑账号。'
    : !autoCheckIn.available ? '请在手机 App 中使用自动签到。' : mode === 'demo' ? '演示账号模拟每日签到。'
    : '每天打开或返回 App 时，通过零跑官方页面为当前账号签到。';

  // 签到完成后展示官方「我的能量」当前数值，进入页面或回到前台时刷新。
  useEffect(() => {
    if (mode !== 'cloud' || expired || !signedToday) { setEnergy(null); return; }
    let live = true;
    const load = (force: boolean) => {
      void fetchMyEnergy(force).then(value => { if (live) setEnergy(value); })
        .catch(() => { if (live) setEnergy(null); });
    };
    load(true);
    const onVisible = () => { if (!document.hidden) load(false); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { live = false; document.removeEventListener('visibilitychange', onVisible); };
  }, [mode, expired, signedToday]);

  const runCheck = async (manual: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setDrawStatus('正在检查官方抽签机会…');
    try {
      const result = await checkLuckyDraw();
      const day = cloudDay(Date.now());
      if (result.hasChance) {
        const already = !manual && readSetting('experiments.luckyDrawLastShown', '') === day;
        if (already) {
          setDrawStatus(`今日已检查：连续签到 ${result.days} 天，${result.reason}。`);
          return;
        }
        setLastShown(day);
        setDrawStatus(`连续签到 ${result.days} 天，${result.reason}。`);
        const title = result.url === signInURL ? '每日签到' : '幸运大抽奖';
        // 官方页由原生插件注入登录身份（LMAccID/APPToken 等），直接以当前账号打开并尝试点击抽奖。
        void officialPage.open({ url: result.url, title, autoDraw: true }).catch(() => {
          setDrawStatus('检测到抽签机会，但官方页面打开失败，请稍后重试。');
        });
      } else {
        setDrawStatus(`今日无抽签机会（连续签到 ${result.days} 天，${result.reason}）。`);
      }
    } catch (error) {
      setDrawStatus(error instanceof Error && error.message === 'login'
        ? '请重新登录零跑账号。' : '暂时无法查询抽签机会，稍后重试。');
    } finally {
      busy.current = false;
    }
  };

  useEffect(() => {
    if (!autoLuckyDraw || !cloudReady) return;
    let live = true;
    const attempt = () => { if (live && !document.hidden) void runCheck(false); };
    attempt();
    const onVisible = () => { if (!document.hidden) attempt(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { live = false; document.removeEventListener('visibilitychange', onVisible); };
  }, [autoLuckyDraw, cloudReady]);

  // 每日自动签到完成后立即复查官方 7 天连签抽奖资格，有资格则打开官方幸运大抽奖页。
  useEffect(() => {
    if (autoLuckyDraw && cloudReady && autoCheckIn.status === '今日已签到') void runCheck(false);
  }, [autoCheckIn.status, autoLuckyDraw, cloudReady]);

  return <SettingsPage title="每日签到" className="experiment-page">
    <div className="list-card"><Row list icon="calendar" title="自动签到" right={<Switch label="自动签到" checked={autoCheckIn.enabled}
      disabled={!autoCheckIn.enabled && (!autoCheckIn.available || expired)} action={autoCheckIn.toggle} />} /></div>
    <p className="tiny muted" role="status">{autoCheckIn.status
      ? (mode === 'demo' ? '演示 · ' : '') + autoCheckIn.status
        + (signedToday && energy !== null ? ` · 当前能量${energy}` : '')
      : note}</p>
    <div className="list-card">
      <Row list icon="bolt" title="我的能量" disabled={!officialPage.available || expired}
        onClick={() => void officialPage.open({ url: myEnergyURL, title: '我的能量' })} />
      <Row list icon="trophy" title="签到后自动抽奖" right={<Switch label="签到后自动抽奖" checked={autoLuckyDraw}
        disabled={!cloudReady && !autoLuckyDraw} action={() => setAutoLuckyDraw(!autoLuckyDraw)} />} />
      <Row list icon="spark" title="立即检查抽签机会" disabled={!cloudReady} onClick={() => void runCheck(true)} />
    </div>
    <p className="tiny muted" role="status">{drawStatus || (!officialPage.available ? '我的能量与抽奖页仅支持 iOS 原生 App。' :
      '开启后，每日自动签到成功即核对官方连续 7 天抽奖资格；有资格时自动打开官方「幸运大抽奖」页并尝试点击一次抽奖。')}</p>
    {Capacitor.getPlatform() === 'web' && <>
      <div className="list-card"><Row list icon="spark" title="液态玻璃底栏" right={<Switch label="液态玻璃底栏" checked={liquidGlass}
        action={() => setLiquidGlass(!liquidGlass)} />} /></div>
      <p className="tiny muted">支持背景折射的浏览内核使用跟手折射，否则使用模糊动效。</p>
    </>}
  </SettingsPage>;
}

export function AppAppearance({ androidGlass, setAndroidGlass }: {
  androidGlass: boolean; setAndroidGlass: (enabled: boolean) => void;
}) {
  const { theme, setTheme, themeAccent, setThemeAccent, colorScheme } = useModelContext();
  const { iconsOnly, setIconsOnly } = useHomeTileButtons();
  return <SettingsPage title="应用外观" className="theme-page">
    <Section title="界面模式" className="app-theme-modes">
      <div role="group" aria-label="主题" className="theme-modes">
        {(['system', 'light', 'dark'] as ThemeMode[]).map(mode =>
          <button type="button" key={mode} aria-pressed={theme === mode} onClick={() => setTheme(mode)}>
            <span className={'theme-sample theme-' + mode} aria-hidden="true"><i /><i /><i /></span>{themeModes[mode]}
          </button>)}
      </div>
    </Section>
    <Section title="主题色">
      <div className="swatches theme-swatches" role="group" aria-label="主题色">
        {(Object.entries(themeAccents) as [ThemeAccent, typeof themeAccents[ThemeAccent]][]).map(([key, color]) =>
          <button key={key} type="button" className="swatch" aria-pressed={themeAccent === key} onClick={() => setThemeAccent(key)}>
            <i style={{ backgroundColor: color[colorScheme] }} /><span><Icon name="check" size={12} /></span><small>{color.name}</small>
          </button>)}
      </div>
    </Section>
    {Capacitor.getPlatform() === 'android' && <Section title="底部导航" className="android-nav-style">
      <Seg label="底栏样式" options={[[0, '轻量'], [1, '液态玻璃']]} current={androidGlass ? 1 : 0}
        choose={value => setAndroidGlass(value === 1)} />
    </Section>}
    <Section title="首页悬浮按钮">
      <Seg label="首页悬浮按钮" options={[['icon', '仅图标'], ['label', '图标与文字']]}
        current={iconsOnly ? 'icon' : 'label'} choose={style => setIconsOnly(style === 'icon')} />
    </Section>
    <AppIconSettings />
  </SettingsPage>;
}

function bytesLabel(bytes: number | undefined) {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  const n = bytes ? Math.max(0, Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)))) : 0;
  return (bytes / 1024 ** n).toFixed(n ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB'][n];
}

export function CachePage() {
  const client = useQueryClient();
  const [ask, setAsk] = useState(false);
  const usage = useQuery({ queryKey: ['settings', 'cache-size'], networkMode: 'always', retry: false,
    queryFn: async () => {
      const addresses = ['address', 'vehicle-region'].flatMap(segment =>
        client.getQueriesData({ queryKey: ['amap', segment] }).flatMap(([, data]) => data ?? []));
      const address = addresses.length ? new Blob([JSON.stringify(addresses)]).size : 0;
      const models = await cloud3DCacheBytes();
      return { address, models, total: models + address };
    } });
  const clear = useMutation({
    networkMode: 'always',
    onSettled: () => { setAsk(false); void usage.refetch(); },
    mutationFn: () => Promise.allSettled([clearCloud3DCache(client), clearAmapAddressCache(client)]),
  });
  const results = clear.data?.map((result, index) => {
    const label = index === 0 ? '车模缓存' : '地址查询缓存';
    return result.status === 'rejected' ? label + '未能完全清理，请重试。' :
      result.value ? '已清理' + label + '。' : '没有可清理的' + label + '。';
  });
  return <SettingsPage title="缓存管理" className="cache-settings">
    <Section title="可清理空间"><strong className="cache-bytes num">{usage.isLoading ? '正在检查…' : bytesLabel(usage.data?.total)}</strong></Section>
    <Section title="本地缓存">
      <dl className="settings-pairs">
        <div><dt>车辆模型<small>下载的车模文件</small></dt><dd>{bytesLabel(usage.data?.models)}</dd></div>
        <div><dt>地址查询<small>车辆位置和地址查询结果</small></dt><dd>{bytesLabel(usage.data?.address)}</dd></div>
      </dl>
      <p>{usage.isError ? '暂时无法测量缓存占用。' : '大小为估算值。'}清理后需要重新加载相应资源，车辆记录和个人设置会保留。</p>
      <button type="button" className="btn secondary" disabled={clear.isPending} onClick={() => setAsk(true)}>清理缓存</button>
      {results && <p role="status">{results.join(' ')}</p>}
    </Section>
    {ask && <Sheet title="清理缓存？" close={clear.isPending ? undefined : () => setAsk(false)}>
      <p className="confirm-desc">清理车模下载和地址查询缓存。</p>
      <SheetButtons cancel={() => setAsk(false)} label={clear.isPending ? '正在清理…' : '清理缓存'} disabled={clear.isPending} action={() => clear.mutate()} />
    </Sheet>}
  </SettingsPage>;
}

export function Mine({ showBack = true }: { showBack?: boolean }) {
  const m = useModelContext();
  const navigate = useNavigate();
  const { key } = useAmapKey();
  const [search] = useSearchParams();
  const [sheet, setSheet] = useState<'logout' | 'demo' | null>(null);
  const [note, setNote] = useState('');
  const close = () => { setSheet(null); setNote(''); };
  if (search.get('about') === '1') return <Navigate to={aboutPath} replace />;
  return <><AppBar title="我的" className="root-heading" back={showBack ? '/home' : undefined} />
    <div className="page settings-page mine-page">
    <AccountProfile key={m.profileScope} />
    <Section title="车辆">
      {m.vehicle && !m.expired ? <>
        <Row list icon="car" title="车辆管理" right={m.vehicles.length + ' 辆'} to="/vehicle-manage" keepOrigin />
        <Row list icon="palette" title="车辆外观" right={m.hasCustomPaint || m.simulated ? m.paint.name : '跟随车辆'} to="/appearance" keepOrigin />
      </> : <Row list icon="key" title="车辆授权" to="/vehicle-access" keepOrigin />}
      <Row list icon="calendar" title="每日签到" to="/mine/experiments" keepOrigin />
      {reservation.available && m.mode === 'cloud' && !m.expired && <Row list icon="calendar" title="预约维保" sub="零跑官方售后预约"
        onClick={() => void reservation.open().catch(() => m.setToast('无法打开预约维保，请重新登录零跑账号。'))} />}
      {officialPage.available && m.mode === 'cloud' && !m.expired && <Row list icon="listView" title="我的预约" sub="零跑官方预约记录"
        onClick={() => void officialPage.open({ url: myReservationsURL, title: '我的预约' })
          .catch(() => m.setToast('无法打开我的预约，请重新登录零跑账号。'))} />}
      {officialPage.available && m.mode === 'cloud' && !m.expired && <Row list icon="file" title="我的维保" sub="零跑官方维保记录"
        onClick={() => void officialPage.open({ url: myMaintenanceURL, title: '我的维保' })
          .catch(() => m.setToast('无法打开我的维保，请重新登录零跑账号。'))} />}
      {officialPage.available && m.mode === 'cloud' && !m.expired && <Row list icon="trophy" title="我的权益" sub="零跑官方权益"
        onClick={() => void officialPage.open({ url: myEquityURL, title: '我的权益' })
          .catch(() => m.setToast('无法打开我的权益，请重新登录零跑账号。'))} />}
      {m.mode === 'cloud' && !m.expired && <Row list icon="bell" title="消息通知" sub="零跑官方通知列表" to="/mine/notifications" keepOrigin />}
    </Section>
    <Section title="应用设置">
      <Row list icon="sun" title="应用外观" right={themeModes[m.theme]} to="/mine/appearance" keepOrigin />
      <Row list icon="layout" title={Capacitor.getPlatform() === 'ios' ? '桌面卡片与控制中心' : '桌面卡片与快捷方式'} to="/widgets?from=mine" keepOrigin />
      {Capacitor.getPlatform() === 'ios' && <Row list icon="layout" title="控制中心" to="/quick-controls" keepOrigin />}
      {Capacitor.getPlatform() === 'android' && <Row list icon="gear" title="快捷方式" to="/quick-controls" keepOrigin />}
      <Row list icon="map" title="高德地图 Key" right={key ? '已配置' : '未配置'} to="/amap" keepOrigin />
      <Row list icon="cache" title="缓存管理" to="/mine/cache" keepOrigin />
    </Section>
    <Section title="帮助与支持">
      <Row list icon="file" title="故障诊断与导出" to="/states" keepOrigin />
      <Row list icon="shield" title="隐私与免责声明" to="/mine/privacy" keepOrigin />
      <Row list icon="info" title="关于 零控" to={aboutPath} keepOrigin />
      <Row list icon="heart" title="赞赏作者" to="/mine/reward" keepOrigin />
      {m.demo && <Row list icon="climatePresets" title="演示情景" onClick={() => setSheet('demo')} />}
    </Section>
    <button type="button" className="logout-action" onClick={() => setSheet('logout')}>退出登录</button>
    <p className="tiny muted settings-footer">零控 是基于 零控 的非官方项目</p>
    {sheet === 'demo' && m.demo && <DemoSettings close={close} />}
    {sheet === 'logout' && <Sheet title="退出登录？" close={close}><p className="confirm-desc">退出后需重新登录。本机的记录与设置会保留。</p>
      <SheetButtons cancel={close} label="退出登录" action={() => { void m.logout().then(() => navigate('/login', { replace: true })).catch(() => setNote('退出失败，请重试。')); }} />{note && <p role="status">{note}</p>}</Sheet>}
  </div></>;
}

export function PrivacyPage() {
  return <SettingsPage title="隐私与免责声明" className="privacy-page">
    <Section title="免责声明">
      <p>你自愿使用 零控，请以车辆实际状态为准。因应用或第三方服务异常造成的损失，开发者不承担责任。因误操作或未核实车况造成的损失，由你承担相应责任。</p>
    </Section>
    <Section title="隐私说明">
      <p>应用经你授权读取车况，行程和充电记录保存在本机。使用位置服务时，相关服务商会收到必要的位置或查询信息。</p>
    </Section>
  </SettingsPage>;
}

export function AmapSettings() {
  return <SettingsPage title="高德地图 Key" className="amap-settings">
    <AmapKeyForm />
  </SettingsPage>;
}

export function OperationPin() {
  const { mode, operationScope } = useModelContext();
  if (mode === 'cloud' && operationScope) return <CloudOperationPin key={operationScope} scope={operationScope} />;
  if (mode === 'demo') return <DemoOperationPin />;
  return <><SettingsHeader title="车辆操作密码" back="/vehicle-manage" parent="车辆管理" /><div className="page no-nav settings-detail operation-page"><Hint>登录零跑账号并选择车辆后可设置。</Hint></div></>;
}

function PinStatus({ status }: { status: string }) {
  const { name } = useModelContext();
  return <div className="pin-status"><span><Icon name="shield" size={24} /></span>
    <div><strong>{name}</strong><small>{status}</small></div></div>;
}

function CloudOperationPin({ scope }: { scope: string }) {
  const qc = useQueryClient();
  const auth = useQuery({ queryKey: operationAuthKey(scope), queryFn: () => operationAuth(scope), staleTime: Infinity });
  const biometric = useQuery({ queryKey: biometricAvailabilityKey, queryFn: biometricsAvailable, staleTime: 0 });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const options = [
    ['reuse', '点击验证', '保存后，点「确认发送」即可。'],
    ['verify', '密码或者指纹面容验证', biometric.data ? '优先指纹或面容，失败后输入密码。' : '输入操作密码后发送。'],
    ['instant', '不二次确认', '保存后点按即发送，容易误触。'],
  ] as const;
  async function update(mode?: OperationMode) {
    setBusy(true);
    setNote('');
    try {
      const prefs = mode ? await setOperationAuth(scope, mode) : await forgetOperationPin(scope);
      qc.setQueryData(operationAuthKey(scope), prefs);
      if (!mode) setNote('已移除本机保存的操作密码。');
      else if (mode !== 'verify' && !prefs.saved) setNote('下次验证通过后加密保存操作密码。');
    } catch {
      void qc.invalidateQueries({ queryKey: operationAuthKey(scope) });
      setNote('无法更新本机控车设置，请重试。');
    } finally { setBusy(false); }
  }
  return <><SettingsHeader title="车辆操作密码" back="/vehicle-manage" parent="车辆管理" /><div className="page no-nav settings-detail operation-page">
    <PinStatus status={auth.isLoading ? '读取中…' : auth.isError ? '无法读取本机密码状态' : auth.data?.mode === 'verify' && auth.data.biometric && biometric.data ? '已启用指纹或面容验证' :
      auth.data?.saved || auth.data?.biometric ? '操作密码已加密保存' : '本机未保存操作密码'} />
    <Section title="发送前验证">
      {options.map(([mode, title, detail]) => <button type="button" className={'source-opt' + (auth.data?.mode === mode ? ' on' : '')} key={mode}
        aria-pressed={auth.data?.mode === mode} disabled={busy || auth.isLoading}
        onClick={() => void update(mode)}><Icon name={mode === 'instant' ? 'bolt' : mode === 'verify' ? (biometric.data ? 'fingerprint' : 'key') : 'check'} size={21} />
          <span className="so-body"><b>{title}</b><small className={mode === 'instant' ? 'operation-warning' : undefined}>{detail}</small></span>
          <span className="radio" /></button>)}
      {(auth.data?.saved || auth.data?.biometric) && <button className="btn ghost sm forget-pin" disabled={busy} onClick={() => void update()}>移除本机密码</button>}
      {note && <p role="status" className="tiny muted">{note}</p>}
    </Section>
  </div></>;
}

function DemoOperationPin() {
  const navigate = useNavigate();
  const { vehicleId } = useModelContext();
  const key = 'operation-pin:' + vehicleId;
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => { void secureGet(key).then(x => setSaved(!!x)).catch(() => {}); }, [key]);
  async function save() {
    if (!/^\d{4}$/.test(pin) || pin !== again) { setNote('请输入两次一致的 4 位操作密码。'); return; }
    try {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const data = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
      const proof = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 180_000, hash: 'SHA-256' }, data, 256);
      await secureSet(key, { salt: Array.from(salt), proof: Array.from(new Uint8Array(proof)) });
      setPin(''); setAgain(''); setSaved(true);
      setNote('操作密码已保存。');
    } catch { setNote('操作密码无法安全保存。'); }
  }
  return <SettingsPage title="车辆操作密码" back="/vehicle-manage" parent="车辆管理" className="operation-page">
    <PinStatus status={saved ? '操作密码已加密保存' : '尚未设置操作密码'} />
    <form className="pin-form" onSubmit={e => { e.preventDefault(); void save(); }}>
      <label>新密码<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} value={pin}
        onChange={e => setPin(e.target.value.replace(/\D/g, ''))} placeholder="4 位数字" aria-label="设置操作密码" /></label>
      <label>确认密码<input type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} value={again}
        onChange={e => setAgain(e.target.value.replace(/\D/g, ''))} placeholder="再次输入" aria-label="确认操作密码" /></label>
      <button className="btn accent" disabled={pin.length !== 4 || again.length !== 4}>{saved ? '更新操作密码' : '保存操作密码'}</button>
    </form>
    <p className="tiny muted">密码校验值仅存本机。模拟指令确认后直接发送。</p><p role="status">{note}</p>
    {saved && <button className="btn ghost" onClick={() => navigate('/vehicle-manage')}>完成</button>}
  </SettingsPage>;
}

const backgroundBrands = {
  xiaomi: { label: '小米 / Redmi / POCO', path: '在设置中搜索「自启动」，并在 零控 的应用电池设置中选择「无限制」。' },
  huawei: { label: '华为 / 荣耀', path: '在设置中搜索「应用启动管理」，打开 零控 的自动启动与后台活动设置。' },
  oppo: { label: 'OPPO / 一加 / realme', path: '在设置中搜索「自启动」或「应用耗电管理」，检查 零控 的后台运行权限。' },
  vivo: { label: 'vivo / iQOO', path: '在设置或 i 管家中搜索「自启动」，并检查 零控 的后台耗电管理。' },
  samsung: { label: '三星', path: '在设置中搜索「后台使用限制」，将 零控 加入「永不自动休眠的应用」。' },
  native: { label: '其他 Android', path: '在 零控 的应用信息中打开电池设置，检查后台使用权限。' },
} as const;
type BackgroundBrand = keyof typeof backgroundBrands;
function detectedBackgroundBrand(check: AndroidBackgroundCheck | undefined): BackgroundBrand {
  const device = `${check?.manufacturer ?? ''} ${check?.brand ?? ''}`.toLowerCase();
  if (/xiaomi|redmi|poco/.test(device)) return 'xiaomi';
  if (/huawei|honor/.test(device)) return 'huawei';
  if (/oppo|oneplus|realme/.test(device)) return 'oppo';
  if (/vivo|iqoo/.test(device)) return 'vivo';
  if (/samsung/.test(device)) return 'samsung';
  return 'native';
}

function CheckPill({ positive, labels }: { positive: boolean | null | undefined; labels: [string, string] }) {
  return <span className={'pill' + (positive == null ? '' : positive ? ' green' : ' warn')}>
    {positive == null ? '无法读取' : labels[positive ? 0 : 1]}
  </span>;
}

export function BackgroundGuide() {
  const { phoneRecordingAvailable } = useModelContext();
  if (!phoneRecordingAvailable) return <><AppBar title="后台记录设置" back="/records-source" returnToOrigin /><div className="page no-nav">
    <Hint>{harmonyPhoneRecordingIssue}</Hint>
    <ChildPageLink className="btn secondary" to="/ha">连接 Home Assistant</ChildPageLink>
  </div></>;
  return Capacitor.getPlatform() === 'ios' ? <IOSBackgroundGuide /> : <BackgroundRecorderGuide />;
}

function IOSBackgroundGuide() {
  const m = useModelContext();
  return <><AppBar title="后台记录设置" back="/records-source" returnToOrigin /><div className="page no-nav">
    <Section title="iPhone 记录方式">
      {supportsManualTrips() ? <><p>选择「App 后台记录」或「App 后台记录 + HA 同步」会向 iOS 申请后台记录。运行时间由系统决定。中断前的采样会保存在本机，可在数据源、行程或充电页点「继续记录」。</p>
        <p>后台记录运行时，可在锁定屏幕查看进度，或长按灵动岛展开。停车等候下一次行程或充电时，实时活动也可能继续显示。点「结束记录」会同时停止手机后台采样。</p>
        <Row icon="route" title="前往行程记录" to="/records?tab=trips" /></> : <><p>打开 零控 并保持在前台时，手机可以采集车辆上报。锁屏或切换 App 后，iOS 可能挂起采样。</p>
      <p className="small muted">iOS 没有为车况轮询提供永久常驻开关。</p></>}
    </Section>
    <Section title="锁屏期间持续记录">
      <p>在持续运行的 Home Assistant 中配置零跑车辆集成，并启用历史记录。然后在 零控 连接 Home Assistant，在「记录与数据源」选择「HA 同步」或「App 后台记录 + HA 同步」。</p>
      <Row icon="server" title={m.ha.connected && !m.ha.expired ? '管理 Home Assistant 连接' : '连接 Home Assistant'} to="/ha" keepOrigin />
      <Row icon="route" title="选择记录数据源" to="/records-source" keepOrigin />
    </Section>
  </div></>;
}

function BackgroundRecorderGuide() {
  const m = useModelContext();
  const [brand, setBrand] = useSetting<BackgroundBrand | 'auto'>('backgroundBrandOverride', 'auto');
  const [note, setNote] = useState('');
  const supported = m.background.supported;
  const check = useQuery({ queryKey: ['android-background-check'], enabled: supported,
    queryFn: () => nativeSettings.checkBackground(), retry: false, refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const { refetch } = check;
  useEffect(() => { if (supported) void refetch({ cancelRefetch: false }); }, [m.background.active, refetch, supported]);
  const status = check.isError ? undefined : check.data;
  const detected = detectedBackgroundBrand(status);
  const guide = backgroundBrands[brand === 'auto' ? detected : brand] ?? backgroundBrands[detected];
  const running = status?.recording;
  async function open(target: string) {
    setNote('');
    try { await nativeSettings.open({ target }); }
    catch { setNote('请在系统设置中打开 零控 的权限页。'); }
  }
  return <><AppBar title="后台常驻设置" back="/records-source" returnToOrigin sub={status ? `${status.brand} · Android ${status.release}` : undefined} /><div className="page no-nav">
    <Hint>App 后台记录通过零跑云查询车辆车况。轨迹使用车辆上报的位置，需要车辆定位授权。</Hint>
    {supported && <>
      <Section className="background-check" title="后台检查">
        <div className="background-lock-note"><Icon name="lock" size={18} />
          <div><strong>在最近任务中锁住 零控</strong>
            <p>打开手机的最近任务，长按 零控 卡片或点卡片菜单。若有「锁定」或「保持打开」，请选中它，减少一键清理打断后台记录的情况。</p></div>
        </div>
        <Row icon="refresh" title="后台轮询服务" right={<CheckPill positive={running} labels={['运行中', '未运行']} />}
          sub={m.background.lastPollAt ? '最近原生查询成功 ' + stamp(m.background.lastPollAt) : undefined} />
        {status?.recordingType && <Row icon="info" title="前台服务类型" right={status.recordingType} />}
        <Row icon="clock" title="最近本机车况采样" right={stamp(m.cloudRecords.frames.at(-1)?.at)} />
        {m.cloudRecords.issue && <Hint kind="warn">{m.cloudRecords.issue}</Hint>}
        <Row icon="bell" title="记录通知" onClick={() => void open('notifications')}
          right={<CheckPill positive={status?.notifications} labels={['已允许', '已关闭']} />} />
        <Row icon="battery" title="电池优化" onClick={() => void open('battery')}
          right={<CheckPill positive={status?.batteryUnrestricted} labels={['已豁免', '优化中']} />} />
        <Row icon="power" title="后台限制" onClick={() => void open('app')}
          right={<CheckPill positive={status?.backgroundRestricted == null ? undefined : !status.backgroundRestricted} labels={['未限制', '已限制']} />} />
        <Row icon="battery" title="系统省电模式" right={<CheckPill positive={status ? !status.powerSave : undefined} labels={['已关闭', '已开启']} />} />
        <button type="button" className="btn secondary sm" disabled={check.isFetching} onClick={() => void refetch()}>
          {check.isFetching ? '正在检查…' : '重新检查'}
        </button>
        {check.isError && <Hint kind="warn">无法读取系统状态。可打开对应设置手动核对。</Hint>}
      </Section>
      {status?.recordingType === 'specialUse' && <Section title="持续记录">
        <p>划掉最近任务后，手机会继续记录。点常驻通知中的「停止后台记录」可随时结束。系统清理应用或网络中断时，采样可能出现缺口。</p>
      </Section>}
      {status && status.sdk >= 35 && status.recordingType === 'dataSync' && <Section title="后台记录时限">
        <p>Android 15 及以上允许 零控 在 24 小时内累计运行后台数据同步服务 6 小时。停车时，只要服务还在运行，也会计时。打开 App 回到前台后，系统会重置这项额度。</p>
        <p>达到上限时，手机会暂停采样并发送「打开并继续记录」通知。点通知或直接打开 零控，都会按当前车辆和记录设置自动续录。暂停期间的车况可能漏记。</p>
        <Row icon="bell" title="到时提醒" onClick={() => void open('timeout-notifications')}
          sub="主动停止记录时不会提醒。关闭通知后，可自行打开 App 续录。"
          right={<CheckPill positive={status?.timeoutNotifications} labels={['已允许', '已关闭']} />} />
      </Section>}
      <Section title="应用自启动">
        <Picker className="setting-select" aria-label="手机品牌" value={brand} onValue={v => setBrand(v as BackgroundBrand | 'auto')}>
          <option value="auto">{status ? `自动识别 · ${backgroundBrands[detected].label}` : '自动识别'}</option>
          {Object.entries(backgroundBrands).map(([key, item]) => <option value={key} key={key}>{item.label}</option>)}
        </Picker>
        <p className="small muted">厂商的自启动开关需手动核对。{guide.path}</p>
        <button type="button" className="btn secondary sm" onClick={() => void open('app')}>打开应用设置</button>
      </Section>
    </>}
    {!supported && <Hint>此平台在应用前台时采集车况。需要持续记录时，可使用 HA 同步。</Hint>}
    {m.mode !== 'cloud' ? <Link className="btn accent" to="/login">登录零跑账号</Link> :
      supported && <>
        <button className={'btn ' + (m.background.active ? 'ghost' : 'accent')}
          disabled={m.background.busy || !m.usesPhone || !m.canSee('mileage')}
          onClick={() => { setNote(''); void m.background.setActive(!m.background.active); }}>
          {m.background.active ? '停止后台记录' : '开始后台记录'}
        </button>
        <p role="status" className="tiny muted">{note || m.background.notice}</p>
      </>}
  </div></>;
}

function DemoSettings({ close }: { close: () => void }) {
  const m = useModelContext();
  const plug = useDemoPlug();
  return <Sheet title="演示情景" close={close} showClose className="demo-settings-sheet">
      <label className="mapping-row"><span>数据状态</span>
      <Picker aria-label="数据状态" value={m.debug.scenario} onValue={v => { const scenario = v as typeof m.debug.scenario; m.setDebug(s => ({ ...s, scenario })); }}>
        <option value="normal">正常</option><option value="stale">过期</option><option value="offline">断网</option><option value="pending">待确认</option></Picker></label>
      <label className="mapping-row"><span>账号</span><Picker aria-label="账号情景" value={m.debug.account} onValue={v => { const account = v as typeof m.debug.account; m.setDebug(s => ({ ...s, account })); }}>
        <option value="normal">正常</option><option value="expired">会话失效</option><option value="empty">无授权车辆</option></Picker></label>
      <label className="mapping-row"><span>能源类型</span><Picker aria-label="能源类型" value={m.debug.powertrain} onValue={v => { const powertrain = v as typeof m.debug.powertrain; m.setDebug(s => ({ ...s, powertrain })); }}>
        <option value="bev">纯电</option><option value="reev">增程</option></Picker></label>
      <label className="mapping-row"><span>充电状态</span><Picker aria-label="充电情景" value={plug.state} onValue={plug.choose}>
        {plug.states.map(state => <option key={state} value={state}>{demoPlugLabels[state]}</option>)}</Picker></label>
      <div className="mapping-row"><span>行驶状态</span><div className="demo-driving"><span>{m.debug.driving ? '行驶中' : '已驻车'}</span>
        <Switch label="模拟行驶" checked={m.debug.driving} action={() => m.setDebug(s => ({ ...s, driving: !s.driving }))} /></div></div>
      <div className="mapping-row"><span>模拟有更新版本</span>
        <Switch label="模拟有更新版本" checked={m.debug.updateAvailable} action={() => m.setDebug(s => ({ ...s, updateAvailable: !s.updateAvailable }))} /></div>
      <fieldset className="debug-grants"><legend>共享权限</legend><label><input type="checkbox" checked disabled />基础授权 · 解锁、闭锁</label>
        {([['control', '车辆控制'], ['location', '车辆定位'], ['mileage', '里程能耗']] as const).map(([key, label]) => <label key={key}>
          <input type="checkbox" checked={m.debug.grants[key]} onChange={e => m.setDebug(state => ({ ...state, grants: { ...state.grants, [key]: e.target.checked } }))} />{label}
        </label>)}</fieldset>
    <button type="button" className="btn secondary" onClick={close}>完成</button>
  </Sheet>;
}

export function StateIdentitySettings() {
  const m = useModelContext();
  return <><AppBar title="车况读取身份" back="/states" /><div className="page no-nav settings-page">
    {m.mode === 'cloud' && m.vehicle && !m.expired
      ? <StateIdentityChoice key={m.operationScope} />
      : <Hint>登录零跑账号并选择车辆后可设置读取身份。</Hint>}
  </div></>;
}

function StateIdentityChoice() {
  const { cloudDiagnostics, vehicle } = useModelContext();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const choose = async (next: StateIdentity) => {
    if (busy || next === cloudDiagnostics.identity) return;
    setBusy(true);
    setNotice('');
    try { setNotice(await cloudDiagnostics.changeStateIdentity(next)); }
    catch { setNotice('未能完成设置，请重试。'); }
    finally { setBusy(false); }
  };
  return <Section title={vehicle?.nickname || '当前车辆'}>
    <p>默认使用登录账号身份。如果车辆已授权但读取车况失败，可切换到车辆服务身份。切换后会立即刷新这辆车的车况。</p>
    <Seg label="车况读取身份" current={cloudDiagnostics.identity ?? defaultStateIdentity}
      options={Object.entries(stateIdentityLabels) as [StateIdentity, string][]} choose={choose}
      disabled={busy || (!cloudDiagnostics.identity && !cloudDiagnostics.identityLoadFailed)} />
    <p className="tiny muted" role="status">{busy ? '正在保存并读取车况…' : notice ||
      (cloudDiagnostics.identityLoadFailed ? '读取本机设置失败，可重新选择。' : '')}</p>
  </Section>;
}

export function States() {
  const refreshing = useVehicleRefreshing();
  const m = useModelContext();
  const [platform, setPlatform] = useState(Capacitor.getPlatform() + ' · ' + __LEAPMORE_VERSION__);
  const helpOpen = useSavedPageView()?.folds['diagnostic-help'] ?? !!(m.ha.error || m.expired || m.ha.expired);
  useEffect(() => { if (Capacitor.isNativePlatform()) void App.getInfo().then(info => setPlatform(Capacitor.getPlatform() + ' · ' + info.version)).catch(() => {}); }, []);
  return <><SettingsHeader title="故障诊断与导出" back={!m.mode || m.expired ? "/login" : !m.vehicle ? "/vehicles" : "/mine"}
    parent={!m.mode || m.expired ? '登录' : !m.vehicle ? '车辆' : '我的'} /><div className="page no-nav settings-page settings-detail diagnostics-page">
    <Diagnostics platform={platform} key={JSON.stringify([m.profileScope, m.cloudKey])} />
    <div className="card diagnostic-folds">
      <details className="diagnostic-fold" data-page-fold="diagnostic-help" open={helpOpen}>
        <summary>常见问题与处理<Icon name="chevrond" size={16} /></summary>
        <div className="diagnostic-fold-body diagnostic-help">
          <div><strong>车况未更新</strong><p>{m.ha.error || '车况为手动刷新：打开 App 不会自动查询车辆，页面显示上次刷新时的车况。如需最新状态，请点「刷新车况」。'}</p>
            <button className="link" disabled={refreshing} onClick={() => void m.refresh(true)}>刷新车况</button></div>
          <div><strong>会话失效</strong><p>自动续期失败时，需要重新授权。</p>
            <Link className="link" to={m.ha.expired || m.mode === 'ha' ? '/ha' : '/login'}>重新登录</Link></div>
          <div><strong>功能或数据缺失</strong><p>共享权限、车辆状态和车型能力会影响可用功能。缺失字段显示「—」。</p>
            <ChildPageLink className="link" to="/vehicle-access">查看车辆授权</ChildPageLink></div>
          <div><strong>操作结果待确认</strong><p>车端尚未返回回执，可刷新车况核对结果。</p></div>
        </div>
      </details>
    </div>
  </div></>;
}
