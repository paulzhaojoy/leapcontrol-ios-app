import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { readSetting } from '../../data/localDatabase';
import { useSetting } from '../../data/preferences';
import { ModelSnapshot, useModelContext } from '../context';
import type { RecordView } from './RecordRow';
import { RecordsPage } from './pages';

type Tab = 0 | 1 | 2 | 3;
type Views = { trips: RecordView; charges: RecordView };

// Keep at most one visited page per tab, scoped by the account, car and grants
// in App. Detaching the host keeps its map images, folds and chart state without
// including hidden records in page-transition snapshots or accessibility trees.
const RecordSurface = memo(function RecordSurface({ tab, active, preview, model, views, changeView, readings, tabFocus }: {
  tab: Tab; active: boolean; preview?: HTMLElement;
  tabFocus: { current: boolean };
  readings: Map<number, string>;
  model: ReturnType<typeof useModelContext>; views: Views; changeView: (view: RecordView) => void;
}) {
  const [host] = useState(() => {
    const node = document.createElement('div');
    node.className = 'app-scroll-content retained-records';
    return node;
  });
  // The two cached views own separate tablists. Transfer keyboard focus before
  // the outgoing mount point disappears and the browser resets it to the body.
  const mount = useCallback((slot: HTMLDivElement | null) => {
    if (!slot) {
      tabFocus.current = host.contains(document.activeElement) && !!document.activeElement?.matches('[role="tab"]');
      host.remove();
      return;
    }
    slot.append(host);
    if (tabFocus.current) host.querySelector<HTMLElement>('[role="tab"][aria-selected=true]')?.focus({ preventScroll: true });
    tabFocus.current = false;
  }, [host, tabFocus]);
  useLayoutEffect(() => {
    if (active || !preview) return;
    preview.append(host);
    return () => host.remove();
  }, [active, preview, host]);
  return <>
    {active && <div ref={mount} style={{ display: 'contents' }} />}
    {createPortal(<ModelSnapshot value={model}>
      <RecordsPage tab={tab} active={active} view={tab === 1 ? views.charges : views.trips} changeView={changeView} readings={readings} />
    </ModelSnapshot>, host)}
  </>;
}, (before, after) => !before.active && !after.active && !before.preview && !after.preview);

export function RecordSurfaces({ active, preview }: {
  active?: Tab; preview?: { container: HTMLElement; tab: Tab };
}) {
  const model = useModelContext();
  const tabFocus = useRef(false);
  const [readings] = useState(() => new Map<number, string>());
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set());
  const [legacy] = useState(() => readSetting<RecordView>('tripListView', 'simple'));
  const [views, setViews] = useSetting<Views>('recordListViews', { trips: legacy, charges: 'simple' });
  useLayoutEffect(() => {
    if (active === undefined) tabFocus.current = false;
    if (active !== undefined && !visited.has(active)) setVisited(new Set(visited).add(active));
  }, [active, visited]);
  return ([0, 1, 2, 3] as const).map(tab => active === tab || preview?.tab === tab || visited.has(tab) ?
    <RecordSurface key={tab} tab={tab} active={active === tab} model={model} views={views} readings={readings} tabFocus={tabFocus}
      preview={preview?.tab === tab ? preview.container : undefined}
      changeView={view => setViews(old => ({ ...old, [tab === 1 ? 'charges' : 'trips']: view }))} /> : null);
}
