import type { ReactNode } from 'react';
import { ChildPageLink } from '../../ui/pageNavigation';

/** 记录列表行只负责进入详情，不再提供左滑导出或删除按钮。 */
export function RecordLink({ to, className, children }: { to: string; className: string; children: ReactNode }) {
  return <div className="record-swipe">
    <ChildPageLink className={className} to={to} draggable={false}>{children}</ChildPageLink>
  </div>;
}
