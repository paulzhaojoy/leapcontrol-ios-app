export function marketFamily(carType?: string, model?: string) {
  for (const name of [carType, model]) {
    const family = name?.match(/(?:^|[^A-Z0-9])(?:20\d{2})?([ABCDT]\d{2}|S01|LAFA\s*5)(?=$|[^A-Z0-9])/i)?.[1].toUpperCase().replace(/\s/g, '');
    if (family) return family === 'B05' || family === 'LAFA5' ? 'Lafa5' : family;
  }
  return carType?.trim() || model?.trim() || '';
}
export function modelYear(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value !== 'number' && typeof value !== 'string') continue;
    const text = String(value).trim();
    const year = text.match(/(?:^|\D)(20\d{2})(?!\d)/)?.[1] ?? text.match(/^(\d{2})(?:\s*款)?$/)?.[1];
    if (year) return year.length === 2 ? 2000 + Number(year) : Number(year);
  }
}

export function pictureUrls(...payloads: Record<string, unknown>[]): string[] {
  const urls = new Set<string>();
  for (const payload of payloads) {
    for (const field of ['shareBindUrl', 'url', 'imageUrl', 'picUrl', 'carPic']) {
      const value = payload[field];
      if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) continue;
      try {
        const url = new URL(value.trim());
        if (!url.username && !url.password) urls.add(value.trim().replace(/^http:/i, 'https:'));
      } catch { /* An invalid field can coexist with a usable image URL. */ }
    }
  }
  return [...urls];
}

export type PictureSource = 'auto' | 'market';
export function vehiclePicture(source: PictureSource, urls: readonly string[], market: string | undefined, sample: string | undefined, failed: readonly string[]) {
  if (source === 'market') return market && !failed.includes(market) ? ['market', market] as const : undefined;
  const vin = urls.find(url => !failed.includes(url));
  if (vin) return ['vin', vin] as const;
  if (sample && !failed.includes(sample)) return ['local', sample] as const;
}
