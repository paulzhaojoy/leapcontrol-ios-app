import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isIP } from 'node:net';

process.chdir(resolve(import.meta.dirname, '..'));
const platform = process.argv[2];
const { version, buildNumber } = JSON.parse(readFileSync('package.json', 'utf8'));
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.status !== 0) throw new Error('命令失败：' + command + ' ' + args[0]);
}
const js = (file, ...args) => run(process.execPath, [file, ...args]);
function edit(path, change) {
  const before = readFileSync(path, 'utf8'), after = change(before);
  if (after !== before) writeFileSync(path, after);
}

if (!['android', 'ios', 'harmony'].includes(platform)) throw new Error('指定 android、ios 或 harmony');
js('scripts/assets.mjs', ...((process.env.LEAPMORE_LOCAL_CAR_ASSETS === '1' || process.env.LEAPMORE_LOCAL_3D_DEMO === '1') ? ['--demo'] : []));
js('node_modules/typescript/bin/tsc', '--noEmit');
js('node_modules/vite/bin/vite.js', 'build');
if (platform !== 'harmony') js('scripts/quick-worker.mjs', platform);
const cap = 'node_modules/@capacitor/cli/bin/capacitor';
if (platform === 'android') {
  if (!existsSync('android/app')) js(cap, 'add', 'android');
  js(cap, 'sync', 'android');
  const main = 'android/app/src/main';
  cpSync('native/android', main + '/java/com/leapmore/app', {
    recursive: true, filter: source => !source.includes('/res') && !source.endsWith('.xml'),
  });
  const t03 = JSON.parse(readFileSync('src/data/cloud/t03-signals.json', 'utf8'));
  const columns = {
    names: Object.values(t03.aliases).flat(),
    telemetry: [...Object.keys(t03.aliases), ...t03.additional],
    switches: [...t03.boolean, ...t03.boolean.flatMap(key => t03.aliases[key] ?? [])],
  };
  writeFileSync(main + '/java/com/leapmore/app/T03Signals.java',
    'package com.leapmore.app;\n// Generated from t03-signals.json by native.mjs.\nfinal class T03Signals {\n' +
    Object.entries(columns).map(([name, keys]) => '    static final String ' + name + ' = ' + JSON.stringify(keys.join(' ')) + ';\n').join('') + '}\n');
  // Capacitor leaves its template package in the generated instrumentation smoke test.
  const smokeTest = 'android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java';
  if (existsSync(smokeTest)) edit(smokeTest, java => java.replace('"com.getcapacitor.app"', '"com.leapmore.app"'));
  cpSync('native/android-test', 'android/app/src/androidTest/java/com/leapmore/app', { recursive: true });
  cpSync('native/android/res', main + '/res', { recursive: true });
  js('scripts/widget-assets.mjs', 'android');
  if (existsSync('../icons/android')) cpSync('../icons/android', main + '/res', { recursive: true });
  const host = process.env.LEAPMORE_ANDROID_HA_HTTP_HOST;
  if (host && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.local$/i.test(host) &&
      !(isIP(host) === 4 && /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host))) {
    throw new Error('明文 HA 主机须为单个局域网 IPv4 或 .local 主机名。');
  }
  const domains = ['127.0.0.1', 'localhost', ...(host ? [host] : [])];
  writeFileSync(main + '/res/xml/leap_network.xml', `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="${host ? 'false' : 'true'}" />
    <domain-config cleartextTrafficPermitted="true">
        ${domains.map(domain => '<domain includeSubdomains="false">' + domain + '</domain>').join('\n        ')}
    </domain-config>
</network-security-config>
`);
  edit(main + '/AndroidManifest.xml', xml => {
    if (!xml.includes('android.permission.USE_BIOMETRIC')) {
      xml = xml.replace('</manifest>', '    <uses-permission android:name="android.permission.USE_BIOMETRIC" />\n    <uses-permission android:name="android.permission.USE_FINGERPRINT" android:maxSdkVersion="29" />\n</manifest>');
    }
    xml = xml.replace(/^[ \t]*<uses-permission android:name="android\.permission\.(ACCESS_COARSE_LOCATION|ACCESS_FINE_LOCATION|FOREGROUND_SERVICE_LOCATION)"\s*\/>\s*?\n/gm, '');
    for (const [permission, attributes] of [
      ['BLUETOOTH', ' android:maxSdkVersion="30"'],
      ['BLUETOOTH_ADMIN', ' android:maxSdkVersion="30"'],
      ['ACCESS_FINE_LOCATION', ' android:maxSdkVersion="30"'],
      ['BLUETOOTH_CONNECT', ''],
      ['BLUETOOTH_SCAN', ' android:usesPermissionFlags="neverForLocation"'],
    ]) {
      if (!xml.includes(`android.permission.${permission}"`)) {
        xml = xml.replace('</manifest>', `    <uses-permission android:name="android.permission.${permission}"${attributes} />\n</manifest>`);
      }
    }
    if (!xml.includes('android.hardware.bluetooth_le')) {
      xml = xml.replace('</manifest>', '    <uses-feature android:name="android.hardware.bluetooth_le" android:required="false" />\n</manifest>');
    }
    for (const permission of ['ACCESS_NETWORK_STATE', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_CONNECTED_DEVICE', 'FOREGROUND_SERVICE_DATA_SYNC', 'FOREGROUND_SERVICE_SPECIAL_USE', 'POST_NOTIFICATIONS', 'WAKE_LOCK']) {
      if (!xml.includes('android.permission.' + permission + '"')) {
        xml = xml.replace('</manifest>', '    <uses-permission android:name="android.permission.' + permission + '" />\n</manifest>');
      }
    }
    const service = `<service android:name=".LeapRecordingService" android:exported="false" android:foregroundServiceType="dataSync|specialUse" android:stopWithTask="false">
            <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
                android:value="User-enabled continuous vehicle trip recording using cloud-reported telemetry and a local trip journal, with an ongoing notification and stop action." />
        </service>`;
    if (xml.includes('android:name=".LeapRecordingService"')) xml = xml.replace(/<service android:name="\.LeapRecordingService"[^>]*?(?:\/>|>[\s\S]*?<\/service>)/, service);
    else xml = xml.replace('</application>', '    ' + service + '\n    </application>');
    if (!xml.includes('android:name=".VehicleKeyService"')) {
      xml = xml.replace('</application>', '    <service android:name=".VehicleKeyService" android:exported="false" android:foregroundServiceType="connectedDevice" android:stopWithTask="false" />\n    </application>');
    }
    if (!xml.includes('android:networkSecurityConfig')) xml = xml.replace('<application', '<application android:networkSecurityConfig="@xml/leap_network" android:allowBackup="false"')
      .replace(/\s+android:allowBackup="true"/, '');
    xml = xml.replace(/(<application\b[^>]*>)/, tag => tag
      .replace('android:icon="@mipmap/ic_launcher"', 'android:icon="@mipmap/ic_launcher_simple"')
      .replace('android:roundIcon="@mipmap/ic_launcher_round"', 'android:roundIcon="@mipmap/ic_launcher_simple"'));
    // Recreate both generated aliases on every sync, including pre-shortcuts projects.
    xml = xml.replace(/\s*<activity-alias android:name="\.Launcher(?:Simple|Original)"[^>]*>[\s\S]*?<\/activity-alias>/g, '');
    xml = xml.replace(/\s*<intent-filter>\s*<action android:name="android.intent.action.MAIN"\s*\/>\s*<category android:name="android.intent.category.LAUNCHER"\s*\/>\s*<\/intent-filter>/, '');
    if (!xml.includes('android:scheme="com.leapmore.app"')) xml = xml.replace('</activity>', `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="com.leapmore.app" android:host="ha-auth" />
                <data android:scheme="com.leapmore.app" android:host="widget" />
            </intent-filter>
        </activity>`);
    const aliases = [['Simple', true, 'ic_launcher_simple', 'ic_launcher_simple'], ['Original', false, 'ic_launcher', 'ic_launcher_round']];
    xml = xml.replace('</activity>', '</activity>\n\n' + aliases.map(([name, enabled, icon, round]) =>
      `        <activity-alias android:name=".Launcher${name}" android:targetActivity=".MainActivity" android:exported="true"
            android:enabled="${enabled}" android:label="@string/title_activity_main" android:icon="@mipmap/${icon}" android:roundIcon="@mipmap/${round}">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
            <meta-data android:name="android.app.shortcuts" android:resource="@xml/leap_shortcuts" />
        </activity-alias>`).join('\n'));
    if (!xml.includes('android:name=".LauncherShortcutActivity"')) {
      xml = xml.replace('</application>', `    <activity android:name=".LauncherShortcutActivity" android:exported="false"
            android:taskAffinity="" android:excludeFromRecents="true" android:theme="@android:style/Theme.NoDisplay" />
    </application>`);
    }
    if (!xml.includes('android.service.quicksettings.action.QS_TILE_PREFERENCES')) {
      xml = xml.replace('</activity>', '<intent-filter><action android:name="android.service.quicksettings.action.QS_TILE_PREFERENCES" /><category android:name="android.intent.category.DEFAULT" /></intent-filter>\n        </activity>');
    }
    for (const [service, title, icon] of [
      ['Prepare', '一键备车', 'leap_tile_prepare'], ['PrepareSecond', '一键备车 2', 'leap_tile_prepare'],
      ['ClimateOn', '开启空调', 'leap_widget_icon_fan'], ['ClimateOff', '关闭空调', 'leap_widget_icon_fan'],
      ['Cool', '极速降温', 'leap_widget_icon_fan'],
      ['Heat', '极速升温', 'leap_widget_icon_fan'],
      ['Vent', '快速除味', 'leap_widget_icon_fan'],
      ['Defrost', '风挡除霜', 'leap_widget_icon_fan'],
      ['WindowClose', '关闭车窗', 'leap_tile_window'],
      ['WindowVent', '车窗通风', 'leap_tile_window'],
      ['Lock', '锁车', 'leap_widget_icon_lock'], ['Find', '鸣笛寻车', 'leap_widget_icon_find'],
    ]) {
      const name = '.VehicleTile$' + service;
      if (xml.includes('android:name="' + name + '"')) {
        xml = xml.replace(/<service\b[^>]*>/g, tag => tag.includes('android:name="' + name + '"')
          ? tag.replace(/android:label="[^"]*"/, 'android:label="' + title + '"').replace(/android:icon="[^"]*"/, 'android:icon="@drawable/' + icon + '"') : tag);
        continue;
      }
      xml = xml.replace('</application>', `    <service android:name="${name}" android:label="${title}" android:icon="@drawable/${icon}"
            android:permission="android.permission.BIND_QUICK_SETTINGS_TILE" android:exported="true">
            <intent-filter><action android:name="android.service.quicksettings.action.QS_TILE" /></intent-filter>
        </service>\n    </application>`);
    }
    if (!xml.includes('WidgetControlActivity')) xml = xml.replace('</application>', `        <activity android:name=".WidgetControlActivity" android:exported="false" android:excludeFromRecents="true"
            android:taskAffinity="\${applicationId}.widget" android:theme="@style/Leap.WidgetControl" android:windowSoftInputMode="adjustResize" />\n    </application>`);
    if (!xml.includes('WidgetDirectReceiver')) xml = xml.replace('</application>',
      '        <receiver android:name=".WidgetDirectReceiver" android:exported="false" />\n    </application>');
    const widgets = ['Small', 'Medium', 'Large', 'WideMedium', 'WideLarge'].map((size, i) =>
      xml.includes('LeapWidget$' + size) ? '' :
      `        <receiver android:name=".LeapWidget$${size}" android:label="LeapMore ${['2×2','4×2','4×4','5×2','5×4'][i]}" android:exported="false">
            <intent-filter><action android:name="android.appwidget.action.APPWIDGET_UPDATE" /></intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/leap_widget_${size.toLowerCase()}" />
        </receiver>`).filter(Boolean);
    if (widgets.length) xml = xml.replace('</application>', widgets.join('\n') + '\n    </application>');
    xml = xml.replace(/<activity\b[^>]*>/g, tag => /android:name="\.(?:MainActivity|WidgetControlActivity)"/.test(tag)
      ? tag.replace(/\s+android:screenOrientation="[^"]*"/g, '').replace('<activity', '<activity android:screenOrientation="portrait"') : tag);
    const orientationProperty = 'android.window.PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY';
    if (!xml.includes(orientationProperty)) xml = xml.replace('</application>', '    <property android:name="' + orientationProperty + '" android:value="true" />\n    </application>');
    return xml;
  });
  edit('android/app/build.gradle', source => {
    const gradle = source.replace(/versionName\s+"[^"]+"/, `versionName "${version}"`)
      .replace(/versionCode\s+\d+/, `versionCode ${buildNumber}`);
    const dependency = '    implementation "org.bouncycastle:bcprov-jdk18on:1.87"';
    return gradle.includes('org.bouncycastle:bcprov-jdk18on:')
      ? gradle.replace(/^[\t ]*implementation ["']org\.bouncycastle:bcprov-jdk18on:[^"']+["']/m, dependency)
      : gradle.replace(/^dependencies \{/m, 'dependencies {\n' + dependency);
  });
} else if (platform === 'ios') {
  if (!existsSync('ios/App')) js(cap, 'add', 'ios', '--packagemanager', 'SPM');
  js(cap, 'sync', 'ios');
  js('scripts/widget-assets.mjs', 'ios');
  run('ruby', ['scripts/ios-project.rb']);
} else {
  const hionic = 'node_modules/hionic/bin/hcap';
  if (!existsSync('openharmony/entry')) js(hionic, 'platform', 'add', 'openharmony');
  // hcap overlays dist on its native bridge. Replace the Vite asset directories to drop stale bundles and demo models.
  for (const folder of ['assets', 'viewer', 'car3d-demo', 'native']) {
    rmSync('openharmony/entry/src/main/resources/rawfile/www/' + folder, { recursive: true, force: true });
  }
  js(hionic, 'copy', 'openharmony');
  js('scripts/quick-worker.mjs', platform);
  js('scripts/widget-assets.mjs', 'harmony');
  js('scripts/harmony-project.mjs');
}
