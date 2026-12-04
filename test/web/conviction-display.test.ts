import { expect, it } from 'vitest';
import { proposalConvictionDisplay } from '../../src/web/conviction-display.js';

const parameters = { poolBalanceRaw:'100', effectiveSupplyRaw:'100', decay:'50', maxRatio:'50', weight:'1', base:'100' };
const proposal = { requestedAmount:'25', stableRequestAmount:false, convictionLast:'8', blockLast:'10', stakedTokens:'20', status:'Active' };
it('projects the pinned snapshot and omits an unproven personal share', () => {
  expect(proposalConvictionDisplay(proposal, parameters, '11', null, false)).toMatchObject({currentShare:.12, forecastShare:.2, neededShare:.155, outcome:'mayPass', yoursShare:null});
});
it('uses reconciled history and freezes a paused proposal', () => {
  const history = [{blockNumber:'9',stakeAfterRaw:'2'}];
  expect(proposalConvictionDisplay({...proposal,status:'Paused'}, parameters, '11', history, true)).toMatchObject({currentShare:.04, forecastShare:null, yoursShare:.01, outcome:'paused'});
});
it('omits the threshold when a stable request cannot be converted and handles signalling', () => {
  expect(proposalConvictionDisplay({...proposal,stableRequestAmount:true}, parameters, '10', null, false)).toMatchObject({outcome:'unknown', neededShare:null});
  expect(proposalConvictionDisplay({...proposal,requestedAmount:'0'}, parameters, '10', null, false)).toMatchObject({outcome:'signalling', neededShare:null});
});
