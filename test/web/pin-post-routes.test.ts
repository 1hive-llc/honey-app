import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContentStore } from '../../src/web/content-store.js';
import { webServer } from '../../src/web/server.js';
import { Sessions } from '../../src/web/sessions.js';
import { fixtureAddress, syntheticAddresses, syntheticDeployment } from './approved-fixture.js';
import { profile } from './fixture.js';
import { scratchRoot } from './scratch.js';

import { fixtureOrigin, inProcessRequest } from './in-process-http.js';
const pinRoute = '/api/write/pin-post';
const moderator = privateKeyToAccount(generatePrivateKey());
const member = fixtureAddress(2);
const agent = fixtureAddress(3);
const observer = fixtureAddress(4);
const postId = '00000001-0000-4000-8000-000000000000';
const newerId = '00000002-0000-4000-8000-000000000000';
const deletedId = '00000003-0000-4000-8000-000000000000';
const hiddenId = '00000004-0000-4000-8000-000000000000';
const pinned = { id: postId, pinned: true };
const unpinned = { ...pinned, pinned: false };

let directory: string;
let storeDir: string;
let server: ReturnType<typeof webServer>;
beforeEach(() => {
  // Stub the cookie lookup so route tests need no wallet session signing.
  vi.spyOn(Sessions.prototype, 'account').mockImplementation(cookie =>
    cookie === 'fixture-moderator' ? moderator.address : cookie === 'fixture-member' ? member : undefined);
  vi.stubEnv('HONEY_APP_MODERATORS', ` ${moderator.address.toLowerCase()} , ${observer}`);
  directory = mkdtempSync(join(scratchRoot(), 'honey-pin-'));
  storeDir = join(directory, 'chain-100-' + syntheticAddresses.registry.toLowerCase());
  const store = new ContentStore(storeDir, 'empty');
  for (const [index, id] of [postId, newerId, deletedId, hiddenId].entries()) {
    store.state.social.posts.push({
      id, author: member, kind: 'self', createdAt: index + 1, title: 'Fixture post', body: 'Fixture content',
      votes: 0, voted: false, replies: [], revisions: [{ hash: 'synthetic', when: 'Earlier' }],
      ...(id === deletedId && { deleted: true }), ...(id === hiddenId && { moderation: { hidden: true } }),
    });
  }
  store.save();
  server = webServer(profile, async () => ({}), 'fixture', 20000, syntheticDeployment(), {
    dataDir: directory,
    standing: { attested: address => address.toLowerCase() === moderator.address.toLowerCase(), standing: () => 'paused' },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

async function request(path: string, input?: object, cookie?: string, token?: string) {
  const body = input && Buffer.from(JSON.stringify(input));
  const result = await inProcessRequest(server, path, body ? 'POST' : 'GET', {
    'x-honey-read': '1', cookie,
    ...(body && { 'content-type': 'application/json', origin: fixtureOrigin }),
    ...(token && { authorization: 'Bearer ' + token }),
  }, body);
  return { status: result.status, data: JSON.parse(result.body.toString()) };
}

const pin = (input: object, cookie?: string, token?: string) => request(pinRoute, input, cookie, token);
const savedPost = () => new ContentStore(storeDir, 'empty').state.social.posts.find(post => post.id === postId)!;
const refusal = (status: number, code: string, message: string) => ({ status, data: { error: { code, message } } });
const created = (pinned: boolean) => ({ status: 200, data: { pinned } });

async function createLink(scopes: string[], address: typeof agent) {
  const expiry = Math.floor(Date.now() / 1000) + 600;
  const nonce = `0x${'12'.repeat(32)}` as const;
  const link = { human: moderator.address, agent: address, scopes, expiry, nonce };
  // Use the v1 wire contract independently of the implementation's exported types.
  const signature = await moderator.signTypedData({
    domain: { name: 'Honey agent link', version: '1' },
    types: { AgentLink: [
      { name: 'human', type: 'address' }, { name: 'agent', type: 'address' },
      { name: 'scopes', type: 'string[]' }, { name: 'expiry', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
    ] },
    primaryType: 'AgentLink', message: { ...link, expiry: BigInt(expiry) },
  });
  const result = await request('/api/links/create', { ...link, signature }, 'fixture-moderator');
  expect(result.status).toBe(200);
  expect(result.data.link.scopes).toEqual(scopes);
  return result.data.token as string;
}

it('pins and unpins idempotently, persists attribution, and puts pinned posts first in Active', async () => {
  expect((await request('/api/forum')).data.rows[0].id).toBe(hiddenId);
  expect(await pin(pinned, 'fixture-moderator')).toEqual(created(true));
  const saved = savedPost();
  expect(saved).toMatchObject({ pinned: true, pinnedAt: expect.any(Number), pinnedBy: { human: moderator.address } });
  expect((await request('/api/forum')).data.rows[0].id).toBe(postId);
  expect((await request('/api/forum?sort=new')).data.rows[0].id).toBe(hiddenId);
  expect(await pin(pinned, 'fixture-moderator')).toEqual(created(true));
  expect(savedPost()).toEqual(saved);
  expect(await pin(unpinned, 'fixture-moderator')).toEqual(created(false));
  expect(await pin(unpinned, 'fixture-moderator')).toEqual(created(false));
  expect(savedPost()).toMatchObject({ pinned: false });
  expect(savedPost()).not.toHaveProperty('pinnedBy');
  expect(savedPost()).not.toHaveProperty('pinnedAt');
  expect((await request('/api/forum')).data.rows[0].id).toBe(hiddenId);
});

it('refuses anonymous and non-moderator requests and reports moderator status for the session', async () => {
  expect(await pin(pinned)).toEqual(refusal(403, 'write-refused', 'Connect a moderator wallet.'));
  expect(await pin(pinned, 'fixture-member')).toEqual(refusal(403, 'write-refused', 'Moderator access is required.'));
  const path = '/api/community-profile?address=' + moderator.address;
  expect((await request(path, undefined, 'fixture-moderator')).data.moderator).toBe(true);
  expect((await request(path, undefined, 'fixture-member')).data.moderator).toBe(false);
});

it('allows a scoped agent while its human is a moderator and still refuses agent hides', async () => {
  const token = await createLink(['post', 'reply', 'wiki-edit', 'profile', 'pin'], agent);
  expect(await pin(pinned, undefined, token)).toEqual(created(true));
  expect(savedPost().pinnedBy).toEqual({ human: moderator.address, agent });
  expect(await request('/api/write/hide-post', { id: postId, replyId: null }, 'fixture-moderator', token))
    .toEqual(refusal(403, 'write-refused', 'Connect a moderator wallet.'));
  vi.stubEnv('HONEY_APP_MODERATORS', observer);
  expect(await pin(unpinned, undefined, token))
    .toEqual(refusal(403, 'write-refused', 'The human linked to this agent must be a moderator.'));
  expect(savedPost().pinned).toBe(true);
});

it('verifies a v1 link with all original scopes and refuses it for pinning', async () => {
  const token = await createLink(['post', 'reply', 'wiki-edit', 'profile'], agent);
  expect(await pin(pinned, 'fixture-moderator', token))
    .toEqual(refusal(403, 'write-refused', 'Agent link does not include the pin scope.'));
});

it('validates the body and refuses missing, deleted, and hidden posts', async () => {
  for (const bad of [{ id: postId }, { ...pinned, pinned: 'true' }, { ...pinned, id: 'invalid' }, { ...pinned, extra: true }]) {
    expect(await pin(bad, 'fixture-moderator'))
      .toEqual(refusal(400, 'invalid', 'Invalid request. Check the fields and try again.'));
  }
  expect(await pin({ ...pinned, id: '000000ff-0000-4000-8000-000000000000' }, 'fixture-moderator'))
    .toEqual(refusal(404, 'post-not-found', 'Post not found.'));
  for (const id of [deletedId, hiddenId]) {
    expect(await pin({ ...pinned, id }, 'fixture-moderator'))
      .toEqual(refusal(403, 'write-refused', 'Deleted or hidden posts cannot be pinned.'));
  }
});

it('shares the hide-post write rate limit, including idempotent requests', async () => {
  expect((await request('/api/write/hide-post', { id: newerId, replyId: null }, 'fixture-moderator')).status).toBe(200);
  for (let i = 0; i < 29; i++) expect((await pin(pinned, 'fixture-moderator')).status).toBe(200);
  expect(await pin(unpinned, 'fixture-moderator'))
    .toEqual(refusal(429, 'rate-limited', 'Too many requests. Try again shortly.'));
});
