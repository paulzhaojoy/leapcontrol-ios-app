import { useMemo } from 'react';
import type { Trip, Charge } from '../../data/ha/measurements';
import { cloudChargeCost, displayedChargeFee } from '../../data/tariff';
import { clock, value } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useModelContext } from '../context';
import type { MapStyle } from '../vehicle/AmapView';
import { ChargeThumbnail } from './ChargeThumbnail';
import { ChargePlace } from './ChargePlace';
import { TripThumbnail } from './TripThumbnail';
import { chargeMinutes } from './RecordSummary';
import { costText } from './Expenses';
import { SwipeRecord } from './SwipeRecord';

export const recordViews = [['simple', '列表', 'listView'], ['thumbnail', '缩略图', 'thumbView'], ['cards', '卡片', 'cardView']] as const;
export type RecordView = typeof recordViews[number][0];

const charging = { ac: '交流慢充', dc: '直流快充', mixed: '多种类型', unknown: '类型未知' };

export function demoPlace(row: Charge | Trip, end = false) {
  if ('type' in row) return row.type === 'dc' ? '公共快充站' : '交流充电区';
  return end ? '园区停车区' : '社区停车区';
}

function placeName(address: string) {
  return address.length <= 7 ? address : '…' + address.slice(-7);
}

export function RecordRow({ row, view, mapStyle, places, onDelete, onExport }: {
  row: Trip | Charge; view: RecordView; mapStyle: MapStyle; onDelete?: () => void;
  places?: readonly [string, string]; onExport?: () => void;
}) {
  const { simulated, canSee, chargeFees, tariff, source } = useModelContext();
  const trip = 'distanceKm' in row;
  const previewTrips = useMemo(() => trip ? [row] : [], [trip, row]);
  const card = view === 'cards';
  const simple = view === 'simple';
  const manual = !trip ? chargeFees.get(row) : undefined;
  const rate = !trip ? chargeFees.rate.get(row) : undefined;
  const fee = !trip && displayedChargeFee(row, tariff, manual, rate);
  const cost = fee && <span className="record-amount charge-estimate num">
    <small>{manual !== undefined || cloudChargeCost(row) != null ? '实付' : '预估'}</small>{' '}{costText(fee.amount)}
    {rate !== undefined && <span role="img" aria-label="本次电价已手动调整"><Icon name="edit" size={12} /></span>}</span>;
  const duration = value(trip ? row.durationMin : chargeMinutes(row)) + ' 分钟';
  const status = trip ? row.reconstructed ? ' · 里程补记' : !row.complete ? ' · 片段' : '' : row.partial ? ' · 片段' : '';
  const summary = trip ? duration + (card ? ' · ' + value(row.energyKwh, 1) + ' kWh' : '') : charging[row.type] + ' · ' + duration;
  const info = trip ? value(row.efficiency, 1) + ' kWh/100km' : charging[row.type];
  const location = canSee('location') && (trip ? row.route.length : row.position);
  const place = trip && places ? <>
    <span title={places[0]}>{placeName(places[0])}</span>{' '}
    <span title={places[1]}><span aria-hidden="true">→ </span><span className="sr-only">至</span>{placeName(places[1])}</span>
  </> : !trip && !simple && location && simulated ? demoPlace(row) : undefined;
  const placeFallback = !trip && 'ext' in row ? row.ext?.locationText : null;
  const station = !trip && !simulated && (location || placeFallback) ?
    <ChargePlace point={row.position} fallbackText={placeFallback} /> : undefined;
  const visual = simple ? <Icon name={trip ? 'route' : 'plug'} size={21} /> : trip ?
    <TripThumbnail trips={previewTrips} mapStyle={mapStyle} /> : <ChargeThumbnail charge={row} combined={card} />;
  const amount = <span className="record-amount num">{value(trip ? row.distanceKm : row.kwh, 1)} <small>{trip ? 'km' : 'kWh'}</small></span>;
  return <SwipeRecord className={'trip-row' + (card ? ' trip-card' : simple ? '' : ' trip-row-with-map')}
    to={(trip ? '/trips/' : '/charges/') + encodeURIComponent(row.id)} onDelete={onDelete} onExport={onExport}>
    {!card && <span className="record-visual">{visual}</span>}
    <span className="trip-main">
      <span className="trip-time num">{clock(row.startedAt)} – {!trip && row.active ? '充电中' : clock(row.endedAt)}</span>
      {card && <>{amount}{cost}</>}
      {card && (station ?? (trip || place ? <span className="record-places">{place || info}</span> : null))}
      <small className="record-caption">
        {simple || card ? summary : trip ? place || info : <>{place || info} · {duration}</>}{status}
        {(!simulated || source === 'hybrid') && row.source &&
          <span className="record-source"> · {row.source === 'ha' ? 'HA' : row.source === 'live' ? '零跑云' : '手机'}</span>}
      </small>
      {!card && station}
    </span>
    {card ? <span className="record-visual">{visual}</span> :
      <span className="record-tail">{amount}{!trip ? cost : !simple && <small>{duration}</small>}</span>}
    {simple && <Icon name="chevron" size={15} />}
  </SwipeRecord>;
}
