import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
const a='0x'+'11'.repeat(20), target='0x'+'22'.repeat(20), hash='0x'+'aa'.repeat(32), other='0x'+'bb'.repeat(32);
const server=await startApp();
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}:{}),args:['--disable-background-networking']});
try {
 for (const [action,label] of [['open-appeal','Check if the appeal period can open'],['close-appeal','Close appeal period'],['settle-rewards','Settle case']]) {
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
 await page.addInitScript(({a,hash,other})=>{window.calls=[]; window.ethereum={on:()=>{},request:async({method,params})=>{window.calls.push([method,params]);if(method==='eth_chainId')return '0x7a69';if(method==='eth_accounts'||method==='eth_requestAccounts')return [a];if(method==='eth_getBlockByNumber')return {hash:params[0]==='latest'?other:hash};if(method==='eth_sendTransaction')throw Error('unexpected send');}}},{a,hash,other});
 let reads=0, missingContract=action==='open-appeal';
 await page.route('**/api/**',async route=>{const u=new URL(route.request().url()), path=u.pathname.slice(5);let data={};
 if(path==='networks')data={networks:[{id:'deployment',label:'Local fork',enabled:true}],selected:'deployment'};
 if(path==='signing-binding')data={chainId:31337,allowed:true,checkpoint:{blockNumber:1,blockHash:hash}};
 if(path==='proposals')data={rows:[]};
 if(path==='proposals/21')data={court:{challengeState:'Disputed',period:'appeal',coreDispute:'3',challenge:'1'},data:{status:'Active'},block:'2'};
 if(path==='jury/proposals/21')data={jury:{seats:[],roundId:'0',canPreview:false,period:action==='settle-rewards'?'execution':'appeal',totalSeats:'3'},evidence:{items:[],status:'available'},timing:{transition:'available'}};
 const quote={id:'21',account:a,coreId:'3',localId:'7',block:'2',blockHash:hash,actions:[action]};
 if(path==='case-actions/21'){if(u.searchParams.has('blockHash'))assert.equal(u.searchParams.get('blockHash'),other);reads++;data=u.searchParams.has('blockHash')?{...quote,blockHash:other,actions:[]}:quote;}
 if(path==='preview/case-action')data={...quote,action,tx:{from:a,to:target,chainId:31337,value:'0',data:'0x',deployment:'local-fork',...(missingContract?{}:{contract:'KeeperCore'}),simulation:{blockNumber:'2',blockHash:hash,status:'success'}}};
 await route.fulfill({json:data});});
 await page.addInitScript(() => localStorage.setItem('honey-wallet-disconnected','1'));
 await page.goto(`http://127.0.0.1:${server.address().port}/#/case/21`);
 await page.locator('#wallet-connect').click();
 await page.getByRole('button',{name:label}).click();
 if(missingContract) { await page.getByText('Could not verify this action. Review it again.').waitFor(); assert.equal(await page.locator('[data-confirm-action]:visible').count(),0); missingContract=false; await page.getByRole('button',{name:label}).click(); }
 const preview=page.locator('.tx');
 if (action==='settle-rewards') {
  await page.getByText('What changes',{exact:true}).waitFor();
  assert.equal(await page.getByText('3',{exact:true}).count(),1);
 } else {
  await preview.getByText('Local fork',{exact:true}).waitFor();
  assert.equal(await preview.locator('[title="'+a+'"]').count(),1);
 }
 assert.equal(await preview.locator('details').count(),0);
 assert.equal(await page.locator('.signing-panel').count(),1);
 assert(!String(await preview.innerText()).includes('local-fork'));
 const before=reads;await page.locator('[data-confirm-action]:visible').click();
 await page.getByText('The case changed. Check the available actions again.').waitFor();
 assert.equal(reads,before+1);const calls=await page.evaluate(()=>window.calls);assert(calls.some(([m,p])=>m==='eth_getBlockByNumber'&&p[0]==='latest'));assert(!calls.some(([m])=>m==='eth_sendTransaction'));
 await page.close();
 console.log(`${action}: Sign refuses a changed wallet-tip case.`);
 }
} finally {await browser.close();await new Promise(r=>server.close(r));}
