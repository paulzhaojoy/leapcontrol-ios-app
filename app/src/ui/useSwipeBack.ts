import { Capacitor } from '@capacitor/core';
import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { pageNavigationEvent } from './pageNavigation';
import { capturePage } from './pageSnapshot';
import './pageTransition.css';

const protectedControls = 'input, select, textarea, dialog, [role="slider"], [contenteditable], [data-no-swipe-back], .amap-view, .trip-map-playback, .trip-sheet, .sample-timeline, .energy-plot, .model-orbit, .paint-picker, .wrap-editor, .trip-metrics-handle';
const excluded = `a, button:not(.location-favorites button), label, [role="button"], ${protectedControls}`;
const modalOpen = () => !!document.querySelector('dialog[open]');

export function visibleBackLink(root: ParentNode = document) {
  if (document.hidden || modalOpen()) return;
  const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[data-page-back]')).filter(link =>
    !link.closest('[hidden], [inert], [aria-hidden="true"]') && link.getClientRects().length > 0
    && getComputedStyle(link).visibility === 'visible');
  return links.length === 1 ? links[0] : undefined;
}

type Snapshot = ReturnType<typeof capturePage> & { from: string; to: string; scope: string; back: boolean };
type TouchOrigin = { id: number; x: number; y: number };
type Drag = {
  touch?: TouchOrigin; dx: number; width: number; active: boolean; link: HTMLAnchorElement; href: string;
  peak: number; movedAt: number; speed: number;
};
const translate = (x: number) => `translateX(${x}px)`;
const stackLimit = 4;

export function useSwipeBack(screen: RefObject<HTMLDivElement>, view: RefObject<HTMLDivElement>, route: string, scope: string, enabled: boolean) {
  const stack = useRef<Snapshot[]>([]);
  const pending = useRef<Snapshot>();
  useLayoutEffect(() => {
    if (!screen.current || !view.current) return;
    const root = screen.current, front = view.current;
    const here = '#' + route;
    const platform = Capacitor.getPlatform();
    const android = platform === 'android', native = platform === 'ios' || android;
    const parallax = android ? .09 : .30;
    const index = window.history.state?.idx;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    // Only commit the snapshot once the router actually reaches its destination.
    const arrival = pending.current?.to === here && pending.current.scope === scope ? pending.current : undefined;
    pending.current = undefined;
    const layers = stack.current;
    if (!enabled || layers.at(-1)?.scope !== scope) layers.length = 0;
    if (enabled && arrival && !arrival.back) {
      layers.push(arrival);
      if (layers.length > stackLimit) layers.shift();
    } else if (layers.at(-1)?.from === here) layers.pop();
    if (layers.at(-1)?.to !== here) layers.length = 0;

    let drag: Drag | undefined;
    let settling = false;
    let preview: HTMLElement | undefined;
    let automatic = false;
    let tracking = false;
    let animations: Animation[] = [];
    let resetTimer: number | undefined;
    let pendingTimer: number | undefined;

    function reset() {
      drag = undefined;
      settling = false;
      automatic = false;
      for (const animation of animations) {
        animation.onfinish = null;
        animation.cancel();
      }
      animations = [];
      window.clearTimeout(resetTimer);
      if (preview) {
        preview.remove();
        preview.style.removeProperty('transform');
        preview = undefined;
      }
      if (tracking) front.style.removeProperty('transform');
      tracking = false;
      root.classList.remove('swipe-back-previewing', 'page-entering');
    }

    function mount(saved: Snapshot) {
      preview = saved.page;
      root.append(preview);
      preview.querySelector<HTMLElement>('.app-view')?.scrollTo(0, saved.scrollTop);
      return preview;
    }

    // Progress 0 shows the child, 1 shows its parent. Both layers travel on the same clock.
    function transition(child: HTMLElement, parent: HTMLElement, width: number, from: number, to: number, done: () => void) {
      const fade = automatic && android;
      const childFrame = (p: number) => ({ transform: translate(width * p * (fade ? .16 : 1)), opacity: fade ? 1 - p : 1 });
      const parentFrame = (p: number) => ({ transform: translate(width * (p - 1) * parallax) });
      const duration = automatic ? (android ? 230 : 340) : 115 + 135 * Math.abs(to - from);
      const timing: KeyframeAnimationOptions = {
        duration, easing: automatic ? 'cubic-bezier(.22,.72,.22,1)' : 'cubic-bezier(.22,.8,.3,1)', fill: 'both',
      };
      const main = child.animate([childFrame(from), childFrame(to)], timing);
      animations = [main, parent.animate([parentFrame(from), parentFrame(to)], timing)];
      main.onfinish = done;
    }

    if (native && arrival && (arrival.back || enabled) && !reduced.matches && !modalOpen()) {
      automatic = true;
      const page = mount(arrival);
      if (arrival.back) {
        page.classList.add('page-leaving');
        transition(page, front, front.clientWidth, 0, 1, reset);
      } else {
        root.classList.add('page-entering');
        transition(front, page, front.clientWidth, 1, 0, reset);
      }
    }

    function prepare(to: string, back: boolean) {
      if (to === here || !to.startsWith('#/') || reduced.matches || settling || modalOpen() || (back && !native)) return;
      if (automatic || drag) reset();
      // Clones are inert, so previews never start another model, map or data request.
      pending.current = { ...capturePage(root, front, 'swipe-back-snapshot'), from: here, to, scope, back };
      window.clearTimeout(pendingTimer);
      pendingTimer = window.setTimeout(() => { pending.current = undefined; }, 1000);
    }

    function capture(event: MouseEvent) {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>('a[href^="#/"]');
      if (!link || link.target || link.hasAttribute('download')) return;
      prepare(link.hash, link.hasAttribute('data-page-back'));
    }

    function programmatic(event: Event) {
      if (event instanceof CustomEvent && typeof event.detail?.path === 'string') prepare('#' + event.detail.path, event.detail.back);
    }

    function historyBack(event: PopStateEvent) {
      // Android's system back can traverse history without activating the page's link.
      if (enabled && event.state?.idx < index && pending.current?.to !== location.hash) prepare(location.hash, true);
    }

    function begin(touch?: TouchOrigin) {
      if (drag || settling) return;
      if (automatic) reset();
      const link = visibleBackLink(root);
      const href = link?.getAttribute('href');
      if (link && href) drag = { touch, dx: 0, width: front.clientWidth, active: false, link, href, peak: 0, speed: 0, movedAt: performance.now() };
      return drag;
    }

    function start(event: TouchEvent) {
      if (event.touches.length !== 1) { if (drag?.touch) reset(); return; }
      const point = event.touches[0];
      const bounds = root.getBoundingClientRect();
      // WKWebView may receive the whole touch without UIKit recognizing a pan.
      // Track that case too, handing off as soon as the native recognizer begins.
      const leftEdge = point.clientX - bounds.left < 32;
      if ((leftEdge && platform !== 'ios') || bounds.right - point.clientX < 32) return;
      let target = event.target;
      if (automatic) {
        // Hit-test the settled page, not a control passing under the finger during the transition.
        reset();
        target = document.elementFromPoint(point.clientX, point.clientY);
      }
      if (!(target instanceof Element) || target.closest(leftEdge ? protectedControls : excluded)) return;
      begin({ id: point.identifier, x: point.clientX, y: point.clientY });
    }

    function canReturn(gesture: Drag) {
      return visibleBackLink(root) === gesture.link && gesture.link.getAttribute('href') === gesture.href;
    }

    function update(gesture: Drag, dx: number) {
      if (!gesture.active) {
        if (!canReturn(gesture)) { reset(); return; }
        gesture.active = true;
        const saved = layers.at(-1);
        if (!reduced.matches && saved?.from === gesture.href) {
          mount(saved);
        }
        if (!reduced.matches) root.classList.add('swipe-back-previewing');
      }
      const distance = Math.max(0, Math.min(dx, gesture.width));
      if (distance !== gesture.dx) {
        const now = performance.now();
        gesture.speed = (distance - gesture.dx) / Math.max(1, now - gesture.movedAt);
        gesture.movedAt = now;
        gesture.peak = Math.max(gesture.peak, distance);
        gesture.dx = distance;
      }
      if (reduced.matches) return;
      tracking = true;
      front.style.transform = translate(preview ? distance : Math.min(distance * .27, 56));
      if (preview) preview.style.transform = translate((distance - gesture.width) * parallax);
    }

    function move(event: TouchEvent) {
      const gesture = drag, origin = gesture?.touch;
      if (!gesture || !origin) return;
      if (event.touches.length !== 1 || modalOpen()) { reset(); return; }
      const point = event.touches[0];
      if (point.identifier !== origin.id) return;
      const dx = point.clientX - origin.x, dy = Math.abs(point.clientY - origin.y);
      if (!gesture.active) {
        if (Math.max(Math.abs(dx), dy) < 12) return;
        if (dx < dy * 1.5 || dx < 12 || !event.cancelable || !canReturn(gesture)) { reset(); return; }
      }
      if (event.cancelable) event.preventDefault();
      update(gesture, dx);
    }

    function complete(ended: Drag, shouldReturn: boolean) {
      drag = undefined;
      const commit = shouldReturn && canReturn(ended);
      if (!preview) { reset(); if (commit) ended.link.click(); return; }
      settling = true;
      transition(front, preview, ended.width, ended.dx / ended.width, commit ? 1 : 0, () => {
        if (!commit || !canReturn(ended)) { reset(); return; }
        resetTimer = window.setTimeout(reset, 500);
        ended.link.click();
      });
    }

    function finish(event: TouchEvent) {
      const ended = drag, origin = ended?.touch;
      if (!ended || !origin) return;
      const point = Array.from(event.changedTouches).find(touch => touch.identifier === origin.id);
      const dx = point ? point.clientX - origin.x : 0;
      if (ended.active && point && event.type === 'touchend') update(ended, dx);
      const speed = performance.now() - ended.movedAt < 100 ? ended.speed : 0;
      const reversing = speed < -.18 && ended.peak - dx >= 6;
      const farEnough = dx >= Math.min(112, ended.width * .28) || (dx >= 76 && speed > .65);
      complete(ended, event.type === 'touchend' && !!point && ended.active
        && !reversing && farEnough && dx >= Math.abs(point.clientY - origin.y) * 1.5);
    }

    function nativeEdge(event: Event) {
      if (!('edgePhase' in event) || !('distance' in event)
        || typeof event.distance !== 'number' || !Number.isFinite(event.distance)) return;
      if (event.edgePhase === 'began') {
        if ('originX' in event && 'originY' in event && typeof event.originX === 'number' && typeof event.originY === 'number') {
          const viewport = window.visualViewport;
          const x = event.originX * (viewport?.width ?? window.innerWidth) + (viewport?.offsetLeft ?? 0);
          const y = event.originY * (viewport?.height ?? window.innerHeight) + (viewport?.offsetTop ?? 0);
          if (document.elementFromPoint(x, y)?.closest(protectedControls)) return;
        }
        if (drag?.touch) {
          drag.touch = undefined;
          update(drag, event.distance);
        } else {
          const gesture = begin();
          if (gesture) update(gesture, event.distance);
        }
      } else if (drag && !drag.touch) {
        if (event.edgePhase === 'moved') update(drag, event.distance);
        if (event.edgePhase === 'committed' || event.edgePhase === 'cancelled') {
          if (event.edgePhase === 'committed') update(drag, event.distance);
          complete(drag, event.edgePhase === 'committed');
        }
      }
    }

    const onVisibilityChange = () => { if (document.hidden) reset(); };
    root.addEventListener('click', capture, true);
    window.addEventListener(pageNavigationEvent, programmatic);
    if (native) window.addEventListener('popstate', historyBack, true);
    const observer = enabled || automatic ? new MutationObserver(() => { if ((drag || settling || automatic) && modalOpen()) reset(); }) : undefined;
    observer?.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    if (enabled) {
      if (platform === 'ios') window.addEventListener('leapmore:edgeback', nativeEdge);
      // During entry the new viewport may still be offscreen, but its parent can already accept a swipe.
      root.addEventListener('touchstart', start, { passive: true });
      root.addEventListener('touchmove', move, { passive: false });
      root.addEventListener('touchend', finish, { passive: true });
      root.addEventListener('touchcancel', finish, { passive: true });
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    reduced.addEventListener('change', reset);
    window.addEventListener('resize', reset);
    return () => {
      reset();
      window.clearTimeout(pendingTimer);
      observer?.disconnect();
      root.removeEventListener('click', capture, true);
      window.removeEventListener(pageNavigationEvent, programmatic);
      window.removeEventListener('popstate', historyBack, true);
      root.removeEventListener('touchstart', start);
      root.removeEventListener('touchmove', move);
      root.removeEventListener('touchend', finish);
      root.removeEventListener('touchcancel', finish);
      window.removeEventListener('leapmore:edgeback', nativeEdge);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      reduced.removeEventListener('change', reset);
      window.removeEventListener('resize', reset);
    };
  }, [screen, view, route, scope, enabled]);
}
