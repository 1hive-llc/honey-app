import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
import { mkdir } from 'node:fs/promises';
import {join} from 'node:path';
const account='0x'+'11'.repeat(20), hash='0x'+'aa'.repeat(32), txhash='0x'+'bb'.repeat(32), token={address:account,symbol:'DEMOHNY',decimals:18};
const server=await startApp();
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--disable-background-networking']});
try {
 const output=process.env.HONEY_SCREENSHOT_DIR; if(output) await mkdir(output,{recursive:true});
 for(const width of [1280,390]) for(const theme of ['light','dark']) {
  const page=await browser.newPage({viewport:{width,height:width===390?844:900}});page.setDefaultTimeout(10000);
  await page.addInitScript(({account,hash,txhash})=>{window.ethereum={on(){},request:async({method})=>{if(method==='eth_accounts'||method==='eth_requestAccounts')return [account];if(method==='eth_chainId')return '0x64';if(method==='eth_getBlockByNumber')return {hash};if(method==='wallet_getCapabilities')return {};if(method==='eth_sendTransaction' && window.rejectTransaction) { const error=Error('User rejected request'); error.code=4001; throw error; } if(method==='eth_sendTransaction')return window.holdTransaction ? new Promise(resolve=>{window.releaseTransaction=()=>resolve(txhash);}) : txhash;if(method==='eth_getTransactionReceipt' && window.holdReceipt)return null;if(method==='eth_getTransactionReceipt')return {transactionHash:txhash,blockNumber:'0x2',status:'0x0'};if(method==='personal_sign')return new Promise(()=>{});throw Error('Unexpected request '+method);}}},{account,hash,txhash});
  const tx={from:account,to:account,chainId:100,value:'0',data:'0x',deployment:'test-dao',contract:'ConvictionVoting',intent:{kind:'conviction.stake',proposalId:'21',amount:'1000000000000000000'},simulation:{status:'success',blockNumber:'1',blockHash:hash}};
  await page.route('**/api/**',async route=>{const u=new URL(route.request().url()),p=u.pathname.slice(5);let data={};
   if(p==='networks')data={networks:[{id:'deployment',label:'Test DAO',enabled:true}],selected:'deployment'};
   if(p==='signing-binding')data={allowed:true,chainId:100,deployment:'test-dao',checkpoint:{blockNumber:1,blockHash:hash}};
   if(p==='auth/session')data={account};
   if(p==='auth/challenge')data={nonce:'synthetic',message:'Synthetic sign-in'};
   if(p==='proposals')data={rows:[]};
   if(p==='proposals/21'||p==='proposals/22')data={data:{status:'Active',threshold:'100',convictionLast:'0',stakedTokens:'0',requestedAmount:p==='proposals/22'?'0':'1',submitter:account,beneficiary:account,reservedAbstain:false},court:{state:'Unknown'},display:null,accountStakeRaw:'0',tokens:{support:token,requested:token}};
   if(p==='support-summary')data={totalStakeRaw:'0',walletBalanceRaw:'1935660788898562592594',unallocatedRaw:'1935660788898562592594',token,proposals:[]};
   if(p==='wallet-balance')data={balanceRaw:'10000000000000000000',token};
   if(p==='preview/conviction-stake')data={step:'stake',support:{accountBeforeRaw:'0',accountAfterRaw:'1000000000000000000',totalBeforeRaw:'0',totalAfterRaw:'1000000000000000000',token},tx};
   if(p==='signing-check')data={tx,simulation:tx.simulation};
   if(p==='forum')data={rows:[],account:null};
   await route.fulfill({json:data});});
  await page.goto(`http://127.0.0.1:${server.address().port}/#/proposal/21`);
  await page.locator('#support-form [data-max]:enabled').waitFor();
  assert.equal(await page.locator('.support-panel [data-available]').innerText(),'1,935.66 DEMOHNY free');
  assert.equal(await page.locator('.support-panel [data-available]').getAttribute('title'),'1935.660788898562592594 DEMOHNY free to use here');
  assert.equal(await page.locator('#support-form [data-max]').innerText(),'1,935.66 free');
  assert.equal(await page.locator('#support-form [name=amount]').inputValue(),'0');
  assert.equal(await page.locator('#support-form [data-support-change]').isHidden(),true);
  assert.equal(await page.locator('#support-form button[type=submit]').isDisabled(),true);
  const geometry = await page.locator('#support-form').evaluate(el => { const input=el.querySelector('.support-input').getBoundingClientRect(), max=el.querySelector('[data-max]').getBoundingClientRect(); return {input:input.width, overlap:input.bottom>max.top}; });
  assert(geometry.input > 80 && !geometry.overlap);
  if(output){await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);await page.screenshot({path:join(output,`support-card-${width}-${theme}.png`)});}
  await page.locator('#support-form [data-max]').click();
  assert.equal(await page.locator('#support-form [name=amount]').inputValue(),'1935.660788898562592594');
  assert.match(await page.locator('#support-form [data-support-change]').innerText(),/Your support[\s\S]*1,935\.66 DEMOHNY/);
  await page.locator('#support-form [name=amount]').fill('1'); await page.locator('#support-form button[type=submit]').click();
  await page.getByRole('button',{name:'Close confirmation panel'}).click();
  await page.locator('#support-form button[type=submit]').click();
  await page.locator('.signing-panel:not(.signing-panel-closed)').waitFor({state:'visible'});
  if (width === 390) {
    const geometry = await page.locator('.journey-signing-body').evaluate(el => { el.scrollTop=el.scrollHeight; const row=el.querySelector('.proposal-sequence li:last-child').getBoundingClientRect(), footer=el.nextElementSibling.getBoundingClientRect(); return {rowBottom:row.bottom,footerTop:footer.top}; });
    assert(geometry.rowBottom <= geometry.footerTop, 'sticky footer must not cover the last confirmation row');
  }
  await page.locator('[data-confirm-action]').click(); await page.locator('.tx-status[role=alert]').waitFor();
  assert.match(await page.locator('.tx-status[role=alert]').innerText(),/Nothing has changed\./);
  assert.equal(await page.locator('.tx-status[role=alert]').evaluate(el=>getComputedStyle(el,'::before').content),'"The change did not go through"');
  assert.equal(await page.locator('.proposal-sequence [data-state=failed]').count(),1);
  const retry = page.getByRole('button',{name:'Try again',exact:true});
  assert.equal(await retry.isEnabled(),true);
  await retry.click(); await page.locator('.tx-status[role=alert]').waitFor();
  assert.equal(await page.locator('.proposal-sequence [data-state=failed]').count(),1);
  assert.equal(await page.locator('.signing-caption').isVisible(),false);
  assert.equal(await page.locator('.support-preview').isVisible(),false);
  if(output){await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);await page.screenshot({path:join(output,`failed-transaction-${width}-${theme}.png`)});}
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.goto(`http://127.0.0.1:${server.address().port}/#/proposal/21`);
  await page.locator('#support-form [name=amount]').fill('1'); await page.locator('#support-form button[type=submit]').click();
  await page.evaluate(()=>{window.rejectTransaction=true;});
  await page.locator('[data-confirm-action]').click();
  await page.locator('.signing-panel[data-rejected=true]').waitFor();
  assert.match(await page.locator('.tx-status').innerText(),/declined/i);
  assert.equal(await page.getByRole('button',{name:'Try again',exact:true}).isEnabled(),true);
  await page.evaluate(()=>{window.rejectTransaction=false;});
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.goto(`http://127.0.0.1:${server.address().port}/#/proposal/21`);
  await page.locator('#support-form [name=amount]').fill('1'); await page.locator('#support-form button[type=submit]').click();
  await page.evaluate(()=>{window.holdTransaction=true;});
  await page.locator('[data-confirm-action]').click(); await page.getByText('Check the request in your wallet and confirm there.').first().waitFor();
  assert.equal(await page.locator('[data-confirm-action]').innerText(),'Waiting for your wallet');
  assert.equal(await page.locator('[data-confirm-action]').isDisabled(),true);
  await page.getByRole('button',{name:'Close confirmation panel'}).click();
  await page.getByRole('button',{name:'Confirmation pending'}).click();
  assert.equal(await page.locator('.signing-panel').isVisible(),true);
  await page.evaluate(()=>window.releaseTransaction());
  await page.locator('.tx-status[role=alert]').waitFor();
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.reload(); await page.locator('#support-form [name=amount]:enabled').waitFor();
  await page.locator('#support-form [name=amount]').fill('1'); await page.locator('#support-form button[type=submit]').click();
  await page.evaluate(()=>{window.holdReceipt=true;});
  await page.locator('[data-confirm-action]').click();
  const sent=page.getByRole('button',{name:'Waiting to be recorded'}); await sent.waitFor(); assert.equal(await sent.isDisabled(),true);
  await page.reload();
  await page.goto(`http://127.0.0.1:${server.address().port}/#/proposal/22`);
  await page.reload(); // Start the detail capture without the synthetic pending sign-in.
  await page.locator('.forum-type').getByText('Signaling · Open',{exact:true}).waitFor();
  if(output){await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);await page.screenshot({path:join(output,`signaling-detail-${width}-${theme}.png`)});}
  await page.close();
 }
 console.log('PASS: failed receipt and signaling detail panels at both widths and themes');
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
