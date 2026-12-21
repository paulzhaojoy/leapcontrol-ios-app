import { ParkingPhoto } from './ParkingPhoto';
import { DemoRoads } from './DemoRoads';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChildPageLink } from '../../ui/pageNavigation';
import { useModelContext } from '../context';
import { ControlNotice, useCommands } from './commands';
import { useVehicleControls } from './controls';
import { VehicleMap, type FavoriteMarker } from './AmapView';
import { AmapKeySheet, useAmapKey } from './AmapKey';
import { amapVehicleScope, openWalkingDirections, useAmapAddress } from './amapServices';
import { PlaceSearchSheet } from './PlaceSearchSheet';
import { favoriteIcon, favoriteIcons, type Favorite, type FavoriteIcon } from '../../data/preferences';
import { readSetting } from '../../data/localDatabase';
import { AppBar, Hint, Row, Section, Sheet, SheetButtons, stamp } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { mapPoint, resolveDestination } from './navigationDestination';

export { mapPoint } from './navigationDestination';
export function positionAge(model: Pick<ReturnType<typeof useModelContext>, 'simulated' | 'scenario'>, at: number | null | undefined) {
  if (!model.simulated) return at ? stamp(at) : '更新时间未知';
  return model.scenario === 'stale' ? '38 分钟前' : model.scenario === 'offline' ? '缓存位置' : '2 分钟前';
}

function DemoWalk({ close }: { close: () => void }) {
  const track = 'M60 116 87 104 100 124 114 149 133 154 209 122 226 115';
  return <Sheet title="步行到车" close={close} showClose className="parking-walk">
    <div className="parking-route" role="img" aria-label="从花木路步行到车辆的示意路线">
      <DemoRoads />
      <svg viewBox="0 0 354 198" aria-hidden="true">
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d={track} stroke="white" strokeWidth="8" />
          <path d={track} stroke="currentColor" strokeWidth="4" strokeDasharray="2 7" />
          <circle cx="60" cy="116" r="7" fill="currentColor" stroke="white" strokeWidth="3" />
        </g>
        <g fill="var(--text2)">
          <text x="250" y="65" fontSize="12">世纪公园</text>
          <text x="104" y="66" transform="rotate(-25 104 66)" fontSize="11">花木路</text>
        </g>
      </svg>
      <span><Icon name="car" size={20} /></span><small>示意地图</small>
    </div>
    <h3>步行约 4 分钟</h3>
    <p className="parking-description">约 280 米 · 花木路至世纪公园停车场</p>
    <p className="parking-note">模拟路线，未读取手机位置。实际出行请使用地图导航。</p>
    <button type="button" className="btn ink-button" onClick={close}>返回车辆位置</button>
  </Sheet>;
}

export function LocationPage({ active }: { active: boolean }) {
  const m = useModelContext();
  return <VehicleLocation active={active} key={JSON.stringify([m.profileScope, m.vehicleId, m.ha.config?.localScope, m.ha.vin])} />;
}

function VehicleLocation({ active }: { active: boolean }) {
  const m = useModelContext();
  const { find, reason } = useVehicleControls();
  const command = useCommands();
  const markers = useMemo(() => m.favorites.flatMap(place => place.locationPin ? [{ place, point: place.locationPin }] : []), [m.favorites]);
  const [target, setTarget] = useState<FavoriteMarker | 'vehicle'>();
  const map = useRef<HTMLDivElement>(null);
  const [configureKey, setConfigureKey] = useState(false);
  const [panel, setPanel] = useState<'walk' | 'photo'>();
  const navigationJob = useRef<AbortController | null>(null);
  const [loadingDestination, setLoadingDestination] = useState(false);
  const { key, appleMaps, ready } = useAmapKey();
  const resolving = useRef(new Map<Favorite, AbortController>());
  const lastRequest = useRef(0);
  const permitted = m.canSee('location');
  useEffect(() => {
    const jobs = resolving.current;
    return () => { jobs.forEach(job => job.abort()); jobs.clear(); };
  }, [key, appleMaps, permitted, active]);
  function setPin(fav: Favorite, point?: Favorite['locationPin']) {
    m.setFavorites(list => list.map(item => item === fav ? { ...item, locationPin: point } : item));
  }
  function returnToVehicle() {
    lastRequest.current++;
    setTarget('vehicle');
  }
  async function showFavorite(fav: Favorite, action: 'toggle' | 'focus') {
    const request = ++lastRequest.current;
    resolving.current.get(fav)?.abort();
    if (action === 'toggle' && fav.locationPin) { setPin(fav); setTarget(undefined); return; }
    const knownPoint = fav.locationPin ?? fav.point;
    if (!knownPoint && !key && !appleMaps) { setConfigureKey(true); return; }
    const job = new AbortController();
    resolving.current.set(fav, job);
    try {
      const { lat, lon } = knownPoint ?? await resolveDestination(fav, appleMaps ? undefined : key, undefined, job.signal);
      if (job.signal.aborted) return;
      if (action === 'toggle') setPin(fav, { lat, lon });
      // A slow geocode may still add its pin, but must not steal the camera.
      if (request !== lastRequest.current) return;
      setTarget(action === 'focus' ? { place: fav, point: { lat, lon } } : undefined);
      map.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    } catch {
      if (!job.signal.aborted) m.setToast('找不到这个地址，请重新选择地点。');
    } finally { if (resolving.current.get(fav) === job) resolving.current.delete(fav); }
  }
  useEffect(() => {
    setLoadingDestination(false);
    if (!active) { setConfigureKey(false); setPanel(undefined); }
    return () => { navigationJob.current?.abort(); navigationJob.current = null; };
  }, [permitted, key, appleMaps, active]);
  async function navigateTo(fav: Favorite) {
    const confirmation = { kind: 'navigation' as const, title: '发送导航到车机', description: fav.name + ' · ' + fav.address, icon: 'paperPlane' as const };
    if (m.simulated) { command.ask(confirmation); return; }
    if (!key && !appleMaps && !fav.point) { setConfigureKey(true); return; }
    if (navigationJob.current && !navigationJob.current.signal.aborted) return;
    const job = new AbortController();
    navigationJob.current = job;
    setLoadingDestination(true);
    try {
      const destination = await resolveDestination(fav, appleMaps ? undefined : key, m.vehicle?.abilities, job.signal);
      if (job.signal.aborted) return;
      command.ask({ ...confirmation, description: fav.name + ' · ' + destination.address, remote: { kind: 'navigation', destination } });
    } catch {
      if (!job.signal.aborted) m.setToast('无法解析常用地址，请检查地址和地图设置。');
    } finally {
      if (navigationJob.current === job) { navigationJob.current = null; setLoadingDestination(false); }
    }
  }
  const raw = permitted ? m.current.location : null;
  const point = raw && raw.coordinate !== 'unknown' ? mapPoint(raw) : null;
  const route = useLocation();
  const navigate = useNavigate();
  const walked = useRef<string>();
  function walkToCar() {
    if (!point) m.setToast('暂无车辆定位，请刷新车况。');
    else if (m.simulated) setPanel('walk');
    else void openWalkingDirections(point, '车辆位置', appleMaps).catch(() => m.setToast('暂时无法打开地图'));
  }
  useEffect(() => {
    if (!active || !route.state?.walkToCar || walked.current === route.key || !m.simulated && !ready) return;
    if (permitted && !point && m.mode === 'cloud' && !m.controlStateReady && m.scenario !== 'offline') return;
    walked.current = route.key;
    navigate('/location', { replace: true, state: null });
    if (permitted) walkToCar();
  });
  const formatted = raw ? raw.lat.toFixed(m.simulated ? 4 : 6) + ', ' + raw.lon.toFixed(m.simulated ? 4 : 6) : '暂无定位';
  const updated = raw ? positionAge(m, raw.at) : '';
  const addressResult = useAmapAddress(active && m.canResolveVehicleAddress ? point : null, !m.simulated, amapVehicleScope(m.profileScope, m.vehicle));
  const demoAddress = m.simulated && point;
  const addressLabel = demoAddress ? '上海市浦东新区花木路 · 精度约 15 米' : addressResult.data;
  return <>{active && <AppBar title="车辆位置" back="/home" returnToOrigin className="location-bar" />}<div hidden={!active} className="page no-nav location-page">
    {!permitted ? <div className="card grant-card"><div className="confirm-ic"><Icon name="locate" /></div><b>车辆定位未授权</b>
      <ChildPageLink className="link" to="/vehicle-access">查看车辆授权</ChildPageLink></div> :
      <>
        {active && <ControlNotice />}
        <div ref={map} className="card location-card location-map">
          {point ? <VehicleMap active={active} lat={point.lat} lon={point.lon} height="100%" name="车辆位置" favorites={markers}
            locationTarget={target} onLocateVehicle={returnToVehicle} illustrated={m.simulated} /> :
            <p className="location-map-empty">{raw ? '坐标系未知，暂无法在地图定位。' : '尚未读取到车辆定位。'}</p>}
        </div>
        {active && <><section className="location-position">
          <div className="parking-heading">
            <h2>{demoAddress ? '世纪公园' : addressLabel ? '车辆位置' : raw ? '坐标位置' : '暂无定位'}</h2>
            {m.current.driving && m.current.speedKmh != null ? <span>{Math.round(m.current.speedKmh)} km/h</span> : updated && <span>{updated}</span>}
          </div>
          <p className="parking-description">{addressLabel || (raw ? formatted : '等待车辆位置更新，可检查定位实体映射。')}</p>
          <div className="loc-actions">
            <button type="button" className="btn ink-button" disabled={!point || !m.simulated && !ready} onClick={walkToCar}><Icon name="route" size={19} />步行到车</button>
            <button type="button" className="btn secondary" disabled={!!reason('find')} onClick={find}><Icon name="carHorn" size={19} />鸣笛寻车</button>
            <button type="button" className="btn secondary" onClick={() => setPanel('photo')}><Icon name="camera" size={19} />驻车照片</button>
          </div>
        </section>
        {!key && !appleMaps && !m.simulated && <Hint>未配置高德 Key，当前位置仅显示坐标。<button className="link" onClick={() => setConfigureKey(true)}>去配置</button></Hint>}
        {addressResult.isError && <Hint kind="warn" icon="alert">地址解析失败，当前显示坐标。<button className="link" onClick={() => setConfigureKey(true)}>{appleMaps ? '地图设置' : '检查高德 Key'}</button></Hint>}
        <FavoriteAddresses blocked={loadingDestination || !!reason('navigation')} navigateTo={navigateTo}
          mapAvailable={!!point} showFavorite={showFavorite} changeIcon={(fav, icon) => {
            if (icon === fav.icon) return;
            resolving.current.get(fav)?.abort();
            const updated = { ...fav, icon };
            m.setFavorites(list => list.map(item => item === fav ? updated : item));
            if (target && target !== 'vehicle' && target.place === fav) setTarget({ ...target, place: updated });
          }} removeMarker={fav => {
            resolving.current.get(fav)?.abort();
            if (target && target !== 'vehicle' && target.place === fav) setTarget(undefined);
          }} />
        <details className="inline-details"><summary>定位说明</summary>
          <p>{raw && '坐标 ' + formatted + '。'}地库或弱信号时，请留意最近的定位时间。</p>
          {m.simulated && !key && <Hint>当前使用示意地图。<button className="link" onClick={() => setConfigureKey(true)}>去配置</button></Hint>}
        </details>
        {panel === 'photo' && <ParkingPhoto key={'photo:' + m.profileScope + ':' + m.vehicleId} close={() => setPanel(undefined)} />}
        {panel === 'walk' && m.simulated && <DemoWalk close={() => setPanel(undefined)} />}
        </>}
      </>}
    {active && configureKey && <AmapKeySheet close={() => setConfigureKey(false)} />}
  </div></>;
}

function IconPicker({ value, choose }: { value: FavoriteIcon; choose: (icon: FavoriteIcon) => void }) {
  return <div className="favorite-icons" role="group" aria-label="地址图标">
    {favoriteIcons.map(([id, label]) => <button type="button" key={id} aria-pressed={id === value} onClick={() => choose(id)}>
      <Icon name={id} size={23} />{label}
    </button>)}
  </div>;
}

function FavoriteAddresses({ blocked, navigateTo, mapAvailable, showFavorite, removeMarker, changeIcon }: {
  blocked: boolean; mapAvailable: boolean; navigateTo: (place: Favorite) => void;
  changeIcon: (place: Favorite, icon: FavoriteIcon) => void;
  showFavorite: (place: Favorite, action: 'toggle' | 'focus') => void; removeMarker: (place: Favorite) => void;
}) {
  const m = useModelContext();
  const [editing, setEditing] = useState(false);
  const [remove, setRemove] = useState<Favorite>();
  const [step, setStep] = useState<'search' | 'name'>();
  const [selected, setSelected] = useState<Favorite>();
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<FavoriteIcon>();
  const [editIndex, setEditIndex] = useState<number>();
  const editPlace = editIndex === undefined ? undefined : m.favorites[editIndex];
  const newIcon = icon ?? favoriteIcon({ name: name.trim() });
  function start() { setSelected(undefined); setName(''); setIcon(undefined); setStep('search'); }
  return <>
    <Section className="location-favorites" title={<>常用地址<button type="button" className="iconbtn more" aria-label={editing ? '完成' : '管理常用地址'} aria-pressed={editing}
      onClick={() => setEditing(!editing)}>{editing ? '完成' : <Icon name="edit" size={18} />}</button></>}>
      {m.favorites.map((fav, i) => {
        const active = !!fav.locationPin;
        return <div className="row favorite-edit-row" key={i}>
          <button type="button" className="favorite-focus" aria-label={(editing ? '更换图标' : '在地图定位') + fav.name} disabled={!editing && !mapAvailable}
            onClick={() => {
              if (editing) { setEditIndex(i); setIcon(favoriteIcon(fav)); }
              else showFavorite(fav, 'focus');
            }}>
            <span className="ic"><Icon name={favoriteIcon(fav)} size={19} /></span>
            <span className="t">{fav.name}<small>{fav.address}</small></span>
            {editing && <span className="favorite-change">换图标</span>}
          </button>
          {editing ? <button type="button" className="favorite-delete" aria-label={'删除' + fav.name}
            onClick={() => setRemove(fav)}><Icon name="trash" size={17} /></button> :
            <div className="favorite-tools">
              <button type="button" aria-label={'在地图显示' + fav.name} disabled={!mapAvailable} aria-pressed={active}
                onClick={() => showFavorite(fav, 'toggle')}><Icon name={active ? 'eyeOpen' : 'eyeClosed'} size={20} /></button>
              <button type="button" className="favorite-send" aria-label="发送导航到车机" aria-description={fav.name}
                disabled={blocked} onClick={() => navigateTo(fav)}><Icon name="paperPlane" size={19} /></button>
            </div>}
        </div>;
      })}
      {!m.favorites.length && <p className="tiny muted">暂无常用地址</p>}
      <button type="button" className="favorite-add" aria-label="新增地址" onClick={start}><Icon name="plus" size={17} /></button>
      {editing && Object.keys(readSetting<Record<string, Favorite[]>>('favorites', {})).length > 0 &&
        <p className="tiny muted">旧版常用地址未记录所属账号，请为当前账号重新添加。</p>}
    </Section>
    {editPlace && icon && <Sheet title="更换地址图标" sub={editPlace.name} close={() => setEditIndex(undefined)} showClose>
      <IconPicker value={icon} choose={setIcon} />
      <button type="button" className="btn accent" onClick={() => {
        changeIcon(editPlace, icon);
        setEditIndex(undefined);
      }}>保存图标</button>
    </Sheet>}
    {step === 'search' && <PlaceSearchSheet adding initialQuery={selected?.name} close={() => setStep(selected ? 'name' : undefined)}
      choose={place => {
        if (!name || name === selected?.name.slice(0, 30)) setName(place.name.slice(0, 30));
        setSelected(place);
        setStep('name');
      }} />}
    {step === 'name' && selected && <Sheet title="保存常用地址" close={() => setStep(undefined)} showClose>
      <Row icon="locate" title={selected.name} sub={selected.address !== selected.name ? selected.address : undefined} right="更换" label="更换地点" onClick={() => setStep('search')} />
      <label className="prep-field">名称<input aria-label="名称" maxLength={30} value={name} onChange={e => setName(e.target.value)} placeholder="家、公司或地点名称" /></label>
      <IconPicker value={newIcon} choose={setIcon} />
      <button type="button" className="btn accent" disabled={!name.trim()} onClick={() => {
        m.setFavorites(list => [...list, { ...selected, name: name.trim(), icon: newIcon, address: selected.address && selected.address !== selected.name ? selected.address + ' · ' + selected.name : selected.name }]);
        setStep(undefined);
      }}>保存地址</button>
    </Sheet>}
    {remove && <Sheet title={'删除「' + remove.name + '」？'} sub={remove.address} close={() => setRemove(undefined)}>
      <SheetButtons cancel={() => setRemove(undefined)} label="删除" action={() => {
        const index = m.favorites.includes(remove) ? m.favorites.indexOf(remove) : m.favorites.findIndex(fav => fav.name === remove.name && fav.address === remove.address &&
          fav.point?.lat === remove.point?.lat && fav.point?.lon === remove.point?.lon);
        removeMarker(remove);
        if (index >= 0) m.setFavorites(list => list.filter((_, i) => i !== index));
        setRemove(undefined);
      }} /></Sheet>}
  </>;
}
