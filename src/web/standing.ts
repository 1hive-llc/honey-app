import { countedFetch, type CountRpc } from './rpc-metrics.js';
import { createPublicClient, getAddress, http, type Address } from 'viem';
import { verifiedHuman } from '@1hive/honey-sdk/verified-human';
import { participants, type Standing, type TopicId } from './wiki-fixture.js';

/** Topic standing and humanity are observations from the same source. */
export interface StandingSource {
  standing(human: string, topic: TopicId): Standing | Promise<Standing>;
  attested(human: string): boolean | Promise<boolean>;
}

// Public Anvil development account addresses, mapped only to synthetic participants.
// These are not production identities; unknown addresses have no fixture standing.
export const fixtureAccounts: Readonly<Record<string, keyof typeof participants>> = {
  '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266': 'wren.eth',
  '0x70997970c51812dc3a010c7d01b50e0d17dc79c8': 'kestrel.eth',
  '0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc': 'meadow.eth',
  '0x90f79bf6eb2c4f870365e785982e1f101e93b906': 'lark.eth',
  '0x15d34aaf54267db7d7c367839aaf71a00a2c6a65': 'finch.eth',
  '0x9965507d1a55bcc2695c58ba16fb37d819b0a4dc': 'sparrow.eth',
  '0x976ea74026e726554db657fa54763abd0c3a0aa9': 'robin.eth',
};

export class FixtureStandingSource implements StandingSource {
  standing(human: string, topic: TopicId): Standing {
    const name = fixtureAccounts[human.toLowerCase()];
    return name ? participants[name].standing[topic] : 'none';
  }
  attested(human: string): boolean {
    const name = fixtureAccounts[human.toLowerCase()];
    return !!name && participants[name].humanityDepositRaw !== '0';
  }
}

export class StandingUnavailable extends Error {
  constructor() { super('Standing unavailable.'); }
}

/** Reads the bound registry and keeps successful observations briefly. */
export class ChainStandingSource implements StandingSource {
  private readonly client;
  private readonly cache = new Map<string, { value: boolean; until: number }>();
  private readonly pending = new Map<string, Promise<boolean>>();
  constructor(rpcUrl: string, private readonly registry: Address, private readonly chainId: number, count?: CountRpc, private readonly ttlMs = 5000) {
    this.client = createPublicClient({ transport: http(rpcUrl, { ...(count && { fetchFn: countedFetch(count) }), batch: { batchSize: 32, wait: 10 }, timeout: 6000, retryCount: 0, fetchOptions: { redirect: 'error' } }) });
  }
  async attested(human: string): Promise<boolean> {
    try {
      const account = getAddress(human);
      const cached = this.cache.get(account);
      if (cached && cached.until > Date.now()) return cached.value;
      const pending = this.pending.get(account);
      if (pending) return await pending;
      const check = verifiedHuman(this.client, this.registry, account, this.chainId).then(value => {
        this.cache.delete(account);
        if (this.cache.size >= 4096) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(account, { value, until: Date.now() + this.ttlMs });
        return value;
      });
      this.pending.set(account, check);
      try { return await check; } finally { this.pending.delete(account); }
    } catch { throw new StandingUnavailable(); }
  }
  async standing(human: string, _topic: TopicId): Promise<Standing> {
    return await this.attested(human) ? 'good' : 'none';
  }
}
