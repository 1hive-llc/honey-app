import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
const account='0x'+'11'.repeat(20), hash='0x'+'aa'.repeat(32), txhash='0x'+'bb'.repeat(32), token={address:account,symbol:'DEMOHNY',decimals:18}, unit=10n**18n;
const server=await startApp();
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--disable-background-networking']});
try {for (const width of [1280,390]) {
 let stage=0, checks=[], reusable=false, stale=false, closed=false, withdrawRequest=null, stakePreviews=0;
 const page=await browser.newPage({viewport:{width,height:900}}); page.setDefaultTimeout(12000);
 await page.addInitScript(({account,hash,txhash})=>{window.ethereum={on(){},request:async({method})=>{if(['eth_accounts','eth_requestAccounts'].includes(method))return [account];if(method==='eth_chainId')return '0x64';if(method==='eth_getBlockByNumber')return {hash};if(method==='wallet_getCapabilities')return {};if(method==='eth_sendTransaction')return txhash;if(method==='eth_getTransactionReceipt')return {transactionHash:txhash,blockNumber:'0x2',status:'0x1'};throw Error(method);}}},{account,hash,txhash});
 const transaction=(kind,id)=>({from:account,to:account,chainId:100,value:'0',data:'0x',deployment:'test-dao',contract:'ConvictionVoting',intent:{kind,proposalId:id,amount:String(unit)},simulation:{status:'success',blockNumber:'1',blockHash:hash}});
 await page.route('**/api/**',async route=>{const u=new URL(route.request().url()),p=u.pathname.slice(5),body=route.request().postDataJSON();let data={};
  if(p==='networks')data={networks:[{id:'deployment',label:'Test DAO',enabled:true}],selected:'deployment'};
  if(p==='signing-binding')data={allowed:true,chainId:100,deployment:'test-dao',checkpoint:{blockNumber:1,blockHash:hash}};
  if(p==='auth/session')data={account};
  if(p==='proposals')data={rows:[{id:'21',title:'Destination',state:'Active'},{id:'22',title:'Source',state:'Active'}]};
  if(p==='proposals/21')data={data:{status:closed?'Executed':'Active',stakedTokens:String(stage>=2?unit:0n),requestedAmount:'1',submitter:account,beneficiary:account},court:{state:'Unknown'},display:{currentShare:0,forecastShare:0,neededShare:.04,yoursShare:0,othersShare:0,outcome:'wontPass',blocksToPass:null,extraSupportNeeded:String(unit)},convictionParameters:{totalStakedRaw:String(2n*unit),minimumStakeRaw:String(10n*unit),effectiveSupplyRaw:String(10n*unit),decay:'9',base:'10'},accountStakeRaw:String(stage>=2?unit:0n),tokens:{support:token,requested:token}};
  if(p==='support-summary')data={totalStakeRaw:String((stage===1?1n:2n)*unit),walletBalanceRaw:String(4n*unit),unallocatedRaw:String((stage===1?3n:2n)*unit),token,proposals:[{proposalId:'22',stakeRaw:String((stage||stale?1n:2n)*unit),status:reusable?'Executed':'Active'},...(stage>=2?[{proposalId:'21',stakeRaw:String(unit),status:'Active'}]:[])]};
  if(p==='wallet-balance')data={balanceRaw:String(4n*unit),token};
  if(p==='preview/conviction-withdraw'){withdrawRequest=body;data={support:{accountBeforeRaw:String(2n*unit),accountAfterRaw:String(unit),totalBeforeRaw:String(2n*unit),totalAfterRaw:String(unit),token},tx:transaction('conviction.withdraw',body.id)};}
  if(p==='preview/conviction-stake'){stakePreviews++;const amount=BigInt(body.amount)*unit;data={support:{accountBeforeRaw:'0',accountAfterRaw:String(amount),totalBeforeRaw:'0',totalAfterRaw:String(amount),token},tx:transaction('conviction.stake','21')};}
  if(p==='signing-check'){checks.push(body.intent.kind);data={tx:transaction(body.intent.kind,body.intent.proposalId),simulation:{status:'success',blockNumber:'1',blockHash:hash}};}
  if(p==='signing-receipt'){stage++;data={status:'success',hash:txhash};}
  await route.fulfill({json:data});});
 await page.goto(`http://127.0.0.1:${server.address().port}/#/proposal/21`);
 await page.locator('#support-form').waitFor();
 if (await page.locator('[data-connect]').isVisible()) await page.locator('[data-connect]').click();
 try { assert.equal(await page.locator('[data-journey-where] a').getAttribute('href'),'#/my-support');
 await page.locator('[data-move]:visible').click(); } catch(e) { console.log(await page.locator('#support-form').innerText()); throw e; }
 await page.locator('#support-form [name=amount]').fill('1');
 assert.match(await page.locator('[data-support-estimate]').innerText(),/With your 1 DEMOHNY, it could pass in less than a day/);
 await page.locator('#support-form [type=submit]').click();
 await page.locator('.signing-panel').waitFor({state:'visible'});
 assert.match(await page.locator('.signing-panel-heading span').innerText(),/Destination · proposal #21/);
 assert.equal(await page.locator('.proposal-sequence li').count(),2);
 await page.locator('[data-confirm-action]').click();
 await page.waitForFunction(()=>document.querySelectorAll('.proposal-sequence [data-state=done]').length===1);
 await page.locator('.proposal-sequence [aria-current=step]').waitFor();
 await page.locator('[data-confirm-action]:visible').click();
 await page.waitForFunction(()=>document.querySelectorAll('.proposal-sequence [data-state=done]').length===2);
 assert.deepEqual(checks,['conviction.withdraw','conviction.stake']);
 assert.equal(stage,2);
 assert.equal(await page.locator('.journey-signing-body > p.note:visible').count(),0);
 assert.equal(await page.locator('.signing-panel').getByText('First change done. One more to confirm').isVisible(),false);
 await page.getByRole('button',{name:'Back to the proposal',exact:true}).click();
 stage=0; reusable=true;
 await page.reload();
 await page.waitForFunction(()=>document.querySelector('#support-form')?.dataset.current === '0');
 await page.waitForFunction(()=>document.querySelector('#support-form [data-support-max]')?.textContent === '4');
 assert.equal(await page.locator('#support-form [data-support-max]').innerText(),'4');
 await page.locator('#support-form [name=amount]').fill('5');
 assert.match(await page.locator('#support-form [data-support-error]').innerText(),/^You have 4 DEMOHNY free\. Lower the amount\.$/);
 assert.equal(await page.locator('#support-form [type=submit]').isDisabled(),true);
 await page.locator('#support-form [name=amount]').fill('3'); await page.locator('#support-form [type=submit]').click();
 await page.locator('.signing-panel').waitFor({state:'visible'});
 const ledger=await page.locator('.support-preview').innerText();
 assert.match(ledger,/released/); assert.match(ledger,/2 → 3 DEMOHNY/); assert.match(ledger,/2 → 1 DEMOHNY/);
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 reusable=false; stale=false; await page.reload();
 await page.locator('[data-move]:visible').click(); await page.locator('#support-form [name=amount]').fill('1'); await page.locator('#support-form [type=submit]').click();
 await page.locator('.signing-panel').waitFor({state:'visible'});
 const beforeChecks=checks.length, beforePreviews=stakePreviews; stale=true;
 await page.locator('[data-confirm-action]').click();
 await page.waitForFunction(()=>document.querySelector('#transaction-progress > section')?.hidden === true);
 await page.getByText('Your support changed. Review the move again before confirming.').waitFor();
 assert.equal(checks.length,beforeChecks); assert.equal(stakePreviews,beforePreviews); assert.equal(stage,0);
 closed=true; stage=2; stale=false; await page.reload();
 await page.locator('[data-remove]:visible').waitFor();
 assert.equal(await page.locator('#support-form [name=amount]').isVisible(),false);
 await page.reload(); await page.locator('[data-remove]:visible').click();
 await page.locator('.signing-panel:not(.signing-panel-closed)').waitFor();
 assert.equal(withdrawRequest.id,'21'); assert.equal(withdrawRequest.amount,'1');
 await page.close();
} console.log('PASS: move support uses two checked confirmations at both widths');} finally {await browser.close();await new Promise(r=>server.close(r));}
