import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
const account='0x'+'11'.repeat(20), hash='0x'+'aa'.repeat(32), token={address:account,symbol:'DEMOHNY',decimals:18};
const server=await startApp();
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--disable-background-networking']});
try {for (const width of [1280,390]) for(const populated of [false,true]) {
 const page=await browser.newPage({viewport:{width,height:900}}); page.setDefaultTimeout(10000);
 await page.addInitScript(({account,hash})=>{window.ethereum={on(){},request:async({method})=>['eth_accounts','eth_requestAccounts'].includes(method)?[account]:method==='eth_chainId'?'0x64':method==='eth_getBlockByNumber'?{hash}:null};},{account,hash});
 await page.route('**/api/**',async route=>{const p=new URL(route.request().url()).pathname.slice(5);let data={};
  if(p==='networks')data={networks:[{id:'deployment',label:'Test DAO',enabled:true}],selected:'deployment'};
  if(p==='signing-binding')data={allowed:true,chainId:100,deployment:'test-dao',checkpoint:{blockNumber:1,blockHash:hash}};
  if(p==='auth/session')data={account};
  if(p==='wallet-balance')data={balanceRaw:'4000000000000000000',token};
  if(p==='support-summary')data={totalStakeRaw:populated?'2000000000000000000':'0',walletBalanceRaw:'4000000000000000000',unallocatedRaw:populated?'2000000000000000000':'4000000000000000000',token,proposals:populated?[{proposalId:'9',stakeRaw:'1000000000000000000',status:'Active'},{proposalId:'12',stakeRaw:'1000000000000000000',status:'Active'}]:[]};
  if(p==='proposals/9'||p==='proposals/12')data={metadata:{title:p.endsWith('/9')?'Translate the handbook':'Fund the meetup'},data:{status:'Active',requestedAmount:p.endsWith('/9')?'0':'300000000000000000000'},display:{currentShare:p.endsWith('/9')?.039:.021,forecastShare:.047,neededShare:p.endsWith('/9')?.044:.035,yoursShare:0,othersShare:0,outcome:'mayPass',blocksToPass:86400,extraSupportNeeded:null},tokens:{support:token,requested:token}};
  if(p==='proposals/1')data={data:{status:'Active',reservedAbstain:true,requestedAmount:'0'},court:{state:'Unknown'},display:null,accountStakeRaw:'2000000000000000000',tokens:{support:token,requested:token}};
  await route.fulfill({json:data});});
 await page.goto(`http://127.0.0.1:${server.address().port}/#/my-support`);
 await page.getByRole('heading',{name:'My support'}).waitFor();
 await page.waitForTimeout(400);
 if(await page.locator('#main [data-connect-wallet]').isVisible()) await page.locator('#wallet-connect').click();
 await page.waitForURL(/#\/account\/support$/);
 await page.locator('.account-support-total').getByText(populated ? '2 DEMOHNY' : '0 DEMOHNY',{exact:true}).waitFor();
 const rows = page.locator('.account-support-row');
 assert.equal(await rows.count(),populated?2:0);
 if (populated) {
  assert.match(await rows.first().innerText(),/Signaling proposal[\s\S]*Translate the handbook[\s\S]*1 DEMOHNY/);
  assert.match(await rows.last().innerText(),/Funding proposal[\s\S]*Fund the meetup[\s\S]*1 DEMOHNY/);
  assert.equal(await rows.first().getByRole('link').getAttribute('href'),'#/proposal/9');
  assert.equal(await rows.last().getByRole('link').getAttribute('href'),'#/proposal/12');
 } else await page.getByText('No support yet',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false); await page.close();
}console.log('PASS: My support populated and empty at both widths');} finally {await browser.close();await new Promise(r=>server.close(r));}
