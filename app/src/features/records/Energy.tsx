import { MotionValue } from './MotionValue';
import { MotionRefresh, useCardEntrance, useChartReveal } from './useChartReveal';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ChildPageLink } from '../../ui/pageNavigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useModelContext } from '../context';
import { useSetting } from '../../data/preferences';
import type { EnergyDay } from '../../data/types';
import { localDay } from '../../data/ha/measurements';
import { drivingCalendar, energyWindow, previousEnergyWeek, previousEnergyMonth, type EnergyWeek } from '../../data/energyComposition';
import { weeklyRangeAchievement } from '../../data/tripSampleMetrics';
import { cloudDay } from '../../data/cloud/records';
import { fetchOfficialStats, type OfficialDailyRow } from '../../data/modelsource';
import { AppBar, Seg, Sheet, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { cardGroupOptions, catalogOrder, energyCards, initialCards, restoreCards, statTone, type EnergyCard as Card, type SavedCards } from './energyCards';
import { MetricCard, MiniPlot, PeriodMetric, StatIcon, statNumber, type Readings } from './PeriodMetric';
import { ExpenseCard } from './Expenses';
import { OfficialChargesCard } from './OfficialCharges';
import { DriveMap } from './DriveMap';
import { CompositionRing, CompositionReadings, EnergyCompositionCard, sumOfficialParts } from './EnergyComposition';
import { Trend } from './Trend';
import { useCardReorder } from './useCardReorder';
import { maintenanceRemaining } from './maintenance';

const cloudEnergyQueries = new Set(['energy', 'mileage-summary', 'mileage-days']);
const todayCards = new Set<Card>(['dayKm', 'dayKwh', 'dayKmWide', 'dayKwhWide']);
export function EnergyPage({ active }: { active: boolean }) {
  const m = useModelContext();
  const qc = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const jumpToExpense = search.get('section') === 'cost';
  const [trendPeriod, setTrendPeriod] = useState<'current' | 'week' | 'month'>('current');
  const [byVehicle, updateCards] = useSetting<Record<string, SavedCards>>('energyCards', {});
  const cards = restoreCards(byVehicle[m.vehicleId]);
  const hasCost = cards.includes('cost');
  const setCards = (next: Card[]) => updateCards(current => ({ ...current, [m.vehicleId]: { version: 4, cards: next } }));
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
  const timeZone = m.simulated ? undefined : 'Asia/Shanghai';
  const [today, setToday] = useState(() => m.simulated ? localDay(Date.now()) : cloudDay(Date.now()));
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
  useEffect(() => {
    if (!active) return;
    if (jumpToExpense && mileage && hasCost) document.getElementById('expense-statistics')?.scrollIntoView({ block: 'start' });
  }, [active, jumpToExpense, mileage, hasCost]);
  const useCloud = mileage && !!m.client && !m.expired;
  const fuel = m.current.powertrain === 'reev';
  const range = previousEnergyWeek(today);
  const [motionRefresh, setMotionRefresh] = useState(0);
  const [refreshingStats, setRefreshingStats] = useState(false);
  const vin = m.vehicles.find(v => v.id === m.vehicleId)?.vin || m.vehicleId;
  // 统计卡主数据源：魔搭官方统计库（完整日 + 每日累计快照），今天不呈现。
  const officialStats = useQuery({
    queryKey: ['official-stats', m.cloudKey, vin],
    queryFn: () => fetchOfficialStats(vin),
    enabled: active && mileage && m.modelscope.status.configured,
    retry: false,
    staleTime: 5 * 60_000,
    gcTime: 24 * 60 * 60_000,
    networkMode: 'offlineFirst',
  });
  const officialDaily = m.simulated ? [] as OfficialDailyRow[] : officialStats.data?.daily ?? [];
  const officialSummary = m.simulated ? null : officialStats.data?.summary ?? null;
  const officialLoading = m.simulated ? false : officialStats.isLoading;
  async function refreshStats() {
    if (refreshingStats) return;
    setMotionRefresh(n => n + 1);
    if (m.simulated) { m.setToast('当前为本机演示数据'); return; }
    setRefreshingStats(true);
    try {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['official-stats'] }),
        qc.invalidateQueries({ queryKey: ['official-charges'] }),
        qc.refetchQueries({ type: 'active', predicate: ({ queryKey: [source, kind, scope] }) =>
          source === 'cloud' && useCloud && scope === m.cloudKey && cloudEnergyQueries.has(String(kind)) }),
        m.modelscope.syncNow(),
      ]);
    } finally {
      setRefreshingStats(false);
    }
  }
  // Keep each request within the daily-data API's 31-day window.
  const monthRange = previousEnergyMonth(today);
  // 日级统计仅呈现官方已完整采集的日期，今天不呈现。
  const latestDay = cloudDay(Date.parse(today) - 86_400_000);
  const thisWeek = energyWindow('week', today);
  const currentWeek = { from: thisWeek.from, through: latestDay };
  const showTrend = cards.includes('trend');
  const previousMonth = showTrend && trendPeriod === 'month';
  const selectedRange = previousMonth ? monthRange : trendPeriod === 'current' ? currentWeek : range;
  // 今日里程/今日能耗保持原口径，仅在这两张卡启用时读取零跑云日值。
  const keepTodayCards = cards.some(key => todayCards.has(key));
  const queryDays = Math.max(7, cards.includes('monthKwhWide') ? Number(today.slice(-2)) : 0,
    showTrend && !previousMonth ? 7 + thisWeek.days : 0);
  const cloud = useQuery({ queryKey: ['cloud', 'energy', m.cloudKey, queryDays, today],
    queryFn: ({ signal }) => m.readCloudVehicle(signal, live => live.getEnergy(m.vehicleId, queryDays, signal, undefined, true)),
    enabled: active && useCloud && keepTodayCards, retry: false, staleTime: 5 * 60_000 });
  const percentile = m.simulated ? '1%' : officialSummary?.rank_percentile ?? null;
  const rankedEfficiency = m.simulated ? null : officialSummary?.rank_efficiency ?? null;
  const monthStart = energyWindow('month', today).from;
  const officialByDay = new Map(officialDaily.map(row => [row.day, row]));
  const weekParts = sumOfficialParts(officialDaily, range.from, range.through);
  const averageFuel = m.simulated ? 6.8 : officialSummary?.fuel_average ?? null;
  const showMap = mileage && cards.includes('monthDriveMap');
  const calendar = useMemo(() => drivingCalendar(today), [today]);
  const dayCount = showMap ? calendar.elapsed : previousMonth ? Number(monthRange.through.slice(-2)) + Number(today.slice(-2)) : 31;
  const fallback = new Map(m.energyPlaceholder(dayCount).map(row => [row.day, row]));
  const tripTotals = useMemo(() => {
    const byDay = new Map<string, Readings>();
    const hours: Readings[] = Array.from({ length: 24 }, () => ({ km: null, kwh: null }));
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const hour = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' });
    let energy: number | null = null;
    for (const trip of m.modelscope.records.trips) {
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
  }, [m.modelscope.records.trips, today, timeZone]);
  // 今日卡可读当天实时云值；其余卡片仍严格止于昨天，仅呈现官方完整日。
  const cloudDays = new Map(useCloud ? (cloud.data ?? []).map(row => [row.day, row]) : []);
  const makeRows = (preferOfficial: boolean, endDay: string = latestDay): EnergyDay[] => Array.from({ length: dayCount }, (_, i) => {
    const day = new Date(Date.parse(endDay) - (dayCount - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    const official = preferOfficial && day < today ? officialByDay.get(day) : undefined;
    const cloudRow = cloudDays.get(day), local = fallback.get(day), trip = tripTotals.byDay.get(day);
    // 其余卡片以魔搭官方完整日为准；今日里程/能耗仍走原零跑云 + 行程兜底口径
    const km = official?.mileage_km ?? cloudRow?.km ?? local?.km ?? trip?.km ?? null;
    const kwh = official?.energy_kwh ?? cloudRow?.kwh ?? local?.kwh ?? trip?.kwh ?? null;
    return { day, km, kwh, efficiency: km !== null && km > 0 && kwh !== null ? 100 * kwh / km : null };
  });
  const rows = makeRows(true);
  const todayRows = makeRows(false, today);
  const periodRows = {
    day: todayRows.slice(-1),
    week: rows.filter(row => row.day >= thisWeek.from && row.day <= latestDay),
    month: rows.filter(row => row.day >= monthStart && row.day <= latestDay),
  };
  // A partial trip sum can differ substantially from the first cloud reading.
  // Show complete daily mileage as soon as it is available, independently of kWh.
  const dailyLoading = officialLoading;
  function mileageLoading(days: EnergyDay[]) {
    return officialLoading && days.some(row => !officialByDay.has(row.day));
  }
  const showWeeklyRange = active && mileage && cards.includes('weekRangeAchievement');
  const weeklyRange = useMemo(() => showWeeklyRange ? weeklyRangeAchievement(m.modelscope.records.trips, today, timeZone) : null,
    [showWeeklyRange, m.modelscope.records.trips, today, timeZone]);
  const sinceCharge = useMemo(() => {
    const last = m.modelscope.records.charges
      .filter(c => !c.active && c.endedAt != null && c.endedAt >= c.startedAt)
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];
    if (!last) return { value: null, note: '暂无已完成充电' };
    const base = last.ext?.currentOdometerKm;
    if (base == null) return { value: null, note: '缺少充电里程读数' };
    const latest = m.modelscope.records.trips.reduce((max, trip) => {
      const km = trip.endOdometerKm ?? trip.startOdometerKm;
      return km != null && km > max ? km : max;
    }, base);
    return { value: Math.max(0, latest - base), note: '魔搭里程表差值' };
  }, [m.modelscope.records.charges, m.modelscope.records.trips]);
  const paired = periodRows.week.filter(row => row.km !== null && row.kwh !== null);
  const pairedKm = paired.reduce((sum, row) => sum + row.km!, 0);
  const eff = pairedKm ? paired.reduce((sum, row) => sum + row.kwh!, 0) * 100 / pairedKm : null;
  const lifetimeKwh = m.simulated ? 1741.6 : officialSummary?.total_kwh;
  const lifetimeLoading = officialLoading;
  const lifetimeDays = m.simulated ? 436 : officialSummary?.delivery_days;
  const lifetimeKm = m.simulated ? m.current.odometer : officialSummary?.total_km ?? m.current.odometer;
  // 保养提示：从购车起按累计里程与累计天数计算，首保 3000km 或 3 个月，后续每 10000km 或 1 年。
  const service = maintenanceRemaining(lifetimeKm, lifetimeDays);
  const recordedKwh = tripTotals.energy;
  const labelFor = (key: Card) => key === 'efficiency' && fuel ? '平均油耗' : energyCards[key].label;
  const editLabel = (key: Card) => {
    const info = energyCards[key];
    return 'period' in info ? labelFor(key) + (info.size === 'small' ? '（1×1）' : '（1×3）') : labelFor(key);
  };
  function move(from: Card, to: Card) {
    if (from === to) return;
    const next = cards.filter(key => key !== from);
    next.splice(next.indexOf(to), 0, from);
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
  const displayedWeek: EnergyWeek | null | undefined = m.simulated
    ? { ...range, parts: { drive: 86.9, climate: 8.6, other: 6.2 } }
    : weekParts ? { ...range, parts: { drive: weekParts.drive, climate: weekParts.climate, other: weekParts.other } } : undefined;
  const breakdown = m.simulated ? { drive: 86.9, climate: 8.6, other: 6.2 } : weekParts;
  const total = breakdown ? breakdown.drive + breakdown.climate + breakdown.other : null;
  const weekNote = m.simulated || breakdown ? '' : officialLoading ? '正在读取上周能耗…' : '上周暂无能耗分项。';
  function content(key: Card) {
    const info = energyCards[key];
    if ('period' in info) {
      const isToday = info.period === 'day';
      // 今日无行程且云端暂无实时值时显示 0，而不是沿用昨天的完整日值或显示空白。
      const days = isToday
        ? periodRows.day.map(row => ({ ...row, km: row.km ?? 0, kwh: row.kwh ?? 0 }))
        : periodRows[info.period];
      const km = info.metric === 'km', month = info.period === 'month';
      const monthOfficial = month ? officialDaily.filter(r => r.day >= monthStart && r.day <= latestDay)
        .map(r => km ? r.mileage_km : r.energy_kwh).filter((v): v is number => v != null) : [];
      const officialTotal = month && monthOfficial.length ? monthOfficial.reduce((a, b) => a + b, 0) : null;
      const loading = isToday ? useCloud && cloud.isLoading : officialTotal == null && (km ? mileageLoading(days) : dailyLoading);
      return <PeriodMetric label={info.label} icon={info.icon} metric={info.metric} period={info.period}
        wide={info.size === 'wide'} loading={loading} rows={days} hours={tripTotals.hours} officialTotal={officialTotal} />;
    }
    if (key === 'composition') return <EnergyCompositionCard active={active} today={today}
      daily={officialDaily} loading={officialLoading} />;
    if (key === 'monthDriveMap') return <DriveMap calendar={calendar} rows={rows} today={today}
      loading={officialLoading} />;
    if (key === 'cost') return <ExpenseCard active={active} />;
    if (key === 'officialCharges') return <OfficialChargesCard active={active} />;
    if (key === 'trend') {
      const days = rows.filter(row => row.day >= selectedRange.from && row.day <= selectedRange.through);
      return <Trend active={active} period={trendPeriod} choose={setTrendPeriod} rows={days}
        mileageLoading={mileageLoading(days)} loading={dailyLoading} />;
    }
    if (key === 'weekRangeAchievement') return <MetricCard icon={info.icon} label={info.label}
      reading={weeklyRange?.percent == null ? '—' : value(weeklyRange.percent, 1) + '%'}
      note={weeklyRange?.count ? weeklyRange.count + ' 段行程' : '暂无可比行程'} />;
    if (key === 'sinceChargeKm') return <MetricCard icon={info.icon} label={info.label}
      reading={value(sinceCharge.value, 1)} unit="km" note={sinceCharge.note} />;
    if (key === 'efficiency') return <MetricCard icon={fuel ? 'fuel' : 'bolt'} label={labelFor(key)} pending={fuel ? officialLoading && averageFuel == null : dailyLoading}
      reading={value(fuel ? averageFuel : eff, 1)} unit={fuel ? 'L/100km' : 'kWh/100km'}>
      {!fuel && !dailyLoading && <MiniPlot line points={periodRows.week.map(row => row.efficiency)} label="本周百公里能耗" />}
    </MetricCard>;
    if (key === 'rank') return <MetricCard icon="trophy" pending={officialLoading && percentile == null} label={rankedEfficiency != null ? '近6周排名' : '能耗排名'} reading={percentile || '—'} unit={percentile ? '超过车主比例' : undefined}
      note={rankedEfficiency != null ? value(rankedEfficiency, 1) + ' kWh/100km' : percentile ? '近 6 周' : officialLoading ? '正在读取排名…' : '暂无排名数据'}>
      {percentile && <RankBar percentile={percentile} />}
    </MetricCard>;
    if (key === 'totalDays') return <MetricCard icon="calendar" label={info.label} pending={lifetimeLoading && lifetimeDays == null} reading={statNumber(lifetimeDays, 0)} unit="天" note="交付以来" />;
    if (key === 'nextServiceDays' || key === 'nextServiceKm') {
      const byDays = key === 'nextServiceDays';
      const remaining = byDays ? service.days : service.km;
      return <MetricCard icon={info.icon} label="下次保养还剩" pending={lifetimeLoading && remaining == null}
        reading={statNumber(remaining, 0)} unit={byDays ? '天' : 'km'}
        note={remaining == null ? lifetimeLoading ? '正在读取…' : '缺少累计里程或天数'
          : remaining === 0 ? '已到保养周期' : byDays ? '3 个月 / 之后每 1 年' : '3000km / 之后每 10000km'} />;
    }
    if (key === 'totalKm') return <MetricCard icon="gauge" label={info.label} pending={lifetimeLoading && lifetimeKm == null} reading={statNumber(lifetimeKm, 0)} unit="km" note="车辆总里程" />;
    if (key === 'totalKwh') return <MetricCard icon="battery" label={info.label} pending={lifetimeLoading} reading={statNumber(lifetimeKwh ?? recordedKwh)} unit="kWh"
      note={!lifetimeLoading && lifetimeKwh == null && recordedKwh !== null ? '已记录行程' : '交付以来'} />;
    return <div className="card chart-card breakdown-card"><div className="chart-head"><h3><StatIcon icon={info.icon} />{info.label}</h3>
        <b className="num"><MotionValue pending={officialLoading && !breakdown} text={value(total, 1)} /> <small>kWh</small></b>
        {displayedWeek && <span className="breakdown-dates">{displayedWeek.from.slice(-5).replace('-', '/')}–{displayedWeek.through.slice(-5).replace('-', '/')}</span>}</div>
        {key === 'breakdownRing' ? <CompositionRing parts={breakdown} total={total} /> :
          <CompositionReadings parts={breakdown} total={total} />}
        {weekNote && <p className={weekNote.startsWith('正在') ? 'sr-only' : 'composition-note'} role="status">{weekNote}</p>}</div>;
  }
  return <div className="energy-screen" hidden={!active}><AppBar title="统计" className="root-heading" action={mileage ?
    <div className="stats-actions" role="group" aria-label="统计操作">
      {!editing && (m.simulated || useCloud || m.modelscope.status.configured) && <button type="button" className="appbar-action icon-action" aria-label="刷新统计"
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
