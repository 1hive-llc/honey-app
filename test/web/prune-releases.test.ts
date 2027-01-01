import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const script = resolve('deploy/prune-releases.sh');
const dirs: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'honey-prune-'));
  dirs.push(root);
  return root;
}

function makeRelease(root: string, name: string, epochSeconds: number): string {
  const dir = join(root, 'releases', name);
  mkdirSync(dir, { recursive: true });
  const date = new Date(epochSeconds * 1000);
  utimesSync(dir, date, date);
  return dir;
}

function run(args: string[]) {
  return execFileSync('bash', [script, ...args], { encoding: 'utf8' });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('deploy/prune-releases.sh', () => {
  it('defaults to dry-run and preserves the current target even when older than --keep', () => {
    const root = tempRoot();
    const r1 = makeRelease(root, 'rel-1-oldest-current', 1000);
    const r2 = makeRelease(root, 'rel-2-old', 2000);
    const r3 = makeRelease(root, 'rel-3-mid', 3000);
    const r4 = makeRelease(root, 'rel-4-new', 4000);
    symlinkSync(r1, join(root, 'current'));

    const dry = run(['--keep', '2', root]);
    expect(dry).toContain(`KEEP ${r4}`);
    expect(dry).toContain(`KEEP ${r3}`);
    expect(dry).toContain(`KEEP ${r1}`);
    expect(dry).toContain(`WOULD_REMOVE ${r2}`);
    expect(existsSync(r2)).toBe(true);

    const applied = run(['--keep', '2', '--apply', root]);
    expect(applied).toContain(`REMOVED ${r2}`);
    expect(existsSync(r1)).toBe(true);
    expect(existsSync(r2)).toBe(false);
    expect(existsSync(r3)).toBe(true);
    expect(existsSync(r4)).toBe(true);
  });

  it('rejects invalid keep counts, relative roots, and missing or escaped current symlinks', () => {
    const root = tempRoot();
    const outside = tempRoot();
    makeRelease(root, 'rel-1', 1000);

    expect(() => run(['--keep', '0', root])).toThrow();
    expect(() => run(['--keep', 'abc', root])).toThrow();
    expect(() => run(['relative/path'])).toThrow();
    expect(() => run([root])).toThrow();

    symlinkSync(outside, join(root, 'current'));
    expect(() => run([root])).toThrow();
  });
});
