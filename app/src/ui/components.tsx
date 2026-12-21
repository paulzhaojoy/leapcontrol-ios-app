import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import dialogPolyfill from 'dialog-polyfill';
import { App as NativeApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { nativeSettings } from '../platform/settings';
import { ChildPageLink, ParentPageLink } from './pageNavigation';
import { visibleBackLink } from './useSwipeBack';
import { useSheetSwipe } from './useSheetSwipe';
import { Icon } from './Icon';
import type { IconName } from './Icon';

export const hasLocalCarAssets = __LEAPMORE_LOCAL_ASSETS__;
export const asset = (file: string) => import.meta.env.BASE_URL + 'assets/' + file;
export const value = (num: number | null | undefined, digits = 0) => num == null ? '—' : num.toFixed(digits);
export const clock = (time: number | undefined | null) =>
  time ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(time) : '—';
export const stamp = (time: number | undefined | null) =>
  time ? new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(time) : '—';

export function BackLink({ to, className = 'iconbtn', size = 18 }: { to: string; className?: string; size?: number }) {
  return <Link className={className} to={to} aria-label="返回" data-page-back><Icon name="back" size={size} /></Link>;
}

export function useIosEdgeBack() {
  useEffect(() => {
    if (Capacitor.getPlatform() !== 'ios') return;
    let enabled: boolean | undefined;
    const sync = () => {
      const next = !!visibleBackLink();
      if (enabled === next) return;
      enabled = next;
      void nativeSettings.setEdgeBackEnabled({ enabled: next }).catch(() => {});
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['open', 'hidden', 'inert', 'aria-hidden', 'data-page-back'],
    });
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('resize', sync);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('resize', sync);
      if (enabled) void nativeSettings.setEdgeBackEnabled({ enabled: false }).catch(() => {});
    };
  }, []);
}

export function AppBar({ title, back, returnToOrigin, leading, sub, action, className = '' }: { title: ReactNode; back?: string; returnToOrigin?: boolean; leading?: ReactNode; sub?: ReactNode; action?: ReactNode; className?: string }) {
  const backButton = back && (returnToOrigin
    ? <ParentPageLink className="iconbtn" to={back} aria-label="返回" data-page-back><Icon name="back" size={18} /></ParentPageLink>
    : <BackLink to={back} />);
  return <header className={'appbar ' + className}>
    {leading ? <div className="appbar-leading">{backButton}{leading}</div> : backButton}
    <div className="grow"><div className="title">{title}</div>{sub && <div className="sub">{sub}</div>}</div>{action}
  </header>;
}
export function Section({ title, children, className = '' }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={'sec ' + className}>{title && <div className="secH">{title}</div>}{children}</section>;
}
export function Row({ icon, title, sub, right, label, to, onClick, disabled, list, keepOrigin }: {
  icon: IconName; title: string; sub?: ReactNode; right?: ReactNode; label?: string; to?: string; onClick?: () => void; disabled?: boolean; list?: boolean; keepOrigin?: boolean;
}) {
  const className = (list ? 'list-row' : 'row') + (to || onClick ? ' tap' : '');
  const inside = <><span className="ic"><Icon name={icon} size={19} /></span><span className="t">{title}{sub && <small>{sub}</small>}</span>
    <span className="v">{right}{(to || (onClick && !disabled)) && <Icon name="chevron" size={14} />}</span></>;
  if (to && !disabled) {
    const Destination = keepOrigin ? ChildPageLink : Link;
    return <Destination className={className} to={to} aria-label={label}>{inside}</Destination>;
  }
  if (onClick || disabled) return <button type="button" className={className} aria-label={label} disabled={disabled} onClick={onClick}>{inside}</button>;
  return <div className={className}>{inside}</div>;
}
export function Hint({ children, kind = '', icon = 'info' }: { children: ReactNode; kind?: 'warn' | 'err' | ''; icon?: IconName }) {
  return <div className={'hint ' + kind}><Icon name={icon} size={15} /><div>{children}</div></div>;
}
export function Switch({ checked, action, label, disabled }: { checked: boolean; action: () => void; label: string; disabled?: boolean }) {
  return <button type="button" className={'switch' + (checked ? ' on' : '')} role="switch" aria-checked={checked} aria-label={label} onClick={action} disabled={disabled} />;
}
export function Seg<T extends string | number>({ options, current, choose, label, disabled }: {
  options: readonly (readonly [T, ReactNode])[]; current: T; choose: (key: T) => void; label: string; disabled?: boolean;
}) {
  return <div className="seg" role="group" aria-label={label}>{options.map(([key, caption]) =>
    <button type="button" key={key} disabled={disabled} className={key === current ? 'on' : ''} aria-pressed={key === current} onClick={() => choose(key)}>{caption}</button>
  )}</div>;
}

const androidDialogs = new Set<HTMLDialogElement>();

export function useAndroidBack(rootTab: boolean) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const route = useRef({ pathname, navigate, rootTab });
  useLayoutEffect(() => { route.current = { pathname, navigate, rootTab }; }, [pathname, navigate, rootTab]);
  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return;
    let active = true;
    const listener = NativeApp.addListener('backButton', ({ canGoBack }) => {
      if (!active) return;
      const top = Array.from(androidDialogs).at(-1);
      if (top) {
        top.dispatchEvent(new Event('cancel', { cancelable: true }));
        return;
      }
      const current = route.current;
      const detailBack = /^\/(trips|charges)\//.test(current.pathname) && visibleBackLink();
      if (current.rootTab) {
        if (current.pathname !== '/home') current.navigate('/home', { replace: true });
      } else if (detailBack) {
        // A standalone detail link can have an unrelated browser entry behind it.
        detailBack.click();
      } else if (canGoBack) {
        current.navigate(-1);
      } else {
        // WebView may skip same-document entries after a deep link or scripted navigation.
        const back = visibleBackLink();
        if (back) back.click();
        else if (window.history.state?.idx > 0) current.navigate(-1);
      }
    });
    void listener.catch(() => {});
    return () => { active = false; void listener.then(handle => handle.remove()).catch(() => {}); };
  }, []);
}

export function Sheet({ title, sub, children, close, back, showClose, className = '', decorated = true, dismissOnBackdrop = true, swipeToClose = true, state, anchor }: {
  title: string; sub?: string; children: ReactNode; close?: () => void; back?: () => void; showClose?: boolean; className?: string;
  decorated?: boolean; dismissOnBackdrop?: boolean; swipeToClose?: boolean; state?: string; anchor?: HTMLElement;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLElement>(null);
  const canSwipe = swipeToClose && !anchor && !!close;
  const swipe = useSheetSwipe(panel, canSwipe ? close : undefined);
  const pressedBackdrop = useRef(false);
  useLayoutEffect(() => {
    const node = dialog.current!;
    dialogPolyfill.registerDialog(node);
    node.showModal();
    // Start at the sheet, so touch users don't see an unsolicited focus ring
    // on the first action. Tab still moves to the first control.
    panel.current?.focus({ preventScroll: true });
    // Older WebViews without overflow:clip may scroll to the translated panel on showModal.
    if (node.scrollTop) node.scrollTop = 0;
    if (Capacitor.getPlatform() === 'android') androidDialogs.add(node);
    return () => { androidDialogs.delete(node); if (node.open) node.close(); };
  }, []);
  useLayoutEffect(() => {
    if (!anchor) return;
    const box = panel.current!, container = dialog.current!;
    const position = () => {
      const rect = anchor.getBoundingClientRect(), bounds = container.getBoundingClientRect();
      const center = rect.left + rect.width / 2 - bounds.left;
      const left = Math.max(12, Math.min(bounds.width - box.offsetWidth - 12, center - box.offsetWidth / 2));
      const above = rect.top - bounds.top - box.offsetHeight - 10;
      const top = above > 12 ? above : Math.min(rect.bottom - bounds.top + 10, bounds.height - box.offsetHeight - 12);
      box.style.left = left + 'px';
      box.style.top = Math.max(12, top) + 'px';
      box.style.transformOrigin = (center - left) + 'px ' + (above > 12 ? 'bottom' : 'top');
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(box);
    observer.observe(container);
    return () => observer.disconnect();
  }, [anchor]);
  const sheet = <dialog className={'app-dialog scrim' + (anchor ? ' anchored-dialog' : '') + (className.includes('cmd-sheet') ? ' cmd-scrim' : '')}
    ref={dialog} aria-labelledby={id} onCancel={e => { e.preventDefault(); e.stopPropagation(); (back ?? close)?.(); }}
    onPointerDown={e => { pressedBackdrop.current = e.target === e.currentTarget; }}
    onPointerCancel={() => { pressedBackdrop.current = false; }}
    onClick={e => {
      // Android may retarget the release click of a long press to a newly opened dialog.
      if (dismissOnBackdrop && e.target === e.currentTarget && (pressedBackdrop.current || e.detail === 0)) close?.();
      pressedBackdrop.current = false;
    }}>
    <section ref={panel} tabIndex={-1} className={'sheet ' + className} data-step={state} {...swipe}>
      {canSwipe ? <div className="sheet-swipe-handle" aria-hidden="true"><div className="grabber" /></div> : decorated && <div className="grabber" />}
      {showClose && close ? <header className="sheet-heading">
        {back && <button type="button" className="iconbtn sheet-back" aria-label="返回上一级" onClick={back}><Icon name="back" size={18} /></button>}
        <div>
        <h2 id={id}>{title}</h2>{sub && <div className="sub">{sub}</div>}
      </div><button type="button" className="iconbtn" aria-label="关闭" onClick={close}><Icon name="x" size={20} /></button></header> : <>
        <h2 id={id} className={decorated ? '' : 'sr-only'}>{title}</h2>{sub && <div className="sub">{sub}</div>}
      </>}{children}
    </section>
  </dialog>;
  // A polyfilled modal needs to sit outside the screen's scrolling and stacking contexts.
  return typeof HTMLDialogElement === 'undefined' || typeof HTMLDialogElement.prototype.showModal !== 'function'
    ? createPortal(sheet, document.body) : sheet;
}
export function SheetButtons({ cancel, action, label, cancelLabel = '取消', disabled, danger }: {
  cancel: () => void; action: () => void; label: string; cancelLabel?: string; disabled?: boolean; danger?: boolean;
}) {
  return <div className="confirm-btns"><button className="btn ghost" onClick={cancel}>{cancelLabel}</button><button className={'btn ' + (danger ? 'danger' : 'accent')} onClick={action} disabled={disabled}>{label}</button></div>;
}
