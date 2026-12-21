import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

const gutter = 12;
const shellScale = 20;
const lensScale = 34;

function displacementMap(width: number, height: number, bevel: number, strength: number, magnification: number, edgePower = .36) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width / 2);
  canvas.height = Math.ceil(height / 2);
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(canvas.width, canvas.height);
  const radius = Math.min(width, height) / 2;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const px = (x + .5) * width / canvas.width - width / 2;
      const py = (y + .5) * height / canvas.height - height / 2;
      const nx = px - Math.max(-(width / 2 - radius), Math.min(width / 2 - radius, px));
      const ny = py - Math.max(-(height / 2 - radius), Math.min(height / 2 - radius, py));
      const distance = Math.hypot(nx, ny);
      const edge = radius - distance;
      const bend = Math.max(0, 1 - Math.max(0, edge) / bevel) ** 2 * edgePower;
      const i = (y * canvas.width + x) * 4;
      image.data[i] = 255 * (.5 - (distance ? nx / distance * bend : 0) - px * magnification / strength);
      image.data[i + 1] = 255 * (.5 - (distance ? ny / distance * bend : 0) - py * magnification / strength);
      image.data[i + 3] = 255 * Math.max(0, Math.min(1, (edge + 1) / 2));
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

// Red/green sample along the normal of the curved rim. Reuse the texture
// on scroll and keep the centre diffuse with a tint instead of a second blur.
const edgeScale = 44;
function androidRim(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width * 2;
  canvas.height = height * 2;
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(canvas.width, canvas.height);
  const radius = height / 2, depth = Math.min(17, radius * .55);
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const px = (x + .5) / 2, py = (y + .5) / 2 - radius;
      const dx = px - Math.max(radius, Math.min(width - radius, px));
      const distance = Math.hypot(dx, py);
      const t = Math.max(0, Math.min(1, (radius - distance) / depth));
      // Circular cross section: steep at the bevel, tangent to the flat face.
      const bend = 20 * (1 - Math.sqrt(t * (2 - t))) / Math.max(1, distance);
      // Long sides also draw the image towards the centre. Taper that pull
      // through each end cap, where the circular normal takes over.
      const perspective = .065 * (px - width / 2) * (1 - t) ** 2 * (1 - Math.abs(dx) / radius);
      const i = 4 * (y * canvas.width + x);
      image.data[i] = 255 * (.5 - (dx * bend + perspective) / edgeScale);
      image.data[i + 1] = 255 * (.5 - py * bend / edgeScale);
      image.data[i + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

let cachedEdge: { width: number; height: number; image: string } | undefined;
export const AndroidGlassRefraction = memo(function AndroidGlassRefraction({ bar }: { bar: RefObject<HTMLDivElement> }) {
  const filterId = `glass-edge-${useId().replace(/[^a-z0-9-]/gi, '')}`;
  const image = useRef<SVGFEImageElement>(null);
  // The parent's bar ref attaches after child layout effects.
  useEffect(() => {
    const nav = bar.current, source = image.current;
    if (!nav || !source || !window.ResizeObserver || !window.SVGFEDisplacementMapElement ||
        !CSS.supports('backdrop-filter', 'url("#glass")')) return;
    const lens = nav.querySelector('.tab-indicator');
    const opaque = matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)');
    let settling: number | undefined;
    const rest = () => {
      window.clearTimeout(settling);
      nav.removeAttribute('data-lens-travel');
    };
    const travel = (event: TransitionEvent) => {
      if (event.target !== lens || event.propertyName !== 'translate') return;
      rest();
      if (event.type === 'transitionrun' && !opaque.matches) {
        nav.setAttribute('data-lens-travel', '');
        // Retract while the spring finishes settling, even after a quick retarget.
        settling = window.setTimeout(rest, 135);
      }
    };
    const clear = () => {
      rest();
      nav.removeAttribute('data-edge-refraction');
      nav.style.removeProperty('--nav-edge-filter');
    };
    const measure = () => {
      if (opaque.matches) { clear(); return; }
      const width = nav.offsetWidth, height = nav.offsetHeight;
      if (!width || !height) return;
      if (cachedEdge?.width !== width || cachedEdge.height !== height) {
        const map = androidRim(width, height);
        if (!map) { clear(); return; }
        cachedEdge = { width, height, image: map };
      }
      // WebView resolves the feImage viewport from its owner SVG. A zero-sized
      // owner shifts the entire backdrop by half the filter scale instead.
      source.ownerSVGElement?.setAttribute('width', String(width));
      source.ownerSVGElement?.setAttribute('height', String(height));
      if (source.getAttribute('href') !== cachedEdge.image) source.setAttribute('href', cachedEdge.image);
      nav.style.setProperty('--nav-edge-filter', `url("#${filterId}")`);
      nav.setAttribute('data-edge-refraction', '');
    };
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    opaque.addEventListener('change', measure);
    source.addEventListener('error', clear);
    nav.addEventListener('transitionrun', travel);
    nav.addEventListener('transitioncancel', travel);
    nav.addEventListener('transitionend', travel);
    measure();
    return () => {
      observer.disconnect();
      opaque.removeEventListener('change', measure);
      source.removeEventListener('error', clear);
      nav.removeEventListener('transitionrun', travel);
      nav.removeEventListener('transitioncancel', travel);
      nav.removeEventListener('transitionend', travel);
      clear();
    };
  }, [bar, filterId]);
  return <svg className="glass-filter-defs" width="100%" height="100%" aria-hidden="true" focusable="false">
    <defs><filter id={filterId} x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
      <feImage ref={image} width="100%" height="100%" preserveAspectRatio="none" result="edge-map" />
      <feDisplacementMap in="SourceGraphic" in2="edge-map" scale={edgeScale} xChannelSelector="R" yChannelSelector="G" />
    </filter></defs>
  </svg>;
});

export function WebGlassRefraction({ bar, dark }: { bar: RefObject<HTMLDivElement>; dark: boolean }) {
  const filterId = `glass-${useId().replace(/[^a-z0-9-]/gi, '')}`;
  const movingMap = useRef<SVGFEImageElement>(null);
  const movingInput = useRef<SVGFEMergeNodeElement>(null);
  const [maps, setMaps] = useState<{ shell: string; lens: string; width: number; height: number }>();
  useEffect(() => {
    const nav = bar.current;
    const indicator = nav?.querySelector<HTMLElement>('.tab-indicator');
    if (!nav || !indicator || !/(?:Chrome|Chromium)\//.test(navigator.userAgent)
      || !CSS.supports('backdrop-filter', 'url("#glass")')) return;

    let previousSize = '';
    function measure() {
      const width = nav!.clientWidth, height = nav!.clientHeight;
      const lensWidth = indicator!.offsetWidth, lensHeight = indicator!.offsetHeight;
      const size = `${width}/${height}/${lensWidth}/${lensHeight}`;
      if (size === previousSize) return;
      previousSize = size;
      if (!width || !height || !lensWidth || !lensHeight) { setMaps(undefined); return; }
      const shell = displacementMap(width, height, 10, shellScale, 0);
      const lens = displacementMap(lensWidth, lensHeight, 15, lensScale, .16, .43);
      setMaps(shell && lens ? { shell, lens, width, height } : undefined);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    observer.observe(indicator);
    measure();
    return () => observer.disconnect();
  }, [bar]);

  useLayoutEffect(() => {
    const nav = bar.current, screen = nav?.parentElement, source = movingMap.current, input = movingInput.current;
    const indicator = nav?.querySelector<HTMLElement>('.tab-indicator');
    const surface = nav?.querySelector('.glass-refraction');
    if (!maps || !nav || !screen || !indicator || !surface || !source || !input) return;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, lastTime = 0, lastCenter = 0, lift = 0, stretch = 0;
    let heldPointer: number | undefined;
    let wasMoving = false;
    function schedule() { if (!frame) frame = requestAnimationFrame(paint); }
    function paint(now: number) {
      frame = 0;
      const glass = surface!.getBoundingClientRect();
      const animations = indicator!.getAnimations().some(animation => animation.pending || animation.playState === 'running');
      const held = heldPointer !== undefined || nav!.hasAttribute('data-dragging') || screen!.classList.contains('tab-swipe-dragging');
      const lens = indicator!.getBoundingClientRect();
      const center = lens.left + lens.width / 2 - glass.left;
      const elapsed = lastTime ? Math.max(1, now - lastTime) : 16;
      const speed = lastTime ? Math.abs(center - lastCenter) / elapsed : 0;
      const targetLift = motion.matches ? 0 : held ? 1 : animations ? .75 : 0;
      const targetStretch = motion.matches ? 0 : Math.min(1, speed / 1.35);
      const approach = (value: number, target: number, time: number) => Math.abs(value - target) < .015
        ? target : target + (value - target) * Math.exp(-Math.min(elapsed, 40) / time);
      lift = motion.matches ? 0 : approach(lift, targetLift, held ? 42 : 76);
      stretch = motion.matches ? 0 : approach(stretch, targetStretch, 55);
      const moving = glass.width > 0 && (held || animations || lift > 0 || stretch > 0);
      if (moving !== wasMoving) {
        input!.setAttribute('in', moving ? 'clear-lens' : 'empty');
        nav!.toggleAttribute('data-glass-lifted', moving);
        wasMoving = moving;
      }
      if (!moving) { lastTime = 0; return; }

      const width = lens.width + 12 * lift + lens.width * .14 * stretch;
      const height = lens.height + 16 * lift - 5 * stretch;
      indicator!.style.setProperty('--glass-scale-x', String(width / lens.width));
      indicator!.style.setProperty('--glass-scale-y', String(height / lens.height));
      source!.setAttribute('x', String(center - width / 2));
      source!.setAttribute('y', String(lens.top + lens.height / 2 - glass.top - height / 2));
      source!.setAttribute('width', String(width));
      source!.setAttribute('height', String(height));
      lastCenter = center;
      lastTime = now;
      if (animations || lift !== targetLift || stretch > 0) schedule();
    }
    function press(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      heldPointer = event.pointerId;
      schedule();
    }
    function release(event?: PointerEvent) {
      if (event && event.pointerId !== heldPointer) return;
      heldPointer = undefined;
      schedule();
    }
    const blur = () => release();
    const observer = new MutationObserver(schedule);
    observer.observe(nav, { attributes: true, attributeFilter: ['data-dragging', 'style'] });
    observer.observe(screen, { attributes: true, attributeFilter: ['class', 'style'] });
    const events = ['transitionrun', 'transitionend', 'transitioncancel'];
    events.forEach(event => nav.addEventListener(event, schedule));
    nav.addEventListener('pointerdown', press);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('blur', blur);
    motion.addEventListener('change', schedule);
    nav.setAttribute('data-refracting', '');
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      events.forEach(event => nav.removeEventListener(event, schedule));
      nav.removeEventListener('pointerdown', press);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', blur);
      motion.removeEventListener('change', schedule);
      nav.removeAttribute('data-refracting');
      nav.removeAttribute('data-glass-lifted');
      indicator.style.removeProperty('--glass-scale-x');
      indicator.style.removeProperty('--glass-scale-y');
    };
  }, [bar, maps]);

  if (!maps) return null;
  return <>
    <svg className="glass-filter-defs" width="0" height="0" aria-hidden="true" focusable="false">
      <filter id={filterId} x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feImage href={maps.shell} x={gutter} y={gutter} width={maps.width} height={maps.height} preserveAspectRatio="none" result="shell-map" />
        <feGaussianBlur in="SourceGraphic" stdDeviation="3.5" result="frost" />
        <feDisplacementMap in="frost" in2="shell-map" scale={shellScale} xChannelSelector="R" yChannelSelector="G" result="bent-shell" />
        <feComponentTransfer in="bent-shell" result="tinted-shell">
          <feFuncR type="linear" slope=".75" intercept={dark ? '.03' : '.22'} />
          <feFuncG type="linear" slope=".75" intercept={dark ? '.04' : '.23'} />
          <feFuncB type="linear" slope=".75" intercept={dark ? '.06' : '.24'} />
        </feComponentTransfer>
        <feComposite in="tinted-shell" in2="shell-map" operator="in" result="shell" />
        <feImage ref={movingMap} href={maps.lens} preserveAspectRatio="none" result="lens-map" />
        <feDisplacementMap in="SourceGraphic" in2="lens-map" scale={lensScale * 1.10} xChannelSelector="R" yChannelSelector="G" result="bent-red" />
        <feDisplacementMap in="SourceGraphic" in2="lens-map" scale={lensScale} xChannelSelector="R" yChannelSelector="G" result="bent-green" />
        <feDisplacementMap in="SourceGraphic" in2="lens-map" scale={lensScale * .90} xChannelSelector="R" yChannelSelector="G" result="bent-blue" />
        <feColorMatrix in="bent-red" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="red" />
        <feColorMatrix in="bent-green" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="green" />
        <feColorMatrix in="bent-blue" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="blue" />
        <feBlend in="red" in2="green" mode="screen" result="red-green" />
        <feBlend in="red-green" in2="blue" mode="screen" result="bent-lens" />
        <feComposite in="bent-lens" in2="lens-map" operator="in" result="clear-lens" />
        <feFlood floodOpacity="0" result="empty" />
        <feMerge><feMergeNode in="shell" /><feMergeNode ref={movingInput} in="empty" /></feMerge>
      </filter>
    </svg>
    <span className="glass-refraction" aria-hidden="true" style={{ inset: -gutter, backdropFilter: `url("#${filterId}")` }} />
  </>;
}
