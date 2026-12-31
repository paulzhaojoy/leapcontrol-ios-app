import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchOfficialCarNotifications } from '../../data/cloud/carNotifications';
import {
  fetchOfficialNotifications, fetchOfficialServiceNotifications,
  markOfficialNotificationRead, markOfficialServiceNotificationRead,
} from '../../data/cloud/notifications';
import {
  isOfficialLeapmotorURL, officialAppURL, officialNotificationURL, type OfficialNotification,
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
const READ_STORAGE_PREFIX = 'leapcontrol:notifications-read:';
const READ_STORE_LIMIT = 400;
const PENDING_STORAGE_PREFIX = 'leapcontrol:notifications-pending:';
const PENDING_STORE_LIMIT = 100;
type ReadStore = Partial<Record<NotificationTab, string[]>>;
type PendingRead = { tab: NotificationTab; id: string; messageType?: string };

function loadReadStore(scope: string): ReadStore {
  try {
    const raw = localStorage.getItem(READ_STORAGE_PREFIX + scope);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    const store: ReadStore = {};
    for (const key of ['notice', 'service', 'car'] as const) {
      const list = parsed?.[key];
      if (Array.isArray(list)) store[key] = list.filter((value): value is string => typeof value === 'string' && !!value).slice(-READ_STORE_LIMIT);
    }
    return store;
  } catch { return {}; }
}

function saveReadStore(scope: string, store: ReadStore) {
  try { localStorage.setItem(READ_STORAGE_PREFIX + scope, JSON.stringify(store)); } catch { /* 存储不可用时仅保留本次会话状态 */ }
}

function loadPending(scope: string): PendingRead[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(PENDING_STORAGE_PREFIX + scope) ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((row): row is PendingRead => {
      if (!row || typeof row !== 'object') return false;
      const value = row as Record<string, unknown>;
      return (value.tab === 'notice' || value.tab === 'service')
        && typeof value.id === 'string' && !!value.id
        && (value.messageType === undefined || typeof value.messageType === 'string');
    }).slice(-PENDING_STORE_LIMIT);
  } catch { return []; }
}

function savePending(scope: string, pending: PendingRead[]) {
  try {
    if (pending.length) localStorage.setItem(PENDING_STORAGE_PREFIX + scope, JSON.stringify(pending.slice(-PENDING_STORE_LIMIT)));
    else localStorage.removeItem(PENDING_STORAGE_PREFIX + scope);
  } catch { /* 存储不可用时忽略 */ }
}

async function syncReadToServer(entry: PendingRead): Promise<boolean> {
  try {
    if (entry.tab === 'notice') await markOfficialNotificationRead(entry.id);
    else if (entry.tab === 'service') await markOfficialServiceNotificationRead(entry.id, entry.messageType || 'serviceNotice');
    else return true;
    return true;
  } catch { return false; }
}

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

function errorDetail(error: unknown): string {
  if (!(error instanceof Error) || !error.message) return '';
  if (error.message.startsWith('unavailable:')) return error.message.slice('unavailable:'.length);
  const info = error as Error & { kind?: string; httpStatus?: number; businessCode?: number };
  const parts: string[] = [];
  if (info.kind) parts.push(info.kind);
  if (info.httpStatus) parts.push(`http-${info.httpStatus}`);
  if (info.businessCode !== undefined) parts.push(`code-${info.businessCode}`);
  return parts.length ? `${error.message}（${parts.join(' ')}）` : error.message;
}

export function NotificationsPage() {
  const m = useModelContext();
  const queryClient = useQueryClient();
  const enabled = m.mode === 'cloud' && !m.expired;
  const [tab, setTab] = useState<NotificationTab>('notice');
  // 本地已读记录持久化：点击后立即生效，重新进入页面或应用时仍保持已读（服务端同步失败也不回退）。
  const [readStore, setReadStore] = useState<ReadStore>(() => loadReadStore(m.profileScope));
  const readSet = useMemo(() => new Set(readStore[tab] ?? []), [readStore, tab]);
  const isRead = (item: OfficialNotification) => item.isReaded || (!!item.id && readSet.has(item.id));

  // 重新进入页面时补报此前未确认成功的已读记录，尽量让服务端状态与本机一致。
  useEffect(() => {
    if (!enabled) return;
    const pending = loadPending(m.profileScope);
    if (!pending.length) return;
    let cancelled = false;
    void (async () => {
      for (const entry of pending) {
        if (cancelled) return;
        if (await syncReadToServer(entry)) {
          const left = loadPending(m.profileScope).filter(row => !(row.tab === entry.tab && row.id === entry.id));
          savePending(m.profileScope, left);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [enabled, m.profileScope]);

  const query = useInfiniteQuery({
    queryKey: ['official-notifications', m.profileScope, tab],
    queryFn: ({ pageParam }) => tab === 'service'
      ? fetchOfficialServiceNotifications(pageParam, PAGE_SIZE)
      : tab === 'car'
        ? fetchOfficialCarNotifications(pageParam, PAGE_SIZE)
        : fetchOfficialNotifications(pageParam, PAGE_SIZE),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => {
      // 返回条数不足一页说明服务端已无更多数据：部分接口的 total（如服务通知的 126）与实际条数不符，不能单看 total。
      if (last.items.length < PAGE_SIZE) return undefined;
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
      return loaded < last.total ? pages.length + 1 : undefined;
    },
    enabled,
    retry: false,
    staleTime: 60_000,
    gcTime: 10 * 60_000,
  });
  const items = query.data?.pages.flatMap(page => page.items) ?? [];
  const unread = items.filter(item => !isRead(item)).length;
  const loginExpired = query.error instanceof Error && query.error.message === 'login';
  const detail = errorDetail(query.error);
  const hasPageError = items.length > 0 && (query.isFetchNextPageError || query.isError);

  function persistRead(item: OfficialNotification) {
    if (!item.id) return;
    setReadStore(prev => {
      const list = prev[tab] ?? [];
      if (list.includes(item.id)) return prev;
      const next: ReadStore = { ...prev, [tab]: [...list, item.id].slice(-READ_STORE_LIMIT) };
      saveReadStore(m.profileScope, next);
      return next;
    });
  }

  function markInCache(item: OfficialNotification) {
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
  }

  function markPending(entry: PendingRead, add: boolean) {
    const current = loadPending(m.profileScope);
    const exists = current.some(row => row.tab === entry.tab && row.id === entry.id);
    if (add && !exists) savePending(m.profileScope, [...current, entry]);
    if (!add) savePending(m.profileScope, current.filter(row => !(row.tab === entry.tab && row.id === entry.id)));
  }

  function syncRead(item: OfficialNotification): Promise<void> {
    if (!item.id) return Promise.resolve();
    if (tab === 'car') return Promise.resolve(); // 官方车辆通知没有单独的已读上报接口，仅在本机持久化已读状态。
    const entry: PendingRead = { tab, id: item.id, messageType: tab === 'service' ? serviceTypeHint(item) : undefined };
    return syncReadToServer(entry).then(ok => { if (ok) markPending(entry, false); });
  }

  const openingRef = useRef(false);

  async function openLink(url: string, item: OfficialNotification) {
    if (isOfficialLeapmotorURL(url) && officialPage.available) {
      try {
        await officialPage.open({ url: officialAppURL(url), title: item.title || '消息通知' });
      } catch {
        m.setToast('无法打开官方页面，请重新登录零跑账号。');
      }
      return;
    }
    const target = officialAppURL(url);
    if (Capacitor.isNativePlatform()) {
      try { await Browser.open({ url: target }); }
      catch { m.setToast('无法打开链接。'); }
      return;
    }
    window.open(target, '_blank', 'noopener,noreferrer');
  }

  async function handleItem(item: OfficialNotification) {
    const wasRead = isRead(item);
    if (!wasRead) {
      persistRead(item);
      markInCache(item);
      if (tab !== 'car' && item.id) {
        markPending({ tab, id: item.id, messageType: tab === 'service' ? serviceTypeHint(item) : undefined }, true);
      }
    }
    const url = officialNotificationURL(item.url);
    if (!url) {
      if (!wasRead) void syncRead(item);
      return;
    }
    // 已读上报放后台进行，立即打开消息，避免首次点击只去掉未读标记、等待上报而不跳转（看起来像闪一下）。
    if (!wasRead) void syncRead(item);
    if (openingRef.current) return;
    openingRef.current = true;
    try { await openLink(url, item); }
    finally { openingRef.current = false; }
  }

  return <SettingsPage title="消息通知" className="notifications-page">
    {!enabled ? <Hint>登录零跑账号并选择车辆后可查看官方通知。</Hint> : <>
      <Seg label="通知类型" options={TABS} current={tab} choose={key => setTab(key)} />
      {query.isLoading && <Hint>正在读取官方消息…</Hint>}
      {items.length === 0 && query.isError && <Hint kind="warn">{loginExpired
        ? '零跑账号登录态已失效，请重新登录后再查看通知。'
        : <>暂时无法读取官方消息，请稍后重试。{detail && <span className="tiny muted">（{detail}）</span>}</>}</Hint>}
      {!query.isLoading && !query.isError && items.length === 0 && <Hint>{EMPTY_HINT[tab]}</Hint>}
      {items.length > 0 && <div className="list-card notifications-list">
        {items.map((item, index) => {
          const time = formatTime(item.sendTime);
          const sub = [time, item.content].filter(Boolean).join(' · ');
          return <Row key={item.id || index} list icon="bell" title={item.title}
            sub={sub || undefined} onClick={() => void handleItem(item)}
            right={isRead(item) ? undefined : <span className="pill warn">未读</span>} />;
        })}
      </div>}
      {items.length > 0 && <p className="tiny muted" role="status">
        {query.hasNextPage ? `已加载 ${items.length} 条` : `共 ${items.length} 条`}
        {unread ? `，其中 ${unread} 条未读` : ''}
      </p>}
      {hasPageError && <Hint kind="warn">加载更多失败，请稍后重试。{detail && <span className="tiny muted">（{detail}）</span>}</Hint>}
      {query.hasNextPage && <button type="button" className="btn secondary" disabled={query.isFetchingNextPage}
        onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage ? '正在加载…' : '加载更多'}
      </button>}
    </>}
  </SettingsPage>;
}
