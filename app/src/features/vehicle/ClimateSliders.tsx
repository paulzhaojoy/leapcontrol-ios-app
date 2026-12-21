import type { CabinRange } from '../../data/cabin';
import { Icon } from '../../ui/Icon';
import { value as formatValue } from '../../ui/components';

export function TemperatureSlider({ reading, value, range, step = .5, disabled, onChange }: {
  reading: number | null | undefined; value: number; range: CabinRange; step?: number; disabled?: boolean; onChange?: (value: number) => void;
}) {
  return <div className="climate-setting">
    <div className="climate-reading"><div className="climate-caption">目标温度</div>
      <div className="climate-target num">{formatValue(reading, step === 1 || Number.isInteger(reading) ? 0 : 1)}{reading == null ? <span className="sr-only">未上报</span> : <small>℃</small>}</div>
    </div>
    {onChange && <div className="climate-slider">
      <button type="button" aria-label="降低目标温度" disabled={disabled || value <= range.min}
        onClick={() => onChange(Math.max(range.min, value - 1))}><Icon name="minus" size={20} /></button>
      <input type="range" aria-label="目标温度" aria-valuetext={value + ' 摄氏度'} min={range.min} max={range.max} step={step}
        value={value} disabled={disabled || range.min === range.max} onChange={e => onChange(e.currentTarget.valueAsNumber)} />
      <button type="button" aria-label="提高目标温度" disabled={disabled || value >= range.max}
        onClick={() => onChange(Math.min(range.max, value + 1))}><Icon name="plus" size={20} /></button>
    </div>}
  </div>;
}

export function FanSlider({ range, value, onChange, disabled }: {
  range: CabinRange; value: number; onChange: (value: number) => void; disabled?: boolean;
}) {
  return <div className="fan-control">
    <div className="fan-reading"><Icon name="climateFan" size={15} /><span>风量</span><strong>{value} <small>档</small></strong></div>
    <div className="climate-slider fan-slider">
      <button type="button" aria-label="降低风量" disabled={disabled || value <= range.min}
        onClick={() => onChange(value - 1)}><Icon name="minus" size={18} /></button>
      <input type="range" aria-label="风量" aria-valuetext={value + ' 档'} min={range.min} max={range.max}
        step={1} value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.valueAsNumber)} />
      <button type="button" aria-label="提高风量" disabled={disabled || value >= range.max}
        onClick={() => onChange(value + 1)}><Icon name="plus" size={18} /></button>
    </div>
  </div>;
}
