export type ControlResult = 'pending' | 'confirmed' | 'failed';
export const doorLockCommandId = 110;

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function receiptId(value: unknown) {
  if (typeof value === 'string') return value.trim() || null;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

export function controlReceipt(response: Record<string, unknown>) {
  const sources = [fields(response.data), response];
  const sendType = sources.map(data => data.sendType ?? data.sendtype).find(value => /^\d+$/.test(String(value)));
  const delivery = sendType == null ? {} : { sendType: String(sendType) };
  for (const data of sources) {
    const id = receiptId(data.msgID) ?? receiptId(data.msgId);
    if (id) return { msgId: id, regionalResult: false, ...delivery };
    const eventId = receiptId(data.eventId);
    if (eventId) return { msgId: eventId, regionalResult: true, ...delivery };
  }
  return { msgId: receiptId(response.data), regionalResult: false, ...delivery };
}

export function controlResult(response: Record<string, unknown>, numeric: boolean): ControlResult | undefined {
  const data = fields(response.data);
  const status = String(data.status ?? data.result ?? '').trim().toLowerCase();
  if (status === 'fail' || status === 'failed' || status === 'false') return 'failed';
  if (numeric) {
    const value = data.state ?? response.data;
    if (value === 0 || value === '0') return 'pending';
    const businessCodes = [response.result, response.code].filter(value => value != null);
    const accepted = businessCodes.length > 0 && businessCodes.every(code => code === 0 || code === '0' || code === 200 || code === '200');
    if (accepted && (value === 1 || value === '1')) return 'confirmed';
  }
  if (status === 'success' || status === 'true') return 'confirmed';
  if (status === 'pending') return 'pending';
}
