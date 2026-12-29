import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { App as NativeApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { useSystemBars } from './platform/useSystemBars';
import { focusManager } from '@tanstack/react-query';
import { Navigate, Route, Routes, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { VehicleEnergy } from './features/account/VehicleEnergy';
import { Login, Subaccount, VehicleAccess, VehicleList, VehicleName } from './features/account/pages';
import { ChargingPage, ClimatePage, DrivingLock } from './features/vehicle/pages';
import { LocationPage } from './features/vehicle/Location';
import { VehicleSurfaces } from './features/appearance/VehicleSurfaces';
import { useVehicleScene, VehicleVisualProvider } from './features/appearance/VehicleModel';
import { ChargeDetail, RecordsSource, TripDetail } from './features/records/pages';
import { ParkedDrains } from './features/records/ParkedDrains';
import { RecordSurfaces } from './features/records/RecordSurfaces';
import { EnergyPage } from './features/records/Energy';
import { HAConnect } from './features/records/HA';
import { RewardPage } from './features/settings/RewardSheet';
import { AccountProfile } from './features/settings/AccountProfile';
import { AboutPage, AppUpdateNotice, AppUpdateProvider } from './features/settings/AppUpdates';
import { AmapSettings, AppAppearance, BackgroundGuide, CachePage, Experiments, Mine, PrivacyPage, OperationPin, StateIdentitySettings, States } from './features/settings/pages';
import { NotificationsPage } from './features/settings/NotificationsPage';
import { PublishWidget, WidgetAction, WidgetControl, WidgetPreview } from './features/vehicle/Widgets';
import { CommandProvider, useCommands } from './features/vehicle/commands';
import { PublishQuickControls, QuickAction, QuickControlSettings } from './features/vehicle/QuickControls';
import { VehicleControl } from './features/vehicle/VehicleControl';
import { CabinRemotePage } from './features/vehicle/ProximityPage';
import { SentryCheck } from './features/vehicle/useLiveSentry';
import { ControlsProvider } from './features/vehicle/controls';
import { useModelContext, useNotice } from './features/context';
import { useSetting } from './data/preferences';
import { IosTabBar, SlidingSelector } from './ui/SlidingSelector';
import { usePageScroll } from './ui/usePageScroll';
import { restorePageScroll, useSavedPageView } from './ui/pageNavigation';
import { useSwipeBack } from './ui/useSwipeBack';
import { tabSwipeRouteKey, useTabSwipe } from './ui/useTabSwipe';
import { Icon } from './ui/Icon';
import { Sheet, SheetButtons, useAndroidBack, useIosEdgeBack } from './ui/components';
import { widgetBridge } from './platform/widgets';
import type { WidgetControlRequest } from './platform/widgets';

const tabs = [
  ['/home', '车辆', 'carFill'], ['/records', '记录', 'routeFill'],
  ['/energy', '统计', 'statsFill'], ['/mine', '我的', 'userFill'],
] as const;
const recordTabRoute = ['/records?tab=trips', '/records?tab=charges', '/records?tab=parked', '/records?tab=health'] as const;
const tabLabels = tabs.map(([, label]) => label);
const tabIcons = tabs.map(([, , icon]) => <Icon key={icon} name={icon} size={23} />);
const mineRoutes = ['/mine', '/mine/appearance', '/mine/experiments', '/mine/profile', '/mine/privacy', '/mine/cache', '/mine/about', '/mine/reward', '/mine/notifications', '/amap'];
const watchSize = (callback: () => void) => {
  const list = matchMedia('(max-width: 340px)');
  list.addEventListener('change', callback);
  return () => list.removeEventListener('change', callback);
};
const compactSize = () => matchMedia('(max-width: 340px)').matches;

function NativeLinks() {
  const navigate = useNavigate();
  const latestNavigate = useRef(navigate);
  useLayoutEffect(() => { latestNavigate.current = navigate; }, [navigate]);
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() === 'openharmony') return;
    const listener = NativeApp.addListener('appStateChange', ({ isActive }) => focusManager.setFocused(isActive));
    return () => { focusManager.setFocused(undefined); void listener.then(x => x.remove()).catch(() => {}); };
  }, []);
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let receivedWidgetLink = false;
    let lastUrl = '', lastOpen = 0;
    const open = (url: string) => {
      const prefix = 'com.leapcontrol.app://widget/';
      if (!url.startsWith(prefix)) return;
      const now = Date.now();
      if (lastUrl === url && now - lastOpen < 400) return;
      lastUrl = url;
      lastOpen = now;
      // Older Android WebViews expose custom-scheme URLs as opaque paths.
      let intent: URL;
      try { intent = new URL('https://widget/' + url.slice(prefix.length)); } catch { return; }
      if (intent.pathname === '/quick' || intent.pathname === '/configure') {
        receivedWidgetLink = true;
        const path = intent.pathname === '/quick' ? '/quick-action' : '/quick-controls';
        latestNavigate.current(path + intent.search);
        return;
      }
      const action = intent.searchParams.get('action');
      if (intent.pathname === '/launcher') {
        receivedWidgetLink = true;
        // iOS getLaunchUrl retains the last URL across WebView reloads.
        const request = intent.searchParams.get('request');
        if (request && /^[\da-f-]{36}$/i.test(request)) {
          if (sessionStorage.getItem('leapmore.launcher.request') === request) return;
          sessionStorage.setItem('leapmore.launcher.request', request);
        }
        if (action === 'climate') latestNavigate.current('/climate');
        else if (action === 'walk') latestNavigate.current('/location', { state: { walkToCar: true } });
        else if (action === 'unlock' || action === 'find') latestNavigate.current('/widget-action?action=' + action);
        return;
      }
      if (intent.pathname !== '/action') return;
      receivedWidgetLink = true;
      if (action === 'location') latestNavigate.current('/location');
      else if (action && ['lock', 'climate', 'trunk', 'find'].includes(action)) latestNavigate.current('/widget-action?action=' + action);
      else latestNavigate.current('/home');
    };
    let stopPolling = () => {};
    if (['openharmony', 'ios'].includes(Capacitor.getPlatform())) {
      let running = false;
      const take = () => {
        if (document.hidden || running) return;
        running = true;
        void widgetBridge.take().then(({ action, target }) => {
          if (action && target) open('com.leapcontrol.app://widget/quick?' + new URLSearchParams({ action, target }));
          else if (action) open('com.leapcontrol.app://widget/action?action=' + encodeURIComponent(action));
        }).catch(() => {}).finally(() => { running = false; });
      };
      const timer = setInterval(take, 1250);
      document.addEventListener('visibilitychange', take);
      stopPolling = () => { clearInterval(timer); document.removeEventListener('visibilitychange', take); };
    }
    if (Capacitor.getPlatform() === 'openharmony') return stopPolling;
    const listener = NativeApp.addListener('appUrlOpen', e => open(e.url));
    // A cold start can arrive before this listener, including when another plugin listener registered first.
    let active = true;
    void listener.then(() => NativeApp.getLaunchUrl()).then(event => {
      if (active && !receivedWidgetLink && event?.url) open(event.url);
    }).catch(() => {});
    return () => { active = false; stopPolling(); void listener.then(x => x.remove()).catch(() => {}); };
  }, []);
  return null;
}

function SessionExpiredPrompt({ account }: { account: 'cloud' | 'ha' }) {
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  const ha = account === 'ha';
  return <Sheet title={ha ? 'Home Assistant 登录已失效' : '零跑账号登录已失效'} close={() => setDismissed(true)}>
    <p className="confirm-desc">{ha ? '重新授权后可以继续同步行程和充电记录。' : '请重新登录零跑账号，继续查看车况和使用车辆控制。'}</p>
    <SheetButtons cancelLabel="稍后" cancel={() => setDismissed(true)} label="重新登录" action={() => {
      setDismissed(true);
      navigate(ha ? '/ha' : '/login', { replace: true });
    }} />
  </Sheet>;
}

function ScreenNotice({ checkUpdates }: { checkUpdates: boolean }) {
  const { toast: message, undoRemoval } = useNotice();
  const { lockPending } = useCommands();
  const toast = message || (lockPending ? '车门指令已发送，车辆待确认' : '');
  return <>
    {checkUpdates && !toast && <AppUpdateNotice />}
    {toast && <div className={'toast app-toast' + (undoRemoval ? ' undo-toast' : '')} role="status">{toast}
      {undoRemoval && <button type="button" aria-label="撤销删除" onClick={undoRemoval}>撤销</button>}
    </div>}
  </>;
}

function Screen() {
  useIosEdgeBack();
  const m = useModelContext();
  const [experimentalGlass, setExperimentalGlass] = useSetting('experimentalLiquidGlass', false);
  const [androidGlass, setAndroidGlass] = useSetting('androidGlassNavigation', false);
  const platform = Capacitor.getPlatform();
  const liquidGlass = (platform === 'android' && androidGlass === true) || (platform === 'web' && experimentalGlass === true);
  const { command } = useCommands();
  const location = useLocation();
  const navigate = useNavigate();
  const path = location.pathname;
  const screen = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const scrollingPage = path === '/records' ? path + location.search : path;
  const savedView = useSavedPageView();
  const restoredTop = savedView?.top;
  const atHome = path === '/home';
  const atAppearance = path === '/appearance';
  const scene = useVehicleScene();
  const dark = m.colorScheme === 'dark';
  const nightSky = scene === 'night' || scene === 'aurora' || (atHome && dark);
  useSystemBars(platform, path, scene, dark, nightSky);
  const atEnergy = path === '/energy';
  const navigationHidden = usePageScroll(body, scrollingPage, {
    hideNavigation: path === '/records', rebound: !atHome, restoredTop, restoredHidden: savedView?.navigationHidden,
  });
  const compact = useSyncExternalStore(watchSize, compactSize);
  const tab = tabs.findIndex(t => t[0] === path);
  const preview = import.meta.env.DEV && new URLSearchParams(location.search).has('preview') && path === '/widgets';
  const authRoutes = ['/welcome', '/login', '/login/code', '/subaccount', '/ha'];
  const navigation = useNavigationType();
  // The SMS step can leave a phone-entry page in browser history. Never
  // mount that form on back/restore once the user has entered a vehicle.
  const staleLogin = navigation === 'POP' && m.booted && m.mode && m.vehicle && !m.expired &&
    ['/welcome', '/login', '/login/code', '/subaccount'].includes(path);
  const publicRoutes = [...authRoutes, '/vehicle-access', '/states'];
  const main = m.booted && !m.expired && m.vehicle && tab >= 0;
  useAndroidBack(!!main);
  const diagnosticViewer = path === '/states' && new URLSearchParams(location.search).get('check') === '3d';
  const homeKey = m.booted && !m.expired && m.mode && m.vehicle ? JSON.stringify([m.mode, m.cloudKey, m.vehicle.id]) : '';
  const hasRecordTabs = m.canSee('mileage');
  const snapshotScope = JSON.stringify([homeKey, m.profileScope, m.theme, m.themeAccent,
    m.canSee('control'), m.canSee('location'), hasRecordTabs, m.tripScope]);
  const recordTab = new URLSearchParams(location.search).get('tab');
  const recordTabIndex = recordTab === 'health' ? 3 : recordTab === 'parked' ? 2 : recordTab === 'charges' ? 1 : 0;
  const atRecords = path === '/records' && recordTab !== 'cost';
  const recordKey = JSON.stringify([homeKey, m.profileScope, m.tripScope, m.source, hasRecordTabs, m.canSee('location')]);
  // 记录页四 tab 顺序：行程(0) → 充电(1) → 驻车(2) → 电池温度(3)；两端接主导航（车辆/统计）。
  const neighbor = (direction: -1 | 1) => {
    if (!main) return;
    if (path === '/records' && hasRecordTabs) {
      const next = recordTabIndex + direction;
      if (next >= 0 && next < recordTabRoute.length) return recordTabRoute[next];
    }
    const mainNeighbor = tabs[tab + direction]?.[0];
    if (path === '/records' && hasRecordTabs) return mainNeighbor;
    return mainNeighbor === '/records' && direction === -1 && hasRecordTabs ? recordTabRoute[recordTabRoute.length - 1] : mainNeighbor;
  };
  const tabRoute = tabSwipeRouteKey(path + location.search);
  const previousPage = neighbor(-1), nextPage = neighbor(1);
  const navIndex = (route: string | undefined) => tabs.findIndex(([path]) => path === route?.split('?')[0]);
  const [recordPreview, setRecordPreview] = useState<{ container: HTMLElement; tab: 0 | 1 | 2 | 3 }>();
  const mountRecordPreview = useCallback((route: string, container: HTMLElement) => {
    const index = (recordTabRoute as readonly string[]).indexOf(route);
    if (index < 0) return;
    setRecordPreview({ container, tab: index as 0 | 1 | 2 | 3 });
    return () => setRecordPreview(current => current?.container === container ? undefined : current);
  }, []);
  const tabSwipe = useTabSwipe(body, tabRoute, snapshotScope,
    [previousPage, nextPage], next => navigate(next, { replace: true }), [tab, navIndex(previousPage), navIndex(nextPage)],
    path === '/records' && hasRecordTabs ? mountRecordPreview : undefined);
  const swipeBack = !main;
  useSwipeBack(screen, body, path + location.search, snapshotScope, swipeBack);
  const expiredAccount = m.expired ? 'cloud' :
    m.ha.connected && m.ha.expired && (m.mode === 'ha' || m.mode === 'cloud' && m.usesHA) ? 'ha' : null;
  const energyKey = homeKey && (m.mode === 'ha' ? JSON.stringify([homeKey, m.ha.config?.url, m.ha.vin]) : homeKey);
  const [openedEnergy, setOpenedEnergy] = useState('');
  useEffect(() => { if (atEnergy || !energyKey) setOpenedEnergy(energyKey); }, [atEnergy, energyKey]);
  const energyScroll = useRef({ key: '', top: 0 });
  const scrollKey = atEnergy ? energyKey : '';
  const previousTab = useRef(-1);
  useLayoutEffect(() => {
    const from = previousTab.current;
    previousTab.current = main ? tab : -1;
    // A swipe already animates the arriving page. Android also re-rasterizes
    // the entire scrolling WebView when its root gains a transient transform.
    if (platform === 'android' || screen.current?.classList.contains('tab-swipe-active')) return;
    if (!main || from < 0 || from === tab || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const entry = body.current?.animate?.([
      { opacity: .88, transform: `translateX(${tab > from ? 8 : -8}px)` },
      { opacity: 1, transform: 'translateX(0)' },
    ], { duration: 170, easing: 'cubic-bezier(.23, 1, .32, 1)' });
    return () => entry?.cancel();
  }, [main, tab, platform]);
  const focus = useRef(path);
  useLayoutEffect(() => {
    const viewport = body.current;
    if (!viewport) return;
    if (focus.current !== path && !document.activeElement?.closest('.tabbar')) viewport.focus({ preventScroll: true });
    focus.current = path;
    return restorePageScroll(viewport, restoredTop ?? (scrollKey && energyScroll.current.key === scrollKey ? energyScroll.current.top : 0));
  }, [path, scrollingPage, scrollKey, restoredTop]);
  // Keep the detail map mounted only on the direct return to the same vehicle's home.
  const [openedLocation, setOpenedLocation] = useState('');
  const atLocation = path === '/location';
  useEffect(() => {
    if (atLocation) setOpenedLocation(homeKey);
    else if (!atHome || homeKey !== openedLocation) setOpenedLocation('');
  }, [atHome, atLocation, homeKey, openedLocation]);
  const [openedVehicle, setOpenedVehicle] = useState('');
  const vehicleView = atHome ? 'home' : atAppearance ? 'appearance' : null;
  useEffect(() => {
    if (diagnosticViewer) setOpenedVehicle('');
    else if (vehicleView || !homeKey) setOpenedVehicle(homeKey);
  }, [vehicleView, homeKey, diagnosticViewer]);

  function changeTab(index: number) {
    if (index !== tab) navigate(tabs[index][0], { replace: true });
  }
  return <div ref={screen} data-route={path.split('/')[1]} data-nav-concealed={navigationHidden || undefined}
    className={'screen app-screen' + (compact ? ' compact' : '') + (path === '/home' ? ' home-screen bg-sky' : '') + (main ? ' with-nav' : '') + (swipeBack ? ' swipe-back-enabled' : '')}>
    <div className="view app-view" ref={body} tabIndex={-1} {...tabSwipe} onScroll={atEnergy ? event => {
      energyScroll.current = { key: energyKey, top: event.currentTarget.scrollTop };
    } : undefined}>
      <div className={'app-scroll-content' + (atAppearance ? ' appearance-scroll-content' : path === '/climate' ? ' climate-scroll-content' : '')}>
      {homeKey && !diagnosticViewer && (vehicleView || openedVehicle === homeKey) && <VehicleSurfaces key={'vehicle:' + homeKey} view={vehicleView} nightSky={nightSky} />}
      {homeKey && (atLocation || atHome && openedLocation === homeKey) &&
        <LocationPage key={'location:' + homeKey} active={atLocation} />}
      {!m.booted ? <Routes>
        <Route path="/trips/:id" element={<TripDetail restoringSession />} />
        <Route path="/charges/:id" element={<ChargeDetail restoringSession />} />
        <Route path="*" element={<p className="loading">正在读取会话…</p>} />
      </Routes> :
      staleLogin ? <Navigate to="/home" replace /> :
      !m.mode && !publicRoutes.includes(path) && !preview ? <Navigate to="/welcome" replace /> :
      m.expired && !['/login', '/login/code', '/subaccount', '/vehicle-access', '/vehicles', '/states', ...mineRoutes].includes(path) ? <Navigate to="/login" replace /> :
      m.mode && !m.vehicle && ![...publicRoutes, '/vehicles', '/states', '/quick-action', '/quick-controls', ...mineRoutes].includes(path) ? <Navigate to="/vehicles" replace /> :
      <Routes>
        <Route path="/" element={<Navigate to={m.vehicle ? '/home' : '/vehicles'} replace />} />
        <Route path="/welcome" element={<Login />} />
        <Route path="/login" element={<Login />}><Route path="code" /></Route>
        <Route path="/subaccount" element={<Subaccount />} />
        <Route path="/vehicles" element={<VehicleList />} />
        <Route path="/vehicle-access" element={<VehicleAccess />} />
        <Route path="/home" element={null} />
        <Route path="/control" element={<VehicleControl />} />
        <Route path="/control/remote" element={<CabinRemotePage />} />
        <Route path="/control/:feature" element={<Navigate to="/control" replace />} />
        <Route path="/climate" element={<ClimatePage key={m.vehicleId} />} />
        <Route path="/charging" element={<ChargingPage key={m.vehicleId} />} />
        <Route path="/location" element={null} />
        <Route path="/appearance" element={null} />
        <Route path="/driving-lock" element={<DrivingLock />} />
        <Route path="/records" element={recordTab === 'cost' ? <Navigate to="/energy?section=cost" replace /> : null} />
        <Route path="/trips/:id" element={<TripDetail />} />
        <Route path="/charges/:id" element={<ChargeDetail />} />
        <Route path="/records-source" element={<RecordsSource />} />
        <Route path="/parked-drains" element={<ParkedDrains />} />
        <Route path="/energy" element={null} />
        <Route path="/ha" element={<HAConnect />} />
        <Route path="/ha-mapping" element={<Navigate to="/ha" replace />} />
        <Route path="/mine" element={<Mine showBack={!main} />} />
        <Route path="/mine/experiments" element={<Experiments liquidGlass={experimentalGlass} setLiquidGlass={setExperimentalGlass} />} />
        <Route path="/mine/profile" element={<AccountProfile key={m.profileScope} edit />} />
        <Route path="/mine/privacy" element={<PrivacyPage />} />
        <Route path="/mine/cache" element={<CachePage />} />
        <Route path="/mine/about" element={<AboutPage simulateUpdate={m.demo && m.debug.updateAvailable} />} />
        <Route path="/mine/reward" element={<RewardPage />} />
        <Route path="/mine/appearance" element={<AppAppearance androidGlass={androidGlass} setAndroidGlass={setAndroidGlass} />} />
        <Route path="/mine/notifications" element={<NotificationsPage />} />
        <Route path="/vehicle-manage/energy" element={<VehicleEnergy key={m.vehicleId} />} />
        <Route path="/vehicle-manage/nickname" element={<VehicleName key={m.vehicleId} />} />
        <Route path="/vehicle-manage" element={<VehicleList manage />} />
        <Route path="/operation-pin" element={<OperationPin />} />
        <Route path="/background-guide" element={<BackgroundGuide />} />
        <Route path="/amap" element={<AmapSettings />} />
        <Route path="/states" element={<States />} />
        <Route path="/states/identity" element={<StateIdentitySettings />} />
        <Route path="/widgets/*" element={<WidgetPreview />} />
        <Route path="/quick-controls" element={<QuickControlSettings />} />
        <Route path="/quick-action" element={<QuickAction key={location.key} />} />
        <Route path="/widget-action" element={<WidgetAction key={location.key} />} />
        <Route path="*" element={<Navigate to={m.vehicle ? '/home' : '/vehicles'} replace />} />
      </Routes>}
      {homeKey && <RecordSurfaces key={recordKey} active={atRecords ? recordTabIndex : undefined} preview={recordPreview} />}
      {energyKey && (atEnergy || openedEnergy === energyKey) && <EnergyPage key={'energy:' + energyKey} active={atEnergy} />}
      </div>
    </div>
    <SentryCheck allowed={!!main || (m.booted && path === '/control')} />
    <ScreenNotice checkUpdates={!!main && (atHome || path === '/mine') && !command && !expiredAccount} />
    {main && (platform === 'ios'
      ? <IosTabBar icons={tabIcons} selected={tab} dark={dark} concealed={navigationHidden} change={changeTab} />
      : <SlidingSelector nav liquidGlass={liquidGlass} concealed={navigationHidden} label="主导航" selected={tab} change={changeTab}
          dark={dark} optionLabels={tabLabels} options={tabIcons} />)}
    {m.booted && expiredAccount && <SessionExpiredPrompt key={expiredAccount === 'ha' ? 'ha:' + m.ha.config?.url : 'cloud:' + m.profileScope} account={expiredAccount} />}
  </div>;
}
export default function App({ widgetControl }: { widgetControl: WidgetControlRequest | null }) {
  if (widgetControl) return <CommandProvider onClose={widgetBridge.closeControl}><ControlsProvider>
    <WidgetControl request={widgetControl} />
  </ControlsProvider></CommandProvider>;
  return <CommandProvider><ControlsProvider><VehicleVisualProvider><NativeLinks /><PublishWidget /><PublishQuickControls /><AppUpdateProvider><Screen /></AppUpdateProvider></VehicleVisualProvider></ControlsProvider></CommandProvider>;
}
