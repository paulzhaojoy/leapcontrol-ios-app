import { Capacitor } from '@capacitor/core';
import { hasAppleMaps } from '../../platform/appleMap';
import { useEffect, useState } from 'react';
import { readSetting, saveSetting } from '../../data/localDatabase';
import { secureGet, secureRemove, secureSet } from '../../platform/secure';
import { Icon } from '../../ui/Icon';
import { Row, Seg, Sheet, SheetButtons, Switch } from '../../ui/components';
import { useExternalLink } from '../settings/useExternalLink';
import { DemoRoads } from './DemoRoads';

const storageKey = 'amap-key';
const mapSetting = 'amapUseKeyForMap';
const paletteSetting = 'amapPalette';
type Palette = 'soft' | 'original';
const savedPalette = (): Palette => readSetting<string>(paletteSetting, 'original') === 'soft' ? 'soft' : 'original';
const android = Capacitor.getPlatform() === 'android';
const changed = 'leapmore-amap-key-changed';
let revision = 0;

export function useAmapKey(enabled = true) {
  const [config, setConfig] = useState<{ key?: string; revision: number; useKeyForMap: boolean; ready: boolean; palette: Palette }>({
    revision, useKeyForMap: false, ready: false, palette: savedPalette(),
  });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const refresh = () => {
      const latest = revision;
      void secureGet<string>(storageKey).then(value => {
        if (active && latest === revision) setConfig({ key: value ?? undefined, revision: latest, palette: savedPalette(),
          useKeyForMap: !!value && (android || readSetting<boolean>(mapSetting, false) === true), ready: true });
      }).catch(() => {
        if (active && latest === revision) setConfig(current => current.ready ? current : { ...current, ready: true });
      });
    };
    refresh();
    window.addEventListener(changed, refresh);
    return () => { active = false; window.removeEventListener(changed, refresh); };
  }, [enabled]);
  const current = enabled && config.revision === revision ? config : { ...config, key: undefined, revision, useKeyForMap: false, ready: false };
  return { ...current, appleMaps: hasAppleMaps && current.ready && !current.useKeyForMap };
}

export function AmapKeySheet({ close }: { close: () => void }) {
  return <Sheet title="高德地图 Key" className="amap-key-sheet" sub="Web 服务 Key · 只存本机" close={close} showClose>
    <AmapKeyForm />
  </Sheet>;
}

export function AmapKeyForm() {
  const { key, useKeyForMap, ready } = useAmapKey();
  const external = useExternalLink();
  const [value, setValue] = useState('');
  const [help, setHelp] = useState(false);
  const [palette, setPalette] = useState<Palette>(savedPalette);
  const [notice, setNotice] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [saving, setSaving] = useState(false);
  const mapEnabled = android || useKeyForMap;

  function publish(reload: boolean) {
    if (reload) revision++;
    window.dispatchEvent(new Event(changed));
    setNotice('已保存到本机。');
  }
  async function update(next: string | null) {
    if (saving || !ready) return;
    setSaving(true);
    try {
      if (next === null) {
        await secureRemove(storageKey);
        saveSetting(mapSetting, false);
      } else await secureSet(storageKey, next);
      setValue('');
      publish(true);
      if (next === null) setNotice('已清除本机 Key。');
    } catch { setNotice(next === null ? '清除失败。' : '无法安全保存 Key，请重新输入。'); }
    finally { setSaving(false); }
  }

  return <div className="amap-key-form">
    <div className="key-status"><span><label htmlFor="amap-service-key">Web 服务 Key</label>
        <button type="button" className="iconbtn" aria-label="如何获取 Key" aria-haspopup="dialog" onClick={() => setHelp(true)}>
          <Icon name="info" size={17} /></button></span>
      <small>{ready ? key ? '已配置' : '未配置' : '读取中…'}</small></div>
    <div className="field"><input id="amap-service-key" type="password" aria-label="高德地图 Key" autoComplete="off" autoCapitalize="none"
      spellCheck={false} value={value} disabled={saving || !ready}
      onChange={e => {
        const next = e.target.value.trim();
        setValue(next);
        setNotice('');
        if (/^[0-9a-f]{32}$/i.test(next)) void update(next);
        else if (next) setNotice('请输入 32 位高德 Web 服务 Key。');
      }} placeholder={key ? '已配置 · 可输入新 Key' : '粘贴高德 Web 服务 Key'} /></div>
    <p>Key 仅保存在本机。{hasAppleMaps ? '默认由系统地图显示位置、查询地址和搜索地点。使用高德底图或获取车辆所在地天气时需要 Key。' :
      android ? '用于高德高清底图、地址搜索与天气服务。静态地图会消耗 Key 额度。' : '用于查询地址、搜索地点和显示车辆所在地的天气。'}</p>
    {!android && <Row icon="map" title={hasAppleMaps ? '使用高德地图' : '使用 Key 显示高清底图'}
      sub={hasAppleMaps ? '关闭时使用 Apple 地图。开启后使用高德底图、搜索和导航。' : '消耗高德静态地图额度。'}
      right={<Switch label={hasAppleMaps ? '使用高德地图' : '使用 Key 显示高清底图'} checked={mapEnabled} disabled={!ready || saving || !key}
        action={() => { saveSetting(mapSetting, !mapEnabled); publish(true); }} />} />}
    {mapEnabled && <div className="amap-palette">
      <div className="key-status">底图配色</div>
      <div className="amap-example" aria-hidden="true">
        <div className={'amap-tiles' + (palette === 'soft' ? ' amap-paper' : '')}><DemoRoads /></div>
        <Icon name="map" size={22} /><small>日间效果示意</small>
      </div>
      <Seg label="高德底图配色" current={palette} disabled={!ready || saving} choose={next => { setPalette(next); saveSetting(paletteSetting, next); publish(false); }}
        options={[['original', '高德原色'], ['soft', '清浅']]} />
    </div>}
    {notice && <p role="status">{notice}</p>}
    {key && <button className="btn ghost" disabled={saving} onClick={() => setConfirmClear(true)}>清除自填 Key</button>}
    {key && confirmClear && <Sheet title="清除自填 Key？" close={saving ? undefined : () => setConfirmClear(false)}>
      <p className="confirm-desc">将从本机移除高德地图 Key，重新使用时需要再次填写。</p>
      <SheetButtons cancel={() => setConfirmClear(false)} danger disabled={saving} label="确认清除"
        action={() => { setConfirmClear(false); void update(null); }} />
    </Sheet>}
    {help && <Sheet title="如何获取 Key" close={() => setHelp(false)} showClose>
    <ol className="amap-key-steps">
      <li><strong>注册高德开发者</strong>
        <p>进入<a href="https://lbs.amap.com/" onClick={external.open} target="_blank" rel="noreferrer">高德开放平台官网</a>，用手机号注册或登录，完成实名认证。</p></li>
      <li><strong>创建密钥</strong>
        <p>进入<a href="https://console.amap.com/dev/key/app" onClick={external.open} target="_blank" rel="noreferrer">控制台 → 我的应用</a>，点击「创建新应用」。在应用中添加 Key，服务平台选择「Web 服务」，将生成的 Key 粘贴到输入框即可自动保存。</p></li>
    </ol>
    {external.error && <p className="tiny muted" role="status">{external.error}</p>}
    </Sheet>}
  </div>;
}
