import type { ReactNode } from 'react';
import { ParentPageLink } from '../../ui/pageNavigation';
import { Icon } from '../../ui/Icon';

export function SettingsHeader({ title, back = '/mine', parent = '我的', action }: {
  title: string; back?: string; parent?: string; action?: ReactNode;
}) {
  return <>
    <header className="settings-back">
      <ParentPageLink to={back} aria-label="返回" data-page-back><Icon name="back" size={18} />{parent}</ParentPageLink>
      {action}
    </header>
    {title && <h1 className="settings-title">{title}</h1>}
  </>;
}

export function SettingsPage({ title, back, parent, className = '', children }: {
  title: string; back?: string; parent?: string; className?: string; children: ReactNode;
}) {
  return <>
    <SettingsHeader title={title} back={back} parent={parent} />
    <div className={'page no-nav settings-detail ' + className}>{children}</div>
  </>;
}
