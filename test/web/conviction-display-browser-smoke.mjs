import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
const account='0x1111111111111111111111111111111111111111', hash='0x'+'aa'.repeat(32);

const token={address:account,symbol:'HNY',decimals:18};
const server=await startApp();
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--disable-background-networking']});
const states = {
 '24': { label: 'Passed', status: 'Active', outcome: 'passed', currentShare: .039, forecastShare: .04 },
 '25': { label: 'Open', status: 'Active', outcome: 'mayPass', currentShare: .021, forecastShare: .033 },
 '26': { label: 'Challenged', status: 'Paused', outcome: 'paused', currentShare: .031, forecastShare: .04 },
 '27': { label: 'Cancelled', status: 'Cancelled', outcome: 'unknown', currentShare: .028, forecastShare: .04 },
};
async function checkMeter(page, state) {
 const card = page.locator('.forum-status-card');
 await page.locator('.forum-opener .forum-type').getByText(`Funding · ${state.label}`,{exact:true}).waitFor();
 if (state.outcome !== 'mayPass') {
  await card.locator('.support-rows > div').filter({hasText:'Support'}).getByText('1 HNY',{exact:true}).waitFor();
  assert.equal(await card.locator('.feed-meter').count(),0);
  return;
 }
 const bar = card.locator('.feed-meter');
 await bar.waitFor();
 const max = Math.max(.025/.9,state.currentShare);
 assert.ok(Math.abs(Number(await bar.locator('.meter-fill').getAttribute('width')) - state.currentShare / max * 100) < .01);
 assert.ok(Math.abs(Number(await bar.locator('line').getAttribute('x1')) - .025 / max * 100) < .01);
 assert.equal(await bar.locator('.meter-fill').evaluate(segment => getComputedStyle(segment).fill === 'none'),false);
 await card.getByText(/passes at 2.5%/).waitFor();
}
try {
 for(const width of [1280,390]) {
  const page=await browser.newPage({viewport:{width,height:900}});
  await page.addInitScript(({account,hash})=>{window.ethereum={request:async({method})=>method==='eth_requestAccounts'||method==='eth_accounts'?[account]:method==='eth_chainId'?'0x7a69':method==='eth_getBlockByNumber'?{hash}:null,on(){}};},{account,hash});
  await page.route('**/api/**',async route=>{const path=new URL(route.request().url()).pathname.slice(5);let data={};
   if(path==='networks') data={networks:[{id:'deployment',label:'Local fork',enabled:true}],selected:'deployment'};
   if(path==='signing-binding') data={allowed:true,chainId:31337,checkpoint:{blockNumber:1,blockHash:hash}};
   if(path==='proposals') data={rows:[{id:'24',title:'Treasury tools',state:'Active'}],hasNext:false};
   const state = states[path.split('/')[1]];
   if(path.startsWith('proposals/') && state) data={data:{status:state.status,requestedAmount:'1000000000000000000',stakedTokens:'1000000000000000000',submitter:account,beneficiary:account,reservedAbstain:false,stableRequestAmount:false},court:{challengeState:state.outcome === 'paused' ? 'Disputed' : 'Unchallenged'},accountStakeRaw:'1000000000000000000',display:{currentShare:state.currentShare,forecastShare:state.forecastShare,neededShare:.025,yoursShare:state.currentShare-.005,othersShare:.005,outcome:state.outcome,blocksToPass:0,extraSupportNeeded:'0'},convictionParameters:{requestToken:account,poolBalanceRaw:'10000000000000000000',maxRatio:'50',base:'100'},tokens:{requested:token,support:token,pool:token},block:'1'};
   if(path==='wallet-balance') data={balanceRaw:'1000000000000000000',token,block:'1'};
   if(path==='support-summary') data={totalStakeRaw:'0',unallocatedRaw:'0',token,proposals:[]};
   if(path==='preview/conviction-execute') data={tx:{from:account,to:account,chainId:31337,value:'0',data:'0x',deployment:'local-fork',contract:'ConvictionVoting',simulation:{blockNumber:'1',blockHash:hash,status:'success'}}};
   await route.fulfill({json:data});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/#/proposal/24`);
   await page.waitForTimeout(700);
  const connect=page.locator('#wallet-connect'); if(await connect.isVisible()) await connect.click();
  await page.locator('#execute-form button').waitFor();
  await checkMeter(page, states['24'], width);
  await page.getByRole('heading',{name:'Carry it out'}).waitFor();
  assert.equal(await page.locator('#support-form').isVisible(), false);
  await page.getByRole('button',{name:'Change your support'}).click();
  await page.waitForFunction(() => { const action=document.querySelector('#execute-form button')?.closest('.panel'); const support=document.querySelector('#support-form')?.closest('.panel'); return action && support && action.getBoundingClientRect().top < support.getBoundingClientRect().top; });
  await page.locator('.carry-panel').getByText(/^Carrying it out pays 1 HNY to the proposer\.$/).waitFor();
  assert.equal(await page.getByRole('link',{name:'How support works',exact:true}).getAttribute('href'),'#/wiki/how-support-works');
  assert.equal(await page.getByRole('heading',{name:'How a proposal passes',exact:true}).count(),0);
  await page.locator('#execute-form button').click();
  await page.locator('.signing-panel[data-source-id=execute-result] .signing-title').waitFor();
  assert.equal(await page.locator('.signing-panel[data-source-id=execute-result]').locator('[data-confirm-action]:visible').count(),1);
  await page.locator('.signing-panel[data-source-id=execute-result]').getByRole('button',{name:'Close confirmation panel'}).click();
  await page.getByRole('heading',{name:'Carry it out'}).locator('..').getByRole('button',{name:'Carry it out'}).click();
  await page.locator('.signing-panel[data-source-id=execute-result] .signing-title').waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  for (const [id, state] of Object.entries(states).slice(1)) {
   await page.goto(`http://127.0.0.1:${server.address().port}/#/proposal/${id}`);
   await checkMeter(page, state, width);
  }
  await page.close();
 }
 console.log('PASS: eight funding meter and state combinations, two execution reviews');
} finally {
 await browser.close();
 server.close();
}
