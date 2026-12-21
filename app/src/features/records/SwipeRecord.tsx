import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChildPageLink } from '../../ui/pageNavigation';

type Drag = { id: number; x: number; y: number; start: number; dx: number; moving: boolean; timer?: ReturnType<typeof setTimeout> };

export function SwipeRecord({ to, className, children, onDelete, onExport }: {
  to: string; className: string; children: ReactNode; onDelete?: () => void; onExport?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const held = useRef(false);
  const [open, setOpen] = useState(false);
  const actions = Number(!!onDelete) + Number(!!onExport);
  const actionWidth = 82;
  const reveal = actionWidth * actions;
  const exportLabel = to.startsWith('/charges/') ? '导出充电记录' : '导出轨迹';
  const expanded = !!actions && open;
  function finish(cancelled = false) {
    const pending = drag.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    drag.current = null;
    if (pending.moving && !cancelled) setOpen(pending.start ? pending.dx < 36 : pending.dx < -36);
    root.current?.style.removeProperty('--record-drag');
    root.current?.removeAttribute('data-dragging');
  }
  useEffect(() => () => { if (drag.current) clearTimeout(drag.current.timer); }, []);
  useEffect(() => {
    if (!expanded) return;
    const dismiss = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss, true);
    };
  }, [expanded]);

  function confirm() {
    finish(true);
    setOpen(false);
    held.current = true;
    onDelete?.();
  }

  return <div className="record-swipe" ref={root} data-open={expanded} data-no-tab-swipe={actions > 0 || undefined}
    style={{ '--record-reveal': -reveal + 'px', '--action-width': actionWidth + 'px' } as React.CSSProperties}
    onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); root.current?.querySelector('a')?.focus(); } }}>
    <ChildPageLink className={className} to={to} draggable={false} data-deletable={onDelete ? true : undefined}
      aria-keyshortcuts={onDelete ? 'ArrowLeft Delete' : onExport ? 'ArrowLeft' : undefined}
      aria-description={onExport ? '左滑可' + exportLabel + (onDelete ? '或从本机删除' : '') : onDelete ? '左滑或长按可从本机删除' : undefined}
      onPointerDown={event => {
        if (!actions || !event.isPrimary || event.button !== 0) return;
        finish(true);
        held.current = false;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start: expanded ? -reveal : 0,
          dx: 0, moving: false, timer: onDelete ? setTimeout(confirm, 550) : undefined };
      }}
      onPointerMove={event => {
        const pending = drag.current;
        if (pending?.id !== event.pointerId) return;
        pending.dx = event.clientX - pending.x;
        const dy = Math.abs(event.clientY - pending.y);
        if (!pending.moving) {
          if (Math.max(Math.abs(pending.dx), dy) < 8) return;
          if (Math.abs(pending.dx) <= dy || (!expanded && pending.dx > 0)) { finish(true); return; }
          clearTimeout(pending.timer);
          held.current = pending.moving = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          root.current?.setAttribute('data-dragging', '');
        }
        const offset = Math.max(-reveal, Math.min(0, pending.start + pending.dx));
        root.current?.style.setProperty('--record-drag', offset + 'px');
      }}
      onPointerUp={() => finish()} onLostPointerCapture={event => {
        // Touch transfers implicit capture from the text or thumbnail to this link.
        if (event.target === event.currentTarget && drag.current?.id === event.pointerId) finish(true);
      }}
      onPointerCancel={() => finish(true)} onPointerLeave={() => { if (!drag.current?.moving) finish(true); }}
      onContextMenu={event => {
        if (!onDelete) return;
        event.preventDefault();
        if (!held.current) confirm();
      }}
      onKeyDown={event => {
        if (!actions) return;
        if (onDelete && event.key === 'Delete') { event.preventDefault(); confirm(); }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setOpen(event.key === 'ArrowLeft'); }
      }}
      onClick={event => {
        if (held.current && event.detail !== 0) event.preventDefault();
        else if (expanded) { event.preventDefault(); setOpen(false); }
        held.current = false;
      }}>{children}</ChildPageLink>
    {!!actions && <div className="record-row-actions" aria-hidden={!expanded}>
      {onExport && <button type="button" className="record-export" aria-label={exportLabel} tabIndex={expanded ? 0 : -1}
        onClick={() => { setOpen(false); onExport(); }}>导出</button>}
      {onDelete && <button type="button" className="record-delete" tabIndex={expanded ? 0 : -1}
        onClick={confirm}>删除</button>}
    </div>}
  </div>;
}
