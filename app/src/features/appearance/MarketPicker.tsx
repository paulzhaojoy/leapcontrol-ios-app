import { useEffect, useRef, useState } from 'react';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { fetchMarketColors, fetchMarketModels, fetchMarketVariants } from '../../data/cloud/market';
import type { MarketColor, MarketEnergy, MarketVariant } from '../../data/cloud/market';

import { Picker, YearPicker } from '../../ui/Picker';
import { Icon } from '../../ui/Icon';
import { paints } from './demoPaints';

// The prototype has two additional white finishes outside the 3D sample palette.
const marketPaints = new Map<string, string>([...paints, ['光白', '#FFFFFF'], ['光电白', '#FDFCF8']]);

export type MarketSelection = { model: string; year: string; trim: string; energy?: MarketEnergy; variantId?: string;
  color?: string; image?: string; colors?: MarketColor[] };

type StoredVariant = MarketVariant & { colors: MarketColor[] };
async function readMarketSnapshot() {
  const { default: snapshot } = await import('../../data/cloud/marketSnapshot.json');
  return { models: snapshot.models as Record<string, StoredVariant[]>, families: snapshot.queriedModels };
}
export const marketSnapshotQuery = queryOptions({
  queryKey: ['market', 'snapshot'], queryFn: readMarketSnapshot, networkMode: 'always', staleTime: Infinity,
});

export function MarketPicker({ car, year: carYear, energy: carEnergy, selection, select }: {
  car: string; year?: number; energy: MarketEnergy; selection?: MarketSelection; select: (next: MarketSelection) => void;
}) {
  const [pickedModel, setModel] = useState<string>();
  const [pickedYear, setYear] = useState<string>();
  const model = pickedModel ?? (selection?.model || car);
  const year = pickedYear ?? (selection?.year || String(carYear || ''));
  const [energy, setEnergy] = useState<MarketEnergy>(selection?.energy || carEnergy);
  const [edition, setEdition] = useState(selection?.variantId || '');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const snapshot = useQuery(marketSnapshotQuery);
  const catalog = useQuery({ queryKey: ['market', 'catalog'], queryFn: ({ signal }) => fetchMarketModels(signal), staleTime: 3_600_000 });
  const models = new Map((catalog.data ?? []).map(row => [row.name, row.code]));
  for (const family of snapshot.data?.families ?? []) if (!models.has(family)) models.set(family, family);
  if (model && !models.has(model)) models.set(model, model);
  const code = models.get(model);
  const [browseYears, setBrowseYears] = useState(false);
  const probeYear = !!year && !!model;
  const exact = useQuery({ queryKey: ['market', 'year', model, year], enabled: probeYear,
    queryFn: ({ signal }) => fetchMarketVariants(model, year + model, signal, year), retry: false, staleTime: 3_600_000 });
  const needBase = !probeYear || browseYears || exact.isError || exact.isSuccess && exact.data.length === 0;
  const variants = useQuery({ queryKey: ['market', 'variants', model, code], enabled: needBase && catalog.isSuccess && !!code,
    queryFn: ({ signal }) => fetchMarketVariants(model, code!, signal), retry: false, staleTime: 3_600_000 });
  const alias = useQuery({ queryKey: ['market', 'variants', model, model], enabled: needBase && catalog.isSuccess && !!model && model !== code,
    queryFn: ({ signal }) => fetchMarketVariants(model, model, signal), retry: false, staleTime: 3_600_000 });
  const stored = snapshot.data?.models[model] ?? [];
  const online = [...new Map([...(alias.data ?? []), ...(variants.data ?? []), ...(exact.data ?? [])].map(row => [row.year + ':' + row.id, row])).values()];
  const rows = [...online, ...stored.filter(row => !online.some(other => other.year === row.year && (other.id === row.id ||
    row.id !== selection?.variantId && other.energy === row.energy && other.trim === row.trim)))];
  const years = [...new Set(rows.map(row => row.year))].sort().reverse();
  const shownYear = year || years[0] || '';
  const fetching = snapshot.isPending || catalog.isFetching || variants.isFetching || alias.isFetching || probeYear && exact.isFetching;
  const lookupFailed = variants.isError || alias.isError || probeYear && exact.isError;
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const energies = [...new Set(rows.filter(row => row.year === shownYear).map(row => row.energy))];
  const shownEnergy = energies.includes(energy) ? energy : energies[0];
  const editions = rows.filter(row => row.year === shownYear && row.energy === shownEnergy);
  const chosen = editions.find(row => row.id === (edition || selection?.variantId)) ?? editions[0];
  const cachedColors = stored.find(row => row.year === shownYear && row.energy === shownEnergy && row.id === chosen?.id)?.colors ?? [];
  const savedColors = selection?.model === model && selection.year === shownYear && selection.variantId === chosen?.id ? selection.colors : undefined;
  const palette = savedColors?.length ? savedColors : cachedColors;
  const swatches = model === 'C10' && palette.every(paint => marketPaints.has(paint.color));
  const selectedColor = savedColors && selection?.color;

  function choosePaint(paint: MarketColor, colors: MarketColor[]) {
    if (chosen) select({ model, year: chosen.year, energy: chosen.energy, trim: chosen.trim, variantId: chosen.id, colors, color: paint.color, image: paint.url });
  }

  async function loadColors() {
    if (!chosen || busy) return;
    setNote('');
    setBusy(true);
    try {
      const controller = new AbortController();
      request.current = controller;
      const fresh = await fetchMarketColors(chosen, controller.signal);
      controller.signal.throwIfAborted();
      const specific = fresh.filter(paint => paint.color !== '车型外观');
      const colors = specific.length || palette.length ? [...specific, ...palette.filter(paint => !specific.some(row => row.color === paint.color))] : fresh;
      if (!colors.length) { setNote('该版本暂无可用的商城车漆图片。'); return; }
      const paint = colors.find(item => item.color === selection?.color) ?? colors[0]!;
      choosePaint(paint, colors);
    } catch { if (!request.current?.signal.aborted) setNote(palette.length ? '商城连接失败，仍可选择已收录的车漆。' : '暂时无法读取商城图片，请重试。'); }
    finally { setBusy(false); }
  }

  return <div className="c3d-sec market-picker">
    <div className="c3d-sec-h">2D 商城车模<span aria-live="polite">{selectedColor || (palette.length ? '选择车漆' : '')}</span></div>
    <div className="market-options">
      <label className="market-line"><span>车型</span><Picker aria-label="车型" columns={3} value={model} disabled={busy || !models.size}
        onValue={v => { if (v === model) return; setModel(v); setBrowseYears(false); setYear(''); setEdition(''); setNote(''); }}>
        {[...models.keys()].map(name => <option key={name}>{name}</option>)}
      </Picker></label>
      <label className="market-line" onClick={() => setBrowseYears(true)}><span>年款</span><YearPicker value={shownYear} years={years} loading={fetching} disabled={busy}
        onValue={v => { setYear(v); if (v !== shownYear) setEdition(''); setNote(''); }} /></label>
      <label className="market-line"><span>动力</span><Picker aria-label="动力" columns={energies.length === 2 ? 2 : 1} value={shownEnergy ?? ''} disabled={busy || !energies.length}
        onValue={v => { if (v === shownEnergy) return; setEnergy(v as MarketEnergy); setEdition(''); setNote(''); }}>
        {!energies.length && <option value="">—</option>}{energies.map(value => <option key={value}>{value}</option>)}
      </Picker></label>
      <label className="market-line"><span>版本</span><Picker aria-label="版本" value={chosen?.id ?? ''} disabled={busy || !chosen}
        onValue={v => { setEdition(v); setNote(''); }}>
        {!chosen && <option value="">—</option>}{editions.map(row => <option value={row.id} key={row.id}>{row.trim}</option>)}
      </Picker></label>
    </div>
    {palette.length > 0 && <div className={swatches ? 'swatches' : 'market-trims'} role="group" aria-label="商城车漆">
      {palette.map(paint => <button key={paint.color} type="button" disabled={busy} className={swatches ? 'swatch' : undefined}
        aria-label={paint.color} aria-pressed={selectedColor === paint.color} onClick={() => { choosePaint(paint, palette); setNote(''); }}>
        {swatches ? <><i style={{ background: marketPaints.get(paint.color) }} /><span><Icon name="check" size={12} /></span></> : paint.color}
      </button>)}
    </div>}
    {chosen && <button className="btn secondary market-query" disabled={busy} aria-busy={busy} onClick={() => void loadColors()}>
      <Icon name={busy ? 'refresh' : 'search'} size={17} />{busy ? '读取颜色中…' : '查询商城车模'}
    </button>}
    <p className="market-note" role="status">{note || (fetching ? '正在读取商城配置…' : chosen ?
      palette.length ? '点选车漆即可预览并用于首页。' : '查询商城车模，获取该版本的车漆和外观图。' :
      lookupFailed ? '商城连接失败，可重新查询。' : shownYear ? '暂未查到 ' + model + ' ' + shownYear + ' 款的外观图。' : '暂未查到这个车型的商城配置。')}</p>
    {!fetching && !chosen && lookupFailed && <button className="link" onClick={() => {
      if (variants.isError) void variants.refetch();
      if (model !== code && alias.isError) void alias.refetch();
      if (probeYear && exact.isError) void exact.refetch();
    }}>重新查询</button>}
    {!fetching && !chosen && years.length > 0 && <div className="market-alternatives"><span>可用年款</span><div className="market-trims">
      {years.map(y => <button key={y} onClick={() => { setYear(y); setEdition(''); setNote(''); }}>{y} 款</button>)}</div></div>}

  </div>;
}
