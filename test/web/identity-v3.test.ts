import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
// @ts-expect-error Browser module is plain JavaScript.
import { identitySingleTxMode, identityLockAmount, identityPath, identityStepCopy, identityFollowing } from '../../src/web/app/identity.js';
import { intentFor } from '../../src/web/preview-intent.js';
import { webServer } from '../../src/web/server.js';
import { actor, profile } from './fixture.js';

const evidenceHash = `0x${'ab'.repeat(32)}` as `0x${string}`;
const origin = 'http://127.0.0.1:8471';
const fmt = (raw: string) => `${raw} HNY`;

async function post(server: ReturnType<typeof webServer>, url: string, input: unknown) {
  const body = JSON.stringify(input);
  const req = Object.assign(Readable.from([Buffer.from(body)]), {
    url, method: 'POST', socket: { localPort: 8471 },
    headers: { host: '127.0.0.1:8471', origin, 'x-honey-read': '1', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }
  });
  let status = 0, raw = '';
  const res = Object.assign(new EventEmitter(), { writeHead(code: number) { status = code; return this; }, end(data: Buffer | string) { raw = String(data); } });
  await Reflect.apply(server.listeners('request')[0]!, server, [req, res]);
  return { status, json: () => JSON.parse(raw) };
}

describe('protocol v0.3.0 identity UI helpers', () => {
  const baseV3 = {
    applicationBond: '10',
    available: '0',
    allowance: '0',
    managerPermissionNeeded: true,
    singleTxApplySupported: true,
    approveAndCallSupported: true,
    registryAllowance: '0'
  };

  it('selects single-tx MiniMe approve-and-apply path and suppresses approve-manager lock step', () => {
    expect(identitySingleTxMode('apply', baseV3)).toEqual({ mode: 'approve-and-apply', bond: 10n, regAllowance: 0n });
    expect(identityLockAmount('apply', baseV3)).toBeNull();
    const path = identityPath('apply', baseV3);
    expect(path).toMatchObject({ remaining: 1, blocked: false, moves: '10', locks: '10', total: '10', available: '0', fee: null });
    expect(path.steps).toEqual([{ key: 'submit', kind: 'submit', state: 'needed', amount: '10', singleTx: 'approve-and-apply' }]);
    expect(identityStepCopy(path.steps[0], path, fmt, 'Apply for verification').detail)
      .toBe('Moves and locks 10 HNY from your wallet in one transaction.');
    expect(identityFollowing({ chosen: { action: 'apply', label: 'Apply for verification' }, input: { action: 'approve-and-apply' }, need: 10n, lockLabel: null, quote: baseV3, fmt })).toEqual([]);
  });

  it('covers deposit-and-apply, partial reset, and non-MiniMe approve-registry paths', () => {
    const ready = { ...baseV3, approveAndCallSupported: false, registryAllowance: '10' };
    expect(identitySingleTxMode('apply', ready)?.mode).toBe('deposit-and-apply');
    expect(identityPath('apply', ready).remaining).toBe(1);
    expect(identityFollowing({ chosen: { action: 'apply', label: 'Apply for verification' }, input: { action: 'deposit-and-apply' }, need: 10n, lockLabel: null, quote: ready, fmt })).toEqual([]);

    const clearMiniMe = { ...baseV3, registryAllowance: '4' };
    expect(identitySingleTxMode('apply', clearMiniMe)?.mode).toBe('clear-then-approve-and-apply');
    expect(identityPath('apply', clearMiniMe).steps.map((s: { key: string }) => s.key)).toEqual(['reset-registry', 'submit']);
    expect(identityFollowing({ chosen: { action: 'apply', label: 'Apply for verification' }, input: { action: 'approve-registry', amount: '0' }, need: 10n, lockLabel: null, quote: clearMiniMe, fmt })).toEqual(['Apply for verification']);

    const clearErc20 = { ...baseV3, approveAndCallSupported: false, registryAllowance: '4' };
    expect(identitySingleTxMode('apply', clearErc20)?.mode).toBe('clear-then-deposit-and-apply');
    expect(identityPath('apply', clearErc20).steps.map((s: { key: string }) => s.key)).toEqual(['reset-registry', 'approve-registry', 'submit']);
    expect(identityFollowing({ chosen: { action: 'apply', label: 'Apply for verification' }, input: { action: 'approve-registry', amount: '0' }, need: 10n, lockLabel: null, quote: clearErc20, fmt })).toEqual(['Allow Honey verification to take 10 HNY', 'Apply for verification']);

    const approveErc20 = { ...baseV3, approveAndCallSupported: false, registryAllowance: '0' };
    expect(identitySingleTxMode('apply', approveErc20)?.mode).toBe('approve-then-deposit-and-apply');
    expect(identityPath('apply', approveErc20).steps.map((s: { key: string }) => s.key)).toEqual(['approve-registry', 'submit']);
    expect(identityStepCopy(identityPath('apply', approveErc20).steps[0], identityPath('apply', approveErc20), fmt, 'Apply for verification').title)
      .toBe('Allow Honey verification to take 10 HNY');
  });

  it('preserves the legacy 4-step path on v0.2.0 or when an existing deposit is present', () => {
    const v2 = { ...baseV3, singleTxApplySupported: false, approveAndCallSupported: false, registryAllowance: null };
    expect(identitySingleTxMode('apply', v2)).toBeNull();
    expect(identityLockAmount('apply', v2)).toBe('10');
    expect(identityPath('apply', v2).steps.map((s: { key: string }) => s.key)).toEqual(['reset', 'approve', 'deposit', 'lock', 'submit']);

    const partialDeposit = { ...baseV3, available: '3' };
    expect(identitySingleTxMode('apply', partialDeposit)).toBeNull();
    expect(identityLockAmount('apply', partialDeposit)).toBe('10');
  });
});

describe('protocol v0.3.0 preview intents and server validation', () => {
  it('maps approve-and-apply, deposit-and-apply and approve-registry intents', () => {
    expect(intentFor({ op: 'identity-flow', input: { account: actor, action: 'approve-and-apply', amount: '10', evidenceHash } } as never, {}))
      .toEqual({ intent: { kind: 'identity.approveAndApply', amount: '10', evidenceHash } });
    expect(intentFor({ op: 'identity-flow', input: { account: actor, action: 'deposit-and-apply', evidenceHash } } as never, {}))
      .toEqual({ intent: { kind: 'identity.depositAndApply', evidenceHash } });
    expect(intentFor({ op: 'identity-flow', input: { account: actor, action: 'approve-registry', amount: '10', evidenceHash } } as never, {}))
      .toEqual({ intent: { kind: 'token.approve', funding: 'identity.depositAndApply', amount: '10' }, fundingIntent: { kind: 'identity.depositAndApply', evidenceHash } });
  });

  it('accepts valid v0.3.0 /api/preview/identity payloads and refuses invalid shapes', async () => {
    const seen: unknown[] = [];
    const server = webServer(profile, async q => { seen.push(q); return { ok: true }; }, 'fixture');
    expect((await post(server, '/api/preview/identity', { account: actor, action: 'approve-and-apply', amount: '10', evidenceHash })).status).toBe(200);
    expect((await post(server, '/api/preview/identity', { account: actor, action: 'deposit-and-apply', evidenceHash })).status).toBe(200);
    expect((await post(server, '/api/preview/identity', { account: actor, action: 'approve-registry', amount: '0', evidenceHash })).status).toBe(200);
    expect((await post(server, '/api/preview/identity', { account: actor, action: 'approve-registry', amount: '10', evidenceHash })).status).toBe(200);

    for (const bad of [
      { account: actor, action: 'approve-and-apply', evidenceHash },
      { account: actor, action: 'approve-and-apply', amount: '0', evidenceHash },
      { account: actor, action: 'deposit-and-apply', amount: '10', evidenceHash },
      { account: actor, action: 'approve-registry', amount: '10' }
    ]) {
      expect((await post(server, '/api/preview/identity', bad)).status).toBe(400);
    }
    expect(seen).toHaveLength(4);
  });
});
