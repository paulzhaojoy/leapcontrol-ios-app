import { useEffect, useRef, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { AppBar, Section, Seg } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import { CabinHandset } from './CabinHandset';
import { proximityFeatures, useVehicleBluetooth, type VehicleBluetooth } from './vehicleBluetooth';

export function ProximityPage() {
  const { feature } = useParams();
  if (feature === 'remote') return <CabinRemotePage />;
  if (feature === 'straight') return <StraightPage />;
  return <Navigate to="/control" replace />;
}

function StraightPage() {
  const m = useModelContext();
  const bluetooth = useVehicleBluetooth();
  const connected = m.simulated || bluetooth.straightStatus.state === 'ready' || bluetooth.straightStatus.state === 'moving';
  if (m.expired || !m.vehicle?.vin || !m.canSee('control') || !m.simulated && !bluetooth.straightAvailable) {
    return <Navigate to="/control" replace />;
  }
  return <><AppBar title="直进直出" back="/control" returnToOrigin action={
    <span className={'ble-status' + (connected ? ' connected' : '')} role="status"><Icon name="bluetooth" size={14} />
      {m.simulated ? '演示蓝牙已连接' : bluetooth.straightStatusLabel}</span>} />
    <div className="page no-nav near-page">{m.simulated ? <Straight /> : <StraightLive bluetooth={bluetooth} />}</div></>;
}

function StraightLive({ bluetooth }: { bluetooth: VehicleBluetooth }) {
  const st = bluetooth.straightStatus;
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [confirmExit, setConfirmExit] = useState(false);
  const holding = useRef(false);
  const holdTimer = useRef<number | null>(null);
  const pressAt = useRef(0);
  const totalHoldMs = useRef(0);
  const latest = useRef(bluetooth);
  latest.current = bluetooth;

  const release = () => {
    if (holdTimer.current !== null) { window.clearTimeout(holdTimer.current); holdTimer.current = null; }
    if (!holding.current) return;
    holding.current = false;
    totalHoldMs.current += Date.now() - pressAt.current;
    void latest.current.stopStraight().catch(() => undefined);
    if (totalHoldMs.current >= 15000) {
      setIssue('本次移动已达 15 秒 App 侧安全上限，请退出后重新准备');
      void latest.current.closeStraight().catch(() => undefined);
    }
  };
  const releaseRef = useRef(release);
  releaseRef.current = release;

  useEffect(() => () => { releaseRef.current(); void latest.current.closeStraight(); }, []);
  useEffect(() => {
    const stop = () => releaseRef.current();
    const visibility = () => { if (document.hidden) stop(); };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  const prepare = async () => {
    setBusy(true); setIssue(''); setConfirmExit(false);
    totalHoldMs.current = 0;
    try { await bluetooth.prepareStraight(); }
    catch (error) { setIssue(error instanceof Error ? error.message : '无法准备直进直出'); }
    finally { setBusy(false); }
  };
  const press = (direction: 'forward' | 'reverse', el: HTMLButtonElement, pointerId: number) => {
    if (holding.current || st.state !== 'ready') return;
    holding.current = true;
    pressAt.current = Date.now();
    try { el.setPointerCapture(pointerId); } catch { /* 不支持指针捕获时仍由全局 pointerup 兜底 */ }
    holdTimer.current = window.setTimeout(() => {
      setIssue('单次长按已达 5 秒安全上限，车辆已自动制动');
      releaseRef.current();
    }, 5000);
    void bluetooth.startStraight(direction).catch((error: unknown) => {
      releaseRef.current();
      setIssue(error instanceof Error ? error.message : '无法开始移动');
    });
  };
  const emergencyStop = () => {
    if (holdTimer.current !== null) { window.clearTimeout(holdTimer.current); holdTimer.current = null; }
    holding.current = false;
    void latest.current.stopStraight().catch(() => undefined);
    setIssue('已发送紧急制动，请观察车辆状态');
  };
  const diagnostic = issue || st.message || st.diagnostic;

  if (st.state === 'idle' || st.state === 'failed') {
    return <><Section className="maneuver-card" title="连接前确认">
      <p className="control-help">直进直出通过座舱蓝牙控制车辆低速移动，操作前请逐项确认：</p>
      <div className="sm-checks">
        <div className="sm-check"><span className="ic">✓</span><span>车辆蓝牙证书已同步，距车 3–5 米、车辆始终在视野内</span></div>
        <div className="sm-check"><span className="ic">✓</span><span>App 保持前台、车辆上电、挂 P 档且静止</span></div>
        <div className="sm-check"><span className="ic">✓</span><span>车门、后备箱、前机舱盖关闭，勿踩刹车/油门踏板</span></div>
        <div className="sm-check"><span className="ic">✓</span><span>平坦路面，无坡道/断崖/人流密集/公共道路</span></div>
        <div className="sm-check"><span className="ic">✓</span><span>车周无障碍与人员，注意低矮/细小/悬空传感器盲区</span></div>
      </div>
      <button type="button" className="btn accent" disabled={busy} onClick={() => void prepare()}>
        {busy ? '正在连接座舱蓝牙…' : st.state === 'failed' ? '重新准备直进直出' : '连接并准备直进直出'}</button>
      {diagnostic && <p role="status" className="control-help">{diagnostic}</p>}
      {st.diagnostic && st.diagnostic !== diagnostic && <details className="sm-diag"><summary>连接诊断详情</summary>
        <p>{st.diagnostic}</p></details>}
      <details className="sm-safety"><summary>了解直进直出与安全限制</summary>
        <p>长按「↑」「↓」移动车辆，松开即停；单次长按最多 5 秒，本次会话累计最多 15 秒，车端仍按官方「单次 5 米、累计 15 米」独立拦截。App 切后台、来电、失焦或蓝牙断开时立即制动并退出。</p>
        <p>制动存在延时，车辆传感器无法识别所有细小、尖锐、悬空或吸波障碍物；操作者须始终观察四周并随时准备接管，本功能不能代替驾驶。</p>
      </details>
    </Section></>;
  }
  if (st.state === 'preparing') {
    const steps = ['扫描 EEED 座舱广播', '按 VIN 匹配目标车辆', '连接 EEE2 并订阅通知', '发送 AA AE 业务认证', '等待车辆就绪（order 5）'];
    const step = st.step ?? 0;
    return <><Section className="maneuver-card" title="正在准备直进直出">
      <div className="sm-steps">{steps.map((text, i) =>
        <div key={text} className={'sm-step ' + (i < step ? 'done' : i === step ? 'now' : '')}>
          <span className="sm-num">{i < step ? '✓' : i + 1}</span><span>{text}</span></div>)}</div>
      {diagnostic && <p role="status" className="control-help">{diagnostic}</p>}
      <button type="button" className="btn ghost" onClick={() => void bluetooth.closeStraight()}>取消准备</button>
    </Section></>;
  }
  if (st.state === 'paused') {
    return <><Section className="maneuver-card" title="控制已暂停">
      <ParkingDiagram />
      <p className="control-help">车端已暂停（原因码 {st.reason ?? 0}），可能是障碍物/行人、档位或车门变化、踏板介入、车速/坡度异常或操作超时。恢复后不会自动继续移动，需重新按住方向按钮。</p>
      {diagnostic && <p role="status" className="control-help">{diagnostic}</p>}
      <button type="button" className="btn accent" onClick={() => void bluetooth.resumeStraight().catch((error: unknown) =>
        setIssue(error instanceof Error ? error.message : '恢复失败'))}>恢复控制</button>
      <button type="button" className="btn ghost" onClick={() => void bluetooth.closeStraight()}>退出直进直出</button>
    </Section></>;
  }
  const title = st.state === 'moving' ? (st.direction === 'reverse' ? '正在后退' : '正在前进') : '车辆已停止';
  return <><Section className="maneuver-card" title={title}>
      <ParkingDiagram />
      <p className="control-help">{st.state === 'moving' ? '松开即停 · 单次长按 ≤5 秒 · 本次累计 ≤15 秒 · 心跳 100ms / 回包超时 1s' : '按住下方按钮开始移动，松开即停；切后台或失焦将立即制动退出'}</p>
      {diagnostic && <p role="status" className="control-help">{diagnostic}</p>}
    </Section>
    <div className="hold-controls">
      <button type="button" className={'btn ' + (st.direction === 'forward' ? 'accent' : 'secondary')}
        disabled={st.state === 'moving' && st.direction !== 'forward'}
        onPointerDown={e => { if (!e.isPrimary || e.button !== 0) return; e.preventDefault(); press('forward', e.currentTarget, e.pointerId); }}
        onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
        onKeyDown={e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press('forward', e.currentTarget, 0); } }}
        onKeyUp={release} onBlur={release} onContextMenu={e => e.preventDefault()}><Icon name="up" size={22} />长按前进</button>
      <button type="button" className={'btn ' + (st.direction === 'reverse' ? 'accent' : 'secondary')}
        disabled={st.state === 'moving' && st.direction !== 'reverse'}
        onPointerDown={e => { if (!e.isPrimary || e.button !== 0) return; e.preventDefault(); press('reverse', e.currentTarget, e.pointerId); }}
        onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
        onKeyDown={e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press('reverse', e.currentTarget, 0); } }}
        onKeyUp={release} onBlur={release} onContextMenu={e => e.preventDefault()}><Icon name="down" size={22} />长按后退</button>
    </div>
    <button type="button" className="btn ghost" onClick={emergencyStop}>紧急停止</button>
    {confirmExit ? <><p className="control-help">请确认是否退出直进直出？退出将立即制动并断开座舱蓝牙。</p>
      <button type="button" className="btn secondary" onClick={() => { setConfirmExit(false); void bluetooth.closeStraight(); }}>确认退出</button>
      <button type="button" className="btn ghost" onClick={() => setConfirmExit(false)}>继续控制</button></> :
      <button type="button" className="btn ghost" onClick={() => setConfirmExit(true)}>退出直进直出</button>}
  </>;
}

export function CabinRemotePage() {
  const m = useModelContext();
  const bluetooth = useVehicleBluetooth();
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState('');
  if (!bluetooth.allowed) return <Navigate to="/control" replace />;
  const connected = bluetooth.supports('remote');
  async function open() {
    setPending(true); setIssue('');
    try {
      if (!connected) await bluetooth.connect('remote');
      await bluetooth.openRemote();
    } catch { setIssue('车机蓝牙遥控连接未确认，请靠近车辆后重试。'); }
    finally { setPending(false); }
  }
  return <><AppBar title="中控手机遥控器" back="/control" returnToOrigin className="cabin-remote-appbar" action={
    <span className={'ble-status' + (connected ? ' connected' : '')} role="status"><Icon name="bluetooth" size={14} />
      {bluetooth.demo ? '演示蓝牙已连接' : connected ? '蓝牙已连接' : '蓝牙未连接'}</span>} />
    <div className="page no-nav near-page cabin-remote-page">
      {bluetooth.demo ? <CabinHandset key={m.vehicleId} threeRows={m.vehicle?.seatLayout === 1} /> :
        <Section className="cabin-remote-connection" title="车机蓝牙">
          <p className="control-help">{bluetooth.live ? '在车内连接车机蓝牙，控制媒体、空调、座椅和灯光。' : '当前版本尚未接入真车中控遥控。'}</p>
          {bluetooth.live && <button type="button" className="btn secondary" disabled={pending}
            onClick={() => void open()}>{pending ? '正在连接…' : connected ? '打开遥控器' : '连接车机蓝牙'}</button>}
          {issue && <p role="status" className="control-help">{issue}</p>}
        </Section>}
    </div></>;
}

// Top-down diagram uses the same coordinates for a bay, its path and the car's position.
function ParkingDiagram({ parking, offset = 0, progress = 0, side = 1, exiting = false }: { parking?: boolean; offset?: number; progress?: number; side?: number; exiting?: boolean }) {
  const startY = exiting ? 95 : 152;
  const endY = exiting ? (side === 0 ? 46 : 152) : 95;
  const distanceX = side * 64;
  const x = parking ? 150 + distanceX * progress * progress : 150;
  const y = parking ? startY + (endY - startY) * progress : 112 - Math.max(-64, Math.min(64, offset * 9));
  const bays = exiting ? [0] : [-1, 1];
  return <svg className="parking-diagram" viewBox="0 0 300 224" aria-hidden="true">
    {parking ? <g className="bay-marks">{bays.map(s => <g key={s} transform={'translate(' + (150 + s * 64) + ' 0)'}>
      <path d="M-27 140V49H27V140"/>{(exiting || side === s) && <rect className="bay-target" x="-24" y="52" width="48" height="85" rx="5"/>}</g>)}
      <path className="diagram-path" d={'M150 ' + startY + ' Q150 ' + (startY + endY) / 2 + ' ' + (150 + distanceX) + ' ' + endY} /></g>
      : <g className="bay-marks"><path d="M95 12V212M205 12V212"/><path className="diagram-path" d="M150 8V216"/></g>}
    <g transform={'translate(' + x + ' ' + y + ')'} className="diagram-car">
      <path d="M-17-28Q-17-38 0-39Q17-38 17-28L18 26Q18 36 12 38Q0 41-12 38Q-18 36-18 26Z"/>
      <path className="car-glass" d="M-14-19Q0-25 14-19L11-9Q0-12-11-9ZM-12 20Q0 23 12 20L13 27Q0 31-13 27Z"/>
      <path className="car-detail" d="M-15-7v24m30-24v24M-15-29l6-3m18 0 6 3M-14 33l6 1m16 0 6-1"/>
    </g>
  </svg>;
}

function useStopOnLeave(stop: () => void) {
  const latest = useRef(stop);
  latest.current = stop;
  useEffect(() => {
    const blur = () => latest.current();
    const visibility = () => { if (document.hidden) blur(); };
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    return () => { window.removeEventListener('blur', blur); document.removeEventListener('visibilitychange', visibility); };
  }, []);
}

function Straight() {
  const [travel, setTravel] = useState({ offset: 0, total: 0 });
  const [direction, setDirection] = useState(0);
  const start = useRef({ offset: 0, total: 0, at: 0, sign: 0 });
  function measure() {
    const from = start.current;
    const distance = Math.min(5, 15 - from.total, (performance.now() - from.at) / 1600);
    setTravel({ offset: from.offset + from.sign * distance, total: from.total + distance });
    return distance === 5 || from.total + distance >= 15;
  }
  function stop() {
    if (!start.current.sign) return;
    measure();
    start.current.sign = 0;
    setDirection(0);
  }
  useStopOnLeave(stop);
  useEffect(() => {
    if (!direction) return;
    const interval = window.setInterval(() => {
      if (start.current.sign && measure()) { start.current.sign = 0; setDirection(0); }
    }, 50);
    return () => clearInterval(interval);
  }, [direction]);
  const begin = (sign: number) => {
    if (start.current.sign || travel.total >= 15) return;
    start.current = { ...travel, at: performance.now(), sign };
    setDirection(sign);
  };
  return <><Section className="maneuver-card" title={<>{direction ? (direction > 0 ? '正在前进' : '正在后退') : '车辆已停止'}<span className="maneuver-reading">{travel.total.toFixed(1)} m</span></>}>
    <ParkingDiagram offset={travel.offset} /></Section>
    <div className="hold-controls">{([[1, '长按前进','up'], [-1, '长按后退','down']] as const).map(([sign,label,icon]) =>
      <button key={label} className={'btn ' + (direction === sign ? 'accent' : 'secondary')} disabled={travel.total >= 15 || !!direction && direction !== sign}
        onPointerDown={e => { if (!e.isPrimary || e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); begin(sign); }}
        onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
        onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) begin(sign); } }}
        onKeyUp={e => { if (e.key === ' ' || e.key === 'Enter') stop(); }} onBlur={stop} onContextMenu={e => e.preventDefault()}>
        <Icon name={icon} size={22} />{label}</button>)}</div>
    {travel.total >= 15 && <button className="btn ghost" onClick={() => setTravel({ offset: 0, total: 0 })}>重新演示</button>}</>;
}

function Parking() {
  const [mode, setMode] = useState<'in'|'out'>('in');
  const [side, setSide] = useState(1);
  const [phase, setPhase] = useState<'ready'|'moving'|'paused'|'done'>('ready');
  const [progress, setProgress] = useState(0);
  const progressRef = useRef(progress);
  useStopOnLeave(() => setPhase(current => current === 'moving' ? 'paused' : current));
  useEffect(() => {
    if (phase !== 'moving') return;
    const from = progressRef.current, start = performance.now();
    const timer = window.setInterval(() => {
      const value = Math.min(1, from + (performance.now() - start) / 9000);
      progressRef.current = value; setProgress(value);
      if (value === 1) setPhase('done');
    }, 80);
    return () => clearInterval(timer);
  }, [phase]);
  const reset = () => { setPhase('ready'); setProgress(0); progressRef.current = 0; };
  const verb = mode === 'in' ? '泊入' : '泊出';
  const ready = phase === 'ready';
  return <><Seg label="泊车方式" current={mode} disabled={!ready} options={[[ 'in','泊入'], ['out','泊出']]} choose={v => { setMode(v); setSide(1); }} />
    <Section className="maneuver-card" title={<>{ready ? (mode === 'in' ? '选择车位' : '选择泊出方向') : phase === 'done' ? verb + '完成' : phase === 'paused' ? '泊车已暂停' : '正在' + verb}
      {!ready && <span className="maneuver-reading">{Math.round(progress * 100)}%</span>}</>}>
      <ParkingDiagram parking progress={progress} side={side} exiting={mode === 'out'} />
      {ready && <Seg label={mode === 'in' ? '车位' : '泊出方向'} current={side} choose={setSide} options={mode === 'in' ? [[-1,'左侧车位'],[1,'右侧车位']] : [[-1,'左侧'],[0,'前方'],[1,'右侧']]} />}
    </Section>
    {phase === 'done' ? <button className="btn accent" onClick={reset}>完成</button> : <>
      <button className={'btn ' + (phase === 'moving' ? 'secondary' : 'accent')} onClick={() => setPhase(phase === 'moving' ? 'paused' : 'moving')}>{ready ? '开始' + verb : phase === 'moving' ? '暂停泊车' : '继续' + verb}</button>
      {phase === 'paused' && <button className="btn ghost" onClick={reset}>结束泊车</button>}</>}
  </>;
}
