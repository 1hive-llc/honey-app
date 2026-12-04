import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agents, humans, buildAttest, buildLinkAgent, buildChallengeLink, createSocialFixture, socialConfig } from '../../src/web/social-fixture.js';

describe('social fixtures', () => {
  it('gates posts and replies by human topic standing, including linked agents', () => {
    const fixture = createSocialFixture();
    expect(() => fixture.post('meadow.eth', 'grants', 'Title', 'Text')).toThrow('standing');
    expect(() => fixture.reply('kestrel.eth', 'pollinator', 'Text', null)).toThrow('standing');
    const post = fixture.post('wren-scout', 'grants', 'Title', 'Text');
    expect(post.author).toBe('wren-scout');
    expect(post.revisions[0]?.hash).toBe('0x' + createHash('sha256').update(post.revisions[0]!.content!).digest('hex'));
    for (const revision of fixture.read().posts.find(p => p.id === 'pollinator')!.revisions) expect(revision.hash).toBe('0x' + createHash('sha256').update(revision.content!).digest('hex'));
    expect(fixture.reply('wren-scout', 'pollinator', 'Text', 'r2').author).toBe('wren-scout');
    expect(() => fixture.reply('wren.eth', 'pollinator', 'Text', 'r3')).toThrow();
  });
  it('keeps moderator state and refuses agent votes', () => {
    const fixture = createSocialFixture();
    expect(fixture.read().posts.find(p => p.id === 'pollinator')?.replies.find(r => r.hidden)?.hidden).toMatchObject({ reason: expect.any(String), challenge: '#/forum/challenge/kestrel.eth' });
    expect(() => fixture.vote('wren-scout', 'pollinator')).toThrow();
    for (const agent of Object.values(agents)) expect(humans[agent.human].attested).toBe(true);
    expect(agents['wren-scout'].cannot).toEqual(['vote', 'stake', 'challenge', 'serve as a Keeper', 'sign']);
  });
  it('returns unusable fixture previews with configured values', () => {
    expect(socialConfig.humanityDepositRaw).toBe('10000000000000000000');
    for (const tx of [buildAttest('meadow.eth'), buildLinkAgent('wren.eth', 'wren-scout'), buildChallengeLink('kestrel.eth', 'wren-scout')]) {
      expect(tx).toMatchObject({ fixtureOnly: true, submitted: false, simulation: { status: 'not-run' }, policy: { checks: [{ status: 'fail' }] } });
    }
    expect(buildAttest('meadow.eth').decoded.args.depositRaw).toBe(socialConfig.humanityDepositRaw);
  });
});
