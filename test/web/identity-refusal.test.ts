import { expect, it } from 'vitest';
// @ts-expect-error Browser module is plain JavaScript.
import { keeperStakeRefusal } from '../../src/web/app/identity.js';

it('explains the Keeper refusal and permits a reduction', () => {
  expect(keeperStakeRefusal(false, true)).toBe('This wallet is not eligible to stake as a Keeper. Check its identity verification.');
  expect(keeperStakeRefusal(false, false)).toBeNull();
  expect(keeperStakeRefusal(true, true)).toBeNull();
});
