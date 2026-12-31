import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
import { join } from 'node:path';
const a='0x'+'11'.repeat(20), target='0x'+'22'.repeat(20), hash='0x'+'aa'.repeat(32);
const server=await startApp();
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--disable-background-networking']});
try {
 for (const width of [390,1280]) for (const theme of ['dark','light']) {
  const page=await browser.newPage({viewport:{width,height:844}}); page.setDefaultTimeout(5000);
  await page.addInitScript(({a,hash})=>{
   window.calls=[]; window.providers=[];
   for(let i=0;i<2;i++) { const listeners={}; const p={on:(event,fn)=>listeners[event]=fn,removeListener:(event,fn)=>{if(listeners[event]===fn) delete listeners[event]},listeners,request:async({method,params})=>{window.calls.push([i,method]); if(method==='eth_chainId')return window.testChain || '0x7a69'; if(method==='eth_accounts'||method==='eth_requestAccounts')return [a]; if(method==='eth_getBlockByNumber')return {hash}; if(method==='eth_sendTransaction')return '0xabc'; if(method==='eth_getTransactionReceipt')return {status:'0x1',blockNumber:'0x2',transactionHash:'0xabc'};}};window.providers.push(p); }
   window.ethereum=window.providers[0];
   window.addEventListener('eip6963:requestProvider',()=>window.providers.forEach((provider,i)=>window.dispatchEvent(new CustomEvent('eip6963:announceProvider',{detail:{info:{uuid:String(i),name:i?'Second wallet':'First wallet',icon:i?'':'data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#4a6"/><path d="M5 9h14v9H5z" fill="white"/></svg>')},provider}}))));
  },{a,hash});
  let caseActions = ['open-appeal'], emptyAfterSecondSend = false;
  await page.route('**/api/**',async route=>{const u=new URL(route.request().url()),path=u.pathname.slice(5);let data={};
   if(path==='networks')data={networks:[{id:'deployment',label:'Local fork',enabled:true}],selected:'deployment'};
   if(path==='signing-binding')data={chainId:31337,allowed:true,rpcUrl:'http://127.0.0.1:8545',checkpoint:{blockNumber:1,blockHash:hash}};
   if(path==='wallet-balance')data={balanceRaw:'80000000000000000000',token:{symbol:'HNY',decimals:18,address:a},block:'2'};
   if(path==='proposals')data={rows:[]};
   if(path==='identity-actors')data={actors:{verifiedKeeper:a,pendingApplicant:target}};
   if(path==='identity')data={identity:{applicationStatus:'verified'},block:'2'};
   if(path==='keeper')data={token:{symbol:'HNY',decimals:18},minimumStakeRaw:'1000000000000000000',heldPerSeatRaw:'100000000000000000',totalStakedRaw:'0',hiddenVotes:false,stakingOpen:true,waitingChanges:'0',standing:u.searchParams.has('account')?{account:a,eligible:true,stakeRaw:'0',heldRaw:'0',depositedRaw:'0',balanceRaw:'80000000000000000000',collectRaw:'0',queuedStakeRaw:[]}:null};
   if(path==='keeper-cases')data={rows:[],coverage:'page',hasNext:false};
   if(path==='stake')data={currentStakeRaw:'0',totalLockedRaw:'0',eligible:true,token:{symbol:'HNY',decimals:18},block:'2'};
   if(path==='proposals/21')data={court:{challengeState:'Disputed',period:'appeal',coreDispute:'3',challenge:'1'},data:{status:'Active'},block:'2'};
   if(path==='jury/proposals/21')data={jury:{seats:[],roundId:'0',canPreview:false,period:'vote',totalSeats:'3'},evidence:{items:[],status:'available'},timing:{transition:'available'}};
   const sent = emptyAfterSecondSend && await page.evaluate(() => window.calls.filter(x => x[1] === 'eth_sendTransaction').length >= 2);
   const quote={id:'21',account:a,coreId:'3',localId:'7',block:'2',blockHash:hash,actions:sent ? [] : caseActions};
   if(path==='case-actions/21')data=quote;
   if(path==='preview/case-action')data={...quote,action:'open-appeal',tx:{from:a,to:target,chainId:31337,value:'0',data:'0x',intent:{kind:'case.openAppeal',coreId:'3'},deployment:'local-fork',contract:'KeeperCore',simulation:{status:'success',blockNumber:'2',blockHash:hash}}};
   if(path==='signing-check')data={tx:{from:a,to:target,chainId:31337,value:'0',data:'0x'},simulation:{status:'success',blockNumber:'2',blockHash:hash}};
   if(path==='signing-receipt')data={status:'success',hash:'0xabc',block:'2'};
   await route.fulfill({json:data});
  });
  await page.addInitScript(() => localStorage.setItem('honey-wallet-disconnected','1'));
 await page.goto(`http://127.0.0.1:${server.address().port}/#/case/21`);
  await page.evaluate(theme => document.querySelector(`[data-theme-choice=${theme}]`).click(),theme);
  const shot = async name => { if (process.env.HONEY_SCREENSHOT_DIR) await page.screenshot({path:`${process.env.HONEY_SCREENSHOT_DIR}/${name}-${theme}-${width}.png`}); };
  await shot('disconnected');
  await page.locator('#wallet-connect').click();
  await shot('wallet-menu');
  await page.evaluate(() => {
    const selected = window.providers[1], request = selected.request;
    selected.request = async args => {
      if (args.method === 'eth_requestAccounts' && !window.lateAnnouncement) {
        window.lateAnnouncement = true;
        window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {detail:{info:{uuid:'late',name:'Late announcement',icon:''},provider:selected}}));
      }
      return request(args);
    };
  });
  await page.getByRole('button',{name:'Second wallet'}).click();
  await page.locator('#wallet-account').waitFor();
  assert.equal(await page.locator('.nav a[href="#/activity"], .mobile-nav a[href="#/activity"]').count(), 0);
  assert.equal(await page.locator('#wallet-activity').getAttribute('href'), '#/activity');
  assert.equal(await page.locator('#wallet-profile').getAttribute('href'), '#/u/' + a);
  assert.equal(await page.locator('#network').count(), 0);
  assert.equal(await page.locator('#wallet-identity').textContent(), '0x1111…1111');
  assert.equal(await page.locator('#wallet-status').textContent(), '');
  assert.equal(await page.evaluate(() => window.lateAnnouncement), true);
  assert.doesNotMatch(await page.locator('#wallet-account').textContent(), /chain/i);
  await shot('connected-offline');
  await page.evaluate(() => { window.testChain = '0x1'; window.providers[1].listeners.chainChanged('0x1'); });
  await page.getByText('Wrong network').first().waitFor();
  assert.equal(await page.locator('#wallet-switch').textContent(), 'Switch your wallet to the configured network');
  await page.locator('#wallet-account').click();
  assert.deepEqual(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth ? [] : [...document.querySelectorAll('body *')]
    .filter(el => el.getBoundingClientRect().right > innerWidth + 1).map(el => el.id || el.className?.baseVal || el.className).slice(0,20)), []);
  await shot('wrong-network');
  await page.locator('#wallet-disconnect').click();
  await page.evaluate(() => { window.testChain = '0x7a69'; });
  await page.locator('#wallet-connect').click();
  assert.equal(await page.locator('#wallet-options button').count(),3);
  assert.equal(await page.locator('#wallet-options img').count(),1);
  assert.equal(await page.locator('#wallet-options svg.wallet-icon').count(),2);
  await page.keyboard.press('Escape'); assert.equal(await page.locator('#wallet-connect').evaluate(el=>el===document.activeElement),true);
  await page.locator('#wallet-connect').click();
  assert.deepEqual(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth ? [] : [...document.querySelectorAll('body *')]
    .filter(el => el.getBoundingClientRect().right > innerWidth + 1).map(el => el.id || el.className?.baseVal || el.className).slice(0,20)), []);
  await page.getByRole('button',{name:'Second wallet'}).click();
  assert.deepEqual(await page.evaluate(()=>Object.keys(window.providers[0].listeners)),[]);
  await page.getByRole('button',{name:'Check if the appeal period can open'}).waitFor();
  await page.locator('#wallet-account').click();
  await page.locator('#wallet-balance-detail').getByText(/80 HNY/).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#keeper-stake-form').count(), 0);
  assert.equal(await page.locator('#case-actions-panel h2').textContent(), 'Check if the appeal period can open');
  await page.locator('#wallet-account').click();

  await page.locator('#wallet-account').click();
  await page.getByRole('button',{name:'Check if the appeal period can open'}).click();
  await page.locator('[data-confirm-action]:visible').click();
  await page.getByRole('button',{name:'Done',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.calls.filter(x=>x[1]==='eth_sendTransaction').map(x=>x[0]).join()),'1');
  await page.getByRole('button',{name:'Close confirmation panel'}).click();
  await page.getByRole('button',{name:'Check if the appeal period can open'}).click();
  await page.getByRole('button',{name:'Close confirmation panel'}).click();
  await page.locator('#wallet-account').click(); await page.locator('#wallet-change').click(); await page.getByRole('button',{name:'First wallet'}).click();
  await page.getByRole('button',{name:'Review action'}).click();
  await page.getByText('Your wallet or network changed. Review the action again.').waitFor();
  assert.equal(await page.locator('[data-confirm-action]:visible').count(),0);
  assert.deepEqual(await page.evaluate(()=>Object.keys(window.providers[1].listeners)),[]);
  await page.getByRole('button',{name:'Close confirmation panel'}).click();
  await page.getByRole('button',{name:'Check if the appeal period can open'}).click();
  emptyAfterSecondSend = true;
  await page.locator('[data-confirm-action]:visible').click();
  await page.getByRole('button',{name:'Done',exact:true}).waitFor();
  assert.equal(await page.locator('.tx[data-complete]').count(), 1);
  await page.getByRole('button',{name:'Done',exact:true}).click();
  assert.equal(await page.locator('#case-actions-panel').isVisible(), false);
  emptyAfterSecondSend = false;
  assert.deepEqual(await page.evaluate(()=>window.calls.filter(x=>x[1]==='eth_sendTransaction').map(x=>x[0])),[1,0]);
  caseActions = []; const checked = page.waitForResponse(response => response.url().includes('/api/case-actions/21'));
  await page.evaluate(() => window.dispatchEvent(new HashChangeEvent('hashchange'))); await checked;
  await page.waitForTimeout(50); assert.equal(await page.locator('#case-actions-panel').isVisible(), false);
  await page.evaluate(() => { location.hash = '#/keepers'; });
  await page.locator('#keeper-stake-form').waitFor({state:'visible'});
  await page.close();
 }
 console.log('PASS: two wallets, selection, chosen signer, listener cleanup and stale preview at 390 and 1280');
} finally {await browser.close();await new Promise(r=>server.close(r));}
