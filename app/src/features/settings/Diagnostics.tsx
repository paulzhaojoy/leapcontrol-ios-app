import { useState, useSyncExternalStore } from 'react';
import md5 from 'blueimp-md5';
import { readSetting, saveSetting } from '../../data/localDatabase';
import { cloud3DQueryKey } from '../../data/cloud/modelCache';
import { RecordingDiagnostics, readRecordingReport, recordingReportFields } from './RecordingDiagnostics';
import { hasBackgroundRecorder } from '../../platform/recorder';
import { failureLabels, loginStages, nativeSteps, nativeReasons } from '../../data/serviceFailure';
import type { startReadTrace } from '../../data/cloud/stateReadTrace';
import { readFailure } from '../../data/readDiagnostics';
import { checkNames, probeHost, runtimeFacts, timedCheck, type CheckName, type CheckResult } from '../../platform/diagnostics';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { diagnosticCsv, diagnosticText, diagnosticFamily, diagnosticRuns, diagnosticSteps, diagnosticYear, modelFinding, subscribeDiagnostics } from '../../data/modelDiagnostics';
import { saveTextFile } from '../../platform/settings';
import { stateIdentityLabels } from '../../data/cloud/stateIdentity';
import { Row, Section, Sheet, stamp } from '../../ui/components';
import { Icon, type IconName } from '../../ui/Icon';
import { useVehicleVisual, VehicleModel } from '../appearance/VehicleModel';
import { useModelContext } from '../context';

const powertrainReasons = {
  manual: '车主手动指定', model: '车型名称已标明动力类型', 'fuel-range': '燃油续航大于零',
  'combined-range': '同一工况下综合续航大于纯电续航', remembered: '本车此前已识别为增程',
  'no-fuel-range-evidence': '尚无燃油贡献续航的记录',
};
const rangeSources = { live: '表显续航', ev: '纯电续航', total: '综合续航', combined: '电续航与燃油续航之和', missing: '车端尚未提供有效续航' };

function DiagnosticViewer() {
  const visual = useVehicleVisual(false, true, true);
  return <div className="diagnostic-preview"><VehicleModel visual={visual} /></div>;
}

function DiagnosticHeading({ icon, title }: { icon: IconName; title: string }) {
  return <h2 className="diagnostic-heading"><span><Icon name={icon} size={19} /></span>{title}</h2>;
}

type NetworkReport = { trace?: ReturnType<ReturnType<typeof startReadTrace>>; at: string; environment: Record<string, string>; checks: Record<Exclude<CheckName, 'region'>, CheckResult> & { region?: CheckResult } };
const iso = (at: number | undefined) => at ? new Date(at).toISOString() : 'unknown';

export function Diagnostics({ platform }: { platform: string }) {
  const [exportOpen, setExportOpen] = useState(false);
  const m = useModelContext();
  const recording = m.mode === 'cloud' && !!m.cloudKey && hasBackgroundRecorder();
  const eligible = m.usesPhone && !m.expired && m.grants.mileage;
  const loginFailure = [readFailure(m.profileScope, 'sms'), readFailure(m.profileScope, 'login')]
    .filter(f => f != null).sort((a, b) => b.at.localeCompare(a.at))[0];
  const [search, setSearch] = useSearchParams();
  const qc = useQueryClient();
  const runs = useSyncExternalStore(subscribeDiagnostics, () => diagnosticRuns(m.cloudKey));
  const [saving, setSaving] = useState<'csv' | 'txt'>();
  const [notice, setNotice] = useState('');
  const scope = md5(JSON.stringify([m.profileScope, m.cloudKey]));
  const storageKey = 'networkDiagnostic.v4.' + scope;
  const [networkReport, setNetworkReport] = useState(() => readSetting<NetworkReport | null>(storageKey, null)
    ?? readSetting<NetworkReport | null>('networkDiagnostic.017-test12.' + scope, null)
    ?? readSetting<NetworkReport | null>('networkDiagnostic.' + scope, null));
  const [testing, setTesting] = useState(false);
  const [networkError, setNetworkError] = useState('');
  const [showResults, setShowResults] = useState(false);
  const canCheck = !!m.client && !!m.vehicle && !m.expired;
  const checking = canCheck && search.get('check') === '3d';
  async function checkNetwork() {
    if (testing) return;
    setTesting(true);
    setNetworkError('');
    const at = new Date().toISOString();
    const skip = (result: string): CheckResult => ({ result, at, durationMs: 0 });
    const reason = m.mode !== 'cloud' ? '跳过 · 未使用零跑账号登录' : m.expired ? '跳过 · 会话失效' : !m.client ? '跳过 · 账号未就绪' : '';
    const finishTrace = !reason ? m.client?.beginReadDiagnostics(m.vehicle?.vin ?? '') : undefined;
    try {
      const [environment, account, listHost, carHost, list, state] = await Promise.all([
        runtimeFacts(), probeHost('account'), probeHost('listHost'), probeHost('carHost'),
        reason ? skip(reason) : timedCheck(m.cloudDiagnostics.readList),
        reason || !m.vehicle ? skip(reason || '跳过 · 未选择车辆') : timedCheck(m.cloudDiagnostics.readState),
      ]);
      const region = !list.selectedAuthorized ? skip('跳过 · 本次列表未确认所选车辆')
        : state.businessCode === 302010205 || state.result === '成功' ? await timedCheck(m.cloudDiagnostics.readRegion)
        : skip('跳过 · 本次车况结果无需核对区域');
      const report = { at, environment, trace: finishTrace?.(), checks: { account, listHost, carHost, list, state, region } };
      setNetworkReport(report);
      setShowResults(true);
      try { saveSetting(storageKey, report); } catch { /* Keep the report exportable in memory. */ }
    } catch { setNetworkError('检测中断，可重试或导出已有记录。'); }
    finally { finishTrace?.(); setTesting(false); }
  }
  async function start() {
    setNotice('');
    await qc.resetQueries({ queryKey: cloud3DQueryKey(m.cloudKey), exact: true });
    setSearch({ check: '3d' }, { replace: true });
  }
  async function save(format: 'csv' | 'txt') {
    if (saving) return;
    setSaving(format);
    setNotice('');
    try {
      const captured = new Date();
      const serialize = format === 'txt' ? diagnosticText : diagnosticCsv;
      const report = serialize({
        schema: '4', exportedAt: captured.toISOString(), ...await runtimeFacts(),
        mode: m.mode ?? 'signed-out', session: m.mode !== 'cloud' ? 'not-applicable' : m.expired ? 'expired' : m.client ? 'active' : 'unavailable',
        networkCheckAt: networkReport?.at ?? 'not-run',
        ...(networkReport ? { checkedEnvironment: JSON.stringify(networkReport.environment),
          stateReadTrace: JSON.stringify(networkReport.trace ?? null),
          ...Object.fromEntries(Object.entries(networkReport.checks).map(([key, value]) => ['check.' + key, JSON.stringify(value)])) } : {}),
        ...(m.mode === 'cloud' ? { vehicleSelected: String(!!m.vehicle), selectedRole: m.vehicle ? m.vehicle.shared ? 'shared' : 'owner' : 'none',
          stateReadIdentity: m.cloudDiagnostics.identity ?? 'unknown',
          vehicleIdentityMatchesLogin: m.client ? String(m.client.vehicleIdentityMatchesLogin) : 'unknown',
          vehicleCount: String(m.vehicles.length), vehicleListQuery: m.cloudDiagnostics.listStatus,
          vehicleListLastSuccess: iso(m.cloudDiagnostics.listLastSuccess), vehicleStateQuery: m.cloudDiagnostics.stateStatus,
          vehicleStateLastSuccess: iso(m.cloudDiagnostics.stateLastSuccess), vehicleReportedAt: iso(m.current.reportedAt),
          lastListFailure: JSON.stringify(m.cloudDiagnostics.listFailure()), lastStateFailure: JSON.stringify(m.cloudDiagnostics.stateFailure()),
          lastOperationPinFailure: JSON.stringify(readFailure(m.cloudKey, 'control-pin')) } : {}),
        lastSmsFailure: JSON.stringify(readFailure(m.profileScope, 'sms')), lastLoginFailure: JSON.stringify(readFailure(m.profileScope, 'login')),
        family: m.mode === 'cloud' ? diagnosticFamily(m.vehicle?.carType) ?? diagnosticFamily(m.vehicle?.model) ?? 'unknown' : 'not-applicable',
        year: m.mode === 'cloud' ? String(diagnosticYear(m.vehicle?.year) ?? 'unknown') : 'not-applicable', vehicleData: m.mode === 'cloud' ? m.cloudDiagnostics.stateStatus : 'not-applicable',
        ...(m.mode === 'cloud' && m.vehicle ? {
          listedCarTypePresent: String(!!m.vehicle.carType?.trim()),
          powertrain: m.powertrainInfo.type, powertrainPreference: m.powertrainInfo.preference,
          powertrainReason: m.powertrainInfo.reason, currentRangeEvidence: m.powertrainInfo.evidence ?? 'none',
          rangeSource: m.rangeSource, displayedRangeKm: String(m.current.range ?? 'unknown'),
          rangeReadingsKm: JSON.stringify(m.rangeReadings ?? null),
          climateTargetC: String(m.current.climateTemp ?? 'unknown'),
        } : {}),
        ...(recording ? { 'recording.source': m.source, 'recording.phoneEligible': String(eligible),
          'recording.mileageGranted': String(m.grants.mileage), ...recordingReportFields(await readRecordingReport(m.cloudKey)) } : {}),
        ha: m.ha.expired ? 'expired' : m.ha.error ? 'error' : m.ha.connected ? 'connected' : 'disconnected',
      }, runs);
      const name = 'leapmore-diagnostics-' + captured.toISOString().replace(/[^0-9]/g, '').slice(0, 17) + '.' + format;
      setNotice(await saveTextFile(name, report) ? '诊断报告已导出。' : '已取消导出。');
    } catch { setNotice('无法保存诊断报告，请重新选择保存位置。'); }
    finally { setSaving(undefined); }
  }
  const explanation = m.expired ? '重新登录后可检测本车车模。' :
    m.mode === 'cloud' ? '选择已授权车辆后可检测本车车模。' : '登录零跑账号并选车后可检测本车车模。';
  const source = m.simulated ? '本机演示' : m.mode === 'ha' ? 'Home Assistant' : m.mode === 'cloud' ? '零跑云' : '未登录';
  const recent = m.current.reportedAt || m.current.at;
  const state = !m.mode ? '尚未登录' : m.expired || m.mode === 'ha' && m.ha.expired ? '会话已失效' :
    !m.vehicle ? '未选择车辆' : m.scenario === 'offline' || m.mode === 'ha' && m.ha.error ? '连接中断' :
    m.scenario === 'stale' ? '车况待更新' : !recent ? '等待同步' : '车况已同步';
  return <>
    <div className="diagnostic-status" data-online={state === '车况已同步'}>
      <i /><div><strong>{state}</strong><small>{recent && m.vehicle ? '最近车况 · ' + stamp(recent) : source}</small></div>
    </div>
    <Section title="运行信息" className="diagnostic-card">
      <dl className="diagnostic-info">
        <div><dt>数据来源</dt><dd>{source}</dd></div>
        <div><dt>当前车辆</dt><dd>{m.vehicle ? m.name : '未选择'}</dd></div>
        <div><dt>应用版本</dt><dd>{platform}</dd></div>
        <div><dt>诊断检查</dt><dd>{testing ? '检查中…' : networkReport ? stamp(Date.parse(networkReport.at)) : '尚未检查'}</dd></div>
      </dl>
      <div className="diagnostic-pair">
        <button className="btn accent" disabled={testing} onClick={() => void checkNetwork()}>{testing ? '检查中…' : '检测网络与车辆'}</button>
        <button className="btn ink-button" disabled={testing || !!saving} onClick={() => { setNotice(''); setExportOpen(true); }}>导出报告</button>
      </div>
      {loginFailure && <p>最近失败 · {stamp(Date.parse(loginFailure.at))} · {loginFailure.stage ? loginStages[loginFailure.stage] : '账号请求'}
        {' · ' + failureLabels[loginFailure.kind]}{loginFailure.nativeCode ? '（鸿蒙 ' + loginFailure.nativeCode + '）' : ''}</p>}
      {networkError && <p role="status">{networkError}</p>}
      {networkReport && <details className="diagnostic-results" open={showResults} onToggle={e => setShowResults(e.currentTarget.open)}>
        <summary>检测结果<time dateTime={networkReport.at}>{stamp(Date.parse(networkReport.at))}</time><Icon name="chevrond" size={15} /></summary>
        <dl>{(Object.keys(checkNames) as CheckName[]).map(key => {
          const check = networkReport.checks[key];
          if (!check) return null;
          return <div key={key}><dt>{checkNames[key]}</dt><dd>{check.result}
            {check.nativeCode ? '（鸿蒙 ' + check.nativeCode + '）' : ''}
            {check.httpStatus !== undefined && '（HTTP ' + check.httpStatus + '）'}
            {check.businessCode !== undefined && '（业务码 ' + check.businessCode + '）'}
            {check.nativeStep && nativeSteps[check.nativeStep] && ' · ' + nativeSteps[check.nativeStep]}
            {check.nativeReason && nativeReasons[check.nativeReason] && ' · ' + nativeReasons[check.nativeReason]}</dd></div>;
        })}</dl>
        <p className="tiny muted">{networkReport.environment.os} · LeapMore {networkReport.environment.version}
          {networkReport.environment.webViewVersion && ' · WebView ' + networkReport.environment.webViewVersion}</p>
      </details>}
    </Section>
    {canCheck && <div className="list-card"><Row list icon="key" title="车况读取身份" to="/states/identity"
      right={m.cloudDiagnostics.identity ? stateIdentityLabels[m.cloudDiagnostics.identity] : undefined} /></div>}
    {recording && <RecordingDiagnostics scope={m.cloudKey} eligible={eligible} />}
    <Section className="diagnostic-card">
      <DiagnosticHeading icon="car" title="3D 车模诊断" />
      {checking && <DiagnosticViewer />}
      {canCheck && !runs.length && <p>检测本车素材获取和模型加载过程。</p>}
      {!canCheck && <p>{explanation}</p>}
      {canCheck && (checking ? <Link className="btn ghost sm" to="/states" replace>结束检测</Link> :
        <button className="btn ghost sm" onClick={() => void start()}>检测本车 3D 车模</button>)}
      {runs.map(run => <details key={run.id} className="diagnostic-run">
        <summary>{stamp(run.at)} · {modelFinding(run)}</summary>
        <ol>{run.events.map((event, index) => <li key={index}>
          <span>{diagnosticSteps[event.step]}</span> <small>+{((event.at - run.at) / 1000).toFixed(1)} 秒</small>
          {event.facts?.modelType !== undefined && <small> · modelType {event.facts.modelType}</small>}
          {event.facts?.format && <small> · {event.facts.format.toUpperCase()} · {event.facts.bytes} 字节</small>}
          {event.facts?.c01Compat && <small> · 已应用 C01 兼容修复</small>}
        </li>)}</ol>
      </details>)}
    </Section>
    {exportOpen && <Sheet title="导出诊断报告" showClose close={saving ? undefined : () => setExportOpen(false)}>
      <p>包含设备版本、网络检测、车辆读取{recording ? "、后台采样" : ""}和最近三次车模加载记录。已排除账号、车架号、位置、Wi-Fi 名称和素材密钥。</p>
      <p>分享前请留意报告中的时间和车况信息。</p>
      <div className="diagnostic-exports">{(['txt', 'csv'] as const).map(format =>
        <button key={format} className="btn ghost sm" aria-label={'导出诊断报告（' + format.toUpperCase() + '）'} disabled={!!saving || testing} onClick={() => void save(format)}>
          <Icon name="download" size={16} />{saving === format ? '正在导出…' : '导出 ' + format.toUpperCase()}
        </button>)}</div>
      {notice && <p role="status">{notice}</p>}
    </Sheet>}
    {m.mode === 'cloud' && m.vehicle && <details className="card diagnostic-fold">
      <summary>动力类型与续航<Icon name="chevrond" size={16} /></summary>
      <div className="diagnostic-fold-body">
        <p>当前按{m.powertrainInfo.type === 'reev' ? '增程' : '纯电'}显示。{powertrainReasons[m.powertrainInfo.reason]}。</p>
        <p>{rangeSources[m.rangeSource]}{m.current.range !== null && ' · ' + m.current.range + ' km'}</p>
        <Link className="link" to="/vehicle-manage">管理本车动力类型</Link>
      </div>
    </details>}
  </>;
}
