import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {}), args:['--disable-background-networking']});
const a='0x'+'11'.repeat(20), other='0x'+'22'.repeat(20), hash='0x'+'aa'.repeat(32);
for (const impl of ['app']) {
 const portServer=await startApp();
 let currentId='7', reads=0, identityReads=0; const page=await browser.newPage(); page.setDefaultTimeout(4000);const errors=[],previews=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(({a,hash})=>{window.handlers={};window.ethereum={on:(k,cb)=>window.handlers[k]=cb,request:async({method})=>({eth_requestAccounts:[a],eth_accounts:[a],eth_chainId:'0x7a69',eth_getBlockByNumber:{hash}}[method])}},{a,hash});
 await page.route('**/api/**',async route=>{
 const url=new URL(route.request().url()), seg=url.pathname.slice(5); let data={};
 if(seg==='networks') data={networks:[{id:'deployment',label:'Local fork',enabled:true}],selected:'deployment'};
 if(seg==='signing-binding') data={chainId:31337,allowed:true,checkpoint:{blockNumber:1,blockHash:hash}};
 if(seg==='identity' && ++identityReads===1) { await route.fulfill({status:503,json:{error:{message:'Temporary read failure'}}}); return; }
 if(seg==='identity') data={identity:url.searchParams.get('account')===other ? {applicationStatus:'pending',challengeDeadline:'1893456000'} : {applicationStatus:'verified',verified:true},block:'123'};
 if(seg==='identity-actors') data={actors:{verifiedKeeper:a,pendingApplicant:other}};
 if(seg==='stake') data={eligible:true,currentStakeRaw:'1',token:{symbol:'HNY',decimals:18},block:'123'};
 if(seg==='identity-flow' && ++reads===3) { await route.fulfill({status:503,json:{error:{message:'Temporary read failure'}}}); return; }
 if(seg==='identity-flow') data={account:url.searchParams.get('account'),member:a,application:{id:currentId,status:1,challengeDeadline:'99'},verified:false,timestamp:'100',applicationBond:'1',allowance:'1',available:'1',feeCost:'0',feeBalance:'0',challengeBond:'1',responseBond:'1',challengeDuration:'10',responseDuration:'10',blockHash:hash};
 if(seg==='preview/identity') {previews.push(route.request().postDataJSON());data={tx:{from:a,to:other,chainId:31337,value:'0',data:'0x',deployment:'local-fork',contract:'IdentityRegistry',simulation:{blockNumber:'123',blockHash:hash,status:'success'}}}}
 await route.fulfill({json:data});
 });
 try {
 await page.addInitScript(() => localStorage.setItem('honey-wallet-disconnected','1'));
 await page.goto('http://127.0.0.1:'+portServer.address().port+'/#/u/'+a);
  await page.getByText('Could not load the verification status.').waitFor(); assert.equal(await page.getByText(/Status unavailable|Unavailable/).count(),0); await page.locator('#identity-retry').click(); await page.locator('#main').getByText('Verified member',{exact:true}).first().waitFor(); await page.locator('#wallet-connect').click();await page.locator('[data-action=finalize]').click();
 await page.locator('[data-confirm-action]:visible').waitFor();
 await page.evaluate(()=>window.handlers.chainChanged('0x7a69'));await page.getByRole('button',{name:'Refresh details'}).evaluate(button => { button.click(); button.click(); });
 await page.getByText(/Could not load identity actions. Temporary read failure/).waitFor(); await page.locator('#identity-result').getByRole('button',{name:'Retry',exact:true}).click(); await page.locator('[data-action=finalize]').waitFor();
 await page.locator('[data-action=finalize]').click(); await page.locator('[data-confirm-action]:visible').waitFor();
 await page.evaluate(()=>window.handlers.chainChanged('0x7a69')); await page.getByRole('button',{name:'Refresh details'}).click();
 await page.locator('[data-confirm-action]:visible').waitFor();
 await page.goto('http://127.0.0.1:'+portServer.address().port+'/#/u/'+other+'/attest');  await page.locator('.identity-heading').getByText('Pending', {exact:true}).waitFor(); assert.deepEqual(errors,[]); console.log('Identity rebuild handles read failure and retry');
 }finally{await page.close();await new Promise(r=>portServer.close(r))}
}
await browser.close();
