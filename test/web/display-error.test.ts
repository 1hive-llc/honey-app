import { expect, it } from 'vitest';
import { displayError } from '../../src/web/app/display-error.js';
it('does not display JavaScript exceptions and keeps actionable server messages',()=>{
  expect(displayError(new TypeError("Cannot read properties of undefined"))).toBe('Could not complete that action. Try again.');
  expect(displayError(new RangeError('Invalid array length'))).toBe('Could not complete that action. Try again.');
  expect(displayError(new Error('account is not a function'))).toBe('Could not complete that action. Try again.');
  expect(displayError(new Error('Standing unavailable.'))).toBe('Standing unavailable.');
});
