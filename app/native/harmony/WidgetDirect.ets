import { common } from '@kit.AbilityKit';
import { util, url } from '@kit.ArkTS';
import { preferences } from '@kit.ArkData';
import { screenLock } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { formProvider } from '@kit.FormKit';
import { rcp } from '@kit.RemoteCommunicationKit';
import { Vault, VehicleSummary, widgetData, widgetPrefs, widgetSummary } from '../plugins/LeapNative';
import { runWidget, WidgetHost } from './WidgetWorker';

interface WidgetTap { slot: string; command: string; target: string; }
interface WidgetEntry { id: string; preset: boolean; widgetAction: string; }
interface RequestOptions { url: string; method: string; headers: rcp.RequestHeaders; body?: string; timeout: number; }
interface HttpResult { status: number; body: string; }
interface WidgetEffect { next: string; summary: VehicleSummary; }
const encoder = new util.TextEncoder();
const decoder = util.TextDecoder.create('utf-8');
const base64 = new util.Base64Helper();
const sessionKey = 'leapmotor-session';
let running = false;

async function digest(data: Uint8Array): Promise<Uint8Array> {
  const hash = cryptoFramework.createMd('SHA256');
  await hash.update({ data: data });
  return (await hash.digest()).data;
}
async function sign(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const mac = cryptoFramework.createMac('SHA256');
  const secret = await cryptoFramework.createSymKeyGenerator('HMAC').convertKey({ data: key });
  await mac.init(secret);
  await mac.update({ data: data });
  return (await mac.doFinal()).data;
}
async function encrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const secret = await cryptoFramework.createSymKeyGenerator('AES128').convertKey({ data: key });
  const cipher = cryptoFramework.createCipher('AES128|CBC|PKCS7');
  const params: cryptoFramework.IvParamsSpec = { algName: 'IvParamsSpec', iv: { data: iv } };
  await cipher.init(cryptoFramework.CryptoMode.ENCRYPT_MODE, secret, params);
  return (await cipher.doFinal({ data: data })).data;
}

function freshPrefs(context: common.Context): preferences.Preferences {
  preferences.removePreferencesFromCacheSync(context, 'leapmore_widget');
  return widgetPrefs(context);
}
function matches(prefs: preferences.Preferences, formId: string, tap: WidgetTap): boolean {
  const age = Date.now() - (prefs.getSync('updated', 0) as number);
  if (!prefs.hasSync('widget-' + formId) || age < 0 || age > 900_000) return false;
  const snapshot = widgetSummary(prefs);
  return snapshot.directTarget === tap.target && snapshot.directActions?.[tap.slot] === tap.command;
}
async function send(raw: string, remaining: number): Promise<string> {
  if (remaining <= 0) return '';
  const req = JSON.parse(raw) as RequestOptions;
  const address = url.URL.parseURL(req.url);
  if (address.protocol !== 'https:' || address.username || address.password || address.port ||
      !/\.(leapmotor\.com|leapmotor\.cn)$/.test(address.hostname) || !['GET', 'POST'].includes(req.method)) return '';
  const timeout = Math.min(req.timeout, remaining);
  const transport = rcp.createSession({ requestConfiguration: { transfer: { autoRedirect: false,
    timeout: { connectMs: timeout, transferMs: timeout } } } });
  try {
    const response = await transport.fetch(new rcp.Request(req.url, req.method as rcp.HttpMethod, req.headers, req.body || undefined));
    const result: HttpResult = { status: response.statusCode, body: response.body && response.body.byteLength <= 2_000_000 ?
      decoder.decodeToString(new Uint8Array(response.body)) : '' };
    return JSON.stringify(result);
  } finally { transport.close(); }
}

async function updateCards(context: common.FormExtensionContext, formId: string, tap: WidgetTap, at: number,
  message: string, effect: string): Promise<void> {
  const prefs = freshPrefs(context);
  if (at !== prefs.getSync('updated', 0) || !matches(prefs, formId, tap)) return;
  const next = widgetSummary(prefs);
  next.directFeedback = message;
  if (effect) {
    const change = JSON.parse(effect) as WidgetEffect;
    next.locked = change.summary.locked ?? next.locked;
    next.lockAction = change.summary.lockAction ?? next.lockAction;
    next.climateOn = change.summary.climateOn ?? next.climateOn;
    next.trunkOpen = change.summary.trunkOpen ?? next.trunkOpen;
    if (next.directActions) next.directActions[tap.slot] = change.next;
  }
  prefs.putSync('direct-result', JSON.stringify(next));
  prefs.putSync('direct-result-at', at);
  await prefs.flush();
  await Promise.all(Object.keys(prefs.getAllSync()).filter(key => key.startsWith('widget-')).map(key =>
    formProvider.updateForm(key.substring(7), widgetData(prefs, prefs.getSync(key, 2) as number, context.config.colorMode)).catch(() => {})));
}

export async function handleWidgetTap(context: common.FormExtensionContext, formId: string, message: string): Promise<void> {
  if (running) return;
  running = true;
  try {
    const deadline = Date.now() + 8_000;
    const tap = JSON.parse(message) as WidgetTap;
    if (typeof tap.command !== 'string' || !tap.command.startsWith('widget-') || typeof tap.target !== 'string' ||
        !['lock', 'climate', 'trunk', 'find'].includes(tap.slot)) return;
    const prefs = freshPrefs(context);
    if (!matches(prefs, formId, tap)) return;
    const at = prefs.getSync('updated', 0) as number;
    const target = JSON.parse(tap.target) as string[];
    if (target.length !== 3 || !target[0].startsWith('cloud:')) return;
    const scope = JSON.stringify([target[0].slice(6), target[2].toUpperCase()]);
    const hash = await digest(encoder.encodeInto(scope));
    const pinKey = 'widget-control:pin:' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    const vault = new Vault(context);
    if (await screenLock.isScreenLocked()) return;
    let session = (await vault.get(sessionKey)) ?? '';
    const pin = await vault.get(pinKey);
    const identityHash = await digest(encoder.encodeInto(target[0].slice(6) + '\n' + target[2].trim().toUpperCase()));
    const identityKey = 'state-identity:' + Array.from(identityHash, byte => byte.toString(16).padStart(2, '0')).join('');
    const readIdentity = await vault.get(identityKey);
    const entry: WidgetEntry = { id: tap.target, preset: false, widgetAction: tap.command };
    const input = JSON.stringify(entry);
    let result = '桌面控车结束，请查看车况';
    let effect = '';
    const valid = async (): Promise<boolean> => Date.now() < deadline && matches(freshPrefs(context), formId, tap) &&
      !await screenLock.isScreenLocked() && pin === await vault.get(pinKey) && session === (await vault.get(sessionKey) ?? '');
    const host: WidgetHost = {
      input: () => Date.now() < deadline ? input : '',
      vault: (key) => key === sessionKey ? session : key === pinKey ? pin ?? null : key === identityKey ? readIdentity ?? null : null,
      session: async (previous, next) => {
        if (!await valid()) { session = ''; return false; }
        const changed = await vault.replaceSession(previous, next);
        session = changed ? next : (await vault.get(sessionKey)) ?? '';
        return changed;
      },
      http: async (req) => await valid() ? send(req, deadline - Date.now()) : '',
      finish: (text, change) => { result = text; effect = change; },
      digest: digest, sign: sign, encrypt: encrypt,
      random: (size) => cryptoFramework.createRandom().generateRandomSync(size).data,
      encode: (value) => encoder.encodeInto(value),
      toBase64: (data) => base64.encodeToStringSync(data),
      fromBase64: (value) => base64.decodeSync(value),
    };
    await runWidget(tap.command, tap.target, host);
    await updateCards(context, formId, tap, at, result, effect);
  } catch {
    // The form stays usable if the platform has ended this extension event.
  } finally { running = false; }
}
