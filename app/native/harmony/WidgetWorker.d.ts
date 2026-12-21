export interface WidgetHost {
  input(): string;
  vault(key: string): string | null;
  session(previous: string, next: string): Promise<boolean>;
  http(request: string): Promise<string>;
  finish(message: string, effect: string): void;
  digest(data: Uint8Array): Promise<Uint8Array>;
  sign(key: Uint8Array, data: Uint8Array): Promise<Uint8Array>;
  encrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array>;
  random(size: number): Uint8Array;
  encode(value: string): Uint8Array;
  toBase64(data: Uint8Array): string;
  fromBase64(value: string): Uint8Array;
}
export function runWidget(action: string, target: string, host: WidgetHost): Promise<void>;
