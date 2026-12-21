import { useLayoutEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent, RefObject } from 'react';
import { capturePage } from './pageSnapshot';

const excluded = 'input, select, textarea, [contenteditable], [role="slider"], dialog, .sliding-selector, .amap-view, .sample-timeline, .energy-plot, .model-orbit, [data-no-tab-swipe]';
const modalOpen = () => !!document.querySelector('dialog[open]');

export const tabSwipeRouteKey = (route: string) => route === '/records?tab=trips' ? '/records' : route;

function swipeDirection(dx: number, dy: number) {
  return Math.abs(dx) >= 48 && Math.abs(dx) >= Math.abs(dy) * 1.5 ? (dx < 0 ? 1 : -1) : undefined;
}

export function useTabSwipe(view: RefObject<HTMLDivElement>, route: string, scope: string, neighbors: readonly [string | undefined, string | undefined], select: (route: string) => void,
  [selectedTab, previousTab, nextTab]: readonly [number, number, number],
  mountPreview?: (route: string, container: HTMLElement) => (() => void) | undefined) {
  const start = useRef<{ id: number; x: number; y: number; route: string } | null>(null);
  const suppress = useRef(false);
  const cache = useRef(new Map<string, ReturnType<typeof capturePage>>());
  const arrival = useRef<{ route: string; direction: number; displacement: number; outgoing: ReturnType<typeof capturePage> }>();
  const onSelect = useRef(select);
  useLayoutEffect(() => { onSelect.current = select; }, [select]);
  useLayoutEffect(() => { cache.current.clear(); arrival.current = undefined; }, [scope]);
  const [previous, next] = neighbors;
  const enabled = !!(previous || next);
  useLayoutEffect(() => {
    if (!enabled || !view.current) return;
    const viewport = view.current;
    const root = viewport.parentElement;
    if (!root) return;
    // Mutating an inherited variable on .app-screen invalidates every record
    // and chart on each touch, although only the four tabs consume it.
    const bar = root.querySelector<HTMLElement>(':scope > .tabbar');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const target = (direction: number) => direction < 0 ? previous : next;
    const targetTab = (direction: number) => direction < 0 ? previousTab : nextTab;
    const animate = (element: HTMLElement, from: number, to: number) => element.animate(
      [{ translate: `${from}px` }, { translate: `${to}px` }],
      { duration: 180, easing: 'cubic-bezier(.23, 1, .32, 1)', fill: 'forwards' });
    let tracking: { id: number; x: number; y: number; width: number; horizontal: boolean } | undefined;
    let preview: HTMLElement | undefined;
    let livePreview: { route: string; unmount: () => void } | undefined;
    let displacement = 0, previewOffset = 0;
    let animations: Animation[] = [];
    let settling = false;
    let timeout: number | undefined;
    const entry = arrival.current;
    arrival.current = undefined;
    function removePreview() {
      livePreview?.unmount();
      livePreview = undefined;
      preview?.remove();
      preview = undefined;
    }
    function reset() {
      tracking = undefined;
      settling = false;
      window.clearTimeout(timeout);
      animations.forEach(animation => { animation.onfinish = null; animation.cancel(); });
      animations = [];
      removePreview();
      displacement = 0;
      viewport.style.removeProperty('translate');
      bar?.style.removeProperty('--nav-swipe-position');
      root!.classList.remove('tab-swipe-active');
      root!.classList.remove('tab-swipe-dragging');
    }

    if (entry?.route === route && !reduced.matches) {
      const width = viewport.clientWidth;
      preview = entry.outgoing.page;
      root.append(preview);
      preview.querySelector('.app-view')?.scrollTo(0, entry.outgoing.scrollTop);
      root.classList.add('tab-swipe-active');
      settling = true;
      const arrivalAnimation = animate(viewport, entry.displacement + entry.direction * width, 0);
      animations.push(arrivalAnimation, animate(preview, entry.displacement, -entry.direction * width));
      arrivalAnimation.onfinish = reset;
    }

    function paint(delta: number, width: number) {
      if (reduced.matches) return;
      const direction = delta < 0 ? 1 : -1;
      const destination = target(direction);
      const saved = destination && cache.current.get(tabSwipeRouteKey(destination));
      if (!(saved && preview === saved.page) && !(livePreview && livePreview.route === destination)) {
        removePreview();
        if (saved) {
          preview = saved.page;
          root!.append(preview);
          preview.querySelector('.app-view')?.scrollTo(0, saved.scrollTop);
        } else if (destination && mountPreview) {
          const content = document.createElement('div');
          const unmount = mountPreview(destination, content);
          if (unmount) {
            const page = root!.cloneNode() as HTMLElement;
            const scroll = viewport.cloneNode() as HTMLElement;
            content.className = 'app-scroll-content';
            scroll.style.removeProperty('translate');
            scroll.append(content);
            page.append(scroll);
            page.inert = true;
            page.setAttribute('aria-hidden', 'true');
            page.classList.add('tab-swipe-snapshot');
            livePreview = { route: destination, unmount };
            preview = page;
            root!.append(page);
          }
        }
      }
      displacement = preview ? Math.max(-width, Math.min(width, delta)) : Math.sign(delta) * Math.min(56, Math.abs(delta) * .27);
      viewport.style.translate = `${displacement}px`;
      if (preview) {
        previewOffset = displacement + direction * width;
        preview.style.translate = `${previewOffset}px`;
      }
      const progress = Math.min(1, Math.abs(delta) / Math.max(1, width));
      const tab = destination ? selectedTab + (targetTab(direction) - selectedTab) * progress : selectedTab;
      bar?.style.setProperty('--nav-swipe-position', String(tab));
    }

    function settle(destination?: string, direction = 0) {
      if (modalOpen() || document.hidden) { reset(); return; }
      if (reduced.matches || (!displacement && !preview)) { reset(); if (destination) onSelect.current(destination); return; }
      if (destination) {
        const saved = capturePage(root!, viewport, 'tab-swipe-snapshot');
        saved.page.classList.remove('tab-swipe-active', 'tab-swipe-dragging');
        saved.page.querySelector<HTMLElement>('.app-view')?.style.removeProperty('translate');
        cache.current.delete(route);
        cache.current.set(route, saved);
        if (cache.current.size > 5) {
          const oldest = cache.current.keys().next();
          if (!oldest.done) cache.current.delete(oldest.value);
        }
        // With no destination snapshot, slide in the live route beside the outgoing snapshot.
        if (!preview) {
          settling = true;
          root!.classList.remove('tab-swipe-dragging');
          bar?.style.setProperty('--nav-swipe-position', String(targetTab(direction)));
          arrival.current = { route: tabSwipeRouteKey(destination), direction, displacement, outgoing: saved };
          timeout = window.setTimeout(() => { arrival.current = undefined; reset(); }, 500);
          onSelect.current(destination);
          return;
        }
      }
      const commit = () => {
        if (!destination || modalOpen() || document.hidden) { reset(); return; }
        timeout = window.setTimeout(reset, 500);
        onSelect.current(destination);
      };
      settling = true;
      root!.classList.remove('tab-swipe-dragging');
      bar?.style.setProperty('--nav-swipe-position', String(destination ? targetTab(direction) : selectedTab));
      const width = viewport.clientWidth;
      const front = animate(viewport, displacement, destination && preview ? -direction * width : 0);
      animations.push(front);
      if (preview) animations.push(animate(preview, previewOffset, destination ? 0 : Math.sign(previewOffset || -displacement) * width));
      front.onfinish = commit;
    }

    function begin(event: TouchEvent) {
      if (event.touches.length !== 1) { reset(); return; }
      if (settling) return;
      reset();
      suppress.current = false;
      if (event.touches.length !== 1 || !(event.target instanceof Element) || event.target.closest(excluded) || modalOpen()) return;
      const point = event.changedTouches[0];
      const { left, right, width } = viewport.getBoundingClientRect();
      if (point.clientX - left < 24 || right - point.clientX < 24) return;
      tracking = { id: point.identifier, x: point.clientX, y: point.clientY, width, horizontal: false };
    }

    function move(event: TouchEvent) {
      if (!tracking) return;
      if (event.touches.length !== 1 || modalOpen()) { reset(); return; }
      const point = event.touches[0];
      if (point.identifier !== tracking.id) return;
      const dx = Math.abs(point.clientX - tracking.x), dy = Math.abs(point.clientY - tracking.y);
      if (!tracking.horizontal) {
        if (dy > 12 && dy >= dx) { tracking = undefined; return; }
        if (dx < 8 || dx < dy * 1.5) return;
        if (!event.cancelable) { reset(); return; }
        tracking.horizontal = true;
        if (!reduced.matches) root!.classList.add('tab-swipe-active', 'tab-swipe-dragging');
      }
      // Claim only a horizontal drag, leaving scrolling, pinch zoom and taps to the WebView.
      if (event.cancelable) event.preventDefault();
      paint(point.clientX - tracking.x, tracking.width);
    }

    function end(event: TouchEvent) {
      const gesture = tracking;
      tracking = undefined;
      if (!gesture?.horizontal) return;
      if (modalOpen()) { reset(); return; }
      const point = Array.from(event.changedTouches).find(touch => touch.identifier === gesture.id);
      if (!point) { reset(); return; }
      suppress.current = true;
      const direction = swipeDirection(point.clientX - gesture.x, point.clientY - gesture.y);
      settle(direction === undefined ? undefined : target(direction), direction);
    }

    const cancel = () => { if (tracking?.horizontal) { tracking = undefined; settle(); } else reset(); };
    const visibility = () => { if (document.hidden) reset(); };
    const observer = new MutationObserver(() => { if ((tracking || settling) && modalOpen()) reset(); });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('resize', reset);
    viewport.addEventListener('touchstart', begin, { passive: true });
    viewport.addEventListener('touchmove', move, { passive: false });
    viewport.addEventListener('touchend', end, { passive: true });
    viewport.addEventListener('touchcancel', cancel, { passive: true });
    return () => {
      reset();
      observer.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('resize', reset);
      viewport.removeEventListener('touchstart', begin);
      viewport.removeEventListener('touchmove', move);
      viewport.removeEventListener('touchend', end);
      viewport.removeEventListener('touchcancel', cancel);
    };
  }, [view, route, enabled, previous, next, scope, selectedTab, previousTab, nextTab, mountPreview]);

  return {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (event.pointerType === 'touch') return;
      suppress.current = false;
      start.current = null;
      if (!enabled || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)
        || !event.target.closest('.records-page') || event.target.closest(excluded)
        || event.target.closest('button:not(.record-fold-toggle)') || modalOpen()) return;
      start.current = { id: event.pointerId, x: event.clientX, y: event.clientY, route };
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const p = start.current;
      if (!p || event.pointerId !== p.id) return;
      const dy = Math.abs(event.clientY - p.y);
      if (dy > 12 && dy > Math.abs(event.clientX - p.x)) start.current = null;
    },
    onPointerCancel() { start.current = null; },
    onPointerUp(event: PointerEvent<HTMLDivElement>) {
      const p = start.current;
      start.current = null;
      if (!enabled || !p || event.pointerId !== p.id || p.route !== route || modalOpen()) return;
      const direction = swipeDirection(event.clientX - p.x, event.clientY - p.y);
      if (direction === undefined) return;
      suppress.current = true;
      const destination = direction < 0 ? previous : next;
      if (destination) select(destination);
    },
    onClickCapture(event: MouseEvent<HTMLDivElement>) {
      if (suppress.current && event.detail) { event.preventDefault(); event.stopPropagation(); }
      suppress.current = false;
    },
  };
}
