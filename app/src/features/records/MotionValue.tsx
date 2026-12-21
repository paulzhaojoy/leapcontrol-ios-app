import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import { MotionRefresh, whenVisible } from './useChartReveal';
import './data-motion.css';

// The two retained record pages share the last visible values for each
// summary column. Switching datasets rolls from the previous reading, while
// returning to the same dataset leaves its digits still.
export const SummaryReadings = createContext<Map<number, string> | undefined>(undefined);

// Keep one accessible, selectable reading. Only the temporary visual layer rolls.
export function MotionValue({ text, index = 0, initialOnly = false, pending = false }: {
  text: string; index?: number; initialOnly?: boolean; pending?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const refresh = useContext(MotionRefresh);
  const readings = useContext(SummaryReadings);
  const last = useRef({ text: '', refresh });
  useLayoutEffect(() => {
    if (pending) return;
    const element = ref.current!;
    const previous = last.current.refresh === refresh ? readings?.get(index) ?? last.current.text : '';
    if (previous === text) return;
    if (initialOnly && /\d/.test(previous)) return;
    const stop = whenVisible(element, () => {
      last.current = { text, refresh };
      readings?.set(index, text);
      return roll(element, previous, text, Math.min(index * 12, 36));
    });
    return () => {
      stop();
      element.querySelector('.dm-rolls')?.remove();
    };
  }, [text, index, refresh, initialOnly, readings, pending]);
  if (pending) return <span className="dm-pending" aria-busy="true"><span className="sr-only">正在读取</span></span>;
  return <span ref={ref} className="dm-value"><span className="dm-source">{text}</span></span>;
}

function glyph(className: string, character: string) {
  const node = document.createElement('span');
  node.className = className;
  node.dataset.glyph = character;
  return node;
}

function roll(element: HTMLElement, previous: string, next: string, delay: number) {
  if (next === previous || !/\d/.test(next)) return [];
  const stage = document.createElement('span');
  stage.className = 'dm-rolls';
  stage.setAttribute('aria-hidden', 'true');

  // Right-align the integer slots and align fractional slots from the decimal point.
  const split = (text: string) => text.replace(/[^\d.]/g,'').split('.');
  const numeric = (text: string) => Number(text.replace(/[^\d.-]/g,''));
  const changing = /\d/.test(previous);
  const direction = changing && numeric(next) < numeric(previous) ? -1 : 1;
  const [oldInteger, oldFraction = ''] = split(previous);
  const [nextInteger] = split(next);
  let integer = 0, fraction = 0, afterPoint = false;
  const changes: { incoming: HTMLElement; outgoing: HTMLElement | null }[] = [];

  for (const character of next) {
    if (character === '.') afterPoint = true;
    if (!/\d/.test(character)) {
      stage.append(glyph('dm-static', character));
      continue;
    }
    const old = afterPoint ? oldFraction[fraction++] : oldInteger[oldInteger.length - nextInteger.length + integer++];
    if (old === character) {
      stage.append(glyph('dm-static', character));
      continue;
    }
    const slot = glyph('dm-digit', character);
    const incoming = glyph('dm-glyph', character);
    const outgoing = old ? glyph('dm-glyph', old) : null;
    if (outgoing) slot.append(outgoing);
    slot.append(incoming);
    stage.append(slot);
    changes.push({ incoming, outgoing });
  }
  if (!changes.length) return [];
  element.append(stage);

  const animations = changes.flatMap(({ incoming, outgoing }, index) => {
    const options: KeyframeAnimationOptions = {
      duration: changing ? 360 : 177,
      delay: delay + Math.min(index * 12, 36),
      easing: changing ? 'ease-in-out' : 'cubic-bezier(.23,1,.32,1)',
      fill: 'both'
    };
    const distance = (outgoing ? .60 : .26) * direction;
    const enter = incoming.animate([
      { transform: `translateY(${distance}em)`, opacity: 0 },
      { transform: 'translateY(0)', opacity: 1 }
    ], options);
    return outgoing ? [enter, outgoing.animate([
      { transform: 'translateY(0)', opacity: 1},
      { transform: `translateY(${-distance}em)`, opacity: 0}
    ], options)] : [enter];
  });
  void Promise.allSettled(animations.map(animation => animation.finished)).then(() => stage.remove());
  return animations;
}
