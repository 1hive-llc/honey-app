import {chromium} from 'playwright';
import { startApp } from './browser-server.mjs';
const addr='0x1111111111111111111111111111111111111111', tok={address:addr,symbol:'HNY',decimals:18};

const server=await startApp();
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {}),args:['--disable-background-networking']});
for(const width of [1280,390]) for(const theme of ['dark','light']) for(const [name,hash] of [['proposals',''],['proposal-detail','#/proposal/21'],['abstain','#/proposal/1'],['dispute','#/case/21'],['activity','#/activity']]) {
 const page=await browser.newPage({viewport:{width,height:900}}); let activityReads=0;
 await page.addInitScript((a)=>{window.ethereum={request:async({method})=>method==='eth_requestAccounts'||method==='eth_accounts'?[a]:method==='eth_chainId'?'0x7a69':method==='eth_getBlockByNumber'?{hash:'0x'+'aa'.repeat(32)}:null,on(){}};},addr);
 await page.route('**/api/**',async route=>{const u=new URL(route.request().url()),p=u.pathname.slice(5); let data={}; const counted=page.url().includes('#/activity') && p !== 'networks' && p !== 'signing-binding'; if(counted) { if(activityReads >= 2) { await route.fulfill({status:429,json:{error:{code:'busy',message:'Too many requests'}}}); return; } activityReads++; await new Promise(r=>setTimeout(r,30)); }
 if(p==='networks')data={networks:[{id:'deployment',label:'Local fork',enabled:true}],selected:'deployment'};
 if(p==='signing-binding')data={allowed:true,chainId:31337,checkpoint:{blockNumber:1,blockHash:'0x'+'aa'.repeat(32)}};
 if(p==='preview/conviction-stake')data={step:'stake',support:{accountBeforeRaw:'7000000000000000000',accountAfterRaw:'8000000000000000000',totalBeforeRaw:'25000000000000000000',totalAfterRaw:'26000000000000000000',token:tok},tx:{from:addr,to:addr,chainId:31337,value:'0',data:'0x',deployment:'local-fork',contract:'ConvictionVoting',simulation:{blockNumber:'100',blockHash:'0x'+'aa'.repeat(32),status:'success'}}};
 if(p==='support-summary')data={totalStakeRaw:'7000000000000000000',walletBalanceRaw:'80000000000000000000',unallocatedRaw:'73000000000000000000',token:tok,proposals:[{proposalId:'21',stakeRaw:'7000000000000000000'}],block:'100'};
 if(p==='wallet-balance')data=width === 390 ? {balanceRaw:'250000000000000000000',token:{...tok,symbol:'DEMOHNY'},block:'100'} : {balanceRaw:'80000000000000000000',token:tok,block:'100'};
 if(p==='proposals' || p==='account-proposals')data=u.searchParams.get('page')==='2' ? {rows:[{id:'22',title:'Second proposal',kind:'proposals'}],hasNext:false} : {rows:[{id:'21',title:'Community garden',state:'Active',kind:'proposals'}],hasNext:true};
 if(/^proposals\/(2[2-8])$/.test(p))data={data:{submitter:addr,status:'Active'},court:{}};
 if(name==='activity' && p==='account-proposals' && u.searchParams.get('page')==='2')data={rows:Array.from({length:7},(_,i)=>({id:String(22+i),title:i===0?'Second proposal':`Proposal ${22+i}`,kind:'proposals'})),hasNext:false};
 if(p==='proposals/1')data={data:{status:'Active',reservedAbstain:true,requestedAmount:'0',stakedTokens:'0'},court:{state:'Unknown'},accountStakeRaw:'0',tokens:{support:tok}};
 if(p==='proposals/21')data={data:{status:'Active',threshold:'1000',convictionLast:'500',stakedTokens:'25000000000000000000',requestedAmount:'10000000000000000000',submitter:addr,beneficiary:addr,stableRequestAmount:false,reservedAbstain:false},court:{state:'Active dispute',challengeState:'Disputed',challenger:addr,period:'vote',coreDispute:'1'},display:{currentShare:.142,forecastShare:null,neededShare:.21,yoursShare:null,othersShare:null,outcome:'paused',extraSupportNeeded:null,overLimit:false},challengeOpenedAt:'2023-11-14T22:13:20.000Z',block:'100',accountStakeRaw:'7000000000000000000',convictionParameters:{requestToken:addr,poolBalanceRaw:'100000000000000000000'},tokens:{requested:tok,support:tok,pool:tok}};
 if(p==='jury/proposals/21')data={block:'100',jury:{period:'vote',kitActive:true,roundId:'0',seats:[{voteId:'0',voted:false,choice:null}],canPreview:false,paused:false,hiddenVotes:false,votesCast:'2',totalSeats:'3',stakeAtRiskRaw:'5000000000000000000',riskToken:addr},evidence:{items:[]},timing:{},appealDuration:null};
 if(p==='decisions')data={rows:[],hasNext:false};
 if(p==='jury-inbox')data=u.searchParams.get('page')==='2' ? {rows:[{id:'4',kind:'votes',status:'vote-needed'}],hasNext:false,coverage:'page'} : {rows:[],hasNext:true,coverage:'page'};
 if(p==='votes/4')data={court:{coreDispute:'3'}};
 if(p==='identity-actors')data={actors:{verifiedKeeper:addr,pendingApplicant:addr}};
 if(p==='case-actions/21')data={actions:[]};
 if(p==='stake')data={block:'100',totalLockedRaw:'5000000000000000000',totalStakeRaw:'10000000000000000000',balanceRaw:'80000000000000000000',token:tok};
 if(p==='identity-bond')data={block:'100',lockedRaw:'3000000000000000000',totalLockedRaw:'3000000000000000000'};
 if(p==='identity-flow')data={block:'100',available:'0'};
 if(p==='agreement-deposits')data={block:'100',token:addr,lockedRaw:'5000000000000000000',claimableRaw:'2000000000000000000'};
 if(p==='own-challenges')data={block:'100',complete:true,rows:[]};
 if(p.startsWith('action-deposit/'))data={block:'100',lockedRaw:p.endsWith('/21')?'5000000000000000000':'0'};
 if(p==='settlement/proposals/21')data={block:'100',receipt:null};
 await route.fulfill({json:data}); if(counted) activityReads--;});
 await page.goto(`http://127.0.0.1:${server.address().port}/${hash}`);await page.waitForTimeout(500);
 const connect=page.locator('#wallet-connect'); if(await connect.isVisible()) await connect.click().catch(()=>{});
 await page.evaluate(v=>{document.documentElement.dataset.theme=v;},theme); await page.waitForTimeout(700);
 await page.locator('#wallet-account').click();
 await page.locator('#wallet-balance-detail').getByText(width === 390 ? '250 DEMOHNY' : '80 HNY',{exact:true}).waitFor();
 await page.keyboard.press('Escape');
 if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)) throw Error(`overflow ${name} ${width}`);
 if (await page.locator('#network').count()) throw Error('Unexpected source selector');
 if (name === 'abstain') { await page.getByRole('heading',{name:'Abstain',exact:true,level:1}).waitFor(); if (await page.getByRole('link',{name:'How support works',exact:true}).getAttribute('href') !== '#/wiki/how-support-works') throw Error('Abstain support guide link is incorrect'); if (await page.getByText(/If your wallet balance drops below your support/).count()) throw Error('Abstain transfer explanation belongs in the Wiki'); await page.locator('#support-form [name=amount]').fill('1'); if (await page.locator('#support-form button[type=submit]').isDisabled()) throw Error('Abstain support unavailable'); }
 if (name === 'activity') { await page.getByText('100 HNY',{exact:true}).waitFor(); if (await page.getByText('Agreement collateral',{exact:true}).count()) throw Error('Aggregate and individual collateral are duplicated'); await page.getByRole('button',{name:'Show more'}).click(); await page.getByText('#22 Second proposal',{exact:true}).waitFor(); if (await page.locator('.activity-item:visible').count() <= 1) throw Error('Show more did not load another page'); if (await page.getByRole('link',{name:'Review case'}).getAttribute('href') !== '#/decision-case/4') throw Error('Decision case link is incorrect'); const row=page.locator('[data-category~=Supporting]'); await row.getByText('7 HNY of your support',{exact:true}).waitFor(); if (await row.locator('a').getAttribute('href') !== '#/proposal/21') throw Error('Support link is incorrect'); await page.getByRole('button',{name:/Supporting 1/}).click(); if (await row.isHidden()) throw Error('Support filter hid its row'); }
 if (name === 'proposals') {
  await page.getByRole('link',{name:'Community garden'}).waitFor();
  await page.getByText('Challenged',{exact:true}).waitFor();
  await page.getByRole('link',{name:'Next',exact:true}).click();
  await page.getByRole('heading',{name:'Second proposal'}).waitFor();
  await page.getByRole('link',{name:'Previous',exact:true}).click();
  await page.getByRole('heading',{name:'Community garden'}).waitFor();
 }
 if (name === 'dispute') {
  await page.getByText('2 of 3 seats',{exact:true}).waitFor();
  await page.locator('.forum-status-card').getByText('Keepers voting').waitFor();
  await page.locator('time[datetime="2023-11-14T22:13:20.000Z"]').waitFor();
  await page.locator('.forum-status-card').getByRole('link',{name:'Evidence',exact:true}).click();
  await page.getByRole('heading',{name:'Evidence',exact:true}).waitFor();
  await page.getByRole('link',{name:'Back to dispute',exact:true}).click();
  await page.locator('.forum-status-card').getByText('Keepers voting').waitFor();
 }
 if (name === 'proposal-detail') { await page.locator('#support-form [data-max]').click(); if (await page.locator('#support-form [name=amount]').inputValue() !== '80') throw Error('Max did not include existing support'); await page.locator('#support-form [name=amount]').fill('0'); if (await page.locator('#support-form button[type=submit]').textContent() !== 'Withdraw all 7 HNY') throw Error('Zero must remove all support'); await page.locator('#support-form [name=amount]').fill('8'); await page.locator('#support-form button[type=submit]').click(); await page.locator('.signing-panel').getByText('7 → 8 HNY',{exact:true}).first().waitFor(); await page.locator('.signing-panel').getByText('25 → 26 HNY',{exact:true}).waitFor(); }
 await page.close();
}
console.log('PASS: 20 approved-read width, theme, and route combinations');
await browser.close();server.close();
