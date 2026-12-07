import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { stringToHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { syntheticAddresses, syntheticDeployment } from './approved-fixture.js';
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

async function start(run: Runner = async () => ({}), dataDir = scratch()) {
  vi.stubEnv('GNOSIS_RPC_URL', rpc);
  vi.stubEnv('HONEY_APP_PUBLIC_ORIGIN', origin);
  const isolated = syntheticDeployment(rpc, run);
  const server = webServer(profile, run, 'profile', 2000, isolated, { dataDir });
  servers.push(server);
  const base = await listen(server, 0);
  const send = (path: string, body?: object, extra: Record<string, string> = {}, includeReadHeader = true) =>
    new Promise<Response>((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = httpRequest(base + path, {
        method: payload === undefined ? 'GET' : 'POST',
        headers: { host: new URL(origin).host, ...(includeReadHeader && { 'x-honey-read': '1' }), ...payload && {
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

it('publishes agent discovery without a header and exercises every documented API path on a deployment', async () => {
  const dir = scratch();
  const store = new ContentStore(join(dir, 'chain-100-' + syntheticAddresses.registry.toLowerCase()), 'empty');
  const slug = 'getting-started';
  store.state.wikiPages = { [slug]: {
    slug, topic: 'community', title: 'Synthetic guide',
    revisions: [{ revision: 1, text: 'Synthetic wiki page.', author: actor, agent: false, summary: 'First version', createdAt: 1 }],
  } };
  store.state.social.posts.push({
    id: '11111111-1111-4111-8111-111111111111', title: 'Synthetic post', author: actor, createdAt: 1,
    kind: 'self', body: 'Synthetic forum post.', votes: 0, voted: false, replies: [], revisions: [],
  });
  store.save();
  const request = await start(async query => {
    if (query.op === 'list' && query.area === 'proposals') return { rows: [{ id: '2' }] };
    if (query.op === 'detail' && query.kind === 'proposals' && query.id === '2') return { id: '2' };
    throw Error('Unexpected synthetic query');
  }, dir);
  const guide = await request('/llms.txt', undefined, {}, false);
  const page = await request('/', undefined, {}, false);
  expect(guide.status).toBe(200);
  expect(guide.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  for (const [name, value] of page.headers) {
    if (/^(content-security-policy|cache-control|x-|cross-origin-|referrer-policy|permissions-policy)/.test(name)) {
      expect(guide.headers.get(name)).toBe(value);
    }
  }
  const html = await page.text();
  expect(html).toContain('<link rel="alternate" type="text/plain" href="/llms.txt" title="For agents">');
  expect(html).toContain('<noscript><p>Honey needs JavaScript in a browser. Agents and scripts: read <a href="/llms.txt">/llms.txt</a>.</p></noscript>');
  const text = await guide.text();
  expect(text).not.toMatch(/127\.0\.0\.1|\/api\/(social|wiki)\b/);
  const paths = [...new Set(text.match(/\/api\/[a-z0-9/?=&-]+/g) ?? [])];
  expect(paths).toHaveLength(7);
  for (const path of paths) {
    expect(text).toContain(`'${origin}${path}'`);
    const response = await request(path, undefined, {}, path === '/api/write/post');
    expect(response.status, path).toBe(path === '/api/write/post' ? 403 : 200);
    expect(await response.text(), path).not.toContain('Unknown route.');
  }
  expect(text.match(/^curl '/gm)).toHaveLength(6);
});

it('uses the local request origin for agent discovery when no public origin is configured', async () => {
  vi.stubEnv('HONEY_APP_PUBLIC_ORIGIN', undefined);
  const server = webServer(profile, async () => ({}), 'fixture');
  servers.push(server);
  const base = await listen(server, 0);
  const guide = await fetch(base + '/llms.txt');
  expect(guide.status).toBe(200);
  expect(await guide.text()).toContain(`'${base}/api/proposals'`);
});

it('advertises agent discovery on missing read headers and preserves other refusals', async () => {
  const request = await start();
  const missingHeader = await request('/api/networks', undefined, {}, false);
  expect(missingHeader.status).toBe(403);
  expect(await missingHeader.json()).toEqual({
    error: { code: 'forbidden', message: 'Add the header x-honey-read: 1. See /llms.txt.' },
  });
  for (const refused of [
    await request('/api/proposals', undefined, { origin: 'https://foreign.invalid' }, false),
    await request('/api/proposals', undefined, { 'x-honey-read': '0' }),
    await request('/api/write/post', {}, {}, false),
  ]) {
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: { code: 'forbidden', message: 'This request is outside the configured Honey origin or unavailable here.' },
    });
  }
});

it('serves public reads without the read header, anonymously and inside the same origin and budget rules', async () => {
  const request = await start(async query => {
    if (query.op === 'list' && query.area === 'proposals') return { rows: [] };
    if (query.op === 'detail' && query.kind === 'proposals' && query.id === '2') return { id: '2' };
    throw Error('Unexpected synthetic query');
  });
  const account = privateKeyToAccount(generatePrivateKey());
  const { nonce, message } = await (await request('/api/auth/challenge', { address: account.address })).json();
  const signedIn = await request('/api/auth/sign-in', { nonce, signature: await account.signMessage({ message }) });
  const cookie = signedIn.headers.get('set-cookie')!.split(';')[0]!;
  expect(await (await request('/api/community-wiki', undefined, { cookie })).json()).toMatchObject({ account: account.address });
  for (const path of ['/api/forum', '/api/community-wiki']) {
    const response = await request(path, undefined, { cookie, 'sec-fetch-site': 'none' }, false);
    expect(response.status, path).toBe(200);
    expect(await response.json(), path).toMatchObject({ account: null });
  }
  for (const path of ['/api/proposals', '/api/proposals/2']) {
    expect((await request(path, undefined, { cookie }, false)).status, path).toBe(200);
  }
  for (const path of ['/api/networks', '/api/auth/session', '/api/votes', '/api/proposals/abc', '/api/forum/x', '/api/community-profile']) {
    const refused = await request(path, undefined, { cookie }, false);
    expect(refused.status, path).toBe(403);
    expect(await refused.json(), path).toEqual({
      error: { code: 'forbidden', message: 'Add the header x-honey-read: 1. See /llms.txt.' },
    });
  }
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'https://foreign.invalid' },
    { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }]) {
    expect((await request('/api/forum', undefined, headers as Record<string, string>, false)).status).toBe(403);
  }
  expect((await request('/api/forum', {}, {}, false)).status).toBe(403);
  vi.spyOn(Date, 'now').mockReturnValue(120_000);
  const forwarded = { 'x-forwarded-for': '192.0.2.9' };
  for (let i = 0; i < 240; i++) expect((await request('/api/proposals/2', undefined, forwarded, false)).status).toBe(200);
  expect((await request('/api/forum', undefined, forwarded, false)).status).toBe(429);
});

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

it('only prepares a simulated Conviction Voting cancellation for a valid same-origin request', async () => {
  const request = await start();
  const path = '/api/preview/conviction-cancel';
  const body = {id:'7', account:actor};
  const intent = {kind:'conviction.cancel', proposalId:'7'} as const;
  const checked = {
    deployment:'test-dao', from:actor, to:syntheticAddresses.conviction, data:'0x01', value:'0',
    contract:'ConvictionVoting', method:'cancelProposal', intent,
    simulation:{status:'success', blockNumber:'42', blockHash:`0x${'ab'.repeat(32)}`, gas:'42000'},
  } as const;
  const check = vi.spyOn(signing, 'checkWebIntent').mockResolvedValueOnce(checked)
    .mockRejectedValueOnce(Error('Synthetic revert with private RPC diagnostics'));
  expect((await request(path, body, {origin:'https://wrong.invalid'})).status).toBe(403);
  expect((await request(path, {...body, data:'0x01'})).status).toBe(400);
  expect((await request(path, {...body, id:'1'})).status).toBe(422);
  expect(check).not.toHaveBeenCalled();
  const preview = await request(path, body);
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({tx:{
    chainId:100, from:actor, to:syntheticAddresses.conviction, intent, simulation:checked.simulation,
  }});
  expect(check).toHaveBeenCalledWith(expect.objectContaining({
    deployment:expect.objectContaining({contracts:expect.objectContaining({
      ConvictionVoting:expect.objectContaining({address:syntheticAddresses.conviction}),
    })}),
  }), actor, intent);
  const refused = await request(path, body);
  expect(refused.status).toBe(422);
  expect(await refused.json()).toEqual({error:{
    code:'cancellation-not-ready',
    message:'This proposal could not be cancelled. Check that it is still open and you are using the wallet that submitted it.',
  }});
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
