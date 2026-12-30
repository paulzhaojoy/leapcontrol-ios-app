import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TrackSample } from '../../data/ha/measurements';
import { Icon } from '../../ui/Icon';
import { value } from '../../ui/components';

const RATES = [5, 15, 30, 60] as const;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const clock = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function useTripPlayback(samples: TrackSample[]) {
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  const [rate, setRate] = useState<number>(30);
  const raf = useRef(0);
  const last = useRef(0);
  const atRef = useRef<number | null>(null);
  const start = samples[0]?.at ?? 0;
  const end = samples.length ? samples[samples.length - 1].at : 0;
  const total = Math.max(1, end - start);

  useEffect(() => { atRef.current = at; }, [at]);

  useEffect(() => {
    if (!playing || samples.length < 2) return;
    last.current = performance.now();
    const step = (now: number) => {
      const dt = Math.min(200, now - last.current);
      last.current = now;
      const base = atRef.current == null || atRef.current >= end ? start : atRef.current;
      const next = base + dt * rate;
      if (next >= end) {
        atRef.current = end;
        setAt(end);
        setPlaying(false);
        return;
      }
      atRef.current = next;
      setAt(next);
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [playing, rate, start, end, samples.length]);

  const toggle = useCallback(() => {
    if (playing) { setPlaying(false); return; }
    if (atRef.current == null || atRef.current >= end) {
      atRef.current = start;
      setAt(start);
    }
    setPlaying(true);
  }, [playing, start, end]);

  const seek = useCallback((next: number | null) => {
    setPlaying(false);
    atRef.current = next;
    setAt(next);
  }, []);

  const stop = useCallback(() => setPlaying(false), []);

  return { playing, at, rate, start, end, total, setRate, toggle, seek, stop };
}

export type TripPlaybackControl = ReturnType<typeof useTripPlayback>;

export function TripPlayback({ samples, ctrl }: {
  samples: TrackSample[]; ctrl: TripPlaybackControl;
}) {
  const { playing, at, rate, start, end, total, setRate, toggle, seek } = ctrl;
  const readouts = useMemo(() => {
    if (at == null) return { speed: null, soc: null, power: null, batteryTemp: null, voltage: null, current: null, distance: null };
    const last = (field: 'value' | 'soc' | 'power' | 'batteryTemp' | 'voltage' | 'current' | 'distanceKm') => {
      for (let i = samples.length - 1; i >= 0; i--) {
        const sample = samples[i];
        if (sample.at <= at && sample[field] != null) return sample[field] as number;
      }
      return null;
    };
    return { speed: last('value'), soc: last('soc'), power: last('power'), batteryTemp: last('batteryTemp'),
      voltage: last('voltage'), current: last('current'), distance: last('distanceKm') };
  }, [at, samples]);
  const progress = at == null ? 0 : clamp(Math.round((at - start) / total * 1000), 0, 1000);

  return <div className="trip-playback" data-playing={playing}>
    <div className="trip-playback-main">
      <button type="button" className="trip-playback-play" onClick={toggle}
        aria-label={playing ? '暂停回放' : '播放回放'}>
        <Icon name={playing ? 'pause' : 'play'} size={17} />
      </button>
      <div className="trip-playback-track">
        <input type="range" min={0} max={1000} value={progress} aria-label="回放进度"
          onChange={event => seek(start + Number(event.target.value) / 1000 * total)} />
        <div className="trip-playback-times"><time>{clock(at ?? start)}</time><time>{clock(end)}</time></div>
      </div>
    </div>
    <div className="trip-playback-read" aria-live="off">
      <span><b>{value(readouts.speed, 0)}</b><small>km/h</small></span>
      <span><b>{value(readouts.soc, 1)}</b><small>% SOC</small></span>
      <span><b>{value(readouts.power, 1)}</b><small>kW</small></span>
      <span><b>{value(readouts.batteryTemp, 1)}</b><small>°C 电池</small></span>
      <span><b>{value(readouts.voltage, 1)}</b><small>V</small></span>
      <span><b>{value(readouts.current, 1)}</b><small>A</small></span>
      <span><b>{value(readouts.distance, 2)}</b><small>km</small></span>
    </div>
    <div className="trip-playback-actions">
      <div className="trip-playback-rates" role="group" aria-label="回放倍速">
        {RATES.map(item => <button type="button" key={item} data-on={rate === item}
          aria-pressed={rate === item} onClick={() => setRate(item)}>×{item}</button>)}
      </div>
    </div>
  </div>;
}

function speedAt(samples: TrackSample[], at: number | null): number | null {
  if (at == null) return null;
  for (let i = samples.length - 1; i >= 0; i--) {
    const sample = samples[i];
    if (sample.at <= at && sample.value != null) return sample.value;
  }
  return null;
}

/** 悬浮在全屏地图上的回放控制条：播放/暂停、进度、当前车速与倍速按钮。 */
export function TripPlaybackOverlay({ samples, ctrl }: {
  samples: TrackSample[]; ctrl: TripPlaybackControl;
}) {
  const { playing, at, rate, start, end, total, setRate, toggle, seek } = ctrl;
  const progress = at == null ? 0 : clamp(Math.round((at - start) / total * 1000), 0, 1000);
  const speed = useMemo(() => speedAt(samples, at), [samples, at]);
  return <div className="trip-map-playback" data-playing={playing}>
    <div className="trip-map-play-main">
      <button type="button" className="trip-playback-play" onClick={toggle}
        aria-label={playing ? '暂停回放' : '播放回放'}>
        <Icon name={playing ? 'pause' : 'play'} size={17} />
      </button>
      <input type="range" className="trip-map-play-range" min={0} max={1000} value={progress} aria-label="回放进度"
        onChange={event => seek(start + Number(event.target.value) / 1000 * total)} />
      <time className="trip-map-play-time num">{clock(at ?? start)}</time>
    </div>
    <div className="trip-map-play-sub">
      <span className="trip-map-play-speed num"><b>{value(speed, 0)}</b><small>km/h</small></span>
      <div className="trip-playback-rates" role="group" aria-label="回放倍速">
        {RATES.map(item => <button type="button" key={item} data-on={rate === item}
          aria-pressed={rate === item} onClick={() => setRate(item)}>×{item}</button>)}
      </div>
    </div>
  </div>;
}
