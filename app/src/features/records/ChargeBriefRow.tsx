import type { Charge } from '../../data/ha/measurements';
import { cloudChargeCost, displayedChargeFee } from '../../data/tariff';
import { costText } from './Expenses';
import { chargeMinutes } from './RecordSummary';
import { SwipeRecord } from './SwipeRecord';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';

const monthDay = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const hm = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const num = (v: number | null | undefined, digits = 0) =>
  v == null || !Number.isFinite(v) ? '—' : Number(v).toFixed(digits).replace(/\.0+$/, '');

export function chargeTimeWindow(startedAt: number, endedAt: number | null) {
  const s = new Date(startedAt);
  const start = `${monthDay.format(s)} ${hm.format(s)}`;
  if (endedAt == null) return `${start} ~ 充电中`;
  const e = new Date(endedAt);
  const sameDay = s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth() && s.getDate() === e.getDate();
  return `${start}~${sameDay ? '' : monthDay.format(e) + ' '}${hm.format(e)}`;
}

export function chargeDurationText(minutes: number | null | undefined) {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return '—';
  const total = Math.round(minutes);
  const h = Math.floor(total / 60), m = total % 60;
  return h ? (m ? `${h}小时${m}分` : `${h}小时`) : `${m}分`;
}

/** 魔搭充电账本小屏简洁行：默认只显示简要指标，点击进入充电详情页。 */
export function ChargeBriefRow({ row, onDelete, onExport }: {
  row: Charge; onDelete?: () => void; onExport?: () => void;
}) {
  const { chargeFees, tariff } = useModelContext();
  const ext = row.ext;
  const manual = chargeFees.get(row);
  const rate = chargeFees.rate.get(row);
  const fee = displayedChargeFee(row, tariff, manual, rate);
  const cost = fee.amount != null ? costText(fee.amount) : '—';
  const minutes = chargeMinutes(row);
  const soc = row.socStart != null || row.socEnd != null ? `${num(row.socStart)}% → ${num(row.socEnd)}%` : '—';
  const typeLabel = row.type === 'dc' ? '直流快充' : row.type === 'ac' ? '交流慢充' : '类型未知';
  const s = new Date(row.startedAt), e = row.endedAt != null ? new Date(row.endedAt) : null;
  const crossMonth = !!e && (s.getFullYear() !== e.getFullYear() || s.getMonth() !== e.getMonth());
  const chips: [string, string][] = [];
  if (ext?.drivenAfterKm != null) chips.push(['充后行驶', num(ext.drivenAfterKm, 1) + ' km']);
  if (ext?.cltcGainKm != null) chips.push(['CLTC 增量', '+' + num(ext.cltcGainKm) + ' km']);
  if (ext?.dynamicRangeGainKm != null) chips.push(['动态续航增程', '+' + num(ext.dynamicRangeGainKm) + ' km']);
  if (ext?.sohPct != null) chips.push(['SOH', num(ext.sohPct, 1) + '%']);
  return <SwipeRecord className="charge-brief-row" to={'/charges/' + encodeURIComponent(row.id)}
    onDelete={onDelete} onExport={onExport}>
    <span className="charge-brief-main">
      <span className="charge-brief-top">
        <span className="charge-brief-time num">{chargeTimeWindow(row.startedAt, row.endedAt)}</span>
        {crossMonth && <span className="charge-cross-month">跨月</span>}
        <span className="charge-brief-dur num">{chargeDurationText(minutes)}</span>
      </span>
      <span className="charge-brief-mid">
        <span className="charge-brief-type">{typeLabel}</span>
        <span className="num"><b>{num(row.kwh, 1)}</b> kWh</span>
        <span className="num">{soc}</span>
        <span className="charge-brief-price num"><small>{manual !== undefined || cloudChargeCost(row) != null ? '实付' : '预估'}</small> ¥{cost}</span>
      </span>
      {chips.length > 0 && <span className="charge-brief-chips">
        {chips.map(([label, val]) => <span key={label}>{label} <b className="num">{val}</b></span>)}
      </span>}
    </span>
    <Icon name="chevron" size={15} />
  </SwipeRecord>;
}
