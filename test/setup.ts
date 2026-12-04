import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach } from 'vitest';
let dir: string;
let previous: string | undefined;
beforeEach(() => {
  previous = process.env.HONEY_APP_DATA_DIR;
  dir = mkdtempSync(join(tmpdir(), 'honey-test-'));
  process.env.HONEY_APP_DATA_DIR = dir;
});
afterEach(() => {
  if (previous === undefined) delete process.env.HONEY_APP_DATA_DIR;
  else process.env.HONEY_APP_DATA_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
});
