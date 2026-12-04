import { describe, expect, it } from 'vitest';
// @ts-expect-error Browser module is plain JavaScript.
import { findLinkedProposals, linkedPostId, orderLinkedProposals } from '../../src/web/app/community-forum.js';
const id='29b81f72-c94b-4dfc-a876-79c73c8bdaa4';
describe('proposal forum back-links',()=>{
  it('matches the post fragment independently of host and rejects unrelated fragments',()=>{
    expect(linkedPostId(`https://old.example:1234/#/forum/post/${id}`)).toBe(id);
    expect(linkedPostId(`#/forum/post/${id}/extra`)).toBeNull();
  });
  it('checks every page and resolves missing list metadata',async()=>{
    const calls:string[]=[];const api=async (path:string)=>{calls.push(path);if(path==='proposals')return {rows:[{id:'2',link:`http://old.invalid/#/forum/post/${id}`}],hasNext:true};if(path==='proposals?page=2')return {rows:[{id:'3'}],hasNext:false};return {metadata:{link:`#/forum/post/${id}`}};};
    const result=await findLinkedProposals(api,id);expect(result.matches.map((r:{id:string})=>r.id)).toEqual(['2','3']);expect(result.partial).toBe(false);expect(calls).toContain('proposals/3');
  });
  it('reports incomplete reads instead of claiming complete coverage',async()=>{const result=await findLinkedProposals(async()=>{throw Error('offline');},id);expect(result).toEqual({matches:[],partial:true});});
  it('marks an unavailable list source as incomplete',async()=>{const result=await findLinkedProposals(async()=>({rows:[],hasNext:false,coverage:'no-list-source'}),id);expect(result.partial).toBe(true);});
});

describe('linked proposal presentation',()=>{
  it('uses live dispute status and measured progress',async()=>{
    // @ts-expect-error Browser module is plain JavaScript.
    const {proposalPresentation}=await import('../../src/web/app/community-forum.js');
    expect(proposalPresentation({state:'Active',detail:{data:{status:'Active',requestedAmount:'100'},court:{challengeState:'Disputed'},display:{currentShare:.2,neededShare:.4}}})).toEqual({status:'Disputed',signal:false,ratio:50});
  });
  it('does not invent a threshold percentage for signaling',async()=>{
    // @ts-expect-error Browser module is plain JavaScript.
    const {proposalPresentation}=await import('../../src/web/app/community-forum.js');
    expect(proposalPresentation({state:'Active',detail:{data:{status:'Active',requestedAmount:'0'},display:{currentShare:.2,neededShare:.4}}})).toEqual({status:'Voting',signal:true,ratio:null});
  });
});

it('selects the newest open proposal ahead of closed proposals', () => {
  const rows = [{id:'8',state:'Executed'}, {id:'3',state:'Active'}, {id:'7',state:'Active'}, {id:'4',state:'Cancelled'}];
  expect(orderLinkedProposals(rows).map((row:{id:string}) => row.id)).toEqual(['7','3','8','4']);
});
