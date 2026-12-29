import { useInfiniteQuery } from '@tanstack/react-query';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { fetchOfficialNotifications } from '../../data/cloud/notifications';
import {
  isOfficialLeapmotorURL, officialNotificationURL, type OfficialNotification,
} from '../../data/cloud/notificationsModel';
import { officialPage } from '../../platform/officialPage';
import { Hint, Row } from '../../ui/components';
import { useModelContext } from '../context';
import { SettingsPage } from './SettingsPage';

const PAGE_SIZE = 20;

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

export function NotificationsPage() {
  const m = useModelContext();
  const enabled = m.mode === 'cloud' && !m.expired;
  const query = useInfiniteQuery({
    queryKey: ['official-notifications', m.profileScope],
    queryFn: ({ pageParam }) => fetchOfficialNotifications(pageParam, PAGE_SIZE),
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
  const unread = items.filter(item => !item.isReaded).length;
  const loginExpired = query.error instanceof Error && query.error.message === 'login';
  const errorDetail = query.error instanceof Error && query.error.message.startsWith('unavailable:')
    ? query.error.message.slice('unavailable:'.length) : '';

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

  return <SettingsPage title="消息通知" className="notifications-page">
    {!enabled ? <Hint>登录零跑账号并选择车辆后可查看官方通知。</Hint> : <>
      {query.isLoading && <Hint>正在读取官方通知…</Hint>}
      {query.isError && <Hint kind="warn">{loginExpired
        ? '零跑账号登录态已失效，请重新登录后再查看通知。'
        : <>暂时无法读取官方通知，请稍后重试。{errorDetail && <span className="tiny muted">（{errorDetail}）</span>}</>}</Hint>}
      {!query.isLoading && !query.isError && items.length === 0 && <Hint>暂无官方通知。</Hint>}
      {items.length > 0 && <div className="list-card notifications-list">
        {items.map((item, index) => {
          const url = officialNotificationURL(item.url);
          const time = formatTime(item.sendTime);
          const sub = [time, item.content].filter(Boolean).join(' · ');
          return <Row key={item.id || index} list icon="bell" title={item.title}
            sub={sub || undefined} onClick={url ? () => void openLink(item) : undefined}
            right={item.isReaded ? undefined : <span className="pill warn">未读</span>} />;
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
