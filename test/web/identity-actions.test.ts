import { describe, expect, it } from 'vitest';
// @ts-expect-error Browser module is plain JavaScript.
import { identityActions } from '../../src/web/app/identity.js';
const me = '0x1111111111111111111111111111111111111111';
const other = '0x2222222222222222222222222222222222222222';
const zero = '0x0000000000000000000000000000000000000000';
const base = {account:me,member:me,timestamp:'100',verified:false,application:null,memberChallenge:null};
const app = {id:'7',status:1,challengeDeadline:'110',responseDeadline:'120',challenger:other,defender:zero,rulingReady:false};
const member = {id:'8',status:1,responseDeadline:'120',challenger:other,defender:zero,rulingReady:false};
const labels = (q: object) => identityActions({...base,...q}).map((item: {action:string}) => item.action);
describe('identity controls follow the connected account and on-chain state', () => {
  it('shows application and finalization only when appropriate', () => {
    expect(labels({})).toEqual(['apply']);
    expect(labels({application:app})).toEqual([]);
    expect(labels({application:app,timestamp:'110'})).toEqual(['finalize']);
    expect(labels({member:other,application:app})).toEqual(['challenge-application']);
    expect(labels({member:other,application:app,timestamp:'110'})).toEqual([]);
  });
  it('offers defense, default and resolution only in their valid windows', () => {
    const challenged = {...app,status:2};
    expect(labels({application:challenged})).toEqual(['defend-application']);
    expect(labels({application:challenged,timestamp:'120'})).toEqual([]);
    expect(labels({member:other,application:{...challenged,challenger:me},timestamp:'120'})).toEqual(['default-application']);
    expect(labels({application:{...challenged,defender:me,rulingReady:false}})).toEqual([]);
    expect(labels({application:{...challenged,defender:me,rulingReady:true}})).toEqual(['resolve-application']);
    expect(labels({verified:true,memberChallenge:member})).toEqual(['defend-member']);
    expect(labels({verified:true,memberChallenge:member,timestamp:'120'})).toEqual([]);
    expect(labels({member:other,verified:true,memberChallenge:{...member,challenger:me},timestamp:'120'})).toEqual(['default-member']);
    expect(labels({verified:true,memberChallenge:{...member,status:2,rulingReady:true}})).toEqual(['resolve-member']);
    expect(labels({member:other,verified:true})).toEqual(['challenge-member']);
    expect(labels({verified:true})).toEqual([]);
  });
});

it('hashes a canonical statement and link as UTF-8 SHA-256', async () => {
  // @ts-expect-error Browser module is plain JavaScript.
  const { evidenceDigest } = await import('../../src/web/app/identity.js');
  const { createHash } = await import('node:crypto');
  const expected = '0x' + createHash('sha256').update(JSON.stringify({statement:'A statement',link:'https://example.test/evidence'})).digest('hex');
  expect(await evidenceDigest('A statement','https://example.test/evidence')).toBe(expected);
});

it('explains missing or invalid evidence without asking for a raw hash', async () => {
  // @ts-expect-error Browser module is plain JavaScript.
  const { identityEvidenceRefusal } = await import('../../src/web/app/identity.js');
  expect(identityEvidenceRefusal('', '')).toBe('Enter a statement or evidence link before preparing this action.');
  expect(identityEvidenceRefusal('A statement', 'http://example.test')).toBe('Enter a valid HTTPS evidence link.');
  expect(identityEvidenceRefusal('A statement', '')).toBeNull();
  expect(identityEvidenceRefusal('', 'https://example.test')).toBeNull();
});
