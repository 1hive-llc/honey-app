import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
const good='11111111-1111-4111-8111-111111111111', missing='22222222-2222-4222-8222-222222222222';
const addr='0x'+'11'.repeat(20), token={address:addr,symbol:'HNY',decimals:18};
const server=await startApp();
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--disable-background-networking']});
try {
 for (const width of [390,1280]) {
  const page=await browser.newPage({viewport:{width,height:900}});
  await page.route('**/api/**',async route=>{const u=new URL(route.request().url()),p=u.pathname.slice(5);let data={};
   if(p==='networks')data={networks:[{id:'deployment',label:'Test DAO',enabled:true}],selected:'deployment'};
   if(p==='signing-binding')data={allowed:false};
   if(p==='proposals')data={rows:[]};
   if(p==='proposals/21')data={data:{status:'Active',requestedAmount:'0',stakedTokens:'0',submitter:addr,beneficiary:addr,reservedAbstain:false},metadata:{title:'A proposal',link:`http://127.0.0.1:${server.address().port}/#/forum/post/${good}`},court:{state:'Unknown'},display:{},tokens:{support:token,requested:token}};
   if(p==='forum-links')data={rows:[{id:good},{id:missing}]};
   if(p==='forum') {const id=u.searchParams.get('post'),n=Number(u.searchParams.get('replyPage'));data={replyPage:n,rows:id===good?[{id,title:'A proposal',link:{type:'proposal',href:'#/proposal/21'},votes:3,author:addr,authorName:'Avery',createdAt:1700000000000,body:'A community idea',replies:n===1?[{id:'r1',author:addr,authorName:'Blair',createdAt:1700000000000,text:'First comment'}]:[{id:'r2',author:addr,authorName:'Casey',createdAt:1700000000000,text:'Second comment'}],replyHasNext:n===1}]:[]};}
   await route.fulfill({json:data});});
  await page.goto(`http://127.0.0.1:${server.address().port}/#/proposal/21`);
  await page.locator('.forum-opener').getByText('A community idea',{exact:true}).waitFor();
  await page.locator('.forum-replies').getByText('First comment',{exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{name:'A proposal'}).count(),1);
  assert.equal(await page.getByRole('button',{name:/^Upvote post\. Verified votes count /}).count(),1);
  const layout = await page.locator('.forum-item').evaluate(item => {
    const post = item.querySelector('.forum-opener').getBoundingClientRect();
    const side = item.querySelector('.forum-item-side').getBoundingClientRect();
    const replies = item.querySelector('.forum-replies').getBoundingClientRect();
    return {above:post.bottom <= side.top && side.bottom <= replies.top,right:side.left >= post.right};
  });
  assert.ok(width === 390 ? layout.above : layout.right);
  await page.getByRole('link',{name:'More replies'}).click();
  await page.getByText('Second comment',{exact:true}).waitFor();
  await page.getByText('A community idea',{exact:true}).waitFor();
  let loadStarted, release;
  const started = new Promise(resolve => { loadStarted = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route('**/api/forum?*', async route => {
    loadStarted();
    await blocked;
    await route.fulfill({json:{rows:[]}});
  });
  await page.evaluate(() => { location.hash = '#/forum'; });
  await started;
  await page.evaluate(address => { location.hash = '#/u/' + address; },addr);
  await page.getByRole('heading',{name:'Identity verification',exact:true}).waitFor();
  const finished = page.waitForResponse(response => /\/api\/forum\?page=/.test(response.url()));
  release();
  await finished;
  await page.getByRole('heading',{name:'Identity verification',exact:true}).waitFor();
  await page.close();
 }
 console.log('PASS: linked proposal, full body, member votes and reply pagination at both widths');
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
