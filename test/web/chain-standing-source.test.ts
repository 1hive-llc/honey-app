import { afterEach, expect, it, vi } from 'vitest';
const read = vi.hoisted(() => vi.fn());
vi.mock('@1hive/honey-sdk/verified-human', () => ({ verifiedHuman: read }));
import { ChainStandingSource } from '../../src/web/standing.js';
const account = '0x0000000000000000000000000000000000000001';
const registry = '0x0000000000000000000000000000000000000002';
afterEach(() => { vi.useRealTimers(); read.mockReset(); });
it('grants every section only to verified humans and refreshes its short cache', async () => {
  vi.useFakeTimers(); read.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const source = new ChainStandingSource('http://127.0.0.1:8545', registry, 100);
  expect(await source.standing(account,'grants')).toBe('good');
  expect(await source.standing(account,'governance')).toBe('good');
  expect(read).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(5001);
  expect(await source.standing(account,'grants')).toBe('none');
  expect(read).toHaveBeenCalledTimes(2);
});
it('does not turn failed reads into no standing or cache the failure', async () => {
  read.mockRejectedValueOnce(new Error('RPC down')).mockResolvedValueOnce(true);
  const source = new ChainStandingSource('http://127.0.0.1:8545', registry, 100);
  await expect(source.attested(account)).rejects.toThrow('Standing unavailable.');
  expect(await source.attested(account)).toBe(true);
});
