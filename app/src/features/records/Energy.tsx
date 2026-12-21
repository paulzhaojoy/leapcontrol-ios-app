import { MotionValue } from './MotionValue';
import { MotionRefresh, useCardEntrance, useChartReveal } from './useChartReveal';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ChildPageLink } from '../../ui/pageNavigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useModelContext } from '../context';
import { useSetting } from '../../data/preferences';
import { haEnergy, haWeeklyEnergy } from '../../data/ha/ledger';
import type { EnergyDay } from '../../data/types';
import { localDay, numberOf } from '../../data/ha/measurements';
import { drivingCalendar, energyWindow, previousEnergyWeek, previousEnergyMonth, type EnergyWeek } from '../../data/energyComposition';
import { weeklyRangeAchievement } from '../../data/tripSampleMetrics';
import { chargeCycleMetrics } from '../../data/chargeCycleMetrics';
import { cloudDay } from '../../data/cloud/records';
import { transientVehicleStateFailure } from '../../data/cloud/polling';
import { AppBar, Seg, Sheet, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { cardGroupOptions, catalogOrder, energyCards, statTone, type EnergyCard as Card } from './energyCards';
import { MetricCard, MiniPlot, PeriodMetric, StatIcon, statNumber, type Readings } from './PeriodMetric';
import { ExpenseCard } from './Expenses';
import { DriveMap } from './DriveMap';
import { CompositionRing, CompositionReadings, EnergyCompositionCard, useCloudComposition } from './EnergyComposition';
import { Trend } from './Trend';
import { useCardReorder } from './useCardReorder';

const initialCards: Card[] = ['monthKm', 'weekKm', 'efficiency', 'rank', 'trend', 'totalDays', 'totalKm', 'totalKwh', 'breakdown', 'cost'];
type SavedCards = string[] | { version?: number; cards: string[] };
const cloudEnergyQueries = new Set(['energy', 'energy-month', 'energy-week', 'energy-fuel', 'energy-rank', 'energy-composition', 'mileage-summary', 'mileage-days', 'lifetime-energy']);
const retryEnergy = (failures: number, error: unknown) => failures === 0 && transientVehicleStateFailure(error);
function restoreCards(saved?: SavedCards): Card[] {
  if (!saved) return initialCards;
  // 早期数组布局始终在末尾展示费用卡；新布局只显示用户保留的卡片。
  const list = Array.isArray(saved) ? [...saved, 'cost'] : saved.cards;
  const migrated = list.flatMap(key => key === 'stats' ? ['weekKm', 'efficiency'] : [key])
    .filter((key): key is Card => Object.hasOwn(energyCards, key));
  if (Array.isArray(saved) || saved.version !== 2) {
    const last = Math.max(migrated.indexOf('weekKm'), migrated.indexOf('efficiency'), migrated.indexOf('rank'));
    migrated.splice(last + 1, 0, 'totalDays', 'totalKm', 'totalKwh', 'monthKm');
  }
  return [...new Set(migrated)];
}
export function EnergyPage({ active }: { active: boolean }) {
  const m = useModelContext();
  const qc = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const jumpToExpense = search.get('section') === 'cost';
  const [trendPeriod, setTrendPeriod] = useState<'week' | 'month'>('week');
  const [byVehicle, updateCards] = useSetting<Record<string, SavedCards>>('energyCards', {});
  const cards = restoreCards(byVehicle[m.vehicleId]);
  const hasCost = cards.includes('cost');
  const setCards = (next: Card[]) => updateCards(current => ({ ...current, [m.vehicleId]: { version: 2, cards: next } }));
  function closeCostLink() {
    const next = new URLSearchParams(search);
    next.delete('section');
    setSearch(next, { replace: true });
  }
  const [editing, setEditing] = useState(false);
  const adding = search.get('section') === 'cards';
  const openedLibrary = useRef(false);
  const closingLibrary = useRef(false);
  function openLibrary() {
    const next = new URLSearchParams(search);
    next.set('section', 'cards');
    openedLibrary.current = true;
    setSearch(next);
  }
  function closeLibrary() {
    // History traversal is asynchronous. Two dismissals must not pop the statistics page.
    if (closingLibrary.current) return;
    closingLibrary.current = true;
    if (openedLibrary.current) navigate(-1);
    else {
      const next = new URLSearchParams(search);
      next.delete('section');
      setSearch(next, { replace: true });
    }
  }
  useEffect(() => {
    if (adding) setEditing(true);
    else {
      openedLibrary.current = false;
      closingLibrary.current = false;
    }
  }, [adding]);
  const [group, setGroup] = useState<typeof cardGroupOptions[number][0]>('small');
  const added = useRef<Card | null>(null);
  useEffect(() => {
    if (!adding && added.current) {
      document.querySelector(`[data-energy-card="${added.current}"]`)?.scrollIntoView({ block: 'center' });
      added.current = null;
    }
  }, [adding]);
  const mileage = m.canSee('mileage');
  const history = useQuery({ queryKey: ['ha', 'energy', m.ha.config?.url, m.ha.vin, 31],
    queryFn: ({ signal }) => haEnergy(m.ha.config!, m.ha.vin, 31, signal),
    enabled: active && mileage && m.usesHA && m.ha.connected && !!m.ha.vin,
    retry: false, staleTime: 120_000, refetchInterval: query => query.state.data?.pending ? 60_000 : false });
  const timeZone = m.mode === 'ha' ? history.data?.timeZone : m.simulated ? undefined : 'Asia/Shanghai';
  const [today, setToday] = useState(() => m.mode === 'ha' || m.simulated ? localDay(Date.now()) : cloudDay(Date.now()));
  useEffect(() => {
    if (!active) return;
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone });
    let timer: ReturnType<typeof setTimeout>;
    function syncDay() {
      clearTimeout(timer);
      const now = Date.now();
      setToday(date.format(now));
      // A local date boundary in any supported time zone falls on a whole minute.
      timer = setTimeout(syncDay, 60_000 - now % 60_000);
    }
    syncDay();
    document.addEventListener('visibilitychange', syncDay);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', syncDay); };
  }, [active, timeZone]);
  const refetchHistory = history.refetch;
  const haDay = history.data?.today;
  useEffect(() => {
    if (active && mileage && m.mode === 'ha' && m.ha.connected && haDay && today !== haDay) void refetchHistory();
  }, [active, mileage, m.mode, m.ha.connected, today, haDay, refetchHistory]);
  useEffect(() => {
    if (!active) return;
    if (jumpToExpense && mileage && hasCost) document.getElementById('expense-statistics')?.scrollIntoView({ block: 'start' });
  }, [active, jumpToExpense, mileage, hasCost]);
  const useCloud = mileage && !!m.client && !m.expired;
  const fuel = m.current.powertrain === 'reev';
  const range = previousEnergyWeek(today);
  const showBreakdown = cards.includes('breakdown') || cards.includes('breakdownRing');
  const haWeekEnabled = active && showBreakdown && mileage && m.mode === 'ha' && m.ha.connected && !!m.ha.vin;
  const weekKey = ['cloud', 'energy-week', m.cloudKey, range.from] as const;
  const forceHaWeek = useRef(false);
  const [motionRefresh, setMotionRefresh] = useState(0);
  const [refreshingStats, setRefreshingStats] = useState(false);
  const week = useQuery({
    queryKey: weekKey,
    queryFn: async ({ signal }) => {
      const data = await m.readCloudVehicle(signal, live => live.getWeeklyEnergy(m.vehicleId, range.from, range.through));
      if (data === null && qc.getQueryData<EnergyWeek>(weekKey)) throw new Error('本次未返回上周能耗');
      return data;
    },
    enabled: active && useCloud && showBreakdown, retry: retryEnergy, retryDelay: 4_000,
    staleTime: query => query.state.data === null ? 300_000 : 3_600_000,
    gcTime: 86_400_000,
  });
  const haWeek = useQuery({
    queryKey: ['ha', 'energy-week', m.ha.config?.url, m.ha.vin, range.from],
    queryFn: ({ signal }) => {
      const force = forceHaWeek.current;
      forceHaWeek.current = false;
      return haWeeklyEnergy(m.ha.config!, m.ha.vin, signal, force);
    },
    enabled: haWeekEnabled, staleTime: 3_600_000, retry: false,
  });
  const fuelAverage = useQuery({
    queryKey: ['cloud', 'energy-fuel', m.cloudKey, today],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getFuelAverage(m.vehicleId)),
    enabled: active && useCloud && fuel && cards.includes('efficiency'), retry: false, staleTime: 300_000,
  });
  async function refreshStats() {
    if (refreshingStats) return;
    setMotionRefresh(n => n + 1);
    if (m.simulated) { m.setToast('当前为本机演示数据'); return; }
    setRefreshingStats(true);
    forceHaWeek.current = haWeekEnabled;
    try {
      await qc.refetchQueries({ type: 'active', predicate: ({ queryKey: [source, kind, scope, vin] }) => {
        if (source === 'cloud') return useCloud && scope === m.cloudKey && cloudEnergyQueries.has(String(kind));
        return source === 'ha' && (kind === 'energy' || kind === 'energy-week') && scope === m.ha.config?.url && vin === m.ha.vin;
      } });
    } finally {
      forceHaWeek.current = false;
      setRefreshingStats(false);
    }
  }
  // Keep each request within the daily-data API's 31-day window.
  const monthRange = previousEnergyMonth(today);
  const showTrend = cards.includes('trend');
  const previousMonth = showTrend && trendPeriod === 'month';
  const selectedRange = previousMonth ? monthRange : range;
  const queryDays = Math.max(7, cards.includes('monthKwhWide') ? Number(today.slice(-2)) : 0,
    showTrend && !previousMonth ? 7 + energyWindow('week', today).days : 0);
  const cloud = useQuery({ queryKey: ['cloud', 'energy', m.cloudKey, queryDays, today],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getEnergy(m.vehicleId, queryDays, signal)),
    enabled: active && useCloud, retry: false, staleTime: 5 * 60_000 });
  const monthlyCloud = useQuery({
    queryKey: ['cloud', 'energy-month', m.cloudKey, monthRange.from],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getEnergy(m.vehicleId, Number(monthRange.through.slice(-2)),
      signal, Date.parse(monthRange.through + 'T23:59:59.999+08:00'))),
    enabled: active && previousMonth && useCloud && !cloud.isFetching, retry: false, staleTime: 3_600_000,
  });
  const rank = useQuery({
    queryKey: ['cloud', 'energy-rank', m.cloudKey], queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getEnergyRank(m.vehicleId)),
    enabled: active && useCloud && cards.includes('rank'), retry: false, staleTime: 300_000,
  });
  const percentile = m.simulated ? '1%' : rank.data?.rank;
  const rankedEfficiency = m.simulated ? null : rank.data?.efficiency;
  const monthStart = energyWindow('month', today).from;
  const monthSplit = useCloudComposition(monthStart, today, active && (cards.includes('monthKwh') || cards.includes('monthKwhWide')));
  const monthKwh = monthSplit.data ? monthSplit.data.drive + monthSplit.data.climate + monthSplit.data.other : null;
  const summary = useQuery({ queryKey: ['cloud', 'mileage-summary', m.cloudKey, monthStart],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getMileageSummary(m.vehicleId, signal)),
    enabled: active && useCloud, retry: false, staleTime: 300_000 });
  const lifetimeFrom = summary.data?.lifetimeFrom;
  const lifetime = useQuery({
    queryKey: ['cloud', 'lifetime-energy', m.cloudKey, lifetimeFrom],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getLifetimeEnergy(m.vehicleId, lifetimeFrom!, signal)),
    enabled: active && useCloud && cards.includes('totalKwh') && lifetimeFrom != null,
    retry: false, staleTime: 300_000,
  });
  const showMap = mileage && cards.includes('monthDriveMap');
  const calendar = useMemo(() => drivingCalendar(today), [today]);
  const earlierMileage = useQuery({
    queryKey: ['cloud', 'mileage-days', m.cloudKey, calendar.days[0], monthRange.through],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live =>
      live.getMileageDays(m.vehicleId, calendar.days[0], monthRange.through, signal)),
    enabled: active && showMap && useCloud, retry: false, staleTime: 3_600_000,
  });
  const dayCount = showMap ? calendar.elapsed : previousMonth ? Number(monthRange.through.slice(-2)) + Number(today.slice(-2)) : 31;
  const fallback = new Map(m.energyPlaceholder(dayCount).map(row => [row.day, row]));
  const tripTotals = useMemo(() => {
    const byDay = new Map<string, Readings>();
    const hours: Readings[] = Array.from({ length: 24 }, () => ({ km: null, kwh: null }));
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const hour = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' });
    let energy: number | null = null;
    for (const trip of m.records.trips) {
      const day = date.format(trip.startedAt);
      const total = byDay.get(day) ?? { km: null, kwh: null };
      const bucket = day === today && !trip.mileageRemainder && !trip.reconstructed ? hours[Number(hour.format(trip.startedAt))] : null;
      if (trip.distanceKm !== null) {
        total.km = (total.km ?? 0) + trip.distanceKm;
        if (bucket) bucket.km = (bucket.km ?? 0) + trip.distanceKm;
      }
      if (trip.energyKwh !== null) {
        total.kwh = (total.kwh ?? 0) + trip.energyKwh;
        energy = (energy ?? 0) + trip.energyKwh;
        if (bucket) bucket.kwh = (bucket.kwh ?? 0) + trip.energyKwh;
      }
      byDay.set(day, total);
    }
    return { byDay, energy, hours };
  }, [m.records.trips, today, timeZone]);
  const haDays = new Map(mileage && m.ha.vin ? history.data?.daily.map(row => [row.day, row]) : []);
  const officialMileage = new Map([...(showMap ? earlierMileage.data ?? [] : []), ...(summary.data?.daily ?? [])]
    .map(row => [row.day, row.km]));
  const cloudDays = new Map(useCloud ? [...(previousMonth ? monthlyCloud.data ?? [] : []), ...(cloud.data ?? [])].map(row => [row.day, row]) : []);
  const end = Date.parse(today);
  const rows: EnergyDay[] = Array.from({ length: dayCount }, (_, i) => {
    const day = new Date(end - (dayCount - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    const cloudRow = cloudDays.get(day), ha = haDays.get(day), local = fallback.get(day), trip = tripTotals.byDay.get(day);
    const km = cloudRow?.km ?? officialMileage.get(day) ?? ha?.km ?? local?.km ?? trip?.km ?? null;
    const kwh = cloudRow?.kwh ?? ha?.kwh ?? local?.kwh ?? trip?.kwh ?? null;
    return { day, km, kwh, efficiency: km !== null && km > 0 && kwh !== null ? 100 * kwh / km : null };
  });
  const periodRows = { day: rows.slice(-1), week: rows.slice(-energyWindow('week', today).days), month: rows.slice(-Number(today.slice(-2))) };
  // A partial trip sum can differ substantially from the first cloud/HA reading.
  // Show complete daily mileage as soon as it is available, independently of kWh.
  const dailyLoading = cloud.isLoading || history.isLoading;
  function mileageLoading(days: EnergyDay[]) {
    return summary.isLoading || (dailyLoading && days.some(row => !officialMileage.has(row.day)));
  }
  const showWeeklyRange = active && mileage && cards.includes('weekRangeAchievement');
  const weeklyRange = useMemo(() => showWeeklyRange ? weeklyRangeAchievement(m.records.trips, today, timeZone) : null,
    [showWeeklyRange, m.records.trips, today, timeZone]);
  const showCycle = active && mileage && (cards.includes('sinceChargeKm') || cards.includes('sinceChargeKwh'));
  const { loadCharges } = m.cloudRecords;
  useEffect(() => {
    if (showCycle && m.mode === 'cloud') void loadCharges().catch(() => {});
  }, [showCycle, m.mode, loadCharges]);
  const liveTrip = (m.usesPhone && m.cloudRecords.activeTrip) || (m.usesHA && m.ha.activeTrip) || undefined;
  const cycle = useMemo(() => showCycle ? chargeCycleMetrics(m.records.charges, m.records.trips,
    liveTrip ? { ...liveTrip.record, distanceKm: liveTrip.distanceKm } : undefined, [
      { history: m.cloudRecords.frames, current: m.current.reportedAt ? [{ at: m.current.reportedAt,
        changed: ['odometer'], data: { odometer: m.current.odometer } }] : [] },
      ...(m.usesHA && m.ha.connected ? [{ history: m.ha.frames, current: m.ha.currentFrames }] : []),
    ]) : null, [showCycle, m.records, liveTrip, m.cloudRecords.frames, m.current.reportedAt, m.current.odometer,
    m.usesHA, m.ha.connected, m.ha.frames, m.ha.currentFrames]);
  const paired = periodRows.week.filter(row => row.km !== null && row.kwh !== null);
  const pairedKm = paired.reduce((sum, row) => sum + row.km!, 0);
  const eff = pairedKm ? paired.reduce((sum, row) => sum + row.kwh!, 0) * 100 / pairedKm : null;
  const haReading = m.usesHA && mileage ? m.ha.currentReading : undefined;
  const lifetimeKwh = m.simulated ? 1741.6 : summary.data?.totalEnergy ?? lifetime.data ?? numberOf(haReading?.used);
  const lifetimeLoading = summary.isLoading || lifetime.isLoading || (lifetimeKwh == null && m.tripsLoading);
  const lifetimeDays = m.simulated ? 436 : summary.data?.deliveryDays ?? numberOf(haReading?.deliveryDays);
  const lifetimeKm = summary.data?.totalKm ?? m.current.odometer ?? numberOf(haReading?.odometer);
  const recordedKwh = tripTotals.energy;
  const labelFor = (key: Card) => key === 'efficiency' && fuel ? '平均油耗' : energyCards[key].label;
  const editLabel = (key: Card) => {
    const info = energyCards[key];
    return 'period' in info ? labelFor(key) + (info.size === 'small' ? '（1×1）' : '（1×3）') : labelFor(key);
  };
  function move(from: Card, to: Card) {
    if (from === to) return;
    const next = cards.filter(key => key !== from);
    next.splice(cards.indexOf(to), 0, from);
    setCards(next);
  }
  const page = useCardReorder(active && editing && !adding, move);
  useCardEntrance(page, mileage);
  function toggleEditing() {
    if (jumpToExpense) closeCostLink();
    if (adding) closeLibrary();
    if (!editing) page.current?.closest('.app-view')?.scrollTo({ top: 0 });
    setEditing(!editing);
  }
  const usingHaFallback = m.mode === 'ha' && haWeek.data === null;
  const fallbackWeek = usingHaFallback ? history.data : undefined;
  const earlierCloudWeek = week.isError && !week.data
    ? qc.getQueryData<EnergyWeek>(['cloud', 'energy-week', m.cloudKey, previousEnergyWeek(range.from).from]) : undefined;
  const haDate = new Intl.DateTimeFormat('sv-SE', { timeZone });
  const displayedWeek: EnergyWeek | null | undefined = m.simulated ? { ...range, parts: { drive: 86.9, climate: 8.6, other: 6.2 } } :
    m.mode !== 'ha' ? week.data ?? earlierCloudWeek : haWeek.data ? {
      from: haDate.format(haWeek.data.begin), through: haDate.format(haWeek.data.end), parts: haWeek.data.parts,
    } : fallbackWeek?.breakdown.parts ? { ...fallbackWeek.week, parts: fallbackWeek.breakdown.parts } : undefined;
  const breakdown = displayedWeek?.parts;
  const incompleteHaWeek = !!(fallbackWeek && breakdown && fallbackWeek.breakdown.count < 7);
  const total = breakdown && breakdown.drive !== null && breakdown.climate !== null && breakdown.other !== null
    ? breakdown.drive + breakdown.climate + breakdown.other : null;
  const weeklyRead = m.mode === 'ha' ? usingHaFallback ? history : haWeek : week;
  const weekNote = m.simulated ? '' :
    weeklyRead.isFetching && !breakdown ? '正在读取上周能耗…' :
    weeklyRead.fetchStatus === 'paused' && !breakdown ? '网络恢复后将读取上周能耗。' :
    weeklyRead.isError ? breakdown ? '更新失败，显示上次数据。' : '上周能耗读取失败，可刷新重试。' :
    incompleteHaWeek ? '已有 ' + fallbackWeek!.breakdown.count + ' / 7 天的完整分项' :
    !breakdown ? '上周暂无能耗分项。' : total === null ? '上周部分能耗分项暂不可用。' : '';
  const averageFuel = m.simulated ? 6.8 : m.mode === 'ha' ? history.data?.fuel : fuelAverage.data;
  function content(key: Card) {
    const info = energyCards[key];
    if ('period' in info) {
      const days = periodRows[info.period];
      const km = info.metric === 'km', month = info.period === 'month';
      const officialTotal = month ? (km ? summary.data?.monthKm : monthKwh) : null;
      const loading = officialTotal == null && (km ? mileageLoading(days) : dailyLoading || (month && monthSplit.isLoading));
      return <PeriodMetric label={info.label} icon={info.icon} metric={info.metric} period={info.period}
        wide={info.size === 'wide'} loading={loading} rows={days} hours={tripTotals.hours} officialTotal={officialTotal} />;
    }
    if (key === 'composition') return <EnergyCompositionCard active={active} today={today} haDays={history.data?.daily}
      haLoading={history.isFetching} haError={history.isError} />;
    if (key === 'monthDriveMap') return <DriveMap calendar={calendar} rows={rows} today={today}
      loading={earlierMileage.isLoading || summary.isLoading || history.isLoading} />;
    if (key === 'cost') return <ExpenseCard active={active} />;
    if (key === 'trend') {
      const days = rows.filter(row => row.day >= selectedRange.from && row.day <= selectedRange.through);
      return <Trend active={active} period={trendPeriod} choose={setTrendPeriod} rows={days}
        mileageLoading={previousMonth ? dailyLoading || monthlyCloud.isLoading : mileageLoading(days)}
        loading={dailyLoading || (previousMonth && monthlyCloud.isLoading)} />;
    }
    if (key === 'weekRangeAchievement') return <MetricCard icon={info.icon} label={info.label} pending={m.tripsLoading}
      reading={weeklyRange?.percent == null ? '—' : value(weeklyRange.percent, 1) + '%'}
      note={weeklyRange?.count ? weeklyRange.count + ' 段行程' : m.tripsLoading ? '正在读取行程' : '暂无可比行程'} />;
    if (key === 'sinceChargeKm' || key === 'sinceChargeKwh') {
      const km = key === 'sinceChargeKm', reading = km ? cycle?.km : cycle?.kwh;
      let note = reading?.note;
      if (reading && reading.value == null) {
        if (m.chargesLoading || m.tripsLoading || m.cloudRecords.awaitingOfficialCharges) note = '正在读取记录';
        else if (cycle?.chargeEndedAt == null && (m.cloudRecords.error || m.usesHA && m.ha.chargeUnavailable)) note = '充电记录读取失败';
      }
      return <MetricCard icon={info.icon} label={info.label} reading={value(reading?.value, 1)} unit={km ? 'km' : 'kWh'} note={note}
        pending={m.tripsLoading || (m.mode === 'cloud' && m.cloudRecords.awaitingOfficialCharges)} />;
    }
    if (key === 'efficiency') return <MetricCard icon={fuel ? 'fuel' : 'bolt'} label={labelFor(key)} pending={fuel ? fuelAverage.isLoading : dailyLoading}
      reading={value(fuel ? averageFuel : eff, 1)} unit={fuel ? 'L/100km' : 'kWh/100km'}>
      {!fuel && !dailyLoading && <MiniPlot line points={periodRows.week.map(row => row.efficiency)} label="本周百公里能耗" />}
    </MetricCard>;
    if (key === 'rank') return <MetricCard icon="trophy" pending={rank.isLoading} label={rankedEfficiency != null ? '近6周排名' : '能耗排名'} reading={percentile || '—'} unit={percentile ? '超过车主比例' : undefined}
      note={rankedEfficiency != null ? value(rankedEfficiency, 1) + ' kWh/100km' : percentile ? '近 6 周' : rank.isFetching ? '正在读取排名…' : m.mode === 'ha' ? '登录后查看排名' : '暂无排名数据'}>
      {percentile && <RankBar percentile={percentile} />}
    </MetricCard>;
    if (key === 'totalDays') return <MetricCard icon="calendar" label={info.label} pending={summary.isLoading} reading={statNumber(lifetimeDays, 0)} unit="天" note="交付以来" />;
    if (key === 'totalKm') return <MetricCard icon="gauge" label={info.label} pending={summary.isLoading} reading={statNumber(lifetimeKm, 0)} unit="km" note="车辆总里程" />;
    if (key === 'totalKwh') return <MetricCard icon="battery" label={info.label} pending={lifetimeLoading} reading={statNumber(lifetimeKwh ?? recordedKwh)} unit="kWh"
      note={!lifetimeLoading && lifetimeKwh == null && recordedKwh !== null ? '已记录行程' : '交付以来'} />;
    return <div className="card chart-card breakdown-card"><div className="chart-head"><h3><StatIcon icon={info.icon} />{info.label}</h3>
        <b className="num">{incompleteHaWeek && '小计 '}<MotionValue pending={weeklyRead.isLoading && !breakdown} text={value(total, 1)} /> <small>kWh</small></b>
        {displayedWeek && <span className="breakdown-dates">{displayedWeek.from.slice(-5).replace('-', '/')}–{displayedWeek.through.slice(-5).replace('-', '/')}</span>}</div>
        {key === 'breakdownRing' ? <CompositionRing parts={breakdown} total={total} /> :
          <CompositionReadings parts={breakdown} total={total} />}
        {displayedWeek && displayedWeek.from !== range.from && <p className="composition-note">{displayedWeek.from} – {displayedWeek.through}</p>}
        {weekNote && <p className={weeklyRead.isFetching && !breakdown ? 'sr-only' : 'composition-note'} role="status">{weekNote}</p>}</div>;
  }
  return <div className="energy-screen" hidden={!active}><AppBar title="统计" className="root-heading" action={mileage ?
    <div className="stats-actions" role="group" aria-label="统计操作">
      {!editing && (m.simulated || useCloud || m.ha.connected) && <button type="button" className="appbar-action icon-action" aria-label="刷新统计"
        title="刷新统计" aria-busy={refreshingStats} disabled={refreshingStats} onClick={() => void refreshStats()}><Icon name="refresh" size={21} /></button>}
      <button type="button" className={'appbar-action ' + (editing ? 'finish-editing' : 'icon-action')} aria-label={editing ? '完成' : '编辑'}
        title={editing ? '完成' : '编辑'} onClick={toggleEditing}>{editing ? '完成' : <Icon name="statsEdit" size={22} />}</button>
    </div> : undefined} />
    <div className="page energy-page" ref={page}>{!mileage ? <MileageNotice /> : <>
      {editing && <div className="card-edit-toolbar"><span>长按卡片排序</span>
        <button type="button" aria-expanded={adding} aria-controls="energy-card-library"
          onClick={openLibrary}><Icon name="plus" size={17} />添加卡片</button></div>}
      {active && adding && <Sheet title="添加统计卡片" close={closeLibrary} className="card-library" showClose>
      <section id="energy-card-library" aria-label="添加统计卡片">
      <Seg options={cardGroupOptions} current={group} choose={setGroup} label="卡片类别" />
      <div className="library-grid">{catalogOrder.filter(key => energyCards[key].size === group).map(key => {
        const installed = cards.includes(key);
        const icon = key === 'efficiency' && fuel ? 'fuel' : energyCards[key].icon;
        return <button type="button" className="library-item" key={key} data-card-option={key} data-tone={statTone(key)} disabled={installed}
          aria-label={(installed ? '已添加' : '添加') + editLabel(key)}
          onClick={() => { added.current = key; setCards([...cards, key]); closeLibrary(); }}>
          <span className="library-icon"><StatIcon icon={icon} /></span><span>{labelFor(key)}</span>
          <Icon name={installed ? 'check' : 'plus'} size={14} /></button>;
      })}</div>
      </section></Sheet>}
      {!cards.length && !editing && <div className="empty-stats">
        <StatIcon icon="chart" /><b>还没有统计卡片</b><button className="btn secondary" onClick={openLibrary}>添加卡片</button></div>}
      <MotionRefresh.Provider value={motionRefresh}>
      <div className="energy-grid" data-no-tab-swipe={editing || undefined}>{cards.map((key, i) => <article key={key} data-energy-card={key} data-tone={statTone(key)}
        className={'energy-card' + (energyCards[key].size === 'small' ? ' compact-metric' : '') + (editing ? ' editing' : '')}>
        {editing && <><button className="card-del" aria-label={'删除' + editLabel(key)} onClick={() => setCards(cards.filter(item => item !== key))}><Icon name="minus" size={15} /></button>
          <button className="sr-only" disabled={i === 0} onClick={() => move(key, cards[i - 1])}>向上移动{editLabel(key)}</button>
          <button className="sr-only" disabled={i === cards.length - 1} onClick={() => move(key, cards[i + 1])}>向下移动{editLabel(key)}</button></>}
        {content(key)}
      </article>)}</div>
      </MotionRefresh.Provider>
      {active && jumpToExpense && !hasCost && <Sheet title="充电费用明细" close={closeCostLink} showClose><ExpenseCard active /></Sheet>}
    </>}

    </div></div>;
}
function RankBar({ percentile }: { percentile: string }) {
  const reveal = useChartReveal<HTMLSpanElement>(percentile);
  return <div className="rank-progress" aria-label={'超过 ' + percentile + ' 的车主'}>
    <span data-grow="X" ref={reveal} style={{ width: Math.min(100, Math.max(0, parseFloat(percentile) || 0)) + '%' }} />
  </div>;
}

export function MileageNotice() {
  return <div className="card grant-card"><div className="confirm-ic"><Icon name="chart" /></div><b>里程能耗未授权</b><ChildPageLink className="link" to="/vehicle-access">查看车辆授权</ChildPageLink></div>;
}
