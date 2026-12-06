import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { stringToHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { syntheticDeployment } from './approved-fixture.js';
import { ContentStore, StoreCapacity } from '../../src/web/content-store.js';
import { proxyClient, PublicRequests } from '../../src/web/public-requests.js';
import { listen, webServer, type Runner } from '../../src/web/server.js';
import * as signing from '@1hive/honey-sdk/web/shared-policy';
import { ChainStandingSource } from '../../src/web/standing.js';
import { VotePolicy } from '@1hive/honey-sdk/web/vote-policy';
import * as registry from '@1hive/honey-sdk/verified-human';
import { actor, profile } from './fixture.js';

vi.mock('@1hive/honey-sdk/web/shared-policy', { spy: true });
vi.mock('@1hive/honey-sdk/verified-human', { spy: true });

const origin = 'https://preview.invalid';
const rpc = 'https://not-a-real-rpc.invalid/credential-marker';
const dirs: string[] = [];
const servers: ReturnType<typeof webServer>[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(scratchRoot(), 'honey-public-'));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function start(run: Runner = async () => ({})) {
  vi.stubEnv('GNOSIS_RPC_URL', rpc);
  vi.stubEnv('HONEY_APP_PUBLIC_ORIGIN', origin);
  const isolated = syntheticDeployment(rpc, run);
  const server = webServer(profile, run, 'profile', 2000, isolated, { dataDir: scratch() });
  servers.push(server);
  const base = await listen(server, 0);
  const send = (path: string, body?: object, extra: Record<string, string> = {}) =>
    new Promise<Response>((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = httpRequest(base + path, {
        method: payload === undefined ? 'GET' : 'POST',
        headers: { host: new URL(origin).host, 'x-honey-read': '1', ...payload && {
          origin, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload)
        }, ...extra }
      }, res => {
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value !== undefined) headers.set(key, String(value));
        }
        let text = '';
        res.setEncoding('utf8').on('data', chunk => { text += chunk; });
        res.on('end', () => resolve(new Response(text, { status:res.statusCode!, headers })));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end(payload);
    });
  return Object.assign(send, { base });
}

it('keeps proxy requests inside the configured origin and keeps synthetic content out of deployment mode', async () => {
  const request = await start();
  const allowed = await request('/api/context', undefined, { origin, 'sec-fetch-site': 'same-origin' });
  expect(allowed.status).toBe(200);
  expect(allowed.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  expect(allowed.headers.get('x-frame-options')).toBe('DENY');
  expect(allowed.headers.get('x-content-type-options')).toBe('nosniff');
  expect(allowed.headers.get('referrer-policy')).toBe('no-referrer');
  expect(allowed.headers.get('permissions-policy')).toContain('camera=()');
  for (const headers of [{host:'localhost'}, {origin:'https://foreign.invalid'}, {origin:'null'}, {'sec-fetch-site':'same-site'}, {'sec-fetch-site':'cross-site'}, {'x-forwarded-for':'192.0.2.1, 192.0.2.2'}]) {
    expect((await request('/api/context', undefined, headers as Record<string,string>)).status).toBe(403);
  }
  const link = {'sec-fetch-site':'cross-site', 'sec-fetch-mode':'navigate', 'sec-fetch-dest':'document'};
  expect((await request('/', undefined, link)).status).toBe(200);
  expect((await request('/', undefined, {...link, 'sec-fetch-site':'same-site'})).status).toBe(200);
  expect((await request('/api/context', undefined, link)).status).toBe(403);
  expect((await request('/app.js', undefined, {...link, 'sec-fetch-mode':'no-cors', 'sec-fetch-dest':'script'})).status).toBe(403);
  expect((await request('/', undefined, {...link, 'sec-fetch-dest':'iframe'})).status).toBe(403);
  for (const path of ['/api/social', '/api/wiki', '/api/social/attest-preview', '/api/wiki/join-preview']) {
    const body = path.endsWith('preview') ? {} : undefined;
    expect((await request(path, body)).status).toBe(403);
  }
  expect(await (await request('/api/identity-actors')).json()).toEqual({ actors: null });
  expect(await (await request('/api/networks')).json()).toMatchObject({ publicOrigin: origin });
  expect(await (await request('/api/signing-binding')).json()).not.toHaveProperty('rpcUrl');
});

it('only consumes a single forwarded IP from a loopback socket', () => {
  const client = (remoteAddress: string, forwarded?: string) => proxyClient(remoteAddress, forwarded);
  expect(client('192.0.2.1', '127.0.0.1')).toBeUndefined();
  expect(client('127.0.0.1')).toBe('127.0.0.1');
  expect(client('127.0.0.1', '::ffff:192.0.2.1')).toBe('192.0.2.1');
  expect(client('::1', '2001:0DB8:0:0::1')).toBe('[2001:db8::1]');
  expect(client('127.0.0.1', 'fe80::1%test')).toBeUndefined();
});

it('limits all public request classes independently of X-Honey-Client and refills per IP', async () => {
  const request = await start();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(120_000);
  const forwarded = { 'x-forwarded-for': '192.0.2.1' };
  for (let i = 0; i < 40; i++) expect((await request('/api/auth/sign-in', {}, forwarded)).status).toBe(400);
  expect((await request('/api/auth/challenge', { address: actor }, forwarded)).status).toBe(429);
  const paths = ['/api/write/post', '/api/write/reply', '/api/write/vote', '/api/write/profile', '/api/write/draft', '/api/links/create', '/api/signing-receipt'];
  for (let i = 0; i < 60; i++) expect((await request(paths[i % paths.length]!, {}, forwarded)).status).not.toBe(429);
  for (const path of paths) expect((await request(path, {}, { ...forwarded, 'x-honey-client': 'a'.repeat(32) })).status).toBe(429);
  for (let i = 0; i < 240; i++) expect((await request('/api/proposals/2', undefined, forwarded)).status).toBe(200);
  const limited = await request('/api/preview/proposal', {}, forwarded);
  expect(limited.status).toBe(429);
  expect(limited.headers.get('retry-after')).toBe('60');
  expect((await request('/api/auth/challenge', { address: actor }, {'x-forwarded-for':'192.0.2.2'})).status).toBe(200);
  clock.mockReturnValue(122_000);
  expect((await request('/api/auth/challenge', { address: actor }, forwarded)).status).toBe(200);
  const budget = new PublicRequests();
  for (let i = 0; i < 4096; i++) expect(budget.allow(String(i), 'read', 0)).toBe(true);
  expect(budget.allow('overflow', 'read', 0)).toBe(false);
  expect(budget.allow('overflow', 'read', 60_000)).toBe(true);
});

it('reserves public concurrency before dispatch and releases it when the underlying handler settles', async () => {
  vi.stubEnv('HONEY_WEB_MAX_INFLIGHT', '2');
  vi.stubEnv('HONEY_WEB_MAX_CLIENT_INFLIGHT', '1');
  let release!: () => void, entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const request = await start(async () => { entered(); await held; return {}; });
  const first = request('/api/proposals/2', undefined, {'x-forwarded-for':'192.0.2.1'});
  try {
    await started;
    expect((await request('/api/forum', undefined, {'x-forwarded-for':'192.0.2.1', 'x-honey-client':'b'.repeat(32)})).status).toBe(429);
    expect((await request('/api/forum', undefined, {'x-forwarded-for':'192.0.2.2'})).status).toBe(200);
  } finally { release(); }
  expect((await first).status).toBe(200);
  expect((await request('/api/forum', undefined, {'x-forwarded-for':'192.0.2.1'})).status).toBe(200);
});

it('sets and clears a Secure, host-only cookie, expires sessions and avoids returning raw errors', async () => {
  const request = await start(async () => { throw new Error(rpc + ' /private/stack'); });
  const account = privateKeyToAccount(generatePrivateKey());
  const signIn = async () => {
    const { nonce, message } = await (await request('/api/auth/challenge', {address: account.address})).json();
    const signature = await account.signMessage({ message });
    return request('/api/auth/sign-in', { nonce, signature });
  };
  const response = await signIn();
  expect(response.status).toBe(200);
  const header = response.headers.get('set-cookie')!;
  expect(header).toMatch(/^honey_session=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200; Secure$/);
  const cookie = header.split(';')[0]!;
  expect(await (await request('/api/auth/session', undefined, {cookie})).json()).toEqual({account:account.address});
  const out = await request('/api/auth/sign-out', {}, {cookie});
  expect(out.headers.get('set-cookie')).toMatch(/^honey_session=;.*Max-Age=0; Secure$/);
  expect(await (await request('/api/auth/session', undefined, {cookie})).json()).toEqual({account:null});
  const expiring = (await signIn()).headers.get('set-cookie')!.split(';')[0]!;
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 43_200_001);
  expect(await (await request('/api/auth/session', undefined, {cookie:expiring})).json()).toEqual({account:null});
  const error = await request('/api/proposals/2');
  expect(error.status).toBe(502);
  expect(await error.text()).not.toMatch(/credential-marker|private\/stack/);
});

it('answers oversized POST headers immediately and closes a connection with an unfinished body', async () => {
  const { base } = await start();
  const response = await new Promise<{status?:number; connection?:string}>((resolve, reject) => {
    const req = httpRequest(base + '/api/write/page-edit', {
      method:'POST',
      headers: {host:new URL(origin).host, origin, 'x-honey-read':'1', 'content-type':'application/json', 'content-length':'100001'}
    }, res => {
      res.resume();
      res.on('end', () => {
        req.destroy();
        resolve({status:res.statusCode!, connection:res.headers.connection!});
      });
    });
    req.on('error', reject);
    req.flushHeaders();
  });
  expect(response).toEqual({status:413,connection:'close'});
});

it('charges receipt-triggered publication against the draft author across client IPs', async () => {
  const request = await start();
  const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const account = privateKeyToAccount(generatePrivateKey());
  const {nonce,message} = await (await request('/api/auth/challenge', {address:account.address})).json();
  const signature = await account.signMessage({message});
  const session = await request('/api/auth/sign-in', {nonce,signature});
  const cookie = session.headers.get('set-cookie')!.split(';')[0]!;
  let link = '';
  for (let i = 0; i < 30; i++) {
    const draft = await request('/api/write/proposal-post', {title:'Draft '+i,body:'Shared text',account:account.address}, {cookie});
    expect(draft.status).toBe(200);
    if (i === 0) link = (await draft.json()).url;
  }
  const hash = `0x${'a'.repeat(64)}` as const;
  vi.spyOn(signing, 'checkWebReceipt').mockResolvedValue({status:'success',hash,blockNumber:'420',proposalId:'2'});
  const input = {from:account.address,hash,intent:{kind:'conviction.addSignalingProposal',title:'Draft 0',link:stringToHex(link)}};
  const newClient = {'x-forwarded-for':'192.0.2.2'};
  expect((await request('/api/signing-receipt',input,newClient)).status).toBe(429);
  expect((await (await request('/api/forum')).json()).rows).toEqual([]);
  clock.mockReturnValue(now+60_001);
  expect((await request('/api/signing-receipt',input,newClient)).status).toBe(200);
  expect((await (await request('/api/forum')).json()).rows).toMatchObject([{title:'Draft 0',author:account.address}]);
});

it('suppresses raw startup diagnostics in public mode', () => {
  const missing = join(scratch(), 'sensitive-name.json');
  let diagnostic = '';
  try {
    execFileSync(process.execPath, ['bin/honey-web.mjs', '--manifest', missing, '--rpc-url', rpc], {
      env: { ...process.env, HONEY_APP_PUBLIC_ORIGIN: origin }, stdio: 'pipe'
    });
  } catch (error) { diagnostic = String((error as {stderr:Buffer}).stderr); }
  expect(diagnostic).toContain('Deployment verification failed. Writes are disabled.');
  expect(diagnostic).not.toContain(missing);
});

it('refuses a growing oversized snapshot atomically while preserving older snapshots', () => {
  const dir = scratch();
  const store = new ContentStore(dir, 'empty', 4096);
  store.state.profiles[actor] = {displayName:'Before', bio:''};
  store.save();
  const original = readFileSync(store.path, 'utf8');
  store.state.profiles[actor]!.bio = 'é'.repeat(3000);
  expect(() => store.save()).toThrow(StoreCapacity);
  expect(store.state.profiles[actor]!.bio).toBe('');
  expect(readFileSync(store.path, 'utf8')).toBe(original);
  const existing = new ContentStore(dir, 'empty', 1);
  existing.state.profiles[actor]!.displayName = 'New';
  expect(() => existing.save()).not.toThrow();
  expect(new ContentStore(dir, 'empty').state.profiles[actor]!.displayName).toBe('New');
});

it('coalesces standing reads while preserving fresh vote scores, expiry and failure retries', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000);
  const verify = vi.spyOn(registry, 'verifiedHuman').mockResolvedValue(true);
  const policy = new VotePolicy(new ChainStandingSource(rpc, actor, 100));
  const fresh = (verified: boolean) => new VotePolicy({attested:()=>verified, standing:()=>verified ? 'good' : 'none'}).score([actor], []);
  const first = await Promise.all([policy.score([actor], []), policy.score([actor], [])]);
  expect(first).toEqual([await fresh(true), await fresh(true)]);
  expect(verify).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(105_001);
  verify.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(false);
  await expect(policy.score([actor], [])).rejects.toThrow('Standing unavailable');
  expect(await policy.score([actor], [])).toEqual(await fresh(false));
  expect(verify).toHaveBeenCalledTimes(3);
});
