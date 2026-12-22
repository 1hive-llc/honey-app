import { expect, it } from 'vitest';
import { displayError, planError } from '../../src/web/app/display-error.js';
it('does not display JavaScript exceptions and keeps actionable server messages',()=>{
  expect(displayError(new TypeError("Cannot read properties of undefined"))).toBe('Could not complete that action. Try again.');
  expect(displayError(new RangeError('Invalid array length'))).toBe('Could not complete that action. Try again.');
  expect(displayError(new Error('account is not a function'))).toBe('Could not complete that action. Try again.');
  expect(displayError(new Error('Standing unavailable.'))).toBe('Standing unavailable.');
});
it('replaces an unreadable or uncoded planning failure and keeps coded refusals',()=>{
  const copy = 'We couldn’t check the remaining steps. No new transaction was sent.';
  for (const failure of [new SyntaxError('Unexpected token < in JSON at position 0'), new TypeError('Failed to fetch'), Error('Request failed. Try again.'), Object.assign(Error('Could not load this information. Try again.'),{code:'unavailable'}), undefined]) {
    const refusal = planError(failure);
    expect(refusal).toMatchObject({message:copy,code:'plan-unavailable'});
    expect(displayError(refusal)).toBe(copy);
  }
  const limited = Object.assign(Error('Too many requests. Try again shortly.'),{code:'rate-limited'});
  expect(planError(limited)).toBe(limited);
});
