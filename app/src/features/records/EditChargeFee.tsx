import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Charge } from '../../data/ha/measurements';
import { estimateChargeRecord } from '../../data/tariff';
import { Sheet } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';

export function EditChargeFee({ charge, rate = false }: { charge: Charge; rate?: boolean }) {
  const { chargeFees, tariff } = useModelContext();
  const store = rate ? chargeFees.rate : chargeFees;
  const manual = chargeFees.get(charge);
  const customRate = chargeFees.rate.get(charge);
  const estimate = estimateChargeRecord(charge, tariff, customRate);
  const base = rate ? estimateChargeRecord(charge, tariff)?.averagePrice : undefined;
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const id = useId();
  const digits = rate ? 3 : 2;
  const normalized = draft?.normalize('NFKC').trim() ?? '';
  const validNumber = rate ? /^(?:\d+(?:\.\d{0,3})?|\.\d{1,3})$/ : /^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/;
  const amount = validNumber.test(normalized) ? Number(normalized) : NaN;
  const valid = Number.isSafeInteger(Math.round(amount * 10 ** digits));
  const title = rate ? '修改本次电价' : '修改本次电费';
  const label = rate ? '本次单价' : '本次实付金额';
  // Saving the rounded display of a time-weighted price must keep the original full precision.
  const useDefault = rate && base !== undefined && amount === Number(base.toFixed(digits));
  const close = () => { if (!saving) setDraft(null); };
  async function save(next: number | null) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await store.save(charge, next);
      setDraft(null);
    } catch { setError('保存失败，请重试。'); }
    finally { setSaving(false); }
  }
  function step(direction: number) {
    const scaled = Math.round((valid ? amount : 0) * 10 ** digits);
    setDraft((Math.max(0, scaled + direction) / 10 ** digits).toFixed(digits));
  }
  if (rate && !estimate) return null;
  const retry = '重新读取本次' + (rate ? '电价' : '电费');
  if (store.readError) return <button type="button" className="iconbtn charge-edit" aria-label={retry} title={retry}
    onClick={() => void store.retry()}><Icon name="refresh" size={15} /></button>;
  return <><button type="button" className="iconbtn charge-edit" disabled={!store.ready} title={title} aria-label={title}
    aria-haspopup="dialog" onClick={() => {
    setError('');
    setDraft((rate ? estimate?.averagePrice : manual)?.toFixed(digits) ?? '');
  }}><Icon name="edit" size={15} /></button>
    {draft !== null && createPortal(<Sheet title={title}
      sub={rate ? undefined : !estimate ? '本次暂无自动估算金额' : '自动估算 ¥' + estimate.cost.toFixed(2)} close={close} swipeToClose={!saving} showClose>
      <form className="charge-fee-form" onSubmit={event => { event.preventDefault(); if (valid) void save(useDefault ? null : amount); }}>
        <label htmlFor={id}>{label}（{rate ? '元/kWh' : '元'}）</label>
        <div className="field fee-stepper">
          <button type="button" aria-label={'减少' + label} disabled={saving || !(amount > 0)} onClick={() => step(-1)}><Icon name="minus" size={18} /></button>
          <input id={id} inputMode="decimal" value={draft} placeholder={rate ? '0.000' : '0.00'}
            aria-label={label} aria-invalid={!!normalized && !valid} aria-describedby={id + '-hint'}
            onChange={event => setDraft(event.target.value)} disabled={saving} />
          <button type="button" aria-label={'增加' + label} disabled={saving} onClick={() => step(1)}><Icon name="plus" size={18} /></button>
        </div>
        <p className="muted" id={id + '-hint'}>{normalized && !valid ? '请输入非负数，最多保留' + digits + '位小数。' :
          rate ? '本次时段默认 ' + base?.toFixed(3) + ' 元/kWh · 估算取电 ' + estimate?.gridKwh.toFixed(1) + ' kWh' : '金额保存在本机，可随时恢复自动估算。'}</p>
        {rate && estimate && <p>本次预估电费 <output>{valid ? ((useDefault ? base! : amount) * estimate.gridKwh).toFixed(2) : '—'}</output> 元
          {manual !== undefined && ' · 实付 ' + manual.toFixed(2) + ' 元'}</p>}
        {error && <p role="alert">{error}</p>}
        <div className="confirm-btns">{(rate || manual !== undefined) && <button type="button" className="btn ghost" disabled={saving}
          onClick={() => void save(null)}>{rate ? '使用默认电价' : '恢复自动估算'}</button>}
          <button className="btn accent" type="submit" disabled={!valid || saving}>{saving ? '正在保存…' : '保存'}</button></div>
      </form>
    </Sheet>, document.body)}
  </>;
}
