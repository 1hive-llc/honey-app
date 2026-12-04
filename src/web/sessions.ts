import { randomBytes } from 'node:crypto';
import { getAddress, verifyMessage, type Address, type Hex } from 'viem';

const token = () => randomBytes(32).toString('hex');
export class AuthRateLimit extends Error { constructor() { super('Too many sign-in requests. Try again in a minute.'); } }
export class Sessions {
  private challenges = new Map<string, { address: Address; message: string; expires: number }>();
  private sessions = new Map<string, { address: Address; expires: number }>();
  private rates = new Map<string, number[]>();
  challenge(input: string, origin: string, chainId = 31337) {
    const address = getAddress(input);
    const now = Date.now();
    for (const [key, times] of this.rates) if (!times.some(t => t > now - 60_000)) this.rates.delete(key);
    for (const [key, challenge] of this.challenges) if (challenge.expires <= now) this.challenges.delete(key);
    for (const [key, session] of this.sessions) if (session.expires <= now) this.sessions.delete(key);
    const key = address.toLowerCase(), recent = (this.rates.get(key) || []).filter(t => t > now - 60_000);
    if (recent.length >= 30 || this.rates.size >= 10_000 && !this.rates.has(key) || this.challenges.size >= 10_000) throw new AuthRateLimit();
    recent.push(now); this.rates.set(key, recent);
    const nonce = token();
    const issued = new Date();
    const message = `${new URL(origin).host} wants you to sign in with your Ethereum account:\n${address}\n\nSign in to Honey. This is not a transaction.\n\nURI: ${origin}\nVersion: 1\nChain ID: ${chainId}\nNonce: ${nonce}\nIssued At: ${issued.toISOString()}`;
    this.challenges.set(nonce, { address, message, expires: Date.now() + 5 * 60_000 });
    return { nonce, message };
  }
  async signIn(nonce: string, signature: Hex): Promise<string | undefined> {
    const challenge = this.challenges.get(nonce);
    this.challenges.delete(nonce);
    if (!challenge || challenge.expires <= Date.now()) return;
    try {
      if (!await verifyMessage({ address: challenge.address, message: challenge.message, signature })) return;
    } catch { return; }
    if (this.sessions.size >= 10_000) return;
    const id = token();
    this.sessions.set(id, { address: challenge.address, expires: Date.now() + 12 * 60 * 60_000 });
    return id;
  }
  signOut(cookie: string | undefined): void {
    const id = cookie?.split(';').map(x => x.trim()).find(x => x.startsWith('honey_session='))?.slice('honey_session='.length);
    if (id) this.sessions.delete(id);
  }
  account(cookie: string | undefined): Address | undefined {
    const id = cookie?.split(';').map(x => x.trim()).find(x => x.startsWith('honey_session='))?.slice('honey_session='.length);
    if (!id) return;
    const session = this.sessions.get(id);
    if (!session || session.expires <= Date.now()) { this.sessions.delete(id); return; }
    return session.address;
  }
}
