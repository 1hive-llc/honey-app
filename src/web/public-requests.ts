import { isIP } from 'node:net';

export function proxyClient(peer: string | undefined, forwarded: string | string[] | undefined): string | undefined {
  if (peer !== '127.0.0.1' && peer !== '::1' && peer !== '::ffff:127.0.0.1') return;
  // The proxy must replace this with one address from its trusted ingress.
  if (forwarded === undefined) return '127.0.0.1';
  if (typeof forwarded !== 'string') return;
  const ipVersion = isIP(forwarded);
  if (ipVersion === 4) return forwarded;
  if (ipVersion !== 6 || forwarded.includes('%')) return;
  const canonical = new URL(`http://[${forwarded}]`).hostname;
  const mapped = /^\[::ffff:([\da-f]+):([\da-f]+)\]$/.exec(canonical);
  if (!mapped) return canonical;
  const hi = parseInt(mapped[1]!, 16), lo = parseInt(mapped[2]!, 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

const budgets = { auth: 40, write: 60, read: 240 } as const;
type Budget = keyof typeof budgets;
type Usage = Record<Budget, { available: number; updated: number }>;

export class PublicRequests {
  private readonly clients = new Map<string, Usage>();
  private nextSweep = 0;

  allow(client: string, budget: Budget, now = Date.now()): boolean {
    if (now >= this.nextSweep) {
      for (const [key, buckets] of this.clients) {
        if (Object.values(buckets).every(bucket => bucket.updated <= now - 60_000)) this.clients.delete(key);
      }
      this.nextSweep = now + 60_000;
    }
    let buckets = this.clients.get(client);
    if (!buckets) {
      if (this.clients.size >= 4096) return false;
      buckets = {
        auth: { available: budgets.auth, updated: now },
        write: { available: budgets.write, updated: now },
        read: { available: budgets.read, updated: now }
      };
      this.clients.set(client, buckets);
    }
    const bucket = buckets[budget];
    const capacity = budgets[budget];
    bucket.available = Math.min(capacity, bucket.available + Math.max(0, now - bucket.updated) * capacity / 60_000);
    bucket.updated = now;
    if (bucket.available < 1) return false;
    bucket.available--;
    return true;
  }
}
