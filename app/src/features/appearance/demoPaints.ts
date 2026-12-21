import glacierBlue from './c10-demo.png';

// The sample palette reserves 17 slots. Use the catalog's green and gold
// samples in place of two duplicate white placeholders.
export const paints = [
  ['金属黑', '#353535'], ['天幕灰', '#14192F'], ['珍珠白', '#FFFFFF'], ['苔原灰', '#C4C4BC'], ['春芽绿', '#D2FFC6'], ['琉璃翠', '#497D70'],
  ['冰川蓝', '#ADCEE9'], ['星煜紫', '#2A1130'], ['香草白', '#FFF3D2'], ['苍松翠', '#072217'], ['云栖金', '#B8A88C'], ['松岚灰', '#7E909A'],
  ['星河银', '#D4E5ED'], ['星辉银', '#A9ABC4'], ['曦露紫', '#725972'], ['漫宇蓝', '#52678E'], ['摩卡粉', '#CBB0A7'],
] as const;

const previews = import.meta.glob<string>('./paints/*.webp', { eager: true, query: '?url', import: 'default' });
function rgb(hex: string) {
  const color = /^#[\da-f]{6}$/i.test(hex) ? hex : '#ADCEE9';
  return [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16));
}

// The offline C10 artwork covers factory colors only. Use the original higher
// resolution image for the default paint and the nearest sample for custom hues.
export function demoPaintPreview(paint?: { hex: string; name: string }) {
  if (!paint || paint.name === '冰川蓝') return glacierBlue;
  let index = paints.findIndex(([name]) => paint.name === name);
  if (index < 0) {
    const target = rgb(paint.hex);
    const distances = paints.map(([, hex]) => rgb(hex).reduce((sum, n, i) => sum + (n - target[i]) ** 2, 0));
    index = distances.indexOf(Math.min(...distances));
  }
  return previews['./paints/' + index + '.webp'] ?? glacierBlue;
}

export function paintHSV(hex: string) {
  const [r, g, b] = rgb(hex).map(n => n / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const hue = !d ? 0 : max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: Math.round(hue * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}
