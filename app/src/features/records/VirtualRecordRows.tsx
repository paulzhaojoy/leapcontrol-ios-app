import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { RecordView } from './RecordRow';

// Keep day headers and their scroll anchors mounted. Only the expensive rows
// (maps, actions, address lookups) move in and out of the rendering window.
const blockSize = 6;

function RowBlock({ count, view, active, children }: {
  count: number; view: RecordView; active: boolean; children: () => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver !== 'function');
  const [measured, setMeasured] = useState<{ view: RecordView; count: number; height: number }>();
  useLayoutEffect(() => {
    const node = ref.current;
    if (!active || !node || typeof IntersectionObserver !== 'function') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (entry.isIntersecting) {
        setVisible(true);
      } else if (visible) {
        // Don't tear down maps during a short reversal or a page transition.
        timer = setTimeout(() => {
          if (!node.isConnected || node.contains(document.activeElement) || node.querySelector('[data-dragging]')) return;
          const height = node.getBoundingClientRect().height;
          if (height) setMeasured({ view, count, height });
          setVisible(false);
        }, 900);
      }
    }, { root: node.closest('.app-view'), rootMargin: '650px 0px' });
    observer.observe(node);
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [active, visible, count, view]);
  const estimate = view === 'cards' ? count * Math.max(124, Math.min(innerWidth * .32, 138)) + (count - 1) * 11
    : count * (view === 'thumbnail' ? 76 : 69);
  const height = measured?.view === view && measured.count === count ? measured.height : estimate;
  return <div className="record-block" ref={ref} style={visible ? undefined : { height }}
    tabIndex={visible ? undefined : 0} onFocus={visible ? undefined : () => setVisible(true)}>
    {visible && children()}
  </div>;
}

export function VirtualRecordRows<T>({ rows, render, view, active }: {
  rows: T[]; render: (row: T) => ReactNode; view: RecordView; active: boolean;
}) {
  return Array.from({ length: Math.ceil(rows.length / blockSize) }, (_, index) => {
    const start = index * blockSize;
    return <RowBlock key={start} count={Math.min(blockSize, rows.length - start)} view={view} active={active}>
      {() => rows.slice(start, start + blockSize).map(render)}
    </RowBlock>;
  });
}
