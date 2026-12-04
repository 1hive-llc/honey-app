import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
const account='0x1111111111111111111111111111111111111111', hash='0x'+'aa'.repeat(32);

import {chromium} from 'playwright';
const server=await startApp();
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--disable-background-networking']});
try {
 let failedReads=0;
 const page=await browser.newPage({viewport:{width:390,height:900}}); page.setDefaultTimeout(10000);
 await page.addInitScript(({account,hash})=>{window.ethereum={request:async({method})=>method==='eth_requestAccounts'||method==='eth_accounts'?[account]:method==='eth_chainId'?'0x7a69':method==='eth_getBlockByNumber'?{hash}:null,on(){}}},{account,hash});
 await page.route('**/api/**',async route=>{const u=new URL(route.request().url()),p=u.pathname.slice(5);let data={};
  if(p==='networks') data={selected:'deployment',networks:[{id:'deployment',label:'Local fork',enabled:true}]};
  else if(p==='signing-binding') data={allowed:true,chainId:31337,checkpoint:{blockNumber:1,blockHash:hash}};
  else if(p==='proposal-config') data={mode:'profile',chainId:31337,creationStatus:'inactive',stableAvailable:false,token:{symbol:'DEMOHNY',decimals:18}};
  else if(p==='proposals') data={rows:[{id:'5',kind:'proposals',state:'Unknown',title:''}],hasNext:false};
  else if(p==='proposals/5') { failedReads++; return route.fulfill({status:502,json:{error:{message:'unavailable'}}}); }
  else if(p==='account-proposals') data={rows:[],hasNext:false,unreadable:1};
  else if(p==='jury-inbox' || p==='keeper-cases') data={rows:[],hasNext:false,coverage:'page'};
  else if(p==='keeper') data={
    token:{symbol:'HNY',decimals:18},minimumStakeRaw:'1000000000000000000',heldPerSeatRaw:'100000000000000000',
    totalStakedRaw:'5000000000000000000',hiddenVotes:false,stakingOpen:false,waitingChanges:'1',
    standing:u.searchParams.has('account') ? {eligible:true,stakeRaw:'0',heldRaw:'0',depositedRaw:'0',balanceRaw:'8000000000000000000',
      collectRaw:'0',queuedStakeRaw:['5000000000000000000']} : null
  };
  else if(p==='own-challenges') data={rows:[],complete:true};
  else if(p==='identity-actors') data={actors:null};
  else if(p==='identity') data={identity:{applicationStatus:'verified',verified:true}};
  else if(p==='stake') data={currentStakeRaw:'0',totalLockedRaw:'0',queuedStakeRaw:[],eligible:true,token:{symbol:'HNY',decimals:18}};
  else if(p==='decisions') data={rows:[],hasNext:false};
  else if(p==='support-summary') data={proposals:[],totalStakeRaw:'0',token:{address:account,symbol:'HNY',decimals:18}};
  await route.fulfill({json:data});
 });
 await page.addInitScript(() => localStorage.setItem('honey-wallet-disconnected','1'));
 await page.goto(`http://127.0.0.1:${server.address().port}/#/`);await page.locator('#wallet-connect').click();
 await page.getByText('Proposal #5: details unavailable',{exact:true}).first().waitFor();
 await page.getByRole('link',{name:'Proposal #5: details unavailable'}).click();await page.getByRole('heading',{name:'Proposal #5: details unavailable'}).waitFor();await page.getByText("This proposal can't be read on this DAO.").waitFor(); const beforeRetry=failedReads; await page.getByRole('button',{name:'Try again'}).click(); await page.getByRole('heading',{name:'Proposal #5: details unavailable'}).waitFor(); assert(failedReads>beforeRetry);
 await page.evaluate(()=>location.hash='#/proposal/new');await page.locator('#new-proposal').waitFor();await page.getByText('Stable requests are unavailable on this DAO.').waitFor({state:'attached'});assert.equal(await page.getByText('Stable requests are unavailable on this DAO.').count(),1);assert.equal(await page.locator('[name=stable]').isHidden(),true);assert.equal(await page.getByRole('button',{name:'Create proposal'}).isDisabled(),true);await page.getByText(/once this DAO's Agreement is activated/).waitFor();
 await page.evaluate(()=>location.hash='#/activity');await page.getByText('Some proposals could not be read on this DAO and were skipped.').waitFor();
 await page.evaluate(()=>location.hash='#/keepers');await page.getByRole('heading',{name:'Your Keeper standing'}).waitFor();await page.getByText('Your stake of 5 HNY is waiting',{exact:true}).waitFor();await page.locator('#main').getByText('Verified member').first().waitFor();
 console.log('PASS: unreadable list and detail, activity note, unavailable stable option, and waiting Keeper stake');
} finally {await browser.close();server.close();}
