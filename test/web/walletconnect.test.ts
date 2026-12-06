import type { IncomingHttpHeaders, Server } from 'node:http';
import { EventEmitter } from 'node:events';
import { brotliDecompressSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { webServer } from '../../src/web/server.js';
// @ts-expect-error browser module
import { walletConnectAdapter } from '../../src/web/app/walletconnect.js';
// @ts-expect-error browser module
import { trackReceipt, walletBatchMode } from '../../src/web/app/wallet.js';
import { profile } from './fixture.js';
import { inProcessRequest } from './in-process-http.js';

const path = '/walletconnect-provider.js';
const request = (server: Server, url: string, headers?: IncomingHttpHeaders) => inProcessRequest(server, url, 'GET', { 'x-honey-read': '1', ...headers });
const session = (methods: string[]) => ({
  topic: 'fixture-session', expiry: Date.now() / 1000 + 60,
  namespaces: { eip155: { methods, accounts: ['eip155:100:0x' + '11'.repeat(20)] } },
});
const prepare = (methods: string[], implementation: () => unknown) => {
  const raw = Object.assign(new EventEmitter(), {
    chainId: 100, session: session(methods), request: vi.fn(implementation),
    disconnect: vi.fn(async () => {}),
  });
  const stopped = vi.fn();
  return { raw, stopped, provider: walletConnectAdapter(raw, stopped) };
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('omits WalletConnect config, asset and CSP permissions when the project ID is unset', async () => {
  vi.stubEnv('HONEY_WALLETCONNECT_PROJECT_ID', undefined);
  vi.stubEnv('HONEY_APP_PUBLIC_ORIGIN', undefined);
  const server = webServer(profile, async () => ({}));
  const config = await request(server, '/api/networks');
  expect(JSON.parse(config.body.toString())).not.toHaveProperty('walletConnectProjectId');
  const page = await request(server, '/');
  expect(page.headers['Content-Security-Policy']).toContain("script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self';");
  expect(page.headers['Content-Security-Policy']).not.toContain('walletconnect.org');
  expect((await request(server, path)).status).toBe(404);
});

it('serves a compressed local provider and scopes the enabled CSP to the app document', async () => {
  vi.stubEnv('HONEY_WALLETCONNECT_PROJECT_ID', 'fixture-project');
  vi.stubEnv('HONEY_APP_PUBLIC_ORIGIN', undefined);
  const server = webServer(profile, async () => ({}));
  const config = await request(server, '/api/networks');
  expect(JSON.parse(config.body.toString()).walletConnectProjectId).toBe('fixture-project');
  expect(config.headers['Content-Security-Policy']).not.toContain('walletconnect.org');
  const page = await request(server, '/');
  expect(page.headers['Content-Security-Policy']).toBe(
    "default-src 'none'; img-src 'self' data:; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self' wss://relay.walletconnect.org https://rpc.walletconnect.org; frame-src https://verify.walletconnect.org; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  );
  const plain = await request(server, path, { 'accept-encoding': 'gzip, br;q=0' });
  const compressed = await request(server, path, { 'accept-encoding': 'gzip, br' });
  expect(plain.status).toBe(200);
  expect(plain.headers['Content-Type']).toBe('text/javascript; charset=utf-8');
  expect(plain.headers.Vary).toBe('Accept-Encoding');
  expect(plain.headers['Content-Encoding']).toBeUndefined();
  expect(compressed.headers['Content-Encoding']).toBe('br');
  expect(brotliDecompressSync(compressed.body)).toEqual(plain.body);
  expect(compressed.body.length).toBeLessThan(200_000);
});

it('falls back to separate transactions if the session lacks any batch method', async () => {
  const { raw, provider } = prepare(['wallet_getCapabilities', 'wallet_getCallsStatus'], () => ({
    '0x64': { atomic: { status: 'supported' } },
  }));
  expect(await walletBatchMode(provider, '0x' + '11'.repeat(20), 100)).toBe(false);
  expect(raw.request).not.toHaveBeenCalled();
});

it('forwards typed data only when the active chain approved the method', async () => {
  const args = { method: 'eth_signTypedData_v4', params: ['0x' + '11'.repeat(20), '{"primaryType":"AgentLink"}'] };
  const { raw, provider } = prepare(['eth_signTypedData_v4'], () => 'fixture-signature');
  expect(await provider.request(args)).toBe('fixture-signature');
  expect(raw.request).toHaveBeenCalledExactlyOnceWith(args, 300);
  raw.chainId = 10200;
  await expect(provider.request(args)).rejects.toMatchObject({ code: 4200 });
  expect(raw.request).toHaveBeenCalledOnce();
});

it('bounds an unanswered wallet confirmation and stops using that session', async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  const { raw, stopped, provider } = prepare(['eth_signTypedData_v4'], () => new Promise(() => {}));
  const request = provider.request({ method: 'eth_signTypedData_v4', params: ['0x' + '11'.repeat(20), '{}'] });
  const failed = expect(request).rejects.toThrow('WalletConnect timed out. Check your wallet before reconnecting.');
  await Promise.resolve();
  deadline.abort();
  await failed;
  expect(timeout).toHaveBeenCalledWith(300_000);
  expect(raw.request).toHaveBeenCalledOnce();
  expect(stopped).toHaveBeenCalledOnce();
  await expect(provider.request({ method: 'eth_accounts' })).rejects.toMatchObject({ code: 4900 });
});

it('ends pending receipt polling immediately when the session disconnects', async () => {
  const { raw, stopped, provider } = prepare([], () => new Promise(() => {}));
  const receipt = trackReceipt(provider, '0x' + 'aa'.repeat(32), '0x' + '11'.repeat(20), { status: vi.fn() });
  const failed = expect(receipt).rejects.toThrow('WalletConnect disconnected. Reconnect to continue.');
  await Promise.resolve();
  raw.emit('disconnect');
  await failed;
  expect(stopped).toHaveBeenCalledOnce();
});
