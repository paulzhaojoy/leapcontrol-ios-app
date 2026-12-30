import { MotionValue } from './MotionValue';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { TrackSample, Trip } from '../../data/ha/measurements';
import { cltcTripRangeMetrics, tripSampleMetrics, tripSocUsedText } from '../../data/tripSampleMetrics';
import { value } from '../../ui/components';
import { useSavedPageView } from '../../ui/pageNavigation';
import { Icon, type IconName } from '../../ui/Icon';

export type DetailMetric = { label: string; icon: IconName; reading: string; unit?: string; action?: ReactNode };

export function DetailMetrics({ items }: { items: DetailMetric[] }) {
  return <dl className="trip-metrics">{items.map(({ label, icon, reading, unit, action }, i) =>
    <div className="tm" key={label}>
      <dt className="metric-label"><Icon name={icon} size={13} />{label}{action}</dt>
      <dd><b className="num"><MotionValue text={reading} index={i} /></b>{unit && <> <small>{unit}</small></>}</dd>
    </div>)}</dl>;
}

export function useRecordFace() {
  const saved = useSavedPageView();
  // Defer sorting samples and building SVG paths until a chart is requested.
  // Keep it mounted afterwards so a switch back restores the chosen series.
  const [view, setView] = useState<'initial' | 'data' | 'chart'>(saved?.folds['record-data'] === false ? 'chart' : 'initial');
  return { view, showChart: () => setView('chart'), showData: () => setView(current => current === 'initial' ? current : 'data') };
}

export function RecordFaces({ title, chart, children, face }: {
  title: string; chart?: ReactNode; children: ReactNode; face: ReturnType<typeof useRecordFace>;
}) {
  const data = face.view !== 'chart' || !chart;
  const id = useId();
  return <div className="record-stack" data-active={data ? 'data' : 'chart'}>
    {chart && face.view !== 'initial' && <div className="record-face" hidden={data}>{chart}</div>}
    <div className="record-face" hidden={!data} id={id}
      onFocusCapture={face.showData} onClickCapture={face.showData}>
      <h2 className="record-face-title"><Icon name="chart" size={17} />{title}</h2>
      {children}
    </div>
    {chart && <button type="button" className="record-face-switch" data-page-fold="record-data"
      aria-label={'显示' + (data ? '采样曲线' : title)} aria-expanded={data} aria-controls={id}
      onClick={data ? face.showChart : face.showData}><span>{data ? '采样曲线' : title}</span></button>}
  </div>;
}

export function MoreTripMetrics({ trip, samples, footer, showAll }: { trip: Trip; samples: TrackSample[]; footer: ReactNode; showAll?: boolean }) {
  const { highestSpeed, stoppedMs, rangeStart, rangeEnd, achievement } = useMemo(() => tripSampleMetrics(trip, samples), [trip, samples]);
  const { start: cltcStart, end: cltcEnd, achievement: cltcAchievement } = cltcTripRangeMetrics(trip);
  // 魔搭云端存了精确最高速度与车内温度采样；采样曲线算出的速度仅作降级。
  const cloudSpeed = trip.maxSpeedKmh;
  const interior = trip.interiorTempSamples ?? [];
  const interiorTemps = interior.map(s => s.value).filter((v): v is number => v != null);
  const interiorMin = interiorTemps.length ? Math.min(...interiorTemps) : null;
  const interiorMax = interiorTemps.length ? Math.max(...interiorTemps) : null;
  const groups: DetailMetric[][] = [
    [
      { label: '起始表显续航', icon: 'route', reading: value(rangeStart), unit: 'km' },
      { label: '结束表显续航', icon: 'route', reading: value(rangeEnd), unit: 'km' },
      { label: '续航达成率', icon: 'batterybar', reading: value(achievement, 1), unit: '%' },
    ],
    [
      { label: 'CLTC 起始表显续航', icon: 'route', reading: value(cltcStart), unit: 'km' },
      { label: 'CLTC 结束表显续航', icon: 'route', reading: value(cltcEnd), unit: 'km' },
      { label: 'CLTC 续航达成率', icon: 'batterybar', reading: value(cltcAchievement, 1), unit: '%' },
    ],
    [
      { label: '最高速度', icon: 'gauge', reading: value(cloudSpeed ?? highestSpeed), unit: 'km/h' },
      { label: '静止等待', icon: 'pause', reading: value(
        trip.idleWaitSec != null ? trip.idleWaitSec / 60 : (stoppedMs == null ? null : stoppedMs / 60_000), 1), unit: '分钟' },
      { label: 'SOC 消耗', icon: 'battery', reading: tripSocUsedText(trip.socStart, trip.socEnd) },
    ],
  ];
  if (interiorTemps.length) {
    groups.push([
      { label: '车内最低温', icon: 'thermometer', reading: value(interiorMin, 1), unit: '°C' },
      { label: '车内最高温', icon: 'thermometer', reading: value(interiorMax, 1), unit: '°C' },
      { label: '起点电量', icon: 'battery', reading: value(trip.socStart, 1), unit: '%' },
    ]);
  }
  // 沉浸式浮层里直接展示全部行程数据行，不再提供拖动显隐的小挡板。
  if (showAll) return <>
    {groups.map((items, i) => <div className="trip-metrics-row" key={i}><DetailMetrics items={items} /></div>)}
    {footer}
  </>;
  return <ExpandableMetrics blocks={groups.map((items, i) => <DetailMetrics key={i} items={items} />)} footer={footer} defaultOpen />;
}

export function ExpandableMetrics({ blocks, footer, defaultOpen = false }: { blocks: ReactNode[]; footer?: ReactNode; defaultOpen?: boolean }) {
  const saved = useSavedPageView();
  const count = blocks.length;
  // 补充的云端字段默认展开，避免用户误以为没有；仍尊重用户手动收起/展开的记忆。
  // v0.1.55 新增 CLTC 三项后换用 v2 键，避免旧行数记忆把新行挡在折叠区外。
  const foldKey = 'more-metrics-v2';
  const [rows, setRows] = useState(saved?.folds[foldKey] ? Math.min(count, saved.levels?.[foldKey] ?? count) : (defaultOpen ? count : 0));
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [heights, setHeights] = useState<number[]>([0]);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const drag = useRef<{ id: number; y: number; height: number }>();
  const moved = useRef(false);
  useLayoutEffect(() => {
    const elements = Array.from(content.current!.children);
    const measure = () => {
      const measured = [0];
      // Measure the layout box, independent of the scale used during page transitions.
      for (const element of elements) measured.push(measured.at(-1)! + parseFloat(getComputedStyle(element).height));
      setHeights(old => measured.every((v, i) => old[i] === v) && old.length === measured.length ? old : measured);
    };
    const observer = new ResizeObserver(measure);
    elements.forEach(element => observer.observe(element));
    measure();
    return () => observer.disconnect();
  }, [count]);
  function endDrag() { drag.current = undefined; setDragHeight(null); }
  return <>
    <div className="trip-metrics-extra" id={id} data-rows={rows} data-dragging={dragHeight !== null || undefined}
      ref={panel} style={{ height: dragHeight ?? heights[rows] ?? 0 }}>
      <div ref={content}>{blocks.map((block, index) =>
        <div className="trip-metrics-row" key={index} aria-hidden={index >= rows}
          style={{ visibility: index >= rows && dragHeight === null ? 'hidden' : undefined }}>{block}</div>)}</div>
    </div>
    {footer}
    <button type="button" className="trip-metrics-handle" data-page-fold={foldKey} data-page-level={rows} aria-controls={id} aria-expanded={rows > 0}
      aria-label={`详细数据，已展开 ${rows} 行，共 ${count} 行。${rows === count ? '点击收起' : '点击展开下一行'}`}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        moved.current = false;
        drag.current = { id: event.pointerId, y: event.clientY, height: panel.current!.getBoundingClientRect().height };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (start?.id !== event.pointerId) return;
        const delta = event.clientY - start.y;
        if (Math.abs(delta) < 4 && !moved.current) return;
        moved.current = true;
        setDragHeight(Math.min(heights[count] ?? 0, Math.max(0, start.height + delta)));
      }}
      onPointerUp={event => {
        const start = drag.current;
        if (start?.id !== event.pointerId) return;
        const delta = event.clientY - start.y;
        if (Math.abs(delta) >= 8) {
          moved.current = true;
          const stop = start.height + delta;
          const nearest = heights.reduce((best, height, i) => Math.abs(height - stop) < Math.abs(heights[best] - stop) ? i : best, 0);
          setRows(nearest === rows && Math.abs(delta) > 18 ? Math.min(count, Math.max(0, rows + Math.sign(delta))) : nearest);
        }
        endDrag();
      }}
      onLostPointerCapture={endDrag} onPointerCancel={endDrag}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        setRows(Math.min(count, Math.max(0, rows + (event.key === 'ArrowDown' ? 1 : -1))));
      }}
      onClick={event => { if (!moved.current || event.detail === 0) setRows((rows + 1) % (count + 1)); }}>
      {count === 1 && <span className="metric-hint">{rows ? '收起数据' : '更多数据'}</span>}
      <span className="trip-metrics-grip" aria-hidden="true" />
    </button>
  </>;
}
