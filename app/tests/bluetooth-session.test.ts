import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { before, test } from 'node:test';
import { build } from 'vite';
import type * as Session from '../src/features/account/session.ts';

let session: typeof Session;
before(async () => {
  const bundle = await build({ configFile: false, publicDir: false, logLevel: 'silent',
    build: { write: false, lib: { entry: resolve('src/features/account/session.ts'), formats: ['es'] } } });
  const code = (Array.isArray(bundle) ? bundle[0] : bundle).output[0].code;
  session = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
});

const vin = 'TEST0000000000000';
const center = 'https://fixture.leapmotor.com';
const gateway = 'https://appgateway.leapmotor.com';
const certificate = { vin, ecdhPublicKey: 'fixture-point', passwordCard: 'fixture-card',
  plainText: 'fixture-template', signResult: 'fixture-proof' };
const values = (fields: Record<string, string>) => Object.keys(fields).sort().map(k => fields[k]).join('');

test('Bluetooth enrollment falls back to a signed vehicle request, renews once and rechecks the grant', async t => {
  let refreshes = 0, exchanges = 0;
  let revokeOnRefresh = false, reject = false;
  const origins: string[] = [];
  const grants: string[][] = [];
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    let data: object;
    if (url.pathname.endsWith('/check_login_with_phone')) {
      data = { token: 'account-0', accountId: 'login', refreshToken: 'fixture-refresh' };
    } else if (url.pathname.endsWith('/getnewtoken')) {
      data = { token: 'account-' + (++refreshes) };
    } else if (url.pathname.endsWith('/account/v1/login')) {
      data = { accountId: 'service', accessToken: 'fixture.' + (++exchanges) + '.AQID',
        signParam: { r2: 'AQID', r3: 'AQID' } };
    } else if (url.pathname.endsWith('/vehicle/list')) {
      data = { sharedcars: revokeOnRefresh && refreshes === 3 ? [] : [{ carId: 'car', vin, carType: 'C10', rightList: '110', durationType: '0' }] };
    } else if (url.pathname.endsWith('/getCarRoute')) {
      data = { vin, appCenter: center };
    } else if (url.pathname.endsWith('/syncBluetoothKeys')) {
      origins.push(url.origin);
      const token = 'account-' + refreshes;
      assert.equal(headers.get('XFX-CDN-CROSS-NODE'), token);
      const form = Object.fromEntries(new URLSearchParams(String(init.body)));
      const { signStr, ...fields } = form;
      assert.equal(signStr, createHash('md5').update(values({ ...fields, token })).digest('hex').slice(8, 24));
      if (url.origin === center) {
        assert.equal(headers.has('token'), false);
        return new Response('Route Not Found', { status: 404 });
      }
      assert.equal(url.origin, gateway);
      assert.equal(headers.get('token'), 'fixture.' + exchanges + '.AQID');
      assert.equal(headers.get('userId'), 'service');
      assert.equal(headers.get('carvin'), vin);
      assert.equal(headers.get('cartype'), 'C10');
      assert.ok(headers.get('nonce'));
      const signed = Object.fromEntries(['acceptLanguage', 'channel', 'deviceId', 'deviceType', 'source', 'timestamp', 'version']
        .map(key => [key, headers.get(key)!]));
      const saved = await session.loadCloudSession();
      assert.ok(saved);
      assert.equal(headers.get('sign'), createHmac('sha256', Buffer.from(saved.car.hkdfKeyHex, 'hex'))
        .update(values({ ...signed, ...form })).digest('hex'));
      if (reject || !refreshes) return Response.json({ code: 0, result: 39, message: 'private response text' });
      data = { bluetoothKey: certificate };
    } else if (url.pathname.endsWith('/commonConfig')) {
      data = { vin, config: { 4: { mac: '123456789abc' } } };
    } else assert.fail('Unexpected fixture request');
    return Response.json({ code: 0, data });
  });

  const initial = await session.authorizeCloud('00000000000', 'fixture', 'device');
  const request = async () => session.requestBluetoothKey((await session.loadCloudSession())!, 'car', vin, controller.signal,
    'android', async vehicles => { grants.push(vehicles.map(v => v.vin)); });
  assert.equal((await request()).sharedKey, true);
  assert.deepEqual(origins, [center, gateway, center, gateway]);
  assert.equal(refreshes, 1);
  assert.deepEqual(grants, [[vin], [vin]]);
  assert.notEqual((await session.loadCloudSession())?.account.token, initial.account.token);

  reject = true;
  await assert.rejects(request, error => error instanceof Error && /HTTP 404.*业务码 39/.test(error.message)
    && !error.message.includes('private'));
  assert.equal(refreshes, 2, 'one renewal per enrollment');
  assert.equal(origins.length, 8);
  revokeOnRefresh = true;
  await assert.rejects(request, /未授权此车辆/);
  assert.equal(refreshes, 3);
  assert.deepEqual(grants.slice(-2), [[vin], []]);
  assert.equal(origins.length, 10, 'a revoked grant stops the renewed request before issuance');
});
