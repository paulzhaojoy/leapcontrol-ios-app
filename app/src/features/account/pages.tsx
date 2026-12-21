import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useModelContext } from '../context';
import { authorizeCloud, hasCloudSession, loadCloudSession } from './session';
import { CloudSessionExpired, sendSmsCode } from '../../data/cloud/LiveClient';
import { randomDeviceId } from '../../data/cloud/liveCrypto';
import { failureFacts, loginFailureMessage, type LoginStage } from '../../data/serviceFailure';
import { recordLoginFailure } from '../../platform/diagnostics';
import { LocalSessionStorageError } from '../../platform/secure';
import { AppBar, Hint, Row, Section, Seg, Sheet, asset } from '../../ui/components';
import { ChildPageLink, ParentPageLink, useOpenChildPage, useReturnToParent } from '../../ui/pageNavigation';
import { SettingsHeader, SettingsPage } from '../settings/SettingsPage';
import { VehicleChoices, VehicleNameForm } from './VehicleChoices';
import { Icon } from '../../ui/Icon';
import type { IconName } from '../../ui/Icon';
import { formatBatteryCapacity } from '../../data/vehicleEnergy';
import { VehicleEnergy } from './VehicleEnergy';

export const grantsList = [
  ['basic', 'lock', '基础授权', '解锁、闭锁车辆'],
  ['control', 'car', '车辆控制', '快捷控车、充电、温控与备车'],
  ['location', 'locate', '车辆定位', '车辆位置与驻车照片'],
  ['mileage', 'chart', '里程能耗', '查看车辆里程和能耗'],
] as const;
export const disclaimer = 'LeapMore 是免费提供的非官方工具，与零跑汽车无隶属关系。车况来自你授权的数据源，历史记录存于本机。';
export function Login() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const model = useModelContext();
  const [form, setForm] = useState({ phone: '', code: '', agree: false });
  const [cursor, setCursor] = useState(0);
  const otp = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'sms' | 'login' | null>(null);
  const [note, setNote] = useState('');
  const [sentTo, setSentTo] = useState('');
  const codePage = pathname === '/login/code';
  const openChild = useOpenChildPage();
  const [deadline, setDeadline] = useState(0);
  const [resend, setResend] = useState(0);
  const [terms, setTerms] = useState(false);
  const [canResume, setCanResume] = useState(false);
  const device = useRef<string | null>(null);
  const request = useRef(0);
  useEffect(() => {
    setBusy(null);
    return () => { request.current++; };
  }, [pathname]);
  useEffect(() => {
    let active = true;
    void hasCloudSession().then(saved => { if (active) setCanResume(saved); }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!deadline) return;
    const update = () => {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setResend(seconds);
      if (!seconds) setDeadline(0);
    };
    update();
    const timer = setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, [deadline]);
  useEffect(() => {
    if (codePage) otp.current?.focus();
    else {
      setNote('');
      setForm(previous => previous.code ? { ...previous, code: '' } : previous);
      setCursor(0);
    }
  }, [codePage]);
  const phoneValid = /^1\d{10}$/.test(form.phone);
  async function sms() {
    if (!phoneValid) { setNote('请输入 11 位手机号。'); return; }
    if (!form.agree) { setNote('请先阅读并同意用户协议与隐私说明。'); return; }
    if (resend && sentTo === form.phone) {
      if (!codePage) openChild('/login/code');
      return;
    }
    const attempt = ++request.current;
    setBusy('sms');
    try {
      device.current ??= randomDeviceId();
      await sendSmsCode(form.phone, device.current);
      if (request.current !== attempt) return;
      setSentTo(form.phone);
      setDeadline(Date.now() + 60_000);
      setResend(60);
      setForm(previous => ({ ...previous, code: '' }));
      setCursor(0);
      setNote('');
      if (codePage) otp.current?.focus();
      else openChild('/login/code');
    } catch (error) {
      if (attempt !== request.current) return;
      recordLoginFailure(model.profileScope, 'sms', error, 'sms-send');
      setNote(loginFailureMessage('sms-send', failureFacts(error)));
    } finally { if (attempt === request.current) setBusy(null); }
  }
  async function signIn() {
    if (!form.agree || !phoneValid || form.code.length !== 6 || sentTo !== form.phone) {
      setNote('请先同意条款，获取并填写短信验证码。'); return;
    }
    const attempt = ++request.current;
    setBusy('login');
    let stage: LoginStage = 'sms-verify';
    try {
      const session = await authorizeCloud(form.phone, form.code, device.current ?? randomDeviceId(), value => {
        // Leaving the code page cancels the remaining steps, including session storage.
        if (attempt !== request.current) throw new DOMException('登录已取消', 'AbortError');
        stage = value;
      });
      if (attempt !== request.current) return;
      model.chooseMode('cloud', session);
      navigate('/vehicles', { replace: true });
    } catch (error) {
      if (attempt !== request.current) return;
      recordLoginFailure(model.profileScope, 'login', error, stage);
      setNote(error instanceof LocalSessionStorageError ? error.message : loginFailureMessage(stage, failureFacts(error)));
    } finally { if (attempt === request.current) setBusy(null); }
  }
  async function resumeCloud() {
    const attempt = ++request.current;
    setBusy('login');
    try {
      const session = await loadCloudSession();
      if (attempt !== request.current) return;
      if (!session) { setCanResume(false); setNote('本机没有已保存的会话，请登录。'); return; }
      model.chooseMode('cloud', session);
      navigate(session.vehicles.some(v => v.id === model.vehicleId) ? '/home' : '/vehicles', { replace: true });
    } catch (error) {
      if (attempt !== request.current) return;
      if (error instanceof CloudSessionExpired) { setCanResume(false); setNote('已保存的会话已失效，请重新登录。'); }
      else setNote('暂时无法恢复已保存的会话，请稍后重试。');
    } finally { if (attempt === request.current) setBusy(null); }
  }
  // The SMS challenge lives only in this mounted flow, never in the URL or history state.
  if (codePage && (!form.agree || !phoneValid || sentTo !== form.phone)) return <Navigate to="/login" replace />;
  const feedback = <p className="login-feedback error" id="login-feedback" role="status">{note}</p>;
  const help = <Link className="link login-help" to="/states">故障诊断与导出<Icon name="chevron" size={14} /></Link>;
  if (codePage) return <div className="login login-verify">
    <header className="login-bar">
      <ParentPageLink className="link login-back" to="/login" data-page-back aria-label="返回修改手机号"><Icon name="back" size={18} />修改手机号</ParentPageLink>
      {help}
    </header>
    <div className="login-title">
      <h1>输入短信验证码</h1>
      <p>验证码已发送至 <bdi>+86 {sentTo.slice(0, 3)} **** {sentTo.slice(-4)}</bdi></p>
    </div>
    <form key="code" onSubmit={e => { e.preventDefault(); if (!busy) void signIn(); }}>
      <div className="login-code">
        <input id="login-code" ref={otp} aria-label="验证码" inputMode="numeric" enterKeyHint="go" autoComplete="one-time-code"
          aria-describedby="login-feedback" value={form.code} readOnly={!!busy}
          onClick={e => {
            const input = e.currentTarget, box = input.getBoundingClientRect();
            const i = Math.min(form.code.length, Math.max(0, Math.floor((e.clientX - box.left) / box.width * 6)));
            input.setSelectionRange(i, i < form.code.length ? i + 1 : i);
            setCursor(i);
          }}
          onSelect={e => setCursor(e.currentTarget.selectionStart ?? 0)}
          onChange={e => {
            const code = e.target.value.replace(/\D/g, '').slice(0, 6);
            setNote('');
            setForm({ ...form, code });
            setCursor(Math.min(e.target.selectionStart ?? code.length, code.length));
          }} />
        <div className="login-code-slots" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => <span key={i} data-cursor={i === Math.min(cursor, 5) || undefined}>{form.code[i]}</span>)}
        </div>
      </div>
      <div className="login-code-head">
        {feedback}
        <button type="button" className="codebtn" onClick={() => void sms()} disabled={!!busy || resend > 0}>
          {resend ? resend + ' 秒后重发' : busy === 'sms' ? '发送中…' : '重新发送'}</button>
      </div>
      <button type="submit" className="btn accent" disabled={!!busy || form.code.length !== 6}>{busy === 'login' ? '登录中…' : model.expired ? '重新登录' : '登录'}</button>
    </form>
  </div>;
  return <div className="login">
    <header className="login-bar">
      <span className="login-brand"><img src={asset('leaplink-icon-simple.png')} alt="" width={32} height={32} />LeapMore</span>
      {help}
    </header>
    <div className="login-title">
      <h1>{model.expired ? '重新登录' : '登录零跑账号'}</h1>
      <Link className="link why" to="/subaccount"><Icon name="info" size={15} />为什么用子账号</Link>
    </div>
    <form key="phone" onSubmit={e => { e.preventDefault(); if (!busy) void sms(); }}>
      <label className="sr-only" htmlFor="login-phone">手机号</label>
      <div className="field"><span className="prefix">+86</span>
        <input id="login-phone" aria-label="手机号" placeholder="请输入手机号" type="tel" inputMode="tel" autoComplete="tel-national"
          enterKeyHint="next" aria-describedby="login-feedback"
          value={form.phone} readOnly={!!busy} onChange={event => {
            const digits = event.target.value.replace(/\D/g, '').replace(/^86(?=1\d{10}$)/, '').slice(0, 11);
            if (digits === form.phone) return;
            setForm({ ...form, phone: digits, code: '' });
            setNote('');
            setCursor(0);
          }} /></div>
      <div className="consent"><button type="button" className={'chk ' + (form.agree ? 'on' : '')} role="checkbox" aria-checked={form.agree} aria-label="同意条款"
        disabled={!!busy} onClick={() => { setNote(''); setForm({ ...form, agree: !form.agree }); }}><span><Icon name="check" size={13} /></span>我已阅读并同意</button>
        <button type="button" className="link" onClick={() => setTerms(true)}>《用户协议》与《隐私政策》</button></div>
      <button type="submit" className="btn accent" disabled={!!busy}>
        {busy === 'sms' ? '发送中…' : sentTo === form.phone && resend ? '继续输入验证码' : '获取验证码'}
      </button>
      {feedback}
    </form>
    <div className="login-alternatives">
      <span className="login-other">其他方式</span>
      <button className="link" disabled={!!busy} onClick={() => { model.chooseMode('demo'); navigate('/vehicles', { replace: true }); }}><Icon name="car" size={19} />使用演示账号</button>
      <button className="link" disabled={!!busy} onClick={() => { model.chooseMode('ha'); navigate('/ha'); }}><Icon name="home" size={18} />连接 Home Assistant</button>
      {canResume && !(model.mode === 'cloud' && model.expired) && <button className="link resume-login" disabled={!!busy} onClick={() => void resumeCloud()}>继续使用已登录账号</button>}
    </div>
    {(pathname === '/welcome' || terms) && <Sheet className="welcome-sheet" title={terms ? '用户协议与隐私说明' : '欢迎使用 LeapMore'} close={terms ? () => setTerms(false) : undefined}>
      <div className="welcome-note"><Icon name="shield" size={21} /><p>{disclaimer}</p></div>
      <div className="welcome-note"><Icon name="user" size={21} /><p>建议使用零跑子账号，以免官方 App 上的主账号下线。请只绑定你有权使用的车辆。</p></div>
      <button className="btn accent" onClick={() => { if (terms) setTerms(false); else navigate('/login', { replace: true }); }}>{terms ? '完成' : '我知道了'}</button>
    </Sheet>}
  </div>;
}
export function Subaccount() {
  return <SettingsPage title="建议使用子账号" back="/login" parent="登录" className="subaccount-page">
    <Hint kind="warn" icon="alert">零跑云单账号单会话，主账号登录本应用会让手机上的官方 App 下线。</Hint>
    <Section><ol className="steps">{['用另一个手机号注册零跑账号。', '官方 App 用主账号把车分享给这个子账号。', '本应用登录子账号，官方 App 继续用主账号。'].map((step, i) =>
      <li className="stepItem" key={step}><span className="stepNo">{i + 1}</span><div className="small">{step}</div></li>)}</ol>
      <div className="divider" /><p className="small muted">基础授权必选，包含解锁和闭锁。车辆控制、车辆定位和里程能耗可分别开通。</p>
    </Section>
    <Link className="btn accent" to="/login">我准备好了</Link><Link className="btn ghost" to="/login">仍用主账号</Link>
  </SettingsPage>;
}
export function VehicleName() {
  const close = useReturnToParent('/vehicle-manage');
  return <SettingsPage title="车辆昵称" back="/vehicle-manage" parent="车辆管理" className="vehicle-name">
    <VehicleNameForm close={close} />
  </SettingsPage>;
}

export function VehicleList({ manage = false }: { manage?: boolean }) {
  const model = useModelContext();
  const navigate = useNavigate();
  const [selection, setSelected] = useState(model.vehicle?.id);
  const [note, setNote] = useState('');
  const [settings, setSettings] = useSearchParams();
  const menu = model.vehicles;
  const selected = menu.some(vehicle => vehicle.id === selection) ? selection : model.vehicle?.id ?? menu[0]?.id;
  const canEditEnergy = manage && model.mode !== 'ha' && model.canSee('mileage');
  const capacitySetup = !manage && settings.get('setting') === 'capacity' && model.vehicle;
  const enterHome = () => navigate('/home', { replace: true });
  function enterVehicle() {
    const car = menu.find(vehicle => vehicle.id === selected);
    if (!car) return;
    model.setVehicleId(car.id);
    if (model.shouldGuideBatterySetup(car)) setSettings({ setting: 'capacity' }, { replace: true });
    else enterHome();
  }
  async function recheck() {
    try { await model.refreshVehicles(); setNote('已重新检查车辆。'); }
    catch { setNote('无法加载车辆，请稍后重试。'); }
  }
  if (manage && settings.get('setting') === 'energy') return <Navigate to="/vehicle-manage/energy" replace />;
  if (capacitySetup && !model.shouldGuideBatterySetup(capacitySetup)) return <Navigate to="/home" replace />;
  return <>{manage ? <SettingsHeader title="车辆管理" /> :
    <SettingsHeader title="选择车辆" back={model.vehicle ? '/home' : '/login'} parent={model.vehicle ? '首页' : '登录'} />}
    <div className={'page no-nav vehicle-list settings-detail manage-vehicles' + (manage ? '' : ' select-vehicle')}>
      {model.expired || !menu.length || (model.simulated && model.scenario === 'offline') ?
        <Section className="vehicle-empty"><div className="confirm-ic"><Icon name={model.expired ? 'key' : 'car'} size={24} /></div>
          <h2>{model.expired ? '会话已失效' : model.vehiclesError || model.scenario === 'offline' ? '无法加载车辆' : '未找到已授权车辆'}</h2>
          <p>{model.expired ? '重新登录后可继续查看车况。' : model.vehiclesError ? '车辆列表读取失败，可重新检查或导出诊断。' : '请让主账号分享车辆，再重新检查。'}</p>
          {model.expired ? <Link className="btn accent" to="/login">重新登录</Link> :
            <><ChildPageLink className="btn accent" to="/vehicle-access">查看车辆授权</ChildPageLink><button className="btn ghost" onClick={() => void recheck()}>重新检查车辆</button></>}
          <Link className="link" to="/states">故障诊断与导出</Link><p role="status">{note}</p></Section> :
        <>
          <div className="secH">授权车辆 · {menu.length} 辆</div>
          <VehicleChoices selected={selected} manage={manage} choose={id => {
            setSelected(id);
            if (manage) model.setVehicleId(id);
          }} />
          {!manage && <><Hint icon="shield">看不到车辆时，请在官方 App 检查共享状态。</Hint>
            <button className="btn ink-button" disabled={!selected} onClick={enterVehicle}>进入车辆</button></>}
        </>}
      {capacitySetup && <VehicleEnergy key={capacitySetup.id} setup={{ onSave: enterHome,
        close: () => { model.skipBatterySetup(); enterHome(); } }} />}
      {manage && model.mode === 'cloud' && model.operationScope && !model.expired && <Section title="动力类型">
        <Seg label="动力类型" options={[[ 'auto', '自动识别' ], [ 'bev', '纯电' ], [ 'reev', '增程' ]] as const}
          current={model.powertrainInfo.preference} choose={model.powertrainInfo.choose} />
      </Section>}
      {manage && model.vehicle && <>
        <Section title={<ChildPageLink to="/vehicle-access" className="grant-heading">车辆授权<Icon name="chevron" size={15} /></ChildPageLink>}>
          <ul className="vehicle-grants">{grantsList.map(([key, icon, label, description]) =>
            <li key={key}><Icon name={icon as IconName} size={18} /><div><b>{label}</b>
              <span>{key === 'basic' ? '必选' : model.canSee(key) ? '已授权' : '未授权'}</span><small>{description}</small></div></li>)}
          </ul>
        </Section>
        <Section title="当前车辆设置">
          <Row list icon="edit" title="车辆昵称" to="/vehicle-manage/nickname" right={model.name} keepOrigin />
          {canEditEnergy && <Row list icon="battery" title="电池与充电" label="电池容量与充电效率"
            right={model.energySettings.capacityKwh === null ? '未设置' : formatBatteryCapacity(model.energySettings.capacityKwh) + ' kWh'}
            to="/vehicle-manage/energy" keepOrigin />}
          <Row list icon="key" title="车辆操作密码" to="/operation-pin" keepOrigin />
        </Section>
      </>}
    </div>
  </>;
}

export function VehicleAccess() {
  const model = useModelContext();
  const [note, setNote] = useState('');
  const back = model.vehicle ? '/mine' : '/vehicles';
  async function refresh() {
    setNote('');
    try { await model.refreshVehicles(); setNote('授权已刷新。'); }
    catch { setNote('无法刷新授权，请稍后重试。'); }
  }
  return <><AppBar title="车辆授权" back={back} returnToOrigin sub={model.vehicle ? model.name : undefined} /><div className="page no-nav">
    {model.expired ? <><Hint kind="warn">会话已失效。重新登录后可查看授权。</Hint><Link className="btn accent" to="/login">重新登录</Link></> :
    !model.vehicle ? <><Hint>{model.vehiclesLoading ? '正在读取车辆授权…' : '请选择车辆后查看授权。'}</Hint><Link className="btn secondary" to="/vehicles">选择车辆</Link></> : <>
    <h2 className="page-title">共享功能</h2>
    {model.vehiclesError && <Hint kind="warn">暂时无法刷新，正在显示上次获取的授权。</Hint>}
    <ul className="shared-grants">{grantsList.map(([key, icon, name, description]) => <li key={key}>
      <Icon name={icon as IconName} size={19} /><div><b>{name}</b><p>{description}</p></div>
      <span className={'pill ' + (key === 'basic' || model.canSee(key) ? 'green' : '')}>{key === 'basic' ? '必选' : model.canSee(key) ? '已授权' : '未授权'}</span>
    </li>)}</ul>
    {model.vehicle.shared && <p className="shared-grants-note">请联系主账号在官方 App 中调整共享权限。</p>}
    </>}
    {model.mode === 'cloud' && !model.expired && <>
      <button className="btn secondary sm" onClick={() => void refresh()} disabled={model.vehiclesLoading}>{model.vehiclesLoading ? '正在读取授权…' : '刷新授权'}</button>
      {note && <p className="tiny muted" role="status">{note}</p>}
    </>}
  </div></>;
}
