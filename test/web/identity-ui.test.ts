import { describe, expect, it } from 'vitest';
// @ts-expect-error Browser module is plain JavaScript.
import { identityCopy, identityPresentation, formatDuration } from '../../src/web/app/identity.js';

describe('identity status copy', () => {
  it.each([
    ['none', 'Not verified'],
    ['pending', 'Pending'],
    ['ready-to-finalize', 'Ready to complete verification'],
    ['challenged', 'Challenged'],
    ['verified', 'Verified member'],
    ['rejected', 'Rejected'],
    ['unknown', 'Status unavailable'],
  ])('maps %s', (applicationStatus, expected) => {
    expect(identityCopy({ applicationStatus, challengeDeadline: '1893456000', verified: true })).toBe(expected);
  });
  it('fails closed for missing or inconsistent data', () => {
    expect(identityCopy(null)).toBe('Status unavailable');
    expect(identityCopy({ applicationStatus: 'pending' })).toBe('Status unavailable');
    expect(identityCopy({ applicationStatus: 'verified', verified: false })).toBe('Status unavailable');
  });
});

it('uses the specified tones and next steps', () => {
  const cases = [
    ['none', 'neutral', "This account has not applied for verification. Apply for membership verification."],
    ['pending', 'amber', 'Anyone can challenge until Jan 1, 2030, 12:00 AM UTC. After that you can complete verification.'],
    ['ready-to-finalize', 'blue', 'The challenge window has closed. It becomes verified when verification is complete.'],
    ['challenged', 'rose', 'Keepers are deciding this in Disputes.'],
    ['verified', 'green', 'This account can post, vote, serve as a Keeper and link agents.'],
    ['rejected', 'neutral', "This account is not verified. It can apply again."],
  ];
  for (const [applicationStatus, tone, next] of cases) expect(identityPresentation({ applicationStatus, challengeDeadline: '1893456000', verified: true })).toMatchObject({tone, next});
  expect(identityPresentation(null)).toMatchObject({tone:'neutral', state:'unavailable'});
});


it('formats on-chain durations without losing precision', () => {
  expect(formatDuration('1800')).toBe('30 minutes');
  expect(formatDuration('90061')).toBe('1 day 1 hour 1 minute 1 second');
  expect(formatDuration('0')).toBe('0 seconds');
  expect(formatDuration('-1')).toBe('Unavailable');
});

it('presents an unregistered registry response with an apply next step', () => {
  expect(identityPresentation({account:'0x0000000000000000000000000000000000000123', applicationId:'0', applicationStatus:'none', challengeDeadline:null, verified:false, identityStatus:0})).toMatchObject({state:'none', copy:'Not verified', next:'This account has not applied for verification. Apply for membership verification.', date:null});
});

it.each([
  [{applicationStatus:'verified', verified:true}, true],
  [{applicationStatus:'none', verified:false}, false],
  [null, false],
])('shows the verified icon only for a verified author in %j', async (identity, verified) => {
  // @ts-expect-error Browser module is plain JavaScript.
  const {showAuthorIdentities} = await import('../../src/web/app/identity.js');
  const address = '0x' + 'ab'.repeat(20);
  const badges: string[] = [];
  const labels = Array.from({length:2}, () => ({
    dataset:{forumAuthor:address},
    previousElementSibling:{
      classList:{contains:(name:string) => name === 'username'},
      insertAdjacentHTML:(_position:string,html:string) => badges.push(html),
    },
    remove() {},
  }));
  const requests: string[] = [];
  await showAuthorIdentities({querySelectorAll:() => labels}, async (path:string) => {
    requests.push(path);
    if (!identity) throw Error('Unavailable');
    return {identity};
  });
  expect(requests).toEqual(['identity?account=' + address]);
  expect(badges).toHaveLength(verified ? 2 : 0);
  for (const badge of badges) {
    expect(badge).toContain('title="Verified"');
    expect(badge).toContain('aria-label="Verified"');
    expect(badge).toContain('#lucide-badge-check');
  }
});
