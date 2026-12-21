import { Capacitor } from '@capacitor/core';
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { useIosGlassNavigation } from './useIosGlassNavigation';
import { AndroidGlassRefraction, WebGlassRefraction } from './WebGlassRefraction';

type Press = {
  id: number; x: number; y: number; start: number; center: number; step: number;
  dragging: boolean; reduced: boolean; highlighted?: number;
};

export function IosTabBar({ icons, selected, dark, concealed, change }: {
  icons: ReactNode[]; selected: number; dark: boolean; concealed: boolean; change: (index: number) => void;
}) {
  const source = useRef<HTMLDivElement>(null);
  useIosGlassNavigation(source, selected, dark, concealed, change);
  return <div ref={source} hidden aria-hidden="true">{icons}</div>;
}

export function SlidingSelector({ options, optionLabels, selected, change, label, nav, liquidGlass = false, concealed = false, dark = false }: {
  options: ReactNode[]; optionLabels?: readonly string[]; selected: number; change: (index: number) => void; label: string; nav?: boolean; concealed?: boolean;
  dark?: boolean; liquidGlass?: boolean;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const androidGlass = nav && liquidGlass && Capacitor.getPlatform() === 'android';
  const pointer = useRef<Press | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const holdTimer = useRef<number>();
  const routeTimer = useRef<number>();
  const suppress = useRef(false);
  const clamp = (index: number) => Math.max(0, Math.min(options.length - 1, index));
  const wrap = (index: number) => (index + options.length) % options.length;
  const visual = nav && !concealed ? preview ?? selected : selected;
  const lens = `var(--nav-drag-position, var(--nav-swipe-position, ${visual}))`;
  function release() {
    window.clearTimeout(holdTimer.current);
    window.clearTimeout(routeTimer.current);
    pointer.current = null;
    const bar = rail.current;
    bar?.removeAttribute('data-dragging');
    bar?.removeAttribute('data-lens-held');
    bar?.style.removeProperty('--nav-drag-position');
  }
  function cancel() {
    if (pointer.current) suppress.current = true;
    release();
    setPreview(null);
  }
  useLayoutEffect(() => {
    cancel();
    if (!nav || concealed) return;
    window.addEventListener('blur', cancel);
    window.addEventListener('resize', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      release();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('resize', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [nav, concealed, selected]);
  function select(index: number) {
    // The router can transition asynchronously. Keep the released lens on the
    // chosen slot until the new page is ready instead of springing back first.
    if (nav) {
      window.clearTimeout(routeTimer.current);
      setPreview(index === selected ? null : index);
      if (index !== selected) routeTimer.current = window.setTimeout(() => setPreview(null), 650);
    }
    change(index);
  }
  function show(press: Press, position: number) {
    const bar = rail.current;
    if (!bar) return;
    const highlighted = Math.round(position);
    // Only a change of highlighted tab needs a React update. The continuous
    // position is local to the rail and applies in the same pointer event.
    bar.style.setProperty('--nav-drag-position', String(press.reduced ? highlighted : position));
    if (highlighted !== press.highlighted) {
      press.highlighted = highlighted;
      setPreview(highlighted);
    }
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const press = pointer.current;
    if (!nav || !press || press.id !== event.pointerId) return;
    const dx = Math.abs(event.clientX - press.x), dy = Math.abs(event.clientY - press.y);
    if (!press.dragging) {
      if (dy > dx && dy >= 8) { cancel(); return; }
      if (dx < 4 || dx < dy) return;
      press.dragging = true;
      window.clearTimeout(holdTimer.current);
      event.currentTarget.removeAttribute('data-lens-held');
      event.currentTarget.setAttribute('data-dragging', '');
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    show(press, clamp((event.clientX - press.center) / press.step));
  }
  return <div ref={rail} className={(nav ? 'tabbar' : 'record-tabs') + ' sliding-selector' + (liquidGlass ? ' nav-glass' : '') + (concealed ? ' nav-concealed' : '')}
    role={nav ? 'navigation' : 'tablist'} aria-label={label} aria-hidden={concealed || undefined}
    style={{ '--selection-count': options.length } as CSSProperties}
    onPointerDown={event => {
      if (!event.isPrimary) { if (pointer.current) cancel(); return; }
      if (event.button !== 0 || concealed) return;
      // The active button grows with the lens. Centre spacing stays constant
      // even during a second drag while the glass is still settling.
      const buttons = event.currentTarget.querySelectorAll('button');
      const first = buttons[0].getBoundingClientRect();
      const last = buttons[buttons.length - 1].getBoundingClientRect();
      const center = first.left + first.width / 2;
      const step = buttons.length > 1 ? (last.left + last.width / 2 - center) / (buttons.length - 1) : first.width;
      if (step <= 0) return;
      const press: Press = { id: event.pointerId, x: event.clientX, y: event.clientY, center, step, dragging: false,
        start: clamp(Math.round((event.clientX - center) / step)), reduced: matchMedia('(prefers-reduced-motion: reduce)').matches };
      pointer.current = press;
      window.clearTimeout(routeTimer.current);
      if (androidGlass && !press.reduced) {
        // A short tap travels from the old tab. Hold to pick up the lens under the finger.
        const hold = () => {
          if (pointer.current !== press || press.dragging) return;
          rail.current?.setAttribute('data-dragging', '');
          rail.current?.setAttribute('data-lens-held', '');
          show(press, press.start);
        };
        if (press.start === selected) hold();
        else holdTimer.current = window.setTimeout(hold, 105);
      }
      suppress.current = false;
    }}
    onPointerMove={move}
    onPointerLeave={event => {
      if (event.pointerType === 'mouse' && pointer.current?.id === event.pointerId && !pointer.current.dragging) cancel();
    }}
    onPointerCancel={event => { if (pointer.current?.id === event.pointerId) cancel(); }}
    onLostPointerCapture={event => { if (event.target === event.currentTarget && pointer.current?.id === event.pointerId) cancel(); }}
    onPointerUp={event => {
      const press = pointer.current;
      if (!press || press.id !== event.pointerId) return;
      const dx = event.clientX - press.x, dy = event.clientY - press.y;
      release();
      if (!press.dragging && press.highlighted === undefined && (Math.abs(dx) < 36 || Math.abs(dx) < Math.abs(dy))) return;
      suppress.current = true;
      if (concealed || Math.abs(dy) > 64 || document.querySelector('dialog[open]')) { cancel(); return; }
      const index = press.dragging || Math.abs(dx) >= 36 ? clamp(Math.round((event.clientX - press.center) / press.step)) : press.start;
      select(nav ? index : clamp(selected + Math.sign(dx)));
    }}
    onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : wrap(selected + (event.key === 'ArrowRight' ? 1 : -1));
      select(index);
      event.currentTarget.querySelectorAll('button')[index]?.focus({ preventScroll: true });
    }}>
    {nav && liquidGlass && (androidGlass
      ? <AndroidGlassRefraction bar={rail} /> : <WebGlassRefraction bar={rail} dark={dark} />)}
    {nav && <span className="tab-indicator" aria-hidden style={{
      '--nav-offset': `calc(${lens} * 100%)`,
    } as CSSProperties} />}
    {options.map((text, i) => <Fragment key={i}>
      {!nav && i > 0 && <span className="record-tab-divider" aria-hidden="true">｜</span>}
      <button type="button" className={nav ? 'tab' : undefined} role={nav ? undefined : 'tab'}
      id={nav ? undefined : 'record-tab-' + i} aria-controls={nav ? undefined : 'record-panel'}
      aria-label={optionLabels?.[i]}
      data-highlighted={nav ? i === Math.round(visual) : undefined}
      aria-current={nav && i === selected ? 'page' : undefined} aria-selected={nav ? undefined : i === selected}
      tabIndex={!concealed && (nav || selected === i) ? 0 : -1} onClick={event => {
        if (!suppress.current || event.detail === 0) select(i);
        suppress.current = false;
      }}>{text}{nav && <span aria-hidden="true">{optionLabels?.[i]}</span>}</button></Fragment>)}
  </div>;
}
