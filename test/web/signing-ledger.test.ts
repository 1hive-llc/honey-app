import { describe, expect, it } from 'vitest';
// @ts-expect-error Browser ES module.
import { transitionStep, reconcileBatch } from '../../src/web/app/signing-ledger.js';

describe('signing ledger steps', () => {
  it('advances through wallet and receipt checks and keeps the receipt', () => {
    let step = {state:'pending'};
    step = transitionStep(step, 'waiting-wallet');
    step = transitionStep(step, 'confirming');
    step = transitionStep(step, 'done', {receipt:{hash:'synthetic'}});
    expect(step).toMatchObject({state:'done',receipt:{hash:'synthetic'}});
    expect(() => transitionStep(step, 'pending')).toThrow();
  });
  it('requires a checked receipt and permits retry from a failed step', () => {
    expect(() => transitionStep({state:'confirming'}, 'done')).toThrow();
    const failed = transitionStep({state:'waiting-wallet'}, 'failed', {error:'Declined'});
    expect(failed.error).toBe('Declined');
    const retried = transitionStep(failed, 'waiting-wallet');
    expect(retried).toMatchObject({state:'waiting-wallet',error:undefined});
    expect(transitionStep(retried, 'done', {receipt:{hash:'synthetic'}}).state).toBe('done');
  });
});


it('reconciles a stubbed partial batch only against an exact fresh plan suffix', () => {
  const calls = ['approve', 'deposit', 'apply'].map(kind => ({intent:{kind},to:'0x123',data:`0x${kind}`}));
  const partial = {status:600};
  expect(reconcileBatch(partial,calls,calls.slice(1))).toEqual({satisfied:1});
  expect(reconcileBatch({status:200},calls,calls.slice(1))).toEqual({satisfied:1});
  expect(reconcileBatch(partial,calls,[{...calls[1],data:'0xchanged'},calls[2]])).toBeNull();
  expect(reconcileBatch(partial,calls,[])).toBeNull();
  expect(reconcileBatch({status:100},calls,calls.slice(1))).toBeNull();
});
