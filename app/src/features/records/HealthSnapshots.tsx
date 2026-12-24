import { useMemo } from 'react';
import type { HealthSnapshot } from '../../data/modelsource';
import { periodStart } from '../../data/recordPeriod';
import { Hint } from '../../ui/components';
import { useModelContext } from '../context';

/** 魔搭按自然日保存的四轮胎压（kPa -> bar）与动力电池最低温。 */
const bar = (kpa: number | null) => kpa == null ? '--' : `${(kpa / 100).toFixed(2)} bar`;
const pair = (a: number | null, b: number | null) => `${bar(a)} / ${bar(b)}`;
const temp = (c: number | null) => c == null ? '--' : `${c.toFixed(1)} °C`;

function visibleSnapshots(rows: HealthSnapshot[], period: ReturnType<typeof useModelContext>['recordPeriod']) {
  const from = periodStart(period);
  if (!from) return rows;
  const d = new Date(from);
  const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return rows.filter(row => row.dayKey >= dayKey);
}

/** 每日胎压与电池最低温明细列表，作为记录页第四个 tab。 */
export function HealthSnapshotsContent() {
  const m = useModelContext();
  const all = m.modelscope.healthSnapshots;
  const rows = useMemo(() => visibleSnapshots(all, m.recordPeriod), [all, m.recordPeriod]);
  const configured = m.modelscope.status.configured;
  return <>
    <h2 className="health-list-title">每日四轮胎压与动力电池最低温</h2>
    <p className="health-note">电池最低温按自然日汇总行车、驻车与充电采样取最低值；胎压仅在车辆上报时记录，未上报显示 --（不影响温度记录）。</p>
    {!configured && <Hint>先在「记录设置 → 魔搭云端采集」里填服务地址和密码，即可查看每日胎压与电池最低温明细。</Hint>}
    {configured && !all.length && <Hint>云端暂无每日健康快照。车辆上报胎压或电池温度后，魔搭会按自然日自动汇总。</Hint>}
    {configured && all.length > 0 && !rows.length && <Hint>该时段暂无每日健康快照。</Hint>}
    {rows.length > 0 && <div className="health-table-card">
      <table className="health-table">
        <thead><tr><th>日期</th><th>左前/右前</th><th>左后/右后</th><th>电池最低温</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.dayKey}>
          <td>{row.dayKey}</td>
          <td>{pair(row.lfKpa, row.rfKpa)}</td>
          <td>{pair(row.lrKpa, row.rrKpa)}</td>
          <td>{temp(row.minBatteryTempC)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </>;
}
