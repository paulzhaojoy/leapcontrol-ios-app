import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Row, Section, Seg, Sheet, Switch } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { Picker, ColorPicker } from '../../ui/Picker';
import type { IconName } from '../../ui/Icon';

const levels = [[0, '关'], [1, '1'], [2, '2'], [3, '3']] as const;
const sources = [['music', '车载音乐'], ['radio', '电台'], ['bluetooth', '蓝牙音乐']] as const;
const effects = ['标准', '清晰人声', '低音增强', '环绕'] as const;
const catalog = [
  { name: '海岸公路', album: '周末出行', source: 'music' },
  { name: '晨间漫游', album: '周末出行', source: 'music' },
  { name: '微风', album: '城市片段', source: 'music' },
  { name: '黄昏之路', album: '城市片段', source: 'music' },
  { name: '雨停之前', album: '城市片段', source: 'music' },
  { name: '灯火', album: '城市片段', source: 'music' },
  { name: '夜间电台', album: '车载电台', source: 'radio' },
  { name: '晨间新闻', album: '车载电台', source: 'radio' },
  { name: '手机正在播放', album: '手机音频', source: 'bluetooth' },
] as const;

type Choice<T extends string | number> = readonly (readonly [T, string])[];
function ChoiceRow<T extends string | number>({ label, options, current, choose, disabled }: {
  label: string; options: Choice<T>; current: T; choose: (value: T) => void; disabled?: boolean;
}) {
  return <div className="handset-choice"><span>{label}</span><Seg label={label} options={options} current={current} choose={choose} disabled={disabled} /></div>;
}

function Range({ label, current, min, max, change, reading, disabled }: {
  label: string; current: number; min: number; max: number; change: (value: number) => void; reading: string; disabled?: boolean;
}) {
  const fill = (current - min) / (max - min) * 100 + '%';
  return <label className="near-range"><span>{label}</span><input aria-label={label} type="range" min={min} max={max}
    value={current} style={{ '--range-fill': fill } as CSSProperties}
    onChange={event => change(event.currentTarget.valueAsNumber)} disabled={disabled} /><output>{reading}</output></label>;
}

function HoldButton({ label, icon, disabled, action, compact }: {
  label: string; icon: IconName; disabled?: boolean; action: () => void; compact?: boolean;
}) {
  const timer = useRef<number>();
  const repeated = useRef(false);
  const latest = useRef(action);
  latest.current = action;
  function stop() { window.clearTimeout(timer.current); }
  useEffect(() => {
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('blur', stop);
    return () => { stop(); document.removeEventListener('visibilitychange', hide); window.removeEventListener('blur', stop); };
  }, []);
  useEffect(() => { if (disabled) stop(); }, [disabled]);
  function repeat() {
    repeated.current = true;
    latest.current();
    timer.current = window.setTimeout(repeat, 140);
  }
  return <button type="button" className={compact ? 'handset-volume-button' : 'btn secondary'} disabled={disabled} aria-label={label}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      repeated.current = false;
      timer.current = window.setTimeout(repeat, 420);
    }}
    onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop} onBlur={stop}
    onClick={event => { if (!repeated.current || event.detail === 0) action(); repeated.current = false; }}>
    <Icon name={icon} size={18} />{!compact && label}</button>;
}

function Media({ compact }: { compact: boolean }) {
  const [source, setSource] = useState<typeof sources[number][0]>('music');
  const [track, setTrack] = useState<string>(catalog[0].name);
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(35);
  const [effect, setEffect] = useState<string>(effects[0]);
  const [browse, setBrowse] = useState<'list' | 'search' | 'effect'>();
  const [category, setCategory] = useState<'track' | 'album'>('track');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(0);
  const songs = catalog.filter(item => item.source === source);
  const results = browse === 'search' ? songs.filter(item => (category === 'track' ? item.name : item.album).includes(keyword.trim())) : songs;
  const move = (offset: number) => {
    const index = songs.findIndex(item => item.name === track);
    setTrack(songs[(index + songs.length + offset) % songs.length].name);
  };
  const volumeControl = <div className="handset-volume">
    <HoldButton compact label="降低音量" icon="minus" disabled={volume === 0} action={() => setVolume(value => Math.max(0, value - 1))} />
    <Range label="音量" min={0} max={100} current={volume} change={setVolume} reading={volume ? volume + '%' : '静音'} />
    <HoldButton compact label="提高音量" icon="plus" disabled={volume === 100} action={() => setVolume(value => Math.min(100, value + 1))} />
  </div>;
  if (compact) return <section className="handset-player" aria-label="媒体">
    <strong aria-live="polite">{track}</strong>
    <div className="handset-playback">
      <button type="button" onClick={() => move(-1)}>上一首</button>
      <button type="button" onClick={() => setPlaying(!playing)}>{playing ? '暂停' : '播放'}</button>
      <button type="button" onClick={() => move(1)}>下一首</button>
    </div>
    {volumeControl}
  </section>;
  return <Section className="handset-media" title="媒体">
    <div className="media-deck">
      <span className={'media-disc' + (playing ? ' playing' : '')} aria-hidden="true"><Icon name="music" size={26} /></span>
      <div className="media-track"><strong>{track}</strong><span>{playing ? '正在播放' : '已暂停'}</span></div>
      <div className="media-buttons">
        <button type="button" className="iconbtn" aria-label="上一首" onClick={() => move(-1)}><Icon name="previous" size={19} /></button>
        <button type="button" className="iconbtn" aria-label={playing ? '暂停' : '播放'} onClick={() => setPlaying(!playing)}>
          <Icon name={playing ? 'pause' : 'play'} size={19} /></button>
        <button type="button" className="iconbtn" aria-label="下一首" onClick={() => move(1)}><Icon name="next" size={19} /></button>
      </div>
    </div>
    <Seg label="音源" options={sources} current={source} choose={next => {
      setSource(next); setTrack(catalog.find(item => item.source === next)!.name); setPlaying(false);
    }} />
    {volumeControl}
    <div className="handset-media-actions">
      <button type="button" className="btn secondary" onClick={() => { setPage(0); setBrowse('list'); }}>歌单</button>
      <button type="button" className="btn secondary" onClick={() => { setKeyword(''); setPage(0); setBrowse('search'); }}>搜索</button>
      <button type="button" className="btn secondary" onClick={() => setBrowse('effect')}>音效 · {effect}</button>
    </div>
    {browse && <Sheet title={browse === 'effect' ? '音效' : browse === 'search' ? '搜索媒体' : '歌单'}
      close={() => setBrowse(undefined)} showClose>
      {browse === 'effect' ? effects.map(value => <Row icon="music" key={value} title={value}
        right={effect === value && <Icon name="check" size={16} />} onClick={() => { setEffect(value); setBrowse(undefined); }} />) : <>
        {browse === 'search' && <>
          <ChoiceRow label="搜索类型" options={[[ 'track', '歌曲'], ['album', '专辑']]} current={category} choose={value => { setPage(0); setCategory(value); }} />
          <input className="field handset-search" type="search" aria-label="媒体关键词" placeholder="输入关键词" value={keyword}
            onChange={event => { setPage(0); setKeyword(event.currentTarget.value); }} />
        </>}
        {results.slice(page * 5, page * 5 + 5).map(item => <Row icon="music" key={item.name} title={item.name} sub={item.album}
          right={track === item.name && <Icon name="check" size={16} />}
          onClick={() => { setTrack(item.name); setPlaying(true); setBrowse(undefined); }} />)}
        {!results.length && <p className="control-help">没有匹配的媒体。</p>}
        {results.length > 5 && <div className="handset-actions">
          <button type="button" className="btn secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button>
          <button type="button" className="btn secondary" disabled={(page + 1) * 5 >= results.length} onClick={() => setPage(page + 1)}>下一页</button>
        </div>}
      </>}
    </Sheet>}
  </Section>;
}

function Climate() {
  const [operation, setOperation] = useState<'off' | 'on' | 'auto'>('on');
  const [mode, setMode] = useState<'cool' | 'heat' | 'vent'>('cool');
  const [temp, setTemp] = useState(24);
  const [fan, setFan] = useState(2);
  const off = operation === 'off';
  const limit = temp === 18 ? 'LO' : temp === 32 ? 'HI' : '';
  return <Section className="handset-climate" title={<><Icon name="climateFan" size={18} />空调</>}>
    <div className="remote-thermostat" data-mode={off ? 'off' : mode}>
      <button type="button" className="iconbtn" aria-label="降低温度" disabled={off || temp <= 18} onClick={() => setTemp(temp - 1)}><Icon name="minus" size={22} /></button>
      <output aria-label="设定温度"><strong>{limit || temp}{!limit && <small>°C</small>}</strong><span>设定温度</span></output>
      <button type="button" className="iconbtn" aria-label="提高温度" disabled={off || temp >= 32} onClick={() => setTemp(temp + 1)}><Icon name="plus" size={22} /></button>
    </div>
    <ChoiceRow label="空调开关" options={[[ 'off', '关闭'], ['on', '开启'], ['auto', '自动']]} current={operation} choose={setOperation} />
    <ChoiceRow label="空调模式" options={[[ 'cool', '制冷'], ['heat', '制热'], ['vent', '通风']]} current={mode} choose={setMode} disabled={off} />
    <Range label="温度" min={18} max={32} current={temp} change={setTemp} reading={limit || temp + '℃'} disabled={off} />
    <Range label="风量" min={1} max={7} current={fan} change={setFan} reading={fan + ' 档'} disabled={off || operation === 'auto'} />
  </Section>;
}

type Seat = { heat: number; vent: number; massage: number; pattern: number; base: number; backrest: number };
const defaultSeat: Seat = { heat: 0, vent: 0, massage: 0, pattern: 1, base: 50, backrest: 50 };
const seats = [[1, '主驾'], [2, '副驾'], [3, '左座'], [4, '右座'], [5, '左座'], [6, '右座']] as const;
function Seats({ threeRows }: { threeRows: boolean }) {
  const [row, setRow] = useState('front');
  const [seat, setSeat] = useState(1);
  const [values, setValues] = useState<Record<number, Seat>>({});
  const available = row === 'front' ? seats.slice(0, 2) : row === 'second' ? seats.slice(2, 4) : seats.slice(4);
  const selected = values[seat] ?? defaultSeat;
  function change(update: (previous: Seat) => Seat) {
    setValues(current => ({ ...current, [seat]: update(current[seat] ?? defaultSeat) }));
  }
  return <Section className="handset-seats" title={<><Icon name="seatComfort" size={18} />座椅</>}>
    <ChoiceRow label="座椅排数" current={row} options={threeRows ? [[ 'front', '前排'], ['second', '二排'], ['third', '三排']] : [[ 'front', '前排'], ['second', '二排']]}
      choose={next => { setRow(next); setSeat(next === 'front' ? 1 : next === 'second' ? 3 : 5); }} />
    <div className="handset-seat-picker">
      <Seg label="选择座椅" current={seat} options={available.map(([id, name]) =>
        [id, <><Icon name="seatComfort" size={18} /><span>{name}</span></>] as const)} choose={setSeat} />
    </div>
    <ChoiceRow label="座椅加热" current={selected.heat} options={levels}
      choose={heat => change(state => ({ ...state, heat, vent: heat ? 0 : state.vent }))} />
    <ChoiceRow label="座椅通风" current={selected.vent} options={levels}
      choose={vent => change(state => ({ ...state, vent, heat: vent ? 0 : state.heat }))} />
    {row === 'second' && <>
      <ChoiceRow label="按摩强度" current={selected.massage} options={levels} choose={massage => change(state => ({ ...state, massage }))} />
      <label className="handset-choice">按摩手法<Picker aria-label="按摩手法" columns={2} value={selected.pattern}
        onValue={v => change(state => ({ ...state, pattern: Number(v) }))}>
        {Array.from({ length: 8 }, (_, index) => <option value={index + 1} key={index}>手法 {index + 1}</option>)}
      </Picker></label>
    </>}
    {seat === 2 && ([['base', '坐垫'], ['backrest', '靠背']] as const).map(([field, label]) =>
      <div className="handset-adjust" key={field}>
        <span>{label} <output>{selected[field]}%</output></span>
        <div className="handset-actions">{([[-1, '后调', 'down'], [1, '前调', 'up']] as const).map(([step, direction, icon]) =>
          <HoldButton key={step} label={label + direction} icon={icon} action={() =>
            change(state => ({ ...state, [field]: Math.max(0, Math.min(100, state[field] + step)) }))} />)}</div>
      </div>)}
  </Section>;
}

const colors = [['冰蓝', '#48b3e7'], ['薄荷', '#59bd9f'], ['琥珀', '#e8a34b'], ['暮紫', '#a28bcd']] as const;
function Lights({ threeRows, compact }: { threeRows: boolean; compact: boolean }) {
  const [mood, setMood] = useState('on');
  const [color, setColor] = useState<string>(colors[0][1]);
  const [signal, setSignal] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const [reading, setReading] = useState<Record<string, boolean>>({});
  const automaticLight = <div className="handset-choice"><span>自动阅读灯</span><Switch label="自动阅读灯" checked={automatic} action={() => setAutomatic(!automatic)} /></div>;
  if (compact) return <section className="handset-lighting" aria-label="灯光">
    <h3>氛围灯</h3>
    <Seg label="氛围灯模式" current={mood} choose={setMood} options={[[ 'off', '关闭'], ['on', '开启'], ['auto', '自动']]} />
    <label className="handset-choice">氛围灯颜色<ColorPicker aria-label="氛围灯颜色" value={color} disabled={mood === 'off'} onValue={setColor} /></label>
    {automaticLight}
  </section>;
  const points = threeRows ? ['左前', '右前', '二排左', '二排右', '三排左', '三排右', '后排中'] : ['左前', '右前', '后排左', '后排右', '后排中'];
  return <>
    <Section title={<><Icon name="sun" size={18} />氛围灯</>}>
      <ChoiceRow label="氛围灯模式" current={mood} choose={setMood} options={[[ 'off', '关闭'], ['on', '开启'], ['auto', '自动']]} />
      <div className="mood-colors" role="group" aria-label="氛围灯颜色">
        {colors.map(([name, value]) => <button type="button" key={name} aria-label={name} aria-pressed={color === value} disabled={mood === 'off'}
          style={{ backgroundColor: value }} onClick={() => setColor(value)}>{color === value && <Icon name="check" size={18} />}</button>)}
        <ColorPicker compact aria-label="自定义氛围灯颜色" value={color} disabled={mood === 'off'} onValue={setColor} />
      </div>
      <div className="handset-choice"><span>灯语</span><Switch label="灯语" checked={signal} action={() => setSignal(!signal)} /></div>
    </Section>
    <Section title={<><Icon name="sun" size={18} />阅读灯</>}>
      {automaticLight}
      <div className="handset-reading-grid">
        {points.map(point => <button key={point} type="button" aria-label={point + '阅读灯'} aria-pressed={!!reading[point]}
          onClick={() => setReading(state => ({ ...state, [point]: !state[point] }))}><Icon name="sun" size={17} />{point}</button>)}
      </div>
    </Section>
  </>;
}

export function CabinHandset({ threeRows, compact = false }: { threeRows: boolean; compact?: boolean }) {
  const [tab, show] = useState('home');
  const [roof, setRoof] = useState(0);
  const [shade, setShade] = useState(0);
  return <>
    {!compact && <Seg label="遥控器面板" current={tab} choose={show} options={
      ([['home', '座舱', 'layout'], ['seat', '座椅', 'seatComfort'], ['light', '灯光', 'sun']] as const).map(([key, title, icon]) =>
        [key, <><Icon name={icon} size={16} />{title}</>] as const)} />}
    <div hidden={!compact && tab !== 'home'} className="handset-panels">
      <Media compact={compact} />
      {!compact && <><Climate />
      <Section title="天窗与遮阳帘">
        <ChoiceRow label="天窗" options={[[0, '关闭'], [10, '通风'], [50, '半开'], [100, '全开']]} current={roof} choose={setRoof} />
        <ChoiceRow label="遮阳帘" options={[[0, '关闭'], [50, '半开'], [100, '全开']]} current={shade} choose={setShade} />
      </Section></>}
    </div>
    <div hidden={compact || tab !== 'seat'} className="handset-panels"><Seats threeRows={threeRows} /></div>
    <div hidden={!compact && tab !== 'light'} className="handset-panels"><Lights compact={compact} threeRows={threeRows} /></div>
  </>;
}
