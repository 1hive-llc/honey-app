import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
const server=await startApp();
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {}),args:['--disable-background-networking']});
for(const width of [390,1440]) for(const pageName of ['decision','decision-no-date','decision-open','decision-passed','decision-passed-ready','decision-paused','proposal','rejected','voided','unavailable','disputed','unchallenged']){
 const page=await browser.newPage({viewport:{width,height:900}}); let decisionAttempts=0;
 await page.route('**/api/**', async route=>{const path=new URL(route.request().url()).pathname.slice(5); let data={};
 if(path==='networks')data={networks:[{id:'deployment',label:'Local fork',enabled:true}],selected:'deployment'};
 if(path==='signing-binding')data={allowed:true,chainId:31337};
 if(path==='decisions/0' && pageName==='decision-open' && decisionAttempts++ < 2) return route.fulfill({status:429,json:{error:{code:'busy',message:'Too many requests are running. Try again shortly.'}}});
 if(path==='decisions/0')data={id:'0',status:({decision:'Enacted','decision-no-date':'Enacted','decision-open':'Open','decision-passed':'Passed','decision-passed-ready':'Passed','decision-paused':'Paused'})[pageName],court:{coreDispute:'4'},executionScript:'0x00000001',data:{status:'Executed',isOpenForVoting:false,canExecute:pageName === 'decision-passed-ready',yea:'0',nay:'0',totalPower:'100',snapshotBlock:'1',setting:{supportRequiredPct:'500000000000000000',minAcceptQuorumPct:'100000000000000000',voteTime:'86400'}},block:'1',token:null,closeAfter:'1',enactedAt:pageName === 'decision-no-date' ? null : '1700000000'};
 if(path==='proposals/21')data={data:{status:'Active',threshold:'0',convictionLast:'0',stakedTokens:'0',requestedAmount:'0',submitter:'0x0000000000000000000000000000000000000001',beneficiary:'0x0000000000000000000000000000000000000001'},court:{state:['proposal','rejected','voided'].includes(pageName)?'Resolved':'Open',challengeState:({proposal:'Accepted',rejected:'Rejected',voided:'Voided',unavailable:'Waiting',disputed:'Disputed',unchallenged:'Unchallenged'})[pageName],actionId:'1'},block:'1',convictionParameters:{requestToken:'0x0000000000000000000000000000000000000001',poolBalanceRaw:'5000000000000000000'},tokens:{pool:{address:'0x0000000000000000000000000000000000000001',symbol:'HNY',decimals:18}}};
 if(path==='proposals')data={rows:[]}; await route.fulfill({json:data}); });
 await page.goto(`http://127.0.0.1:${server.address().port}/#/${pageName.startsWith('decision')?'decisions/0':'proposal/21'}`);await page.waitForTimeout(300);
 if (pageName.startsWith('decision')) {
  assert.equal(await page.getByRole('link',{name:'Wiki',exact:true}).isVisible(),true);
  const label = {decision:'Carried out','decision-no-date':'Carried out','decision-open':'No votes yet','decision-passed':'Passed','decision-passed-ready':'Passed','decision-paused':'Paused'}[pageName];
  await page.locator('.forum-status-card').getByText(label,{exact:pageName !== 'decision-open'}).waitFor();
  assert.equal(await page.locator('#decision-form, #decision-execute-form').count(),pageName === 'decision-passed-ready' ? 1 : 0);
  assert.equal(await page.locator('.forum-opener [data-vote]').count(),2);
  assert.equal(await page.locator('.forum-item-side [data-vote]').count(),0);
  assert.equal(await page.locator('.decision-runs').innerText(),'');
  assert.equal(await page.locator('.decision-represent').count(),0);
  if (pageName === 'decision-paused') assert.equal(await page.getByRole('link',{name:'View dispute'}).getAttribute('href'),'#/decision-case/0');
 } else {
  assert.equal(await page.locator('.forum-type').innerText(),pageName === 'disputed' ? 'Signaling · Challenged' : pageName === 'proposal' ? 'Signaling · Proposal record: Open' : 'Signaling · Open');
  assert.doesNotMatch(await page.locator('.forum-status-card').innerText(), /passes at|%/);
  assert.equal(await page.locator('#execute-form').count(), 0);
  const expected = {proposal:'Dispute resolved: the proposal was rejected.', rejected:'Dispute resolved: the proposal stands.', voided:'Dispute voided: the proposal stands.', unavailable:'Waiting for the proposer to respond.', disputed:'View dispute', unchallenged:'Challenge'}[pageName];
  await page.locator('.forum-item-side').getByText(expected,{exact:true}).waitFor();
 }
 assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
 assert.equal(await page.locator('#network').count(), 0);
 await page.close();
}
// Verify a non-default token remains consistent from input through simulation.
for (const width of [390,1280]) {
 const page=await browser.newPage({viewport:{width,height:900}});
 const account='0x0000000000000000000000000000000000000001', blockHash='0x'+'ab'.repeat(32);
 await page.route('**/api/**',async route=>{const url=new URL(route.request().url()), path=url.pathname.slice(5); let data={};
  if(path==='networks')data={networks:[{id:'deployment',label:'Local fork',enabled:true}],selected:'deployment'};
  if(path==='proposals')data={rows:[]};
  if(path==='signing-binding')data={allowed:true,chainId:31337};
  if(path==='proposals/21')data={data:{status:'Active'},court:{challengeState:'Unchallenged',actionId:'1'}};
  if(path==='challenge/proposals/21'||path==='preview/challenge')data={kind:'proposals',id:'21',account,blockHash,actionId:'1',eligible:true,token:{symbol:'DEMOHNY',decimals:18},challengerCollateralRaw:'4000000000000000000',arbitratorFeeRaw:'2000000000000000000',totalDebitRaw:'6000000000000000000',maximumOfferRaw:'10000000000000000000',settlementOfferRaw:'1000000000000000000',submitted:false,tx:{chainId:31337,from:account,to:account,data:'0x',value:'0',deployment:'local-fork',contract:'Agreement',simulation:{blockNumber:'123',blockHash,status:'success'}}};
  await route.fulfill({json:data});
 });
 await page.goto(`http://127.0.0.1:${server.address().port}/#/challenge/21`);

 await page.locator('#quote-form input').fill(account); await page.locator('#quote-form button').click();
 await page.getByLabel('Settlement offer (DEMOHNY)').fill('1');
 await page.getByLabel('Public challenge context').fill('Public fixture');
 await page.locator('#preview-form button').click();
 await page.locator('.signing-panel[data-source-id=preview]').getByRole('heading',{name:'Challenge costs'}).waitFor();
 assert.match(await page.locator('.signing-panel[data-source-id=preview]').innerText(), /1 DEMOHNY/);
 assert.match(await page.locator('.signing-panel[data-source-id=preview]').innerText(), /Your wallet will ask you to confirm\./);
 await page.close();
}
console.log('PASS: 24 item states and two token-specific challenge reviews');
await browser.close();server.close();
