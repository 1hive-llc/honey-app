import { describe, expect, it } from 'vitest';
import { buildJoin, buildStandingChallenge, canEdit, participants, topics } from '../../src/web/wiki-fixture.js';

describe('wiki fixture domain', () => {
  it('uses topic configuration and exposes only good standing for edits', () => {
    expect(topics.governance).toMatchObject({ depositRaw: '25000000000000000000', responseDays: 3, pauseDays: 30, returnDays: 7, disputesFeeRaw: '15000000000000000000' });
    expect(topics.honey.depositRaw).toBe('1000000000000000000');
    expect(participants['wren.eth'].humanityDepositRaw).toBe('10000000000000000000');
    expect(['none', 'good', 'paused', 'removed'].map(x => canEdit(x as 'none' | 'good' | 'paused' | 'removed'))).toEqual([false, true, false, false]);
  });
  it('marks previews as unsubmitted and unusable fixture shapes', () => {
    const join = buildJoin('governance');
    expect(join).toMatchObject({ fixtureOnly: true, submitted: false, simulation: { status: 'not-run' }, policy: { checks: [{ status: 'fail' }] }, decoded: { args: { depositRaw: '25000000000000000000', token: {symbol: 'HNY', decimals: 18} } } });
    const challenge = buildStandingChallenge('governance', 'lark.eth', ['rev 24'], 'pause', 'Repeated removals');
    expect(challenge.decoded.args).not.toHaveProperty('rules');
    expect(challenge.decoded.args).toMatchObject({ collateralRaw: '25000000000000000000', disputesFeeRaw: '15000000000000000000', token: {symbol: 'HNY', decimals: 18}, responseDays: 3, pauseDays: 30 });
    expect(() => buildStandingChallenge('governance', 'lark.eth', [], 'pause', 'Repeated removals')).toThrow();
  });
});
