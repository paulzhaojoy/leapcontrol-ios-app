import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { widgetVectorSvg } from './widget-vector.mjs';

// Export the preview's theme and the Android line artwork as native resources.
const vectors = 'native/android/res/drawable';
const platform = process.argv[2];
if (!['android', 'ios', 'harmony'].includes(platform)) throw Error('未知桌面卡片平台');
const ios = platform === 'ios';
const destination = ios ? 'ios/App/LeapWidget/WidgetAssets.xcassets' : 'openharmony/entry/src/main/resources/base/media';
const info = { author: 'xcode', version: 1 };
const themes = JSON.parse(readFileSync('src/data/widgetPalette.json', 'utf8'));
const colors = Object.entries(themes).flatMap(([theme, roles]) => Object.entries(roles).map(([role, value]) =>
  ({ name: 'widget_' + role + '_' + theme, value })));
// Generate the same location illustration for both native widgets. GPS and addresses stay in the app.
if (ios || platform === 'android') {
  const roads = JSON.parse(readFileSync('src/data/roadIllustration.json', 'utf8'));
  for (const theme of ['light', 'dark']) {
    const name = 'widget_roads_' + theme;
    const paths = roads.map(road => {
      const color = road[theme];
      if (ios) return '<path d="' + road.path + '" ' + (road.width
        ? 'fill="none" stroke="' + color + '" stroke-width="' + road.width + '" stroke-linejoin="round" stroke-linecap="round"'
        : 'fill="' + color + '"') + '/>';
      return '<path android:pathData="' + road.path + '" ' + (road.width
        ? 'android:strokeColor="' + color + '" android:strokeWidth="' + road.width + '" android:strokeLineJoin="round" android:strokeLineCap="round"'
        : 'android:fillColor="' + color + '"') + '/>';
    }).join('\n');
    if (ios) {
      writeFileSync(iosImage(name, '.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="354" height="198" viewBox="0 0 354 198">' + paths + '</svg>');
    } else {
      const directory = 'android/app/src/main/res/drawable';
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'leap_' + name + '.xml'), '<vector xmlns:android="http://schemas.android.com/apk/res/android" ' +
        'android:width="354dp" android:height="198dp" android:viewportWidth="354" android:viewportHeight="198">' + paths + '</vector>');
    }
  }
}
if (platform === 'android') {
  const values = 'android/app/src/main/res/values';
  mkdirSync(values, { recursive: true });
  writeFileSync(join(values, 'leap_widget_colors.xml'), '<resources>\n' +
    colors.map(({ name, value }) => `  <color name="${name}">${value}</color>`).join('\n') + '\n</resources>\n');
  process.exit(0);
}
mkdirSync(destination, { recursive: true });
if (ios) {
  writeFileSync(join(destination, 'Contents.json'), JSON.stringify({ info }));
  for (const { name, value } of colors) {
    const folder = join(destination, name + '.colorset');
    const components = { red: '0x' + value.slice(1, 3), green: '0x' + value.slice(3, 5), blue: '0x' + value.slice(5), alpha: '1.000' };
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'Contents.json'), JSON.stringify({ info, colors: [
      { idiom: 'universal', color: { 'color-space': 'srgb', components } },
    ] }));
  }
} else {
  writeFileSync('openharmony/entry/src/main/resources/base/element/widget_colors.json', JSON.stringify({ color: colors }));
}

function iosImage(name, extension) {
  const folder = join(destination, name + '.imageset');
  mkdirSync(folder, { recursive: true });
  const filename = name + extension;
  writeFileSync(join(folder, 'Contents.json'), JSON.stringify({
    images: [{ idiom: 'universal', filename }], info,
    ...(extension === '.svg' && { properties: { 'preserves-vector-representation': true } }),
  }));
  return join(folder, filename);
}

for (const file of readdirSync(vectors).filter(name => name.startsWith('leap_widget_icon_'))) {
  const name = file.slice('leap_'.length, -4);
  const xml = readFileSync(join(vectors, file), 'utf8');
  writeFileSync(ios ? iosImage(name, '.svg') : join(destination, name + '.svg'), widgetVectorSvg(xml));
}
