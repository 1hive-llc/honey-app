import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {}), args:['--disable-background-networking']});
const a='0x'+'11'.repeat(20), other='0x'+'22'.repeat(20), hash='0x'+'aa'.repeat(32);
for (const impl of ['app']) {
 const portServer=await startApp();
 let currentId='7'; const page=await browser.newPage(); page.setDefaultTimeout(4000);const errors=[],previews=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(({a,hash})=>{window.handlers={};window.ethereum={on:(k,cb)=>window.handlers[k]=cb,request:async({method})=>({eth_requestAccounts:[a],eth_accounts:[a],eth_chainId:'0x7a69',eth_getBlockByNumber:{hash}}[method])}},{a,hash});
 await page.route('**/api/**',async route=>{
 const url=new URL(route.request().url()), seg=url.pathname.slice(5); let data={};
 if(seg==='networks') data={networks:[{id:'deployment',label:'Local fork',enabled:true}],selected:'deployment'};
 if(seg==='signing-binding') data={chainId:31337,allowed:true,checkpoint:{blockNumber:1,blockHash:hash}};
 if(seg==='identity-flow') data={account:url.searchParams.get('account'),member:a,application:{id:currentId,status:1,challengeDeadline:'99'},verified:false,timestamp:'100',applicationBond:'1',allowance:'1',available:'1',feeCost:'0',feeBalance:'0',challengeBond:'1',responseBond:'1',challengeDuration:'10',responseDuration:'10',blockHash:hash};
 if(seg==='preview/identity') {previews.push(route.request().postDataJSON());data={tx:{from:a,to:other,chainId:31337,value:'0',data:'0x',deployment:'local-fork',contract:'IdentityRegistry',simulation:{blockNumber:'123',blockHash:hash,status:'success'}}}}
 await route.fulfill({json:data});
 });
 try {
 await page.goto('http://127.0.0.1:'+portServer.address().port+'/#/u/'+a);
 await page.locator('#wallet-connect').click();await page.locator('[data-action=finalize]').click();
 await page.locator('[data-confirm-action]:visible').waitFor();
 currentId='8'; await page.evaluate(()=>window.handlers.chainChanged('0x7a69'));await page.getByRole('button',{name:'Refresh details'}).click();
 await page.waitForTimeout(300);assert.equal(previews.length,1); assert.equal(previews[0].id,'7'); assert.deepEqual(errors,[]); await page.getByText('The verification record changed. Choose the action again.').waitFor(); console.log('Identity rebuild preserves the original target');
 }finally{await page.close();await new Promise(r=>portServer.close(r))}
}
await browser.close();
