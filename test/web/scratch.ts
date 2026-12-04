import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function scratchRoot() {
  const directory = fileURLToPath(new URL('../../.test-state/', import.meta.url));
  mkdirSync(directory, { recursive: true });
  return directory;
}
