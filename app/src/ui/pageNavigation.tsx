import type { MouseEvent } from 'react';
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import type { LinkProps, Location } from 'react-router-dom';

type PageView = {
  top: number;
  folds: Record<string, boolean>;
  levels?: Record<string, number>;
  navigationHidden?: boolean;
};
type PageOrigin = { path: string; index: number };

// Imperative navigation has no anchor click from which to capture the outgoing page.
export const pageNavigationEvent = 'leapmore:page-navigation';
function preparePage(path: string, back: boolean) {
  window.dispatchEvent(new CustomEvent(pageNavigationEvent, { detail: { path, back } }));
}

function historyEntry(location: Location) {
  const entry = window.history.state ?? { idx: 0 };
  return (entry.key ?? 'default') === location.key ? entry : undefined;
}

function pageOrigin(location: Location): { pageOrigin: PageOrigin } | undefined {
  const entry = historyEntry(location);
  if (!entry) return;
  return { pageOrigin: { index: entry.idx ?? 0, path: location.pathname + location.search + location.hash } };
}

function savePageView(location: Location, viewport: Element | null) {
  const entry = historyEntry(location);
  if (!entry || !viewport) return;
  const folds: PageView['folds'] = {};
  const levels: Record<string, number> = {};
  for (const fold of viewport.querySelectorAll<HTMLElement>('[data-page-fold]')) {
    if (!fold.dataset.pageFold || fold.closest('[hidden]')) continue;
    folds[fold.dataset.pageFold] = fold instanceof HTMLDetailsElement
      ? fold.open && fold.dataset.closing !== 'true' : fold.getAttribute('aria-expanded') === 'true';
    const level = Number(fold.dataset.pageLevel);
    if (Number.isInteger(level) && level >= 0) levels[fold.dataset.pageFold] = level;
  }
  const navigationHidden = !!viewport.closest('[data-nav-concealed]');
  const leapmoreView: PageView = { top: Math.max(0, viewport.scrollTop), folds, levels, navigationHidden };
  try {
    window.history.replaceState({ ...entry, idx: entry.idx ?? 0, leapmoreView }, '');
  } catch { /* Navigation can proceed if the browser rejects the snapshot. */ }
}

function followsInSameTab(event: MouseEvent<HTMLAnchorElement>) {
  const target = event.currentTarget.target;
  return !event.defaultPrevented && event.button === 0 && (!target || target === '_self') &&
    !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function ChildPageLink({ onClick, ...props }: Omit<LinkProps, 'state' | 'replace' | 'reloadDocument'>) {
  const location = useLocation();
  return <Link {...props} state={pageOrigin(location)} onClick={event => {
    onClick?.(event);
    if (followsInSameTab(event)) savePageView(location, event.currentTarget.closest('.app-view'));
  }} />;
}

export function useOpenChildPage() {
  const location = useLocation();
  const navigate = useNavigate();
  return (path: string) => {
    savePageView(location, document.querySelector('.app-view'));
    preparePage(path, false);
    navigate(path, { state: pageOrigin(location) });
  };
}

function parentPath(location: Location) {
  const origin: PageOrigin | undefined = location.state?.pageOrigin;
  return origin && typeof origin.index === 'number' && historyEntry(location)?.idx === origin.index + 1 &&
    typeof origin.path === 'string' && /^\/(?![\/\\])/.test(origin.path) ? origin.path : undefined;
}

export function useReturnToParent(fallback: string) {
  const location = useLocation();
  const navigate = useNavigate();
  return () => {
    if (!historyEntry(location)) return;
    const from = parentPath(location);
    preparePage(from ?? fallback, true);
    if (from) navigate(-1);
    else navigate(fallback, { replace: true });
  };
}

export function ParentPageLink({ to, ...props }: Omit<LinkProps, 'onClick'>) {
  const location = useLocation();
  const navigate = useNavigate();
  const from = parentPath(location);
  return <Link {...props} to={from ?? to} replace onClick={event => {
    if (!from || !followsInSameTab(event)) return;
    event.preventDefault();
    navigate(-1);
  }} />;
}

export function useSavedPageView(): PageView | undefined {
  const location = useLocation();
  const action = useNavigationType();
  return action === 'POP' ? historyEntry(location)?.leapmoreView : undefined;
}

export function restorePageScroll(viewport: HTMLElement, top: number) {
  viewport.scrollTop = top;
  const content = viewport.firstElementChild;
  if (viewport.scrollTop >= top - 1 || !content) return;
  // The original position can be beyond the loading view until the records are rendered.
  const observer = new ResizeObserver(() => {
    viewport.scrollTop = top;
    if (viewport.scrollTop >= top - 1) stop();
  });
  const input = ['pointerdown', 'touchstart', 'wheel', 'keydown'];
  function stop() {
    observer.disconnect();
    for (const event of input) viewport.removeEventListener(event, stop);
  }
  observer.observe(content);
  observer.observe(viewport);
  for (const event of input) viewport.addEventListener(event, stop, { passive: true, once: true });
  return stop;
}
