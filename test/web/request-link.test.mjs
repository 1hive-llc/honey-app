import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeRequestLink, requestDone, requestGuidance, requestInvalid, requestOrigin, requestRefusal, requestReturn, requestReview, requestWalletMismatch } from '../../src/web/app/request-link.js';

const docs = readFileSync(new URL('../../docs/request-links.md', import.meta.url), 'utf8');
const vectors = [...docs.matchAll(/^- \*\*(.+)\*\*\n  - JSON: `([^`]+)`\n  - payload: `([^`]+)`/gm)].map(match => match.slice(1));
const encode = json => Buffer.from(json, 'utf8').toString('base64url');
const now = 1767225600000;

describe('request-link v1 wire format', () => {
  it('contains the six literal JSON and payload pairs in the spec', () => {
    expect(vectors.map(([name]) => name)).toEqual([
      'proposal.create valid',
      'conviction.support valid',
      'conviction.withdraw valid',
      'decision.vote valid',
      'expired (refuse: expired)',
      'unknown key (refuse: invalid)',
    ]);
  });

  it.each(vectors)('%s', (name, json, payload) => {
    const parsed = JSON.parse(json);
    expect(JSON.stringify(parsed)).toBe(json);
    expect(encode(json)).toBe(payload);
    if (name.startsWith('expired')) {
      expect(() => decodeRequestLink(payload, now)).toThrow(/^This request link has expired\.$/);
    } else if (name.startsWith('unknown key')) {
      expect(() => decodeRequestLink(payload, now)).toThrow(/^Invalid request link\.$/);
    } else {
      expect(decodeRequestLink(payload, now)).toEqual(parsed);
    }
  });

  it('applies the encoded size limit first', () => {
    expect(() => decodeRequestLink('a'.repeat(2049), now)).toThrow(/^Request link is too long\.$/);
  });

  const proposal = JSON.parse(vectors[0][1]);
  const support = JSON.parse(vectors[1][1]);
  const vote = JSON.parse(vectors[3][1]);

  it('allows the full size limit', () => {
    const json = JSON.stringify(proposal);
    const padded = json.padEnd(1536, ' ');
    expect(encode(padded)).toHaveLength(2048);
    expect(decodeRequestLink(encode(padded), now)).toEqual(proposal);
  });

  it('checks the expected signing wallet without case sensitivity', () => {
    const account = '0x5Aeda56215b167893e80B4fE645BA6d5Bab767DE';
    const request = decodeRequestLink(encode(JSON.stringify({ ...vote, account })), now);
    expect(requestWalletMismatch(request, account.toLowerCase())).toBe(false);
    expect(requestWalletMismatch(request, vote.account)).toBe(true);
  });

  it('refuses an unsupported action explicitly', () => {
    expect(() => decodeRequestLink(encode(JSON.stringify({ ...vote, action:'token.approve' })), now))
      .toThrow(/^Unsupported request action\.$/);
  });

  it('expires at the supplied second', () => {
    expect(() => decodeRequestLink(encode(JSON.stringify({ ...vote, expires: now / 1000 })), now))
      .toThrow(/^This request link has expired\.$/);
  });

  it.each([
    ['version', { ...vote, v:'1' }],
    ['chain', { ...vote, chainId:0 }],
    ['chain type', { ...vote, chainId:'100' }],
    ['account', { ...vote, account:'0x5Aeda56215b167893e80B4fE645BA6d5Bab767De' }],
    ['expiry', { ...vote, expires:null }],
    ['whitespace action', { ...vote, action:' ' }],
    ['vote id', { ...vote, params:{ ...vote.params, voteId:3 } }],
    ['choice', { ...vote, params:{ ...vote.params, supports:'true' } }],
    ['payload keys', { ...vote, params:{ ...vote.params, calldata:'0x00' } }],
    ['proposal id', { ...support, params:{ ...support.params, proposalId:'1e2' } }],
    ['negative amount', { ...support, params:{ ...support.params, amount:'-1' } }],
    ['zero support', { ...support, params:{ ...support.params, amount:'0.000' } }],
    ['excess precision', { ...support, params:{ ...support.params, amount:'0.0000000000000000001' } }],
    ['whitespace title', { ...proposal, params:{ ...proposal.params, title:' \t ' } }],
    ['stable', { ...proposal, params:{ ...proposal.params, stable:true } }],
    ['scheme', { ...proposal, params:{ ...proposal.params, link:'javascript:alert(1)' } }],
    ['URL', { ...proposal, params:{ ...proposal.params, link:'https://' } }],
  ])('refuses invalid %s', (_, request) => {
    expect(() => decodeRequestLink(encode(JSON.stringify(request)), now)).toThrow(/^Invalid request link\.$/);
  });

  it('refuses duplicates, invalid encoding and bad UTF-8', () => {
    const json = JSON.stringify(vote);
    for (const payload of [encode('{"v":2,' + json.slice(1)), encode(json) + '=', 'YR', '_w']) {
      expect(() => decodeRequestLink(payload, now)).toThrow(/^Invalid request link\.$/);
    }
  });

  it('decodes UTF-8 titles and IPFS URLs', () => {
    const request = { ...proposal, params:{ ...proposal.params, title:'Café 🐝', link:'ipfs://bafyexample' } };
    expect(decodeRequestLink(encode(JSON.stringify(request)), now)).toEqual(request);
  });

  it('uses client-agnostic copy with no BB references', () => {
    expect(requestOrigin).toBe('Your agent prepared this. Check every detail. Your wallet signs only what you approve.');
    expect(requestDone).toBe("You can tell your agent it's done.");
    const samples = [
      requestOrigin,
      requestInvalid,
      requestReturn,
      requestDone,
      requestReview(proposal, { symbol: 'HNY', now }),
      requestReview({ ...proposal, params: { ...proposal.params, amount: '10' } }, { symbol: 'HNY', now }),
      requestReview(support, { symbol: 'HNY', now }),
      requestReview({ ...support, params: { proposalId: '1', amount: '2' } }, { symbol: 'HNY', now }),
      requestReview({ ...vote, action: 'conviction.withdraw', params: { proposalId: '7', amount: '1' } }, { symbol: 'HNY', now }),
      requestReview({ ...vote, action: 'conviction.cancel', params: { proposalId: '7' } }, { symbol: 'HNY', now }),
      requestReview(vote, { symbol: 'HNY', now }),
      ...Object.values(requestRefusal).map(state => requestGuidance(proposal, state, { connected: vote.account, boundChainId: 100 })),
    ];
    for (const copy of samples) {
      expect(copy).not.toMatch(/\bBB\b/i);
    }
    expect(requestReview(proposal, { symbol: 'HNY', now })).not.toContain('request-return');
  });
});
