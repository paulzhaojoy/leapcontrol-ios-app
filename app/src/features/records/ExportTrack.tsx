import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { haTripTrack } from '../../data/ha/ledger';
import { localDay, type Trip } from '../../data/ha/measurements';
import { openAppSettings, saveRecordsCsv, saveTripPhoto, tripPhotoAlbum } from '../../platform/settings';
import { Hint, Seg, Sheet, SheetButtons, stamp, value } from '../../ui/components';
import { useModelContext } from '../context';
import { useAmapKey } from '../vehicle/AmapKey';
import { useMapStyle } from '../vehicle/AmapView';
import { TrackMapError, trackCsv, trackImage, trackPointCount, withTrackSamples } from './trackExport';
import { useRecordTemperatures } from './useRecordTemperature';

function filename(time: number) {
  const date = new Date(time);
  const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0')).join('');
  return 'leapmore-track-' + localDay(time).replaceAll('-', '') + '-' + clock;
}

export function ExportTrack({ trip, close }: { trip: Trip; close: () => void }) {
  const m = useModelContext();
  const { config, vin, connected } = m.ha;
  const id = trip.id.startsWith('ha-trip-') ? trip.id.slice(8) : '';
  const online = connected && m.usesHA;
  // Never substitute the 120-point map thumbnail for a full track. A detail
  // view will normally have written the sample set to the local ledger already.
  const track = useQuery({
    queryKey: ['ha', 'export-track', config?.localScope, config?.url, vin, id, online],
    enabled: !!id && !!config && !!vin && trip.pointCount !== 0,
    queryFn: ({ signal }) => haTripTrack(config!, vin, id, signal, 20_000, online ? 'saved-first' : 'saved-only', false),
    networkMode: 'offlineFirst', staleTime: 5 * 60_000, retry: false,
  });
  const temperatures = useRecordTemperatures(trip);
  const record = useMemo(() => withTrackSamples(trip, track.data, temperatures), [trip, track.data, temperatures]);
  const count = useMemo(() => trackPointCount(record), [record]);
  const [format, setFormat] = useState<'csv' | 'png'>('csv');
  const map = useAmapKey(format === 'png');
  const { style } = useMapStyle();
  const [mapFailure, setMapFailure] = useState(false);
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const loading = track.isLoading || !!id && m.ha.identifying && !vin;
  const disabled = busy || loading || !count || (format === 'png' && !map.ready);
  async function save(withMap = true) {
    if (disabled) return;
    setMapFailure(false);
    setDenied(false);
    setIssue('');
    setBusy(true);
    try {
      const name = filename(record.startedAt);
      if (format === 'csv') {
        const saved = await saveRecordsCsv(name + '.csv', trackCsv(record));
        if (saved && mounted.current) {
          close();
          m.setToast('已导出轨迹 CSV');
        }
        return;
      }
      const satellite = style === 'satellite';
      const image = await trackImage(record, withMap ? {
        appleMaps: map.appleMaps, key: map.useKeyForMap ? map.key : undefined, satellite,
        illustrated: m.simulated && !map.key && !satellite,
      } : null);
      if (!mounted.current) return;
      const result = await saveTripPhoto(name + '.png', image);
      if (!mounted.current) return;
      if (result.saved) {
        close();
        m.setToast(tripPhotoAlbum ? '已保存到相册' : '已导出轨迹长图');
      } else if (result.reason === 'denied') setDenied(true);
      else setIssue(tripPhotoAlbum ? '无法保存到相册，请重试。' : '无法导出轨迹，请重试。');
    } catch (error) {
      if (!mounted.current) return;
      setMapFailure(error instanceof TrackMapError);
      setIssue(error instanceof TrackMapError ? error.message
        : format === 'png' && tripPhotoAlbum ? '无法保存到相册，请重试。' : '无法导出轨迹，请重试或更换保存位置。');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function openSettings() {
    try {
      await openAppSettings();
      if (mounted.current) setDenied(false);
    } catch {
      if (mounted.current) setIssue('请在系统设置中打开 零控 的权限页。');
    }
  }
  function dismiss() { if (!busy) close(); }
  const pngText = tripPhotoAlbum
    ? '包含地图、起终点、全部行程数据与车速/功率/电量/电池温度曲线，保存到系统相册。'
    : '包含地图、起终点、全部行程数据与车速/功率/电量/电池温度曲线。';
  const actionLabel = busy ? '正在导出…' : format === 'csv' ? '导出 CSV' : denied ? '去设置' : tripPhotoAlbum ? '保存到相册' : '导出长图';
  return <Sheet className="track-export-sheet" title="导出轨迹"
    sub={stamp(trip.startedAt) + ' · ' + value(trip.distanceKm, 1) + ' km'} close={dismiss} swipeToClose={!busy}>
    <Seg label="导出格式" current={format} choose={next => { setFormat(next); setIssue(''); setMapFailure(false); setDenied(false); }}
      options={[[ 'csv', 'CSV 数据' ], [ 'png', 'PNG 长图' ]]} disabled={busy} />
    <p className="small muted" role="status">{loading ? '正在读取轨迹…' : count ?
      count + ' 个定位点 · ' + (format === 'csv' ? '包含采样时间、经纬度、坐标系和可用的车况数据。' : pngText) :
      track.isError ? '轨迹读取失败，请检查连接后重试。' : '这段行程没有可导出的定位点。'}</p>
    {count > 0 && !loading && <p className="tiny muted">轨迹可能透露常用地点，请谨慎分享。</p>}
    {denied && <div role="alert"><Hint kind="err" icon="lock"><strong>未允许添加照片</strong>。在系统设置中允许「零控」添加照片后重试。</Hint></div>}
    {issue && <p className="small error" role="alert">{issue}</p>}
    {mapFailure && <button type="button" className="btn ghost" disabled={disabled} onClick={() => void save(false)}>导出不含底图的长图</button>}
    <SheetButtons cancel={dismiss} action={() => denied ? void openSettings() : void save()} label={actionLabel} disabled={denied ? busy : disabled} />
  </Sheet>;
}
