import { TimePicker } from '../../ui/Picker';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { samePreheatPlan, validPreheatTime } from '../../data/cloud/preheat';
import type { PreheatSchedule, PreheatSettings } from '../../data/cloud/preheat';
import { Sheet } from '../../ui/components';
import { useModelContext } from '../context';
import { useCommands } from './commands';
import { ChargeScheduleOption } from './ChargeDisplay';
import { usePreheatSchedules } from './chargeSchedules';
import { repeatLabel, WeekdaySelector } from './WeekdaySelector';

type Editor = { original?: PreheatSchedule; fields: PreheatSettings };

export function BatteryPreheat() {
  const model = useModelContext();
  const command = useCommands();
  const qc = useQueryClient();
  const [editor, setEditor] = useState<Editor>();
  const { schedules, permitted, canRead, key } = usePreheatSchedules();
  const plans = schedules.data ?? [];
  const ready = permitted && schedules.data !== undefined && (model.simulated || canRead);
  const blocked = !ready || schedules.isError || !!command.reason('preheat');
  const status = !permitted ? '未授权' : schedules.isError ? '预约暂不可用' : !canRead ? '当前为只读接入' : '正在读取…';
  const original = editor?.original, fields = editor?.fields;
  const edited = fields && (!original || !samePreheatPlan(fields, original));
  const outdated = original ? !plans.some(plan => plan.id === original.id && samePreheatPlan(plan, original)) : plans.length > 0;
  const creatingEnabled = !original && fields?.enabled;

  function close() { setEditor(undefined); }
  function open(plan?: PreheatSchedule, enable = false) {
    setEditor({ original: plan, fields: plan ?? { enabled: enable, start: '07:00', days: [] } });
  }
  function send(next: PreheatSettings, previous?: PreheatSchedule, toggle = false) {
    if (blocked || !validPreheatTime(next.start)) return;
    const title = toggle ? (next.enabled ? '开启电池预热预约' : '关闭电池预热预约') : '保存电池预热预约';
    void command.ask({ kind: 'preheat', title, icon: 'flame',
      description: next.start + ' · ' + repeatLabel(next.days) + (!toggle && !next.enabled ? ' · 保存后仍为关闭' : ''),
      remote: { kind: 'preheat', edit: { ...next, previous } }, onComplete: close,
      apply: () => qc.setQueryData<PreheatSchedule[]>(key, current => {
        const plan = { ...next, id: previous?.id ?? 'demo-preheat' };
        return previous ? (current ?? []).map(row => row.id === previous.id ? plan : row) : [plan];
      }),
    });
  }

  // Each cloud schedule has its own switch. Updating one preserves every other entry.
  return <>
    {(plans.length ? plans : [undefined]).map((plan, index) =>
      <ChargeScheduleOption key={plan?.id ?? 'new'} label={'电池预热预约' + (plans.length > 1 ? ' ' + (index + 1) : '')}
        checked={ready ? !!plan?.enabled : null} disabled={blocked}
        summary={!ready || schedules.isError ? status : !plan ? '未设置' : plan.enabled ? plan.start : '已关闭'}
        edit={() => open(plan)} toggle={() => plan ? send({ ...plan, enabled: !plan.enabled }, plan, true) : open(undefined, true)} />)}
    {canRead && schedules.isError && <div className="between"><span className="tiny muted" role="status">暂时无法读取已有预约。</span>
      <button type="button" className="btn secondary sm" disabled={schedules.isFetching} onClick={() => void schedules.refetch()}>重新读取</button></div>}
    {editor && fields && ready && <Sheet title="电池预热预约" className="schedule-sheet" showClose close={close}>
      <div className="schedule-grid"><label>预热开始时间<TimePicker aria-label="预热开始时间" value={fields.start} disabled={blocked || outdated}
        onValue={start => setEditor({ original, fields: { ...fields, start } })} /></label>
        <div className="schedule-readonly"><span>结束时间</span><b>车辆自动结束</b></div>
      </div>
      <WeekdaySelector days={fields.days} label="预热重复日期" disabled={blocked || outdated}
        change={days => setEditor({ original, fields: { ...fields, days } })} />
      {outdated ? <p className="muted schedule-note" role="status">预约已更新，请关闭后重新设置。</p> :
        !fields.enabled && <p className="muted schedule-note">保存后仍为关闭，可在充电管理中开启。</p>}
      <button type="button" className="btn accent" disabled={blocked || outdated || !edited || !validPreheatTime(fields.start)}
        onClick={() => send(fields, original)}>{creatingEnabled ? '保存并开启预热预约' : '保存预热预约'}</button>
    </Sheet>}
  </>;
}
