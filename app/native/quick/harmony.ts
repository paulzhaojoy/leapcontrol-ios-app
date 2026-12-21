import { run, type QuickHost } from './worker';

interface HarmonyWidgetHost extends QuickHost {
  digest(data: Uint8Array): Promise<Uint8Array>;
  sign(key: Uint8Array, data: Uint8Array): Promise<Uint8Array>;
  encrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array>;
  random(size: number): Uint8Array;
  encode(value: string): Uint8Array;
  toBase64(data: Uint8Array): string;
  fromBase64(value: string): Uint8Array;
}
declare let widgetHost: HarmonyWidgetHost | undefined;
declare let widgetEnvironment: ReturnType<typeof environment> | undefined;

function environment(host: HarmonyWidgetHost) {
  return {
    TextEncoder: class { encode(value: string) { return host.encode(value); } },
    btoa: (value: string) => host.toBase64(Uint8Array.from(value, char => char.charCodeAt(0))),
    atob: (value: string) => String.fromCharCode(...host.fromBase64(value)),
    crypto: {
      getRandomValues(value: ArrayBufferView) {
        new Uint8Array(value.buffer, value.byteOffset, value.byteLength).set(host.random(value.byteLength));
        return value;
      },
      subtle: {
        importKey: async (_: string, key: ArrayBuffer) => new Uint8Array(key),
        digest: async (_: string, data: Uint8Array) => (await host.digest(data)).buffer,
        sign: async (_: string, key: Uint8Array, data: Uint8Array) => (await host.sign(key, data)).buffer,
        encrypt: async (options: { iv: Uint8Array }, key: Uint8Array, data: Uint8Array) =>
          (await host.encrypt(key, options.iv, data)).buffer,
      },
    },
  };
}

export async function runWidget(action: string, target: string, host: HarmonyWidgetHost) {
  if (widgetHost) { host.finish('桌面卡片正在控车', ''); return; }
  widgetHost = host;
  widgetEnvironment = environment(host);
  try { await run(action, target); }
  finally {
    widgetHost = undefined;
    widgetEnvironment = undefined;
  }
}
