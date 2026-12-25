import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from 'react';

export const MotionRefresh = createContext(0);
const pending = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | undefined;

export function whenVisible(node: Element, play: () => Animation[]) {
  let animations: Animation[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function start() {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    pending.delete(node);
    observer?.unobserve(node);
    node.removeAttribute('data-motion-wait');
    if (!reduced.matches) animations = play();
  }
  // SVG <g>/<path> 在部分 iOS WebView 中 IntersectionObserver 不触发，直接绘制避免图表永久隐藏
  if (reduced.matches || node instanceof SVGElement || !window.IntersectionObserver) start();
  else {
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) pending.get(entry.target)?.();
    }, { threshold: 0 });
    node.setAttribute('data-motion-wait', '');
    pending.set(node, start);
    observer.observe(node);
    // 视口边缘或滚动中未收到回调时兜底，防止 data-motion-wait 残留导致整组柱/线透明
    timer = setTimeout(start, 500);
  }
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    pending.delete(node);
    observer?.unobserve(node);
    node.removeAttribute('data-motion-wait');
    animations.forEach(animation => animation.cancel());
  };
}

const ease = 'cubic-bezier(.23,1,.32,1)';
// The statistics page stays mounted between tab visits. Animate its first
// viewport once, independently of subsequent data, edits or refreshes.
export function useCardEntrance(page: RefObject<HTMLElement | null>, mileage: boolean) {
  useLayoutEffect(() => {
    const root = page.current;
    if (!root || !mileage || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const visible: { card: HTMLElement; delay: number }[] = [];
    const rowDelays = new Map<number, number>();
    for (const card of root.querySelectorAll<HTMLElement>('.energy-card:not(.editing) > .card')) {
      const { top, bottom } = card.getBoundingClientRect();
      if (bottom <= 0 || top >= innerHeight) continue;
      const delay = rowDelays.get(top) ?? Math.min(90, rowDelays.size * 30);
      rowDelays.set(top, delay);
      visible.push({ card, delay });
    }
    const animations = visible.map(({ card, delay }) => card.animate([
      { opacity: 0, transform: 'translateY(8px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: 200, delay, easing: ease, fill: 'backwards' }));
    return () => animations.forEach(animation => animation.cancel());
  }, [page, mileage]);
}

function draw(root: Element) {
  const animations: Animation[] = [];
  function marks(selector: string) {
    return root.matches(selector) ? [root] : Array.from(root.querySelectorAll(selector));
  }
  marks('[data-grow]').forEach((bar, index, bars) => {
    const axis = 'scale' + bar.getAttribute('data-grow');
    const delay = 26 + index * Math.min(16, 132 / Math.max(1, bars.length - 1));
    // Leave the final opacity to the selected day / missing data styling.
    animations.push(bar.animate([
      { transform: axis + '(.018)', opacity: .16, easing: ease },
      { transform: axis + '(1.035)', offset: .75, easing: 'ease-in-out' },
      { transform: axis + '(1)' },
    ], { duration: 310, delay, fill: 'backwards' }));
  });
  const lines = marks('[data-trace]');
  for (const line of lines) {
    animations.push(line.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }],
      { duration: 330, delay: 36, easing: ease, fill: 'backwards' }));
  }
  marks('[data-land]').forEach((mark, index, all) => {
    const delay = lines.length ? 82 + 200 * index / Math.max(1, all.length - 1) : 45;
    animations.push(mark.animate([
      { opacity: 0, scale: '.90', easing: ease },
      { opacity: 1, scale: '1.06', offset: .65, easing: 'ease-in-out' },
      { opacity: 1, scale: '1' },
    ], { duration: lines.length ? 155 : 280, delay, fill: 'backwards' }));
  });
  return animations;
}

// Compare the plotted series, independently of pointer selection and React renders.
export function useChartReveal<T extends Element>(series: string | null) {
  const ref = useRef<T>(null);
  const refresh = useContext(MotionRefresh);
  useLayoutEffect(() => {
    const root = ref.current;
    if (root && series !== null) return whenVisible(root, () => draw(root));
  }, [series, refresh]);
  return ref;
}
