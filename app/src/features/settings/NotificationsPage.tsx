import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { useState } from 'react';
import { fetchOfficialCarNotifications } from '../../data/cloud/carNotifications';
import {
  fetchOfficialNotifications, fetchOfficialServiceNotifications,
  markOfficialNotificationRead, markOfficialServiceNotificationRead,
} from '../../data/cloud/notifications';
import {
  isOfficialLeapmotorURL, officialNotificationURL, type OfficialNotification,
} from '../../data/cloud/notificationsModel';
import { officialPage } from '../../platform/officialPage';
import { Hint, Row, Seg } from '../../ui/components';
import { useModelContext } from '../context';
import { SettingsPage } from './SettingsPage';

const PAGE_SIZE = 20;
type NotificationTab = 'notice' | 'service' | 'car';

const TABS = [['notice', '通知'], ['service', '服务'], ['car', '车辆']] as const;
const EMPTY_HINT: Record<NotificationTab, string> = {
  notice: '暂无通知消息。',
  service: '暂无服务消息。',
  car: '暂无车辆消息。',
};

function formatTime(ms: number | null) {
  if (ms == null) return '';
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).reduce<Record<string, string>>((acc, part) => { acc[part.type] = part.value; return acc; }, {});
  const sameYear = parts.year === new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric' }).format(Date.now());
  return (sameYear ? `${parts.month}月${parts.day}日` : `${parts.year}年${parts.month}月${parts.day}日`) + ` ${parts.hour}:${parts.minute}`;
}

function serviceTypeHint(item: OfficialNotification) {
  for (const key of ['messageType', 'msgType', 'msg_type']) {
    const value = item.raw[key];
    if (typeof value === 'string' && value.trim() && !/^\d+$/.test(value.trim())) return value.trim();
  }
  return 'serviceNotice';
}

export function NotificationsPage() {
  const m = useModelContext();
  const queryClient = useQueryClient();
  const enabled = m.mode === 'cloud' && !m.expired;
  const [tab, setTab] = useState<NotificationTab>('notice');
  // 本地已读状态：点击后立即更新界面，避免等待接口返回；重新进入应用以服务端状态为准。
  const [readKeys, setReadKeys] = useState<Set<string>>(() => new Set());
  const readKey = (item: OfficialNotification) => `${m.profileScope}|${tab}|${item.id}`;
  const isRead = (item: OfficialNotification) => item.isReaded || readKeys.has(readKey(item));

  const query = useInfiniteQuery({
    queryKey: ['official-notifications', m.profileScope, tab],
    queryFn: ({ pageParam }) => tab === 'service'
      ? fetchOfficialServiceNotifications(pageParam, PAGE_SIZE)
      : tab === 'car'
        ? fetchOfficialCarNotifications(pageParam, PAGE_SIZE)
        : fetchOfficialNotifications(pageParam, PAGE_SIZE),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
      return loaded < last.total && last.items.length > 0 ? pages.length + 1 : undefined;
    },
    enabled,
    retry: false,
    staleTime: 60_000,
    gcTime: 10 * 60_000,
  });
  const items = query.data?.pages.flatMap(page => page.items) ?? [];
  const total = query.data?.pages[0]?.total ?? items.length;
  const unread = items.filter(item => !isRead(item)).length;
  const loginExpired = query.error instanceof Error && query.error.message === 'login';
  const errorDetail = query.error instanceof Error && query.error.message.startsWith('unavailable:')
    ? query.error.message.slice('unavailable:'.length) : '';

  function markRead(item: OfficialNotification) {
    if (isRead(item)) return;
    setReadKeys(prev => {
      const next = new Set(prev);
      next.add(readKey(item));
      return next;
    });
    // 同步写回查询缓存，页面在 60 秒缓存期内重新进入时仍显示已读。
    queryClient.setQueryData(['official-notifications', m.profileScope, tab], (old: unknown) => {
      if (!old || typeof old !== 'object') return old;
      const data = old as { pages?: Array<{ items?: OfficialNotification[] }> } & Record<string, unknown>;
      if (!Array.isArray(data.pages)) return old;
      return {
        ...data,
        pages: data.pages.map(page => ({
          ...page,
          items: Array.isArray(page.items)
            ? page.items.map(row => (row.id === item.id && !row.isReaded ? { ...row, isReaded: true } : row))
            : page.items,
        })),
      };
    });
    if (!item.id) return;
    if (tab === 'notice') {
      void markOfficialNotificationRead(item.id).catch(() => {});
    } else if (tab === 'service') {
      void markOfficialServiceNotificationRead(item.id, serviceTypeHint(item)).catch(() => {});
    }
  }

  async function openLink(item: OfficialNotification) {
    const url = officialNotificationURL(item.url);
    if (!url) return;
    if (isOfficialLeapmotorURL(url) && officialPage.available) {
      try {
        await officialPage.open({ url, title: item.title || '消息通知' });
      } catch {
        m.setToast('无法打开官方页面，请重新登录零跑账号。');
      }
      return;
    }
    if (Capacitor.isNativePlatform()) {
      try { await Browser.open({ url }); }
      catch { m.setToast('无法打开链接。'); }
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function handleItem(item: OfficialNotification) {
    markRead(item);
    if (officialNotificationURL(item.url)) void openLink(item);
  }

  return <SettingsPage title="消息通知" className="notifications-page">
    {!enabled ? <Hint>登录零跑账号并选择车辆后可查看官方通知。</Hint> : <>
      <Seg label="通知类型" options={TABS} current={tab} choose={key => setTab(key)} />
      {query.isLoading && <Hint>正在读取官方消息…</Hint>}
      {query.isError && <Hint kind="warn">{loginExpired
        ? '零跑账号登录态已失效，请重新登录后再查看通知。'
        : <>暂时无法读取官方消息，请稍后重试。{errorDetail && <span className="tiny muted">（{errorDetail}）</span>}</>}</Hint>}
      {!query.isLoading && !query.isError && items.length === 0 && <Hint>{EMPTY_HINT[tab]}</Hint>}
      {items.length > 0 && <div className="list-card notifications-list">
        {items.map((item, index) => {
          const time = formatTime(item.sendTime);
          const sub = [time, item.content].filter(Boolean).join(' · ');
          return <Row key={item.id || index} list icon="bell" title={item.title}
            sub={sub || undefined} onClick={() => handleItem(item)}
            right={isRead(item) ? undefined : <span className="pill warn">未读</span>} />;
        })}
      </div>}
      {items.length > 0 && <p className="tiny muted" role="status">
        共 {total} 条{unread ? `，当前已加载 ${items.length} 条中有 ${unread} 条未读` : ''}
      </p>}
      {query.hasNextPage && <button type="button" className="btn secondary" disabled={query.isFetchingNextPage}
        onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage ? '正在加载…' : '加载更多'}
      </button>}
    </>}
  </SettingsPage>;
}
