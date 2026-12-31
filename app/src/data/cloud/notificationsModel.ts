// 官方消息中心通知列表（msgcenter/v3/noticemsg/selectnoticemsg）响应字段映射与安全链接工具。
// 字段映射来自脱壳 IPA +[LMNotificationDataModel modelCustomPropertyMapper]：
// msgTitle→title、msgContent→content、msgStatus→isReaded、messageID/id、url、imageUrl、coverPhoto、notiType、sendType。

export type OfficialNotification = {
  id: string;
  title: string;
  content: string;
  isReaded: boolean;
  url?: string;
  imageUrl?: string;
  coverPhoto?: string;
  notiType?: string;
  sendType?: string;
  sendTime: number | null;
  raw: Record<string, unknown>;
};

export type NotificationPage = {
  items: OfficialNotification[];
  total: number;
  page: number;
  size: number;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function pickText(row: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function pickOptional(row: Record<string, unknown>, keys: string[]): string | undefined {
  const value = pickText(row, keys);
  return value || undefined;
}

function readFlag(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 || value === 2;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    return text === '1' || text === '2' || text === 'true' || text === 'y' || text === 'yes' || text === 'read';
  }
  return false;
}

/** 解析毫秒或秒时间戳、时间字符串；无法识别时返回 null。 */
export function parseNotificationTime(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 10_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim();
    if (/^\d+$/.test(text)) return parseNotificationTime(Number(text));
    const parsed = Date.parse(text.includes('T') || text.includes('-') ? text : text.replace(/\//g, '-'));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function pickTime(row: Record<string, unknown>): number | null {
  for (const key of ['sendTime', 'sendtime', 'msgSendTime', 'pushTime', 'createTime', 'createDate', 'msgTime', 'sendDate', 'time']) {
    const value = parseNotificationTime(row[key]);
    if (value !== null) return value;
  }
  return null;
}

export function parseNotificationItem(value: unknown): OfficialNotification | null {
  const row = asRecord(value);
  if (!Object.keys(row).length) return null;
  const id = pickText(row, ['messageID', 'messageId', 'id', 'msgId', 'msgID']);
  const title = pickText(row, ['msgTitle', 'title']);
  const content = pickText(row, ['msgContent', 'content']);
  if (!id && !title && !content) return null;
  return {
    id,
    title: title || content.slice(0, 40) || '消息通知',
    content,
    isReaded: readFlag(row.isReaded ?? row.msgStatus ?? row.isRead ?? row.read ?? row.status),
    url: pickOptional(row, ['url', 'link', 'jumpUrl']),
    imageUrl: pickOptional(row, ['imageUrl', 'imgUrl', 'image']),
    coverPhoto: pickOptional(row, ['coverPhoto', 'cover']),
    notiType: pickOptional(row, ['notiType', 'type']),
    sendType: pickOptional(row, ['sendType']),
    sendTime: pickTime(row),
    raw: row,
  };
}

const LIST_KEYS = ['list', 'records', 'rows', 'data', 'items', 'msg', 'msgs', 'noticelist', 'msglist', 'datalist', 'messages', 'notices', 'noticearray', 'servicenotice'];
const TOTAL_KEYS = ['total', 'totalcount', 'count', 'totalnum', 'countnum', 'recordcount', 'totalsize', 'totalrecord'];

function normalizeKey(key: string) {
  return key.replace(/[_-]/g, '').toLowerCase();
}

function keyed(record: Record<string, unknown>) {
  const map: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) map[normalizeKey(key)] = value;
  return map;
}

function findRows(record: Record<string, unknown>, depth = 2): unknown[] | undefined {
  const map = keyed(record);
  for (const key of LIST_KEYS) {
    if (Array.isArray(map[key])) return map[key] as unknown[];
  }
  if (depth > 0) {
    for (const key of ['data', 'result', 'payload', 'page', 'body']) {
      const nested = map[key];
      if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
        const rows = findRows(nested as Record<string, unknown>, depth - 1);
        if (rows) return rows;
      }
    }
  }
  for (const value of Object.values(record)) {
    if (Array.isArray(value) && value.some(item => item && typeof item === 'object' && !Array.isArray(item))) return value as unknown[];
  }
  return undefined;
}

function findTotal(record: Record<string, unknown>, depth = 2): unknown {
  const map = keyed(record);
  for (const key of TOTAL_KEYS) {
    const value = map[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  if (depth > 0) {
    for (const key of ['data', 'result', 'payload', 'page']) {
      const nested = map[key];
      if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
        const total = findTotal(nested as Record<string, unknown>, depth - 1);
        if (total !== undefined) return total;
      }
    }
  }
  return undefined;
}

/**
 * 支持顶层 data[] + total、data.list/records/rows 等常见包裹结构，
 * 以及字段名大小写/下划线差异和未知列表字段（取首个对象数组）。
 */
export function parseNotificationPage(reply: Record<string, unknown>, page = 1, size = 20): NotificationPage {
  const payload = reply.data;
  let rows: unknown[] | undefined;
  let total: unknown;
  if (Array.isArray(payload)) {
    rows = payload;
    total = findTotal(reply);
  } else {
    const record = asRecord(payload);
    rows = findRows(record);
    if (!rows && payload === undefined) rows = findRows(reply);
    if (!rows && payload === null) rows = [];
    total = findTotal(record);
    if (total === undefined) total = findTotal(reply);
  }
  if (!rows && total !== undefined && Number(total) === 0) rows = [];
  if (!rows) throw new Error('invalid');
  const items = rows.flatMap(row => parseNotificationItem(row) ?? []);
  const parsedTotal = Number(total);
  return { items, total: Number.isFinite(parsedTotal) && parsedTotal >= items.length ? parsedTotal : items.length, page, size };
}

// 官方车辆通知（GET carownerservice/v3/api/push/record/query）：
// LMVCarNotificationModel：sendTime / title / message / readFlag(Bool) / url；
// LMVCarNotificationPageData：list ← data、count ← count。
export function parseCarNotificationItem(value: unknown, index = 0): OfficialNotification | null {
  const row = asRecord(value);
  if (!Object.keys(row).length) return null;
  const id = pickText(row, ['id', 'messageID', 'messageId', 'msgId', 'msgID']);
  const title = pickText(row, ['title', 'msgTitle']);
  const content = pickText(row, ['message', 'msgContent', 'content']);
  if (!id && !title && !content) return null;
  const sendTime = pickTime(row);
  const readSource = row.readFlag !== undefined
    ? row.readFlag
    : row.isReaded ?? row.msgStatus ?? row.isRead ?? row.read;
  return {
    id: id || `car-${sendTime ?? index}-${title.slice(0, 12)}`,
    title: title || content.slice(0, 40) || '车辆消息',
    content,
    isReaded: readFlag(readSource),
    url: pickOptional(row, ['url', 'link', 'jumpUrl']),
    imageUrl: pickOptional(row, ['imageUrl', 'imgUrl', 'image']),
    coverPhoto: pickOptional(row, ['coverPhoto', 'cover']),
    notiType: pickOptional(row, ['notiType', 'type']),
    sendType: pickOptional(row, ['sendType']),
    sendTime,
    raw: row,
  };
}

export function parseCarNotificationPage(reply: Record<string, unknown>, page = 1, size = 20): NotificationPage {
  const payload = reply.data;
  let rows: unknown[] | undefined;
  let total: unknown;
  if (Array.isArray(payload)) {
    // LMVCarNotificationPageData 的 list 字段映射自顶层 data 数组，count 与 data 同级。
    rows = payload;
    total = findTotal(reply);
  } else {
    const record = asRecord(payload);
    rows = findRows(record);
    if (!rows && payload === undefined) rows = findRows(reply);
    if (!rows && payload === null) rows = [];
    total = findTotal(record);
    if (total === undefined) total = findTotal(reply);
  }
  if (!rows && total !== undefined && Number(total) === 0) rows = [];
  if (!rows) throw new Error('invalid');
  const items = rows.flatMap((row, index) => parseCarNotificationItem(row, index) ?? []);
  const parsedTotal = Number(total);
  return { items, total: Number.isFinite(parsedTotal) && parsedTotal >= items.length ? parsedTotal : items.length, page, size };
}

/** 只接受 http/https 链接，拒绝 javascript: 等危险协议。 */
export function officialNotificationURL(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const text = value.trim();
  try {
    const parsed = new URL(text);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? text : undefined;
  } catch { return undefined; }
}

export function isOfficialLeapmotorURL(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.endsWith('.leapmotor.cn') || host.endsWith('.leapmotor.com') || host === 'leapmotor.cn' || host === 'leapmotor.com';
  } catch { return false; }
}

/**
 * 官方 H5 以 `sr=app` 识别 App 环境（隐藏「下载App」提示并读取 LMGetID1 登录态）。
 * 通知链接可能不带 sr 或带分享用的 sr=h5，这里统一强制改写为 sr=app；
 * hash 路由页面（`#/path?id=1`）由前端路由从 hash 查询参数读取 sr，也一并补写。
 */
export function officialAppURL(url: string): string {
  if (!isOfficialLeapmotorURL(url)) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('sr', 'app');
    if (parsed.hash && (parsed.hash.startsWith('#/') || parsed.hash.includes('?'))) {
      const raw = parsed.hash.slice(1);
      const mark = raw.indexOf('?');
      const path = mark >= 0 ? raw.slice(0, mark) : raw;
      const params = new URLSearchParams(mark >= 0 ? raw.slice(mark + 1) : '');
      params.set('sr', 'app');
      parsed.hash = path + '?' + params.toString();
    }
    return parsed.toString();
  } catch { return url; }
}

/** 官方 readTime / mark-read 接口格式：yyyy-MM-dd HH:mm:ss（北京时间）。 */
export function formatReadTime(ms = Date.now()): string {
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
}

/** 普通通知已读表单字段（POST msgcenter/v3/shared/setmessagestatus，application/x-www-form-urlencoded）。 */
export function normalNotificationReadFields(messageID: string, accountId: string, readTime = formatReadTime()): Record<string, string> {
  return {
    messageID,
    accountID: accountId,
    msg_type: 'notice',
    message_type: 'notice',
    readTime,
  };
}

/** 服务通知已读表单字段（POST msgcenter/v3/noticemsg/set-service-message-status，application/x-www-form-urlencoded）。 */
export function serviceNotificationReadFields(msgid: string, accountId: string, messageType = 'serviceNotice',
  readTime = formatReadTime()): Record<string, string> {
  return {
    msgid,
    accountid: accountId,
    msg_type: messageType || 'serviceNotice',
    message_type: messageType || 'serviceNotice',
    readTime,
  };
}
