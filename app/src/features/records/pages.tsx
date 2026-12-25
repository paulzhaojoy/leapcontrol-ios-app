import { TariffSheet } from './TariffSheet';
import { EndTripButton, ManualTripCard } from './ManualTripCard';
import { supportsManualTrips } from '../../platform/iosTrip';
import { Capacitor } from '@capacitor/core';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { MouseEvent, ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ChildPageLink, useOpenChildPage, useSavedPageView } from '../../ui/pageNavigation';
import { useModelContext } from '../context';
import { AppBar, Hint, Row, Section, Seg, Sheet, SheetButtons, clock, stamp, value } from '../../ui/components';
import { SlidingSelector } from '../../ui/SlidingSelector';
import { Icon } from '../../ui/Icon';
import { MileageNotice } from './Energy';
import { localDay } from '../../data/ha/measurements';
import { haTripTrack } from '../../data/ha/ledger';
import { modelScopeConfig, setModelScopeConfig, modelScopeHealth, syncModelScopeCredentials } from '../../data/modelsource';
import { demoActiveCharge } from '../../data/demo';
import type { Charge, TrackSample, Trip } from '../../data/ha/measurements';
import { recordPeriods, periodStart, periodTitles, type RecordPeriod } from '../../data/recordPeriod';
import { displayedChargeFee } from '../../data/tariff';
import { ChargePlace } from './ChargePlace';
import { EditChargeFee } from './EditChargeFee';
import { ExportTrack } from './ExportTrack';
import { MotionValue, SummaryReadings } from './MotionValue';
import { MotionRefresh } from './useChartReveal';
import { RecordSummary, DayTotals, chargeMinutes } from './RecordSummary';
import { AmapView, useMapStyle } from '../vehicle/AmapView';
import { mapPoint } from '../vehicle/Location';
import { useAmapAddress, useCachedAddressLookup } from '../vehicle/amapServices';
import { Timeline, chargeTimeline, tripTimeline } from './Timeline';
import { TripPlayback, useTripPlayback } from './TripPlayback';
import { PlaybackTelemetry } from './PlaybackTelemetry';
import { DetailMetrics, MoreTripMetrics, ExpandableMetrics, RecordFaces, useRecordFace } from './DetailMetrics';
import { useRecordTemperatures } from './useRecordTemperature';
import { VirtualRecordRows } from './VirtualRecordRows';
import { RecordRow, recordViews, type RecordView, demoPlace } from './RecordRow';
import { ExportRecords } from './ExportRecords';
import { ParkedDrainsContent } from './ParkedDrains';
import { HealthSnapshotsContent } from './HealthSnapshots';

const types = { ac: '交流 · 慢充', dc: '直流 · 快充', mixed: '多种类型', unknown: '类型未知' };
const socText = (soc: number | null | undefined) => soc == null ? '—' : value(soc, 1) + '%';
const recordMapHeight = 'var(--record-map-height)';

function Badge({ source }: { source: string }) {
  return <span className={'src-badge src-' + (source === 'ha' ? 'ha' : 'phone')}>{source === 'ha' ? 'HA' : source === 'live' ? '零跑云' : '手机'}</span>;
}
function RecordRange({ period, select, kind }: { period: RecordPeriod; select: (p: RecordPeriod) => void; kind: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [open]);
  return <div ref={root} className="record-range" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={event => {
    if (open && event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    if (!open) { flushSync(() => setOpen(true)); root.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus(); return; }
    const options = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[aria-pressed]') ?? []);
    const current = options.indexOf(document.activeElement as HTMLButtonElement);
    options[(current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
  }}>
    <button ref={trigger} type="button" className="record-range-toggle" aria-label={kind + '时间范围，' + periodTitles[period]}
      onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={id}>
      <Icon name="periodFilter" size={21} />
    </button>
    {open && <div className="range-menu" id={id} role="group" aria-label={kind + '时间范围'}>
      {recordPeriods.map(key => <button type="button" key={key} aria-pressed={period === key} onClick={() => {
        select(key); setOpen(false); trigger.current?.focus();
      }}>{periodTitles[key]}{period === key && <Icon name="check" size={15} />}</button>)}
    </div>}
  </div>;
}

function liveReading(reading: number | null | undefined, unit: string, digits = 1) {
  return reading == null ? '—' : `${value(reading, digits)} ${unit}`;
}

function RecordingCard({ title, metrics, tripId }: { title: string; metrics: [label: string, reading: string][]; tripId?: string }) {
  return <section className="card recording" aria-label={title}>
    <div className="rec-left"><span className="rec-dot" aria-hidden="true" /><b>{title}</b>{tripId && <EndTripButton key={tripId} id={tripId} />}</div>
    <dl className="recording-metrics">
      {metrics.map(([label, reading]) => <div key={label}>
        <dt className="tiny muted">{label}</dt><dd className="num"><MotionValue text={reading} /></dd>
      </div>)}
    </dl>
  </section>;
}

/** 魔搭云端行程的手动结束入口：列表来源切换区与行程详情页共用。 */
function StopModelScopeTripButton({ className = 'btn secondary sm' }: { className?: string }) {
  const m = useModelContext();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  return <>
    <button type="button" className={className} onClick={() => { setIssue(''); setOpen(true); }}>结束行程</button>
    {open && <Sheet title="结束当前行程" close={busy ? undefined : () => setOpen(false)}>
      <p>车辆进入地库无信号时，车机可能仍显示行驶中。手动结束后云端按最后已知轨迹点收尾，并忽略冻结的旧数据。</p>
      <p className="tiny muted">下一段行程会在里程增加、GPS 实际移动或挡位从驻车切到行驶后自动开始，不会因旧状态重复开单。</p>
      {issue && <Hint kind="err">{issue}</Hint>}
      <SheetButtons cancel={() => { if (!busy) setOpen(false); }} label={busy ? '结束中…' : '确认结束'} danger disabled={busy}
        action={() => {
          setBusy(true); setIssue('');
          void m.modelscope.stopCurrentTrip().then(res => {
            if (res.ok) {
              m.setToast(res.message);
              setOpen(false);
            } else setIssue(res.message);
          }).catch(() => setIssue('结束失败，请检查网络')).finally(() => setBusy(false));
        }} />
    </Sheet>}
  </>;
}

function tripTrackKey(m: ReturnType<typeof useModelContext>, id: string, active: boolean) {
  return ['ha', 'trip-track', m.ha.config?.localScope, m.ha.config?.url, m.ha.vin, id, active, m.usesHA] as const;
}

export function RecordsPage({ tab, active, view, changeView, readings }: {
  readings: Map<number, string>;
  tab: 0 | 1 | 2 | 3; active: boolean; view: RecordView; changeView: (view: RecordView) => void;
}) {
  const m = useModelContext();
  const sourceRecords = m.modelscope.records;
  const [, update] = useSearchParams();
  const savedView = useSavedPageView();
  const folds = active ? savedView?.folds : undefined;
  const { style: mapStyle } = useMapStyle();
  const [pendingDelete, setPendingDelete] = useState<{ scope: string; row: Trip | Charge }>();
  const [deleteIssue, setDeleteIssue] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [exportId, setExportId] = useState<string>();
  useEffect(() => {
    if (!active) { setExportId(undefined); setPendingDelete(undefined); }
  }, [active]);
  const kind = tab === 1 ? 'charges' : 'trips';
  const tripView = recordViews.some(([key]) => key === view) ? view : 'simple';
  const client = useQueryClient();
  const cachedAddress = useCachedAddressLookup(!m.simulated && m.canSee('location') && !tab &&
    tripView !== 'simple' && m.recordPeriod !== 'recent');
  function tripPlaces(row: Trip) {
    if (tripView === 'simple' || !m.canSee('location') || !row.endedAt) return;
    if (m.simulated && row.route.length) return [demoPlace(row), demoPlace(row, true)] as const;
    if (!cachedAddress || m.simulated) return;
    const track = row.id.startsWith('ha-trip-')
      ? client.getQueryData<TrackSample[]>(tripTrackKey(m, row.id.slice(8), false)) : undefined;
    const first = track?.[0]?.position ?? row.route[0];
    const last = track?.at(-1)?.position ?? row.route.at(-1);
    if (!first || !last || first.coordinate === 'unknown' || last.coordinate === 'unknown') return;
    const from = cachedAddress(mapPoint(first)), to = cachedAddress(mapPoint(last));
    if (from && to) return [from, to] as const;
  }
  const [motionRefresh, setMotionRefresh] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const listHeader = useRef<HTMLDivElement>(null);
  function selectView(view: RecordView) {
    if (view === tripView) return;
    const toolbar = listHeader.current;
    const viewport = toolbar?.closest('.app-view');
    const top = toolbar?.getBoundingClientRect().bottom ?? 0;
    const anchor = Array.from(viewport?.querySelectorAll<HTMLElement>('.record-fold-toggle, .trip-row') ?? [])
      .find(element => element.getBoundingClientRect().bottom > top);
    const previous = anchor?.getBoundingClientRect().top ?? 0;
    flushSync(() => changeView(view));
    if (viewport && anchor?.isConnected) viewport.scrollTop += anchor.getBoundingClientRect().top - previous;
  }
  const selectTab = (i: number) => update({ tab: i === 3 ? 'health' : i === 2 ? 'parked' : i === 1 ? 'charges' : 'trips' }, { replace: true });
  const demoCharging = m.simulated && m.current.charging === 'charging';
  const { soc, power } = m.current;
  const { demoTrip } = m;
  const capacity = m.energySettings.capacityKwh;
  const demoCharge = useMemo(() => demoCharging ? demoActiveCharge(soc, power, Date.now(), capacity ?? undefined) : null, [demoCharging, soc, power, capacity]);
  const phoneTrip = m.cloudRecords.activeTrip;
  const phoneCharge = demoCharge ? { id: demoCharge.id, soc, kwh: demoCharge.kwh, powerKw: power } : m.cloudRecords.activeCharge;
  const activeTrip = m.simulated ? demoTrip && { record: demoTrip, speedKmh: m.current.speedKmh, distanceKm: demoTrip.distanceKm }
    : (m.usesPhone && phoneTrip) || (m.usesHA && m.ha.activeTrip);
  const showTripInRecorder = !!phoneTrip && m.usesPhone && !m.simulated && m.manualTrip.active && m.manualTrip.state?.vehicleId === m.vehicleId;
  const activeCharge = (m.usesPhone && phoneCharge) || (m.usesHA && !phoneTrip && m.ha.activeCharge);
  const chargeMetrics: [string, string][] = activeCharge ? [
    ['实时电量', socText(activeCharge.soc)], ['已充入电量', liveReading(activeCharge.kwh, 'kWh')],
    ['充电功率', liveReading(activeCharge.powerKw, 'kW')],
  ] : [];
  const showChargeInRecorder = !!phoneCharge && m.manualTrip.state?.ownsSampling;
  const period = m.recordPeriod, from = periodStart(period);
  const recent = period === 'recent';
  const tomorrow = new Date().setHours(24, 0, 0, 0);
  const trips = useMemo(() => sourceRecords.trips.filter(row => row.startedAt >= from && row.startedAt < tomorrow), [sourceRecords.trips, from, tomorrow]);
  const charges = useMemo(() => sourceRecords.charges.filter(row => row.startedAt >= from && row.startedAt < tomorrow), [sourceRecords.charges, from, tomorrow]);
  const msActiveTrip = !tab
    ? m.modelscope.records.trips.find(row => row.endedAt == null) : undefined;
  const currentTrip = activeTrip || undefined;
  const liveTripRecord = currentTrip?.record, liveTripDistance = currentTrip?.distanceKm;
  const activeTripRecord = useMemo(() => liveTripRecord ? { ...liveTripRecord, distanceKm: liveTripDistance ?? null } : undefined,
    [liveTripRecord, liveTripDistance]);
  const latestTrip = recent && (activeTripRecord ?? trips[0]);
  const currentCharge = recent && activeCharge ? demoCharge ?? m.findCharge(activeCharge.id) : undefined;
  const latestCharge = recent && (currentCharge?.active ? currentCharge : charges[0]);
  const cloudRecords = m.mode === 'cloud' && m.usesPhone;
  const permitted = m.canSee('mileage');
  const canExport = active && permitted && m.canSee('location') && !tab;
  const exporting = canExport && exportId ? m.findTrip(exportId) : undefined;
  const exportingCharge = active && permitted && tab === 1 && exportId ? charges.find(row => row.id === exportId) : undefined;
  const selected = active && permitted && !recent && pendingDelete?.scope === m.tripScope &&
    ('kwh' in pendingDelete.row) === !!tab ? pendingDelete.row : undefined;
  const label = tab === 1 ? '充电' : '行程';
  function requestDelete(row: Trip | Charge) {
    setDeleteIssue('');
    setPendingDelete({ scope: m.tripScope, row });
  }
  async function confirmDelete() {
    if (!selected || deleting) return;
    setDeleting(true);
    setDeleteIssue('');
    try {
      if ('kwh' in selected) await m.deleteCharge(selected.id);
      else await m.deleteTrip(selected.id);
      setPendingDelete(undefined);
    } catch (error) {
      setDeleteIssue(error instanceof Error ? error.message : '暂时无法删除，请重试。');
    } finally {
      setDeleting(false);
    }
  }
  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setMotionRefresh(n => n + 1);
    try {
      const ha = m.usesHA && m.ha.connected;
      const cloudConfigured = m.modelscope.status.configured;
      const tasks: Promise<unknown>[] = [];
      if (ha) tasks.push(m.ha.refresh());
      if (cloudConfigured) {
        // 魔搭一次并发拉取行程、充电、驻车与电池温度四类数据，右上角统一刷新。
        tasks.push(m.modelscope.syncNow());
      } else {
        if (cloudRecords && tab === 1) tasks.push(m.cloudRecords.refreshCharges({ cancelRefetch: false }));
        if (cloudRecords && tab === 0) tasks.push(m.refresh(true));
      }
      const results = await Promise.all(tasks);
      const failed = results.some(r => !!r && typeof r === 'object' && 'isError' in r && Boolean((r as { isError?: unknown }).isError));
      if (failed) m.setToast('部分记录暂时无法刷新');
      else if (cloudConfigured) m.setToast('已刷新魔搭行程、充电、驻车与电池温度');
      else if (m.simulated) m.setToast('当前为本机演示记录');
      else if (ha) m.setToast('已刷新' + label + '记录');
      else if (!cloudRecords) m.setToast('当前仅显示本机记录');
    } catch { m.setToast('刷新失败，请稍后重试'); }
    finally { setRefreshing(false); }
  }
  return <><AppBar title={permitted ?
    <SlidingSelector label="记录类型" options={['行程', '充电', '驻车', '电池温度']} selected={tab} change={selectTab} /> : '记录'}
    className="records-appbar"
    action={<div className="records-actions" role="group" aria-label="记录视图与设置">
      {permitted && <>
        <button type="button" className="appbar-action icon-action" aria-label="刷新记录" disabled={refreshing} aria-busy={refreshing}
          onClick={() => void refresh()}><Icon name="refresh" size={21} /></button>
        <RecordRange kind={tab === 3 ? '电池温度' : tab === 2 ? '驻车' : label} period={period} select={m.setRecordPeriod} />
      </>}
      <ChildPageLink className="appbar-action icon-action" to="/records-source" aria-label="记录设置" title="记录设置"><Icon name="gear" size={21} /></ChildPageLink>
    </div>} />
    {exporting && <ExportTrack key={exporting.id} trip={exporting} close={() => setExportId(undefined)} />}
    {exportingCharge && <ExportRecords key={exportingCharge.id} trips={[]} charges={[exportingCharge]} singleCharge
      close={() => setExportId(undefined)} saved={() => { setExportId(undefined); m.setToast('已导出充电记录'); }} />}
    {selected && <Sheet title={'删除' + label} dismissOnBackdrop={false} swipeToClose={!deleting} close={() => { if (!deleting) setPendingDelete(undefined); }}>
      <p>{stamp(selected.startedAt)} · {'kwh' in selected ? liveReading(selected.kwh, 'kWh') : liveReading(selected.distanceKm, 'km')}</p>
      <p className="muted">仅从本机的{label}列表和导出中移除。云端和 Home Assistant 上的记录会保留。</p>
      {deleteIssue && <Hint kind="err">{deleteIssue}</Hint>}
      <SheetButtons cancel={() => { if (!deleting) setPendingDelete(undefined); }} action={() => void confirmDelete()}
        label={deleting ? '正在删除…' : '确认删除'} disabled={deleting} danger />
    </Sheet>}
    <div className="page records-page" data-platform={Capacitor.getPlatform()}>
    {!permitted ? <MileageNotice /> : tab === 3 ? <HealthSnapshotsContent /> : tab === 2 ? <ParkedDrainsContent /> : <>
      {m.source === 'ha' && m.ha.error && <Hint kind="warn">{m.ha.error} <Link to="/ha" className="link">查看连接</Link></Hint>}
      {m.source === 'ha' && !m.ha.vin && <Hint>{m.ha.identifying ? '正在识别 HA 车辆…' : '需要连接 HA 并识别到车辆。'} <Link className="link" to="/ha">设置 HA</Link></Hint>}
      {cloudRecords && m.background.supported && !m.background.active && !m.background.busy &&
        <Hint kind="warn">{m.background.notice || '手机后台记录未运行，锁屏后可能漏记。'} <button className="link" onClick={() => void m.background.setActive(true)}>开启后台记录</button></Hint>}
      {/* In list mode the summary button is the first tab stop. Focusing both
          it and the entire list would leave a ring around all rows on iOS. */}
      <div className="record-panel" id="record-panel" role="tabpanel" aria-labelledby={'record-tab-' + tab} tabIndex={recent ? 0 : undefined}>
        {!recent && <>
          <MotionRefresh.Provider value={motionRefresh}>
            <SummaryReadings.Provider value={active ? readings : undefined}>
              <RecordSummary tab={tab} trips={trips} charges={charges} period={period} />
            </SummaryReadings.Provider>
          </MotionRefresh.Provider>
          <div className="record-list-heading" ref={listHeader}>
            <h2>{label}记录</h2>
            <div role="group" aria-label={label + '显示'}>
              {recordViews.map(([key, name, icon]) => <button key={key} type="button" aria-pressed={tripView === key}
                aria-label={name} title={name} onClick={() => selectView(key)}><Icon name={icon} size={19} /></button>)}
            </div>
          </div>
          <div className="record-source-switch">
            <span className="tiny muted">魔搭云端记录</span>
            {m.modelscope.status.lastError && <span className="tiny" style={{ color: 'var(--status-danger)' }}>{m.modelscope.status.lastError}</span>}
            {!m.modelscope.status.configured && <span className="tiny muted">先在「记录设置 → 魔搭云端采集」里填服务地址和密码</span>}
            {msActiveTrip && <StopModelScopeTripButton className="btn danger sm" />}
          </div>
        </>}
        {m.mode === 'cloud' && tab === 0 && m.cloudRecords.issue && <Hint>{m.cloudRecords.issue}</Hint>}
        {recent ? <>
            <ManualTripCard charging={tab === 1} />
            {tab === 0 ? latestTrip ? <>
              <RecordMeta status={activeTrip ? '正在记录行程' : msActiveTrip ? '魔搭云端正在记录' : undefined} tripId={activeTrip && !showTripInRecorder ? latestTrip.id : undefined} row={latestTrip}
                onExport={canExport && !activeTrip && !msActiveTrip ? () => setExportId(latestTrip.id) : undefined} />
              <TripDetailContent key={latestTrip.id} trip={latestTrip} active={!!activeTrip || !!msActiveTrip} speed={activeTrip ? activeTrip.speedKmh : undefined} />
            </> : m.tripsLoading || m.ha.rangeLoading ? <p className="muted" role="status">正在读取行程…</p> : <EmptyRecords kind="行程" /> :
              latestCharge ? <>
                <RecordMeta status={currentCharge?.active ? '正在记录充电' : undefined} row={latestCharge} />
                <ChargeDetailContent key={latestCharge.id} charge={latestCharge} />
              </> : m.chargesLoading || m.ha.rangeLoading ? <p className="muted" role="status">正在读取充电记录…</p> : <EmptyRecords kind="充电" />}
          </> :
          tab === 0 ? <>
            <ManualTripCard />
            {activeTrip && !showTripInRecorder && <RecordingCard title="正在记录行程" tripId={activeTrip.record.id} metrics={[
              ['实时车速', liveReading(activeTrip.speedKmh, 'km/h', 0)],
              ['已行驶里程', liveReading(activeTrip.distanceKm, 'km')],
            ]} />}
            {m.ha.rangePartial && <p className="tiny muted record-summary-note">部分行程历史暂不可用。</p>}
            {m.ha.rangeLoading && <p className="tiny muted record-summary-note" role="status">正在读取行程历史…</p>}
            {!trips.length && !!sourceRecords.trips.length && <p className="muted record-period-empty">该时段暂无行程记录。</p>}
            {!sourceRecords.trips.length && <EmptyRecords kind="行程" />}
            <RecordDays active={active} key={JSON.stringify([m.tripScope, kind, period])} rows={trips} unit="段" byMonth={period === 'all'} view={tripView} folds={folds}
              render={row => <RecordRow key={row.id} row={row} view={tripView} mapStyle={mapStyle} places={tripPlaces(row)}
                onExport={canExport ? () => setExportId(row.id) : undefined}
                onDelete={m.canDeleteTrip(row.id) ? () => requestDelete(row) : undefined} />} />
          </> : <>
            <ManualTripCard charging metrics={showChargeInRecorder ? chargeMetrics : undefined} />
            {activeCharge && !showChargeInRecorder && <RecordingCard title="正在记录充电" metrics={chargeMetrics} />}
            {m.ha.rangePartial && <p className="tiny muted record-summary-note">部分充电记录暂不可用。</p>}
            {m.ha.rangeLoading && <p className="tiny muted record-summary-note" role="status">正在读取充电历史…</p>}
            {!charges.length && !!sourceRecords.charges.length && <p className="muted record-period-empty">该时段暂无充电记录。</p>}
            {!sourceRecords.charges.length && (!cloudRecords ? <EmptyRecords kind="充电" /> : <div className="card empty"><div className="confirm-ic"><Icon name="plug" /></div>
              <b>{m.cloudRecords.loading ? '正在读取充电记录…' : m.cloudRecords.error && cloudRecords ? '无法读取充电记录' : '暂无充电记录'}</b>
              {cloudRecords && m.cloudRecords.error && <button className="btn secondary sm" onClick={() => void m.cloudRecords.refreshCharges()}>重试</button>}</div>)}
            <RecordDays active={active} key={JSON.stringify([m.tripScope, kind, period])} rows={charges} unit="次" byMonth={period === 'all'} view={tripView} folds={folds}
              render={row => <RecordRow key={row.id} row={row} view={tripView} mapStyle={mapStyle}
                onExport={active && !row.active ? () => setExportId(row.id) : undefined}
                onDelete={m.canDeleteCharge(row) ? () => requestDelete(row) : undefined} />} />
          </>}
      </div>
    </>}
  </div></>;
}

function RecordDate({ row, date, showSoc = false }: { row: Trip | Charge; date: string; showSoc?: boolean }) {
  return <span className="record-date"><time dateTime={new Date(row.startedAt).toISOString()}>{date}</time>
    {showSoc && (row.socStart != null || row.socEnd != null) && <span className="record-date-soc">电量 {socText(row.socStart)} → {socText(row.socEnd)}</span>}</span>;
}

function ExportButton({ open }: { open: () => void }) {
  return <button type="button" className="iconbtn" aria-label="导出轨迹" onClick={open}><Icon name="download" size={20} /></button>;
}

function RecordMeta({ status, row, tripId, onExport }: { status?: string; row: Trip | Charge; tripId?: string; onExport?: () => void }) {
  return <div className="record-meta"><RecordDate row={row} date={stamp(row.startedAt)} showSoc={'speeds' in row} />
    {status && <span className="record-meta-status">{status}</span>}<Badge source={row.source} />
    {tripId && <EndTripButton key={tripId} id={tripId} />}{onExport && <ExportButton open={onExport} />}</div>;
}

function RecordMonth({ month, count, unit, fold, initiallyOpen, children }: {
  month: string; count: number; unit: string; fold: string; initiallyOpen: boolean; children: () => ReactNode;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const id = useId();
  return <section className="record-month record-fold">
    <button type="button" className="trip-day record-fold-toggle" data-page-fold={fold} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <Icon name="calendar" size={16} /><b className="month-title">{month.slice(0, 4)} 年 {Number(month.slice(5))} 月</b>
      <span>{count} {unit}</span><Icon name="chevron" size={14} />
    </button>
    <div id={id} className="record-month-items" hidden={!open}>{open && children()}</div>
  </section>;
}

function RecordDay({ summary, renderItems, lazy, fold, initiallyOpen }: {
  summary: ReactNode; renderItems: () => ReactNode; lazy: boolean; fold: string; initiallyOpen: boolean;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const motion = useRef<Animation | null>(null);
  const [visited, setVisited] = useState(initiallyOpen);
  function toggle(event: MouseEvent<HTMLElement>) {
    const el = details.current, content = body.current;
    if (!el || !content) return;
    event.preventDefault();
    const open = el.open && el.dataset.closing !== 'true';
    if (!open && lazy && !visited) flushSync(() => setVisited(true));
    const from = el.open ? content.getBoundingClientRect().height : 0;
    motion.current?.cancel();
    delete content.dataset.folding;
    delete el.dataset.closing;
    if (!event.detail || matchMedia('(prefers-reduced-motion: reduce)').matches || !content.animate) {
      el.open = !open;
      return;
    }
    el.open = true;
    if (open) el.dataset.closing = 'true';
    const to = open ? 0 : content.scrollHeight;
    content.dataset.folding = 'true';
    const animation = content.animate([{ height: `${from}px`, opacity: open ? 1 : .55 },
      { height: `${to}px`, opacity: open ? .55 : 1 }], { duration: open ? 170 : 210, easing: 'cubic-bezier(.23,1,.32,1)' });
    motion.current = animation;
    animation.onfinish = () => {
      el.open = !open;
      delete el.dataset.closing;
      delete content.dataset.folding;
      motion.current = null;
    };
  }
  return <details className="record-fold record-day" data-page-fold={fold} ref={details} open={initiallyOpen} onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary className="trip-day record-fold-toggle" onClick={toggle}>{summary}</summary>
    <div className="record-day-items" ref={body}>{(!lazy || visited) && renderItems()}</div>
  </details>;
}

const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const longDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });

function RecordDays<T extends Trip | Charge>({ rows, unit, render, byMonth, view, folds, active }: {
  active: boolean;
  rows: T[]; unit: string; render: (row: T) => ReactNode; byMonth: boolean; view: RecordView; folds?: Record<string, boolean>;
}) {
  const orderedDays = useMemo(() => {
    const days = new Map<string, T[]>();
    for (const row of rows) {
      const day = localDay(row.startedAt);
      const group = days.get(day);
      if (group) group.push(row);
      else days.set(day, [row]);
    }
    return [...days].sort(([a], [b]) => b.localeCompare(a));
  }, [rows]);
  const now = new Date();
  const today = localDay(+now);
  const yesterday = localDay(now.setDate(now.getDate() - 1));
  function renderDay([day, group]: [string, T[]], index: number) {
    const relative = day === today ? '今天' : day === yesterday ? '昨天' : '';
    const dateLabel = (day.slice(0, 4) === today.slice(0, 4) ? shortDate : longDate).format(group[0].startedAt);
    const fold = 'record-' + unit + '-' + day;
    return <RecordDay key={day} fold={fold} lazy={byMonth || index >= 7}
      initiallyOpen={folds?.[fold] ?? (!byMonth && index < 7)} summary={<>
        <time dateTime={day}><b>{relative || dateLabel}</b>{relative && <span>{dateLabel}</span>}</time>
        <span className="day-count">{group.length} {unit}</span><DayTotals rows={group} />
        <Icon name="chevron" size={14} />
      </>} renderItems={() => <div className="record-rows" data-view={view}>
        {rows.length < 24 ? group.map(render) : <VirtualRecordRows rows={group} render={render} view={view} active={active} />}
      </div>} />;
  }
  if (!byMonth) return orderedDays.map(renderDay);
  const months = new Map<string, [string, T[]][]>();
  for (const entry of orderedDays) {
    const month = entry[0].slice(0, 7);
    const monthDays = months.get(month);
    if (monthDays) monthDays.push(entry);
    else months.set(month, [entry]);
  }
  return [...months].map(([month, monthDays]) => {
    const fold = 'record-' + unit + '-' + month;
    return <RecordMonth key={month} month={month} unit={unit} fold={fold} initiallyOpen={folds?.[fold] ?? false}
      count={monthDays.reduce((sum, [, group]) => sum + group.length, 0)}>{() => monthDays.map(renderDay)}</RecordMonth>;
  });
}

function EmptyRecords({ kind }: { kind: string }) {
  return <div className="card empty"><div className="confirm-ic"><Icon name={kind === '行程' ? 'route' : 'plug'} /></div><b>暂无{kind}记录</b></div>;
}

function DetailHeader({ row, charging = false, loading, active, onExport }: {
  row?: Trip | Charge; charging?: boolean; loading: boolean; active?: boolean; onExport?: () => void;
}) {
  const back = charging ? '/records?tab=charges' : '/records';
  const title = charging ? '充电详情' : '行程详情';
  if (!row) return <AppBar title={title} back={back} returnToOrigin sub={loading ? '正在读取日期…' : undefined} />;
  const trip = 'distanceKm' in row;
  const calendar = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
  const nextDay = row.endedAt != null && localDay(row.endedAt) !== localDay(row.startedAt);
  return <AppBar className="record-detail-header" back={back} returnToOrigin action={onExport && <ExportButton open={onExport} />} title={<span className="record-detail-title">
    <span className="sr-only">{title}，</span>
    <b>{value(trip ? row.distanceKm : row.kwh, 1)}</b> {trip ? 'km' : 'kWh'} <span>·</span>
    <b>{value(trip ? row.durationMin : chargeMinutes(row))}</b> 分钟
    <Badge source={row.source} />
  </span>} sub={<span className="record-detail-date"><RecordDate row={row} showSoc={trip}
    date={calendar.format(row.startedAt) + ' · ' + clock(row.startedAt) + ' – ' + (active ? '现在' :
      (nextDay ? calendar.format(row.endedAt!) + ' ' : '') + clock(row.endedAt))} /></span>} />;
}

export function TripDetail({ restoringSession = false }: { restoringSession?: boolean }) {
  const m = useModelContext();
  const { id } = useParams();
  const saved = m.findTrip(id);
  const live = [m.usesHA && m.ha.activeTrip, m.usesPhone && m.cloudRecords.activeTrip]
    .find(row => row && (row.record.id === id || row.record.id === saved?.id));
  const liveRecord = live ? live.record : undefined;
  const liveDistance = live ? live.distanceKm : null;
  const trip = useMemo(() => liveRecord ? { ...liveRecord, distanceKm: liveDistance } : saved, [liveRecord, liveDistance, saved]);
  const loading = restoringSession || (!trip && m.tripsLoading);
  const msLive = !!trip?.id.startsWith('ms-') && trip.endedAt == null;
  const detailActive = !!live || msLive;
  const [exporting, setExporting] = useState<string>();
  const swipe = useRef<{ x: number; y: number }>();
  const key = JSON.stringify([m.profileScope, m.tripScope, id]);
  const open = !loading && !detailActive && trip && m.canSee('mileage') && m.canSee('location') ? () => setExporting(key) : undefined;
  return <><DetailHeader row={trip} loading={loading} active={detailActive} onExport={open} />
    {open && exporting === key && trip && <ExportTrack key={key} trip={trip} close={() => setExporting(undefined)} />}
    <div className="page no-nav record-detail" onTouchStart={event => {
      const t = event.touches[0];
      swipe.current = open && event.touches.length === 1 &&
        !(event.target as Element).closest('button, a, input, dialog, .amap-view, .sample-timeline, .trip-playback, .trip-telemetry, [data-no-tab-swipe]')
        ? { x: t.clientX, y: t.clientY } : undefined;
    }} onTouchCancel={() => { swipe.current = undefined; }} onTouchEnd={event => {
      const from = swipe.current, t = event.changedTouches[0];
      swipe.current = undefined;
      if (from && t && from.x - t.clientX > Math.max(65, Math.abs(t.clientY - from.y) * 2)) open?.();
    }}>{!restoringSession && !m.canSee('mileage') ? <MileageNotice /> :
      !trip && !loading ? <Hint>未找到这段行程。</Hint> : <TripDetailContent key={id} trip={trip} loading={loading} restoringSession={restoringSession} active={detailActive} speed={live ? live.speedKmh : undefined} animateRoute />}
    </div></>;
}

function TripDetailContent({ trip, loading = false, restoringSession = false, active = false, speed, animateRoute = false }: {
  trip?: Trip; loading?: boolean; restoringSession?: boolean; active?: boolean; speed?: number | null; animateRoute?: boolean;
}) {
  const m = useModelContext();
  const [selectedAt, selectSample] = useState<number | null>(null);
  const face = useRecordFace();
  const showRoute = m.canSee('location');
  const haId = trip?.id.startsWith('ha-trip-') ? trip.id.slice(8) : '';
  const track = useQuery({ queryKey: tripTrackKey(m, haId, active),
    queryFn: ({ signal }) => haTripTrack(m.ha.config!, m.ha.vin, haId, signal, 20_000, m.usesHA ? 'refresh' : 'saved-first'),
    networkMode: 'offlineFirst',
    enabled: !active && trip?.endedAt != null && m.canSee('mileage') && showRoute && !!haId && m.ha.connected && !!m.ha.vin, staleTime: 5 * 60_000 });
  const samples = useMemo(() => tripTimeline(trip, showRoute ? track.data : undefined), [trip, showRoute, track.data]);
  const playback = useTripPlayback(samples);
  const playbackReady = showRoute && !active && samples.length > 1;
  function togglePlayback() {
    if (playback.playing) { playback.stop(); return; }
    selectSample(null);
    playback.toggle();
  }
  const route = useMemo(() => showRoute ? samples.flatMap(sample => sample.position && sample.position.coordinate !== 'unknown'
    ? [{ ...mapPoint(sample.position), speed: sample.value }]
    : []) : [], [showRoute, samples]);
  const first = route[0], last = route.at(-1);
  const resolveEndpoints = showRoute && !m.simulated && !active && trip?.endedAt != null;
  const firstAddress = useAmapAddress(resolveEndpoints ? first : null).data;
  const lastAddress = useAmapAddress(resolveEndpoints ? last : null).data;
  const routePending = !first && (loading || track.isFetching || !!haId && m.ha.identifying);
  const displayMap = restoringSession || showRoute;
  const liveTrip = trip?.source === 'live';
  const routeDetails = displayMap && <div className="trip-legs" aria-busy={routePending}>
    {([['起点', first, 'start', firstAddress], [active ? '最新定位' : '终点', last, 'end', lastAddress]] as const).map(([label, point, pointClass, address]) => {
      const place = address || (m.simulated && point && trip ? demoPlace(trip, pointClass === 'end') : undefined);
      const coords = point ? point.lat.toFixed(5) + ', ' + point.lon.toFixed(5) : routePending ? '正在读取位置…' : '暂无定位';
      return <div key={label} className="trip-leg"><i aria-hidden="true" className={'leg-dot ' + pointClass} />
        <div className="trip-leg-body"><span className="sr-only">{label}</span><strong>{place || coords}</strong></div>
        <time>{clock(point?.at)}</time></div>;
    })}
  </div>;
  return <div className="record-detail-content">
      {trip?.id.startsWith('ms-') && trip.endedAt == null && <div className="record-detail-stop">
        <StopModelScopeTripButton className="btn danger" />
      </div>}
      {trip?.reconstructed && <Hint>{trip.mileageRemainder ? '本段为 App 后台记录中尚未被 HA 行程覆盖的里程。' : '本段里程来自两次总里程表读数之差。'}起止时间为观测范围，实际驾驶时间未知。</Hint>}
      {displayMap && (first ? <AmapView lat={active && last ? last.lat : first.lat} lon={active && last ? last.lon : first.lon} height={recordMapHeight} route={route} live={active} illustrated={m.simulated}
        animateRoute={animateRoute && !active} selectedAt={playbackReady ? null : selectedAt}
        playbackAt={playbackReady ? playback.at : undefined}
        onRouteSelect={at => {
          // 回放态下拖轨迹直接驱动播放时间，读数与曲线随之同步。
          if (playbackReady) { playback.seek(at); return; }
          selectSample(at);
        }} /> :
        <div className="amap-view trip-map-placeholder" style={{ height: recordMapHeight }} role="status"><Icon name="map" size={22} />
          {loading ? '正在读取行程…' : routePending ? '正在读取 HA 轨迹…' : '暂无可用轨迹'}
        </div>)}
      {playbackReady && <TripPlayback samples={samples} ctrl={playback} />}
      {playbackReady && <PlaybackTelemetry samples={samples} at={playback.at ?? samples[0].at} onSeek={playback.seek} />}
      {!displayMap && <Hint icon="shield">车辆定位未授权。</Hint>}
      {routeDetails}
      <RecordFaces face={face} title="行程数据">
      <div className="trip-info trip-info-expandable" aria-busy={loading}><DetailMetrics items={[
        { icon: 'route', label: '里程', reading: value(trip?.distanceKm, 1), unit: 'km' },
        { icon: 'clock', label: '耗时', reading: value(trip?.durationMin), unit: '分钟' },
        { icon: 'battery', label: liveTrip ? '估算耗电' : '耗电', reading: value(trip?.energyKwh, 1), unit: 'kWh' },
        { icon: 'bolt', label: '百公里电耗', reading: value(trip?.efficiency, 1), unit: 'kWh/100km' },
        { icon: 'gauge', label: active ? '实时车速' : '平均速度', reading: value(active ? speed : trip?.avgSpeedKmh), unit: 'km/h' },
        { icon: 'locate', label: '轨迹点', reading: value(showRoute ? trip?.pointCount : null), unit: '个' },
      ]} />
      {trip && <MoreTripMetrics trip={trip} samples={samples}
        footer={trip.gap && <div className="detail-source">采样存在缺口</div>} />}
      </div>
      </RecordFaces>
      {trip?.source === 'live' && trip.energyKwh === null && (m.energySettings.capacityKwh === null ?
        <Hint>设置电池可用容量后，可按行程起止电量估算耗电。 <ChildPageLink className="link" to="/vehicle-manage/energy">设置容量</ChildPageLink></Hint> :
        <Hint>需要记录到行程起止电量下降才能估算耗电。</Hint>)}
    </div>;
}

export function ChargeDetail({ restoringSession = false }: { restoringSession?: boolean }) {
  const m = useModelContext();
  const { id } = useParams();
  const charge = m.findCharge(id);
  const loadingCharge = restoringSession || (!charge && m.chargesLoading);
  return <><DetailHeader row={charge} charging loading={loadingCharge} active={charge?.active} />
    <div className="page no-nav record-detail">{!restoringSession && !m.canSee('mileage') ? <MileageNotice /> : !charge && !loadingCharge ?
      <Hint>未找到这次充电记录。</Hint> : <ChargeDetailContent key={id} charge={restoringSession ? undefined : charge} loading={loadingCharge} />}</div></>;
}

function ChargeDetailContent({ charge, loading = false }: { charge?: Charge; loading?: boolean }) {
  const m = useModelContext();
  const [selectedAt, selectSample] = useState<number | null>(null);
  const face = useRecordFace();
  const temperatures = useRecordTemperatures(charge, charge?.active);
  const temperature = useMemo(() => temperatures.reduce<number | null>((lowest, sample) =>
    sample.value === null ? lowest : Math.min(lowest ?? sample.value, sample.value), charge?.minRecordedBatteryTempC ?? null),
    [temperatures, charge?.minRecordedBatteryTempC]);
  const powerSamples = charge?.powerTimeline?.length ? charge.powerTimeline : charge?.powers;
  const samples = useMemo(() => chargeTimeline(charge), [charge]);
  const hasPowerSamples = !!powerSamples?.length;
  const showSamples = hasPowerSamples || !!charge?.socSamples?.length || temperatures.some(sample => sample.value !== null);
  const manual = charge && m.chargeFees.get(charge);
  const fee = charge && displayedChargeFee(charge, m.tariff, manual, m.chargeFees.rate.get(charge));
  const average = charge?.powers.length ? charge.powers.reduce((s, p) => s + p.value, 0) / charge.powers.length : null;
  const peak = charge?.powers.length ? charge.powers.reduce((n, p) => Math.max(n, p.value), 0) : null;
  const point = m.canSee('location') && charge?.position;
  const pin = point && point.coordinate !== 'unknown' ? mapPoint(point) : null;
  const rate = charge && m.chargeFees.rate.get(charge);
  const editorKey = JSON.stringify([m.chargeFees.scope, charge?.id]);
  const editable = charge && !charge.active;
  // 魔搭 5 分钟电量桶 -> 桶功率统计（⚠️ 服务端已存、此前 App 未映射）。
  const slicePower = (charge?.energySlices ?? []).map(s => {
    const hours = (s.e - s.s) / 3_600_000;
    return hours > 0 ? s.kwh / hours : null;
  }).filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
  const sliceMin = slicePower.length ? Math.min(...slicePower) : null;
  const sliceMax = slicePower.length ? Math.max(...slicePower) : null;
  const sliceAvg = slicePower.length ? slicePower.reduce((a, b) => a + b, 0) / slicePower.length : null;
  const highPowerRatio = sliceMax != null && sliceMax > 0
    ? slicePower.filter(p => p >= sliceMax * 0.6).length / slicePower.length * 100 : null;
  const ext = charge?.ext;
  const chargeHours = ext?.durationMin != null ? ext.durationMin / 60 : charge ? chargeMinutes(charge) : null;
  const replenishSpeed = ext?.replenishSpeedKmh ??
    (charge?.settledDrivenKm != null && chargeHours != null && chargeHours > 0
      ? charge.settledDrivenKm / (chargeHours / 60) : null);
  const prevOdo = ext?.prevOdometerKm ?? charge?.anchorOdometerKm ?? null;
  const currentOdo = ext?.currentOdometerKm ??
    (prevOdo != null && charge?.settledDrivenKm != null ? prevOdo + charge.settledDrivenKm : null);
  const cloudSlides = !!charge && (prevOdo != null || slicePower.length > 0 || replenishSpeed != null || !!ext);
  const breakdown = <div className="charge-breakdown">
    <div className="charge-cost-actions"><h3>费用明细</h3>
      {charge?.source === 'live' && <ChildPageLink className="link" to="/vehicle-manage/energy">修改充电效率<Icon name="chevron" size={14} /></ChildPageLink>}
    </div>
    <DetailMetrics items={[
      { icon: 'plug', label: '估算取电', reading: value(fee?.gridKwh, 1), unit: 'kWh' },
      { icon: 'battery', label: '设定充电效率', reading: value(fee?.estimate && m.tariff[fee.estimate.type].efficiency), unit: '%' },
      { icon: 'wallet', label: rate !== undefined ? '本次电价' : '平均电价', reading: value(fee?.estimate?.averagePrice, 3), unit: '元/kWh',
        action: editable && <EditChargeFee key={editorKey} charge={charge} rate /> },
    ]} />
    {charge && fee?.amount === null && <p className="tiny muted">估算电费需要充电量、充电类型和完整时段。</p>}
    {manual !== undefined && fee?.unitPrice != null && <p className="tiny muted">实付折合电价 {value(fee.unitPrice, 3)} 元/kWh</p>}
    {charge && (hasPowerSamples || charge.active || temperature != null) && <><h3>充电采样</h3>
      <DetailMetrics items={[
        { icon: 'bolt', label: '平均采样功率', reading: value(average, 1), unit: 'kW' },
        { icon: 'gauge', label: '最大功率', reading: value(peak, 1), unit: 'kW' },
        { icon: 'thermometer', label: '电池最低温', reading: value(temperature, 1), unit: '°C' },
        ...(charge.active ? [{ icon: 'bolt' as const, label: '充电功率', reading: value(powerSamples?.at(-1)?.value, 1), unit: 'kW' }] : []),
      ]} />
    </>}
    {cloudSlides && <><h3>云端充电统计</h3>
      <DetailMetrics items={[
        ...(prevOdo != null ? [
          { icon: 'route' as const, label: '上次总里程', reading: value(prevOdo, 1), unit: 'km' },
          { icon: 'route' as const, label: '本次总里程', reading: value(currentOdo, 1), unit: 'km' },
        ] : []),
        ...(replenishSpeed != null ? [{ icon: 'gauge' as const, label: '补能速度', reading: value(replenishSpeed, 1), unit: 'km/h' }] : []),
        ...(slicePower.length ? [
          { icon: 'bolt' as const, label: '最低桶功率', reading: value(sliceMin, 1), unit: 'kW' },
          { icon: 'bolt' as const, label: '最高桶功率', reading: value(sliceMax, 1), unit: 'kW' },
          { icon: 'bolt' as const, label: '平均桶功率', reading: value(sliceAvg, 1), unit: 'kW' },
          { icon: 'gauge' as const, label: '高功率占比', reading: value(highPowerRatio, 0), unit: '%' },
        ] : []),
      ]} />
      {slicePower.length > 0 && <p className="tiny muted">功率由魔搭 5 分钟电量桶换算，高功率占比为桶功率 ≥ 峰值 60% 的时长比例，仅供参考。</p>}
    </>}
    {ext && <><h3>充电概览</h3>
      <DetailMetrics items={[
        { icon: 'battery' as const, label: '补能续航', reading: value(ext.cltcGainKm ?? (ext.cltcStartKm != null && ext.cltcEndKm != null ? ext.cltcEndKm - ext.cltcStartKm : null), 0), unit: 'km' },
        { icon: 'batterybar' as const, label: 'CLTC 续航', reading: ext.cltcStartKm != null && ext.cltcEndKm != null ? `${value(ext.cltcStartKm, 1)} → ${value(ext.cltcEndKm, 1)}` : '—', unit: 'km' },
        { icon: 'wallet' as const, label: '充电价格', reading: value(ext.costCny, 2), unit: '元' },
        ...(ext.pricePerKwh != null ? [{ icon: 'wallet' as const, label: '折合电价', reading: value(ext.pricePerKwh, 3), unit: '元/kWh' }] : []),
        ...(ext.sampleRatioPct != null ? [{ icon: 'plug' as const, label: '采样比例', reading: value(ext.sampleRatioPct, 0), unit: '%' }] : []),
        ...(ext.locationText ? [{ icon: 'locate' as const, label: '充电地点', reading: ext.locationText }] : []),
      ]} />
      {ext.sohPct != null && <><h3>电池健康度</h3>
        <DetailMetrics items={[{ icon: 'batterybar', label: 'SOH 估算', reading: value(ext.sohPct, 1), unit: '%' }]} />
        <p className="tiny muted">按有效充电数据估算的非官方值，受温度、SOC 精度与充电次数影响，仅供参考。</p>
      </>}
      {(ext.maxPowerKw != null || ext.minPowerKw != null || ext.avgPowerKw != null ||
        ext.longestPowerMin != null || ext.highPowerRatioPct != null || ext.derateNote || ext.anomalyNote) && <>
        <h3>功率统计</h3>
        <DetailMetrics items={[
          { icon: 'bolt' as const, label: '最高功率', reading: value(ext.maxPowerKw, 1), unit: 'kW' },
          { icon: 'bolt' as const, label: '最低功率', reading: value(ext.minPowerKw, 1), unit: 'kW' },
          { icon: 'bolt' as const, label: '平均功率', reading: value(ext.avgPowerKw, 1), unit: 'kW' },
          { icon: 'clock' as const, label: '最长功率持续', reading: value(ext.longestPowerMin, 0), unit: '分钟' },
          { icon: 'gauge' as const, label: '高功率占比', reading: value(ext.highPowerRatioPct, 0), unit: '%' },
          ...(ext.derateNote ? [{ icon: 'bolt' as const, label: '降功率', reading: ext.derateNote }] : []),
          ...(ext.anomalyNote ? [{ icon: 'bolt' as const, label: '充电异常', reading: ext.anomalyNote }] : []),
        ]} />
      </>}
      {ext.sourceNote && <p className="tiny muted">{ext.sourceNote}</p>}
    </>}
    {charge && m.canSee('location') && <ChargePlace detail point={charge.position} />}
  </div>;
  return <div className="record-detail-content">
    {pin && <AmapView lat={pin.lat} lon={pin.lon} height={recordMapHeight} marker="charge" illustrated={m.simulated}
      name={m.simulated && charge ? demoPlace(charge) : undefined} selectedAt={selectedAt ?? charge?.startedAt} />}
    <RecordFaces face={face} title="充电数据与费用" chart={charge && showSamples &&
      <Timeline title="充电采样" unit="kW" samples={samples} primarySamples={powerSamples} temperatures={temperatures}
        maxGap={900_000} selectedAt={selectedAt} onSelect={selectSample} />}>
      <div className="trip-info charge-info" aria-busy={loading}>
        <DetailMetrics items={[
          { icon: 'battery', label: charge?.energyBasis === 'soc' ? '估算充入电量' : charge?.energyBasis === 'official' ? '官方充入电量' : '充入电量', reading: value(charge?.kwh, 1), unit: 'kWh' },
          { icon: 'clock', label: '充电时长', reading: value(ext?.durationMin ?? (charge ? chargeMinutes(charge) : null)), unit: '分钟' },
          { icon: 'wallet', label: manual !== undefined ? '实付电费' : '预估电费', reading: value(fee?.amount, 2), unit: '元',
            action: editable && <EditChargeFee key={editorKey} charge={charge} /> },
          { icon: 'batterybar', label: '开始电量', reading: value(charge?.socStart, 1), unit: '%' },
          { icon: 'battery', label: charge?.active ? '当前电量' : '结束电量', reading: value(charge?.socEnd, 1), unit: '%' },
          { icon: 'plug', label: '充电类型', reading: charge ? types[charge.type].replace(' · ', '') : '—' },
        ]} />
        <ExpandableMetrics blocks={[breakdown]} defaultOpen footer={charge && (charge.active || charge.partial) &&
          <div className="detail-source">{charge.active ? '充电中' : '存在缺口'}</div>} />
      </div>
    </RecordFaces>
  </div>;
}

export function RecordsSource() {
  const m = useModelContext();
  const [settings, setSettings] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const openChild = useOpenChildPage();
  const [cleanup, setCleanup] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [modelscopeOpen, setModelscopeOpen] = useState(false);
  const [msForm, setMsForm] = useState(() => modelScopeConfig());
  const [msTesting, setMsTesting] = useState(false);
  const [msTestResult, setMsTestResult] = useState('');
  const [msSyncing, setMsSyncing] = useState(false);
  const [msSyncResult, setMsSyncResult] = useState('');
  const [msPhone, setMsPhone] = useState('');
  const ios = Capacitor.getPlatform() === 'ios';
  const iosRecording = supportsManualTrips();
  const haConnected = m.ha.connected && !m.ha.expired;
  const background = m.background;
  const status = m.mode !== 'cloud' ? m.simulated ? '演示模式' : '未登录' :
    m.expired ? '登录已过期' : !m.canSee('mileage') ? '未授权里程' : background.busy ? '切换中' :
    background.active ? '记录中' : iosRecording || background.supported ? '未运行' : '仅前台';
  function closeTariff() {
    if (state?.tariffFromSettings) navigate(-1);
    else setSettings({}, { replace: true, state });
  }
  return <><AppBar title="记录设置" back="/records" returnToOrigin /><div className="page no-nav records-source">
    {m.usesPhone && (m.manualTrip.available ? <ManualTripCard settings /> : <Section>
      <Row icon="phone" title={ios ? '查看 iPhone 后台记录指南' : '打开后台常驻设置'} right={status} to="/background-guide" keepOrigin />
      {background.notice && <div role="status">{background.notice}</div>}
      {background.supported && !background.active && m.mode === 'cloud' && !m.expired && m.canSee('mileage') &&
        <button className="btn accent sm" disabled={background.busy} onClick={() => void background.setActive(true)}>继续记录</button>}
    </Section>)}
    {m.usesHA && <Section>
      <Row icon="server" title={haConnected ? '管理 HA 连接' : '登录 Home Assistant'} to="/ha" keepOrigin
        right={haConnected ? m.ha.error ? '连接中断' : '已连接' : '未连接'} />
    </Section>}
    <Section>
      <Row icon="bolt" title="电价设置" onClick={() => setSettings({ setting: 'tariff' }, { state: { ...state, tariffFromSettings: true } })} />
    </Section>
    <Section title="数据管理">
      <Row icon="server" title="魔搭云端采集" right={m.modelscope.status.configured ? (m.modelscope.status.lastError ? '连接异常' : '已配置') : '未配置'}
        onClick={() => { setMsForm(modelScopeConfig()); setMsTestResult(''); setMsSyncResult(''); setModelscopeOpen(true); }} />
      <Row icon="clock" title="同步范围" right={(m.ha.config?.days ?? 30) + ' 天'}
        onClick={() => m.ha.config ? setSelection(true) : openChild('/ha')} />
      <Row icon="file" title="导出记录" label="导出记录" onClick={() => setExportOpen(true)} disabled={!m.canSee('mileage')} />
      <Row icon="trash" title="清理本地记录" onClick={() => { setConfirm(''); setCleanup(true); }} />
    </Section>
      {settings.get('setting') === 'tariff' && <TariffSheet close={closeTariff} />}
      {exportOpen && m.canSee('mileage') && <ExportRecords {...m.records} key={m.tripScope}
        close={() => setExportOpen(false)} saved={() => { setExportOpen(false); m.setToast('已导出记录'); }} />}
      {selection && m.ha.config && <Sheet title="Recorder 同步范围" close={() => setSelection(false)} className="ha-range">
        <Seg options={[[7, '7 天'], [30, '30 天'], [90, '90 天']]} current={m.ha.config.days} label="同步范围"
          choose={days => { m.ha.setConfig({ ...m.ha.config!, days }); setSelection(false); }} /></Sheet>}
      {cleanup && <Sheet title="清理本地记录？" close={busy ? undefined : () => setCleanup(false)}>
        <p className="confirm-desc">本车的本地记录将永久删除。HA 服务器中的原始数据保留。输入「清除本地记录」确认。</p>
        <div className="field"><input aria-label="输入清除本地记录" value={confirm} onChange={e => setConfirm(e.target.value)} /></div>
        <SheetButtons cancel={() => { if (!busy) setCleanup(false); }} label="清除记录" danger disabled={confirm.trim() !== '清除本地记录' || busy} action={() => {
          setBusy(true);
          void m.clearLocal().then(() => { m.setToast('本车本地记录已清理'); setCleanup(false); }).catch(() => m.setToast('本地记录清理失败')).finally(() => setBusy(false));
        }} />
      </Sheet>}
      {modelscopeOpen && <Sheet title="魔搭云端采集" close={() => setModelscopeOpen(false)}>
        <p className="tiny muted">在魔搭创空间免费部署的 lp-tracker-ms 会 24 小时后台采集行程与充电（手机关机也照录）。填入它的服务地址和管理密码后，行程/充电页默认显示这里的记录。</p>
        <div className="field"><label htmlFor="ms-url">服务地址（HTTPS）</label>
          <input id="ms-url" inputMode="url" placeholder="https://xxxx-lp-tracker.ms.show" value={msForm.baseUrl}
            onChange={e => setMsForm(v => ({ ...v, baseUrl: e.target.value }))} /></div>
        <div className="field"><label htmlFor="ms-secret">管理密码（API_SECRET）</label>
          <input id="ms-secret" type="password" placeholder="创空间密文变量 API_SECRET" value={msForm.secret}
            onChange={e => setMsForm(v => ({ ...v, secret: e.target.value }))} /></div>
        {msTestResult && <Hint kind={msTestResult.startsWith('连接成功') ? undefined : 'warn'}>{msTestResult}</Hint>}
        <div className="field"><label htmlFor="ms-phone">手机号（可选，仅旧凭据过期续期用）</label>
          <input id="ms-phone" inputMode="tel" autoComplete="tel" placeholder="11 位手机号，可留空" value={msPhone}
            onChange={e => setMsPhone(e.target.value.replace(/\D/g, '').slice(0, 11))} /></div>
        <p className="tiny muted">先「保存并测试」，再点「同步凭据」把本机已登录的零跑会话推送到魔搭云端。不会上传零跑密码；建议用家庭共享副账号同步，避免与手机主账号互踢。</p>
        {msSyncResult && <Hint kind={msSyncResult.startsWith('凭据同步成功') ? undefined : 'warn'}>{msSyncResult}</Hint>}
        <SheetButtons cancel={() => setModelscopeOpen(false)} label={msTesting ? '测试中…' : '保存并测试'}
          disabled={msTesting || !msForm.baseUrl.trim() || !msForm.secret.trim()} action={() => {
            setMsTesting(true);
            setModelScopeConfig({ baseUrl: msForm.baseUrl.trim(), secret: msForm.secret.trim() });
            void modelScopeHealth().then(res => {
              setMsTestResult(res.ok ? '连接成功' : res.reason === 'unauthorized' ? '管理密码不正确' : res.reason === 'unconfigured' ? '请先填写地址和密码' : '无法连接，请检查地址或创空间是否休眠');
              m.setToast(res.ok ? '魔搭服务已保存并连通' : '已保存，但连接测试未通过');
            }).catch(() => { setMsTestResult('无法连接'); m.setToast('已保存，连接测试失败'); }).finally(() => setMsTesting(false));
          }} />
        <div className="confirm-btns">
          <button className="btn ghost" type="button" disabled={msSyncing} onClick={() => setModelscopeOpen(false)}>关闭</button>
          <button className="btn accent" type="button" disabled={msSyncing || !m.modelscope.status.configured || m.mode !== 'cloud' || m.expired}
            onClick={() => {
              setMsSyncing(true); setMsSyncResult('');
              void syncModelScopeCredentials(msPhone.trim()).then(res => {
                setMsSyncResult(res.message);
                m.setToast(res.message);
                if (res.ok) void m.modelscope.syncNow();
              }).catch(() => { setMsSyncResult('同步失败，请检查网络'); }).finally(() => setMsSyncing(false));
            }}>{msSyncing ? '同步中…' : '同步凭据'}</button>
        </div>
      </Sheet>}
  </div></>;
}
