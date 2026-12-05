import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getAddress, verifyTypedData, type Address, type Hex } from 'viem';
import type { ContentStore } from './content-store.js';
import { ChainStandingSource, type StandingSource } from './standing.js';
import type { TopicId } from './wiki-fixture.js';

export const linkDomain = { name: 'Honey agent link', version: '1' } as const;
export const linkTypes = { AgentLink: [{ name: 'human', type: 'address' }, { name: 'agent', type: 'address' }, { name: 'scopes', type: 'string[]' }, { name: 'expiry', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] } as const;
export const linkScopes = ['post', 'reply', 'wiki-edit', 'profile', 'pin'] as const;
export type Scope = typeof linkScopes[number];
export type LinkInput = { human: Address; agent: Address; scopes: Scope[]; expiry: number; nonce: Hex };
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('hex');
export class LinkError extends Error {}
export class AgentLinks {
  constructor(private store: ContentStore, private standing: StandingSource) {}
  async create(account: string, input: LinkInput, signature: Hex) {
    const human = getAddress(input.human), agent = getAddress(input.agent);
    if (human !== getAddress(account) || human === agent || await this.standing.attested(agent) || input.expiry <= Math.floor(Date.now()/1000) || !await this.standing.attested(human) || this.store.state.links.some(l => l.human.toLowerCase() === human.toLowerCase() && l.nonce.toLowerCase() === input.nonce.toLowerCase())) throw new LinkError('Link is invalid or expired.');
    const valid = await verifyTypedData({ address: human, domain: linkDomain, types: linkTypes, primaryType: 'AgentLink', message: { ...input, human, agent, expiry: BigInt(input.expiry) }, signature }).catch(() => false);
    if (!valid) throw new LinkError('Link signature is invalid.');
    if (this.store.state.links.some(l => l.human.toLowerCase() === human.toLowerCase() && l.nonce.toLowerCase() === input.nonce.toLowerCase())) throw new LinkError('Link is invalid or expired.');
    const token = newToken();
    const link = { id: randomUUID(), human, agent, scopes: input.scopes, expiry: input.expiry, nonce: input.nonce, tokenHash: hash(token), revoked: false };
    this.store.state.links.push(link); this.store.save();
    return { link: this.publicLink(link), token };
  }
  private publicLink({ tokenHash: _tokenHash, ...link }: ContentStore['state']['links'][number]) { return link; }
  list() { return this.store.state.links.map(l => this.publicLink(l)); }
  change(account: string, id: string, action: 'rotate' | 'revoke') {
    const link = this.store.state.links.find(l => l.id === id && l.human.toLowerCase() === account.toLowerCase());
    if (!link || link.revoked || link.expiry <= Date.now()/1000) throw new LinkError('Link is unavailable.');
    if (action === 'revoke') { link.revoked = true; link.tokenHash = ''; this.store.save(); return {}; }
    const token = newToken(); link.tokenHash = hash(token); this.store.save(); return { token };
  }
  private scopedLink(token: string | undefined, scope: Scope) {
    if (!token || !/^[0-9a-f]{64}$/.test(token)) throw new LinkError('A valid agent token is required.');
    const link = this.store.state.links.find(l => l.tokenHash === hash(token));
    if (!link || link.revoked || link.expiry <= Date.now()/1000) throw new LinkError('Agent link is invalid, expired or revoked.');
    if (!link.scopes.includes(scope)) throw new LinkError(scope === 'pin' ? 'Agent link does not include the pin scope.' : 'Agent link does not permit this action.');
    return link;
  }
  authorizePin(token: string) {
    return this.scopedLink(token, 'pin');
  }
  async authorize(token: string | undefined, scope: Exclude<Scope, 'pin'>, topic: TopicId, beforeRead?: (agent: string) => void) {
    const link = this.scopedLink(token, scope);
    const tokenHash = link.tokenHash;
    beforeRead?.(link.agent);
    if (!await this.standing.attested(link.human) || await this.standing.standing(link.human, topic) !== 'good') throw new LinkError(this.standing instanceof ChainStandingSource ? 'Only verified members can post.' : 'Good standing is required. Join the topic to continue.');
    const current = this.store.state.links.find(l => l.id === link.id);
    if (!current || current.revoked || current.expiry <= Date.now()/1000 || current.tokenHash !== tokenHash || !current.scopes.includes(scope)) throw new LinkError('Agent link is invalid, expired or revoked.');
    return current;
  }
}
