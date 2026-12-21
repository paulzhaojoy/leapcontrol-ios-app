import { useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { nativeSettings } from '../../platform/settings';
import { SettingsPage } from './SettingsPage';
import { asset } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useExternalLink } from './useExternalLink';

const rewardImage = asset('wechat-reward-qr.png');

export function RewardPage() {
  const { open, error } = useExternalLink();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  async function saveImage() {
    if (saving) return;
    setSaving(true);
    setNotice('');
    try {
      const result = await nativeSettings.saveRewardImage();
      if (result.saved) setNotice('微信赞赏码已保存。');
    } catch { setNotice('无法保存赞赏码，请重试。'); }
    finally { setSaving(false); }
  }

  return <SettingsPage title="" className="reward-sheet">
    <div className="reward-heading"><Icon name="heart" size={24} /><div><h1>支持开发者</h1>
      <p>LeapMore 免费提供，赞赏完全自愿。</p></div></div>
    <a className="row" href="https://afdian.com/a/mirato" target="_blank" rel="noreferrer" onClick={open}>
      <span className="ic"><Icon name="heart" size={19} /></span><span className="t">爱发电赞赏</span>
      <span className="v"><Icon name="external" size={16} /></span>
    </a>
    {error && <p role="status" className="small">{error}</p>}
    <details className="reward-wechat">
      <summary className="row"><span className="ic"><Icon name="qr" size={19} /></span><span className="t">微信赞赏码</span>
        <span className="v"><Icon name="chevrond" size={16} /></span></summary>
        <img src={rewardImage} alt="作者的微信赞赏码" width={504} height={504} />
      {Capacitor.isNativePlatform() ?
        <button className="link reward-download" aria-label="下载微信赞赏码" disabled={saving} onClick={() => void saveImage()}>{saving ? '保存中…' : '下载'}</button> :
        <a className="link reward-download" aria-label="下载微信赞赏码" href={rewardImage} download="LeapMore-微信赞赏码.png">下载</a>}
    </details>
    {notice && <p role="status" className="small">{notice}</p>}
  </SettingsPage>;
}
