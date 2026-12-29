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

/** 支持顶层 data[] + total，或 data.list/records/rows 包裹结构。 */
export function parseNotificationPage(reply: Record<string, unknown>, page = 1, size = 20): NotificationPage {
  const payload = reply.data;
  let rows: unknown[];
  let total: unknown;
  if (Array.isArray(payload)) {
    rows = payload;
    total = reply.total ?? reply.totalCount ?? reply.count ?? reply.totalNum;
  } else {
    const record = asRecord(payload);
    const list = record.list ?? record.records ?? record.rows ?? record.data ?? record.items;
    if (!Array.isArray(list)) throw new Error('invalid');
    rows = list;
    total = record.total ?? record.totalCount ?? record.count ?? record.totalNum ?? reply.total ?? reply.totalCount;
  }
  const items = rows.flatMap(row => parseNotificationItem(row) ?? []);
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
