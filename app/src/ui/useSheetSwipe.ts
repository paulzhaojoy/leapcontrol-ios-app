import { useLayoutEffect, useRef } from 'react';
import type { MouseEvent, RefObject } from 'react';

const excluded = 'input, select, textarea, [contenteditable], [role="slider"], .amap-view, .sample-timeline, .energy-plot, .cc-sv, [data-no-sheet-swipe]';

export function useSheetSwipe(sheet: RefObject<HTMLElement>, close: (() => void) | undefined) {
  const onClose = useRef(close);
  const suppressClick = useRef(false);
  const enabled = !!close;
  useLayoutEffect(() => { onClose.current = close; }, [close]);
  useLayoutEffect(() => {
    const panel = sheet.current;
    if (!panel || !enabled) return;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let drag: { id: number; x: number; y: number; dy: number; lastY: number; lastAt: number; speed: number;
      claimed: boolean; height: number; handle: boolean; pointer: boolean } | undefined;
    let settling: Animation | undefined;
    let closing = false;

    function begin(id: number, x: number, y: number, at: number, target: EventTarget | null, pointer: boolean) {
      if (closing || drag) return;
      suppressClick.current = false;
      if (!(target instanceof Element) || target.closest(excluded)) return;
      const handle = !!target.closest('.sheet-swipe-handle');
      if (!handle) {
        for (let element: Element | null = target; element && panel!.contains(element); element = element.parentElement) {
          if (element.scrollTop > 1) return;
        }
      }
      drag = { id, x, y, dy: 0, lastY: y, lastAt: at, speed: 0, claimed: false,
        height: panel!.offsetHeight, handle, pointer };
    }

    function move(id: number, x: number, y: number, at: number, claim: () => boolean) {
      const gesture = drag;
      if (!gesture || gesture.id !== id) return;
      const dx = Math.abs(x - gesture.x), dy = y - gesture.y;
      if (!gesture.claimed) {
        if (dy < -8 || dx > 8 && dx >= Math.abs(dy)) { drag = undefined; return; }
        if (dy < (gesture.handle ? 2 : 6) || dy < dx * 1.2) return;
        if (!claim()) { drag = undefined; return; }
        if (settling) {
          // Re-grab a returning sheet at its current offset, without a jump.
          gesture.y -= parseFloat(getComputedStyle(panel!).translate.split(' ')[1]) || 0;
          settling.cancel();
          settling = undefined;
        }
        gesture.claimed = suppressClick.current = true;
      }
      const elapsed = at - gesture.lastAt;
      if (elapsed > 0) gesture.speed = (y - gesture.lastY) / elapsed;
      gesture.lastY = y;
      gesture.lastAt = at;
      gesture.dy = Math.max(0, Math.min(y - gesture.y, gesture.height));
      panel!.style.translate = `0 ${gesture.dy}px`;
    }

    function finish(id: number, y: number, at: number, released: boolean) {
      const gesture = drag;
      if (!gesture || gesture.id !== id) return;
      drag = undefined;
      if (!gesture.claimed) return;
      const distance = y - gesture.y;
      const fast = at - gesture.lastAt < 90 && gesture.speed >= .65;
      const reversed = at - gesture.lastAt < 90 && gesture.speed < -.35;
      const dismiss = released && !reversed && (distance >= 88 || distance >= 32 && fast);
      if (motion.matches || !gesture.dy) {
        panel!.style.removeProperty('translate');
        if (dismiss) onClose.current?.();
        return;
      }
      closing = dismiss;
      const exit = dismiss ? Math.max(gesture.height, window.innerHeight - panel!.getBoundingClientRect().top + gesture.dy) + 24 : 0;
      const destination = `0 ${dismiss ? exit : 0}px`;
      const animation = panel!.animate([{ translate: `0 ${gesture.dy}px` }, { translate: destination }],
        { duration: 180, easing: 'cubic-bezier(.23, 1, .32, 1)', fill: 'forwards' });
      settling = animation;
      animation.onfinish = () => {
        if (dismiss) {
          // Keep the panel offscreen until the close action unmounts it.
          panel!.style.translate = destination;
          onClose.current?.();
        } else {
          settling = undefined;
          panel!.style.removeProperty('translate');
          animation.cancel();
        }
      };
    }

    function touchStart(event: TouchEvent) {
      if (event.touches.length !== 1) { if (drag) finish(drag.id, drag.lastY, event.timeStamp, false); return; }
      const point = event.changedTouches[0];
      begin(point.identifier, point.clientX, point.clientY, event.timeStamp, event.target, false);
    }
    function touchMove(event: TouchEvent) {
      if (event.touches.length !== 1 || drag?.pointer) return;
      const point = event.touches[0];
      move(point.identifier, point.clientX, point.clientY, event.timeStamp, () => event.cancelable);
      if (drag?.claimed && event.cancelable) event.preventDefault();
    }
    function touchEnd(event: TouchEvent) {
      if (!drag || drag.pointer) return;
      const point = Array.from(event.changedTouches).find(point => point.identifier === drag?.id);
      if (point) finish(point.identifier, point.clientY, event.timeStamp, event.type === 'touchend');
      else if (event.type === 'touchcancel') finish(drag.id, drag.lastY, event.timeStamp, false);
    }
    function pointerDown(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      // The handle has touch-action:none. Use pointer events there to avoid
      // waiting for the browser's scrolling threshold on the first move.
      if (event.pointerType === 'touch' && !(event.target instanceof Element && event.target.closest('.sheet-swipe-handle'))) return;
      begin(event.pointerId, event.clientX, event.clientY, event.timeStamp, event.target, true);
    }
    function pointerMove(event: PointerEvent) {
      if (!drag?.pointer) return;
      move(event.pointerId, event.clientX, event.clientY, event.timeStamp, () => {
        panel!.setPointerCapture(event.pointerId);
        return true;
      });
    }
    function pointerEnd(event: PointerEvent) {
      if (drag?.pointer && (event.type !== 'lostpointercapture' || event.target === panel)) {
        finish(event.pointerId, event.clientY, event.timeStamp, event.type === 'pointerup');
      }
    }

    panel.addEventListener('touchstart', touchStart, { passive: true });
    panel.addEventListener('touchmove', touchMove, { passive: false });
    panel.addEventListener('touchend', touchEnd);
    panel.addEventListener('touchcancel', touchEnd);
    panel.addEventListener('pointerdown', pointerDown);
    panel.addEventListener('pointermove', pointerMove);
    window.addEventListener('pointerup', pointerEnd);
    window.addEventListener('pointercancel', pointerEnd);
    panel.addEventListener('lostpointercapture', pointerEnd);
    return () => {
      panel.removeEventListener('touchstart', touchStart);
      panel.removeEventListener('touchmove', touchMove);
      panel.removeEventListener('touchend', touchEnd);
      panel.removeEventListener('touchcancel', touchEnd);
      panel.removeEventListener('pointerdown', pointerDown);
      panel.removeEventListener('pointermove', pointerMove);
      window.removeEventListener('pointerup', pointerEnd);
      window.removeEventListener('pointercancel', pointerEnd);
      panel.removeEventListener('lostpointercapture', pointerEnd);
      settling?.cancel();
      panel.style.removeProperty('translate');
      suppressClick.current = false;
    };
  }, [sheet, enabled]);

  return {
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (suppressClick.current && event.detail !== 0) {
        event.preventDefault();
        event.stopPropagation();
      }
      suppressClick.current = false;
    },
  };
}
