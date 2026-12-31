import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
import {chromium} from 'playwright';

const server = await startApp();

const wallet = '0x' + '11'.repeat(20);
const proposer = '0x' + '22'.repeat(20);
const opinion = '0x1234' + '0'.repeat(32) + 'abcd';
const token = {address:wallet, symbol:'HNY', decimals:18};
const blockHash = '0x' + 'aa'.repeat(32);
const longName = 'The Neighborhood Workshop Committee';
const routes = ['#/proposal/21', '#/proposal/22', '#/decisions/0', '#/case/23', '#/forum/post/00000005-0000-4000-8000-000000000000'];
const posts = ['Funding request','A signal','A decision','Should “A challenge” stand?','A discussion'].map((title,index) => {
  const author = [proposer,proposer,opinion,wallet,wallet][index];
  return {
    id:`0000000${index + 1}-0000-4000-8000-000000000000`,
    title, author, authorName:index === 0 ? longName : author === proposer ? 'Avery' : null, body:'Synthetic forum body', kind:'self',
    votes:[18,7,23,-2,0][index], createdAt:Date.now() - 86_400_000, replies:[],
    link:index < 4 ? {type:['proposal','proposal','decision','dispute'][index],href:routes[index]} : undefined,
  };
});
const proposals = ['21','22','23','24'].map((id,index) => ({
  id, kind:'proposals', title:posts[index]?.title,
  metadata:{title:index === 2 ? 'A challenge' : index === 3 ? 'A settled challenge' : posts[index].title},
  creator:proposer,
  data:{status:'Active',submitter:proposer,beneficiary:proposer,requestedAmount:id === '22' ? '0' : '1',stakedTokens:'0'},
  tokens:{support:token,requested:token},
  court:id === '23' ? {state:'Active dispute',challengeState:'Disputed',challenger:wallet,coreDispute:'7',period:'vote'}
    : id === '24' ? {state:'Resolved',challengeState:'Accepted',challenger:opinion,coreDispute:'6',period:'execution'}
    : {state:'No challenge',challengeState:'Unchallenged'}
}));
const cases = [proposals[3],proposals[2]].map(row => ({id:row.id, kind:row.kind, state:row.court.state, court:row.court}));
const decision = {id:'0',creator:opinion,title:posts[2].title,status:'Open',data:{status:'Normal',yea:'0',nay:'0',totalPower:'1'}};
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-background-networking']});
try {
  for (const width of [390,1280]) {
    const page = await browser.newPage({viewport:{width,height:900}});
    let signedIn = false, writes = 0;
    await page.addInitScript(({wallet,blockHash}) => {
      localStorage.setItem('honey-wallet-disconnected','1');
      window.ethereum = {on(){},request:async ({method}) => ({
        eth_accounts:[wallet], eth_requestAccounts:[wallet], eth_chainId:'0x7a69',
        eth_getBlockByNumber:{hash:blockHash}, personal_sign:'0x01',
      })[method]};
    },{wallet,blockHash});
    await page.route('**/api/**',async route => {
      const url = new URL(route.request().url());
      const path = url.pathname.slice(5), param = key => url.searchParams.get(key);
      let json = {};
      if (path === 'networks') json = {selected:'deployment',communityWrites:true,networks:[{id:'deployment'}]};
      if (path === 'signing-binding') json = {allowed:true,chainId:31337,checkpoint:{blockNumber:1,blockHash}};
      if (path === 'auth/session') json = {account:signedIn ? wallet : null};
      if (path === 'auth/challenge') json = {nonce:'fixture',message:'Synthetic forum sign-in'};
      if (path === 'auth/sign-in') { signedIn = true; json = {account:wallet}; }
      if (path === 'write/vote') {
        assert.equal(signedIn,true);
        const {id,direction} = route.request().postDataJSON();
        assert.equal(id,posts[0].id);
        assert.equal(direction,'up');
        writes++;
        json = {voteState:'up',votes:19};
      }
      if (path === 'proposals') json = {rows:proposals.slice(0,2)};
      if (path.startsWith('proposals/')) json = proposals.find(row => path.endsWith('/' + row.id));
      if (path === 'decisions') json = {rows:[decision]};
      if (path === 'decisions/0') json = decision;
      if (path === 'cases') json = {rows:param('include') ? cases : cases.slice(1)};
      if (path === 'jury/proposals/23') json = {jury:{period:'vote',roundId:'0',seats:[],totalSeats:'3'}};
      if (path === 'keeper') json = {token,minimumStakeRaw:'1',heldPerSeatRaw:'1',hiddenVotes:false};
      if (path === 'forum') json = {rows:posts.filter(post => (!param('post') || post.id === param('post')) && (!param('type') || post.link?.type === param('type')))};
      if (path === 'forum-links') json = {rows:posts.filter(post => post.link?.href === `#/${param('kind') === 'decision' ? 'decisions' : param('kind')}/${param('id')}`)};
      await route.fulfill({json});
    });
    const base = `http://127.0.0.1:${server.address().port}/`;
    await page.goto(base + '#/forum');
    const feed = page.getByRole('region', {name:'Feed',exact:true});
    await page.waitForFunction(() => !document.body.classList.contains('is-loading') && !document.querySelector('.feed-updating'));
    for (const post of posts) {
      const row = feed.locator('.forum-row').filter({has:page.getByRole('heading',{name:post.title,exact:true})});
      await row.getByRole('button',{name:/^Upvote post/}).waitFor();
      assert.equal(await row.getByRole('button',{name:/^Downvote post/}).count(),1);
      assert.equal(await row.locator('.forum-vote-count').textContent(),String(post.votes));
      const layout = await row.evaluate(article => {
        const byline = article.querySelector('.post-byline');
        const author = article.querySelector('.forum-row-author');
        const time = article.querySelector('.forum-row-time');
        const votes = article.querySelector('.forum-vote-count');
        const replies = article.querySelector('.reply-count');
        const voteIcon = article.querySelector('.post-votes .icon');
        const replyIcon = replies.querySelector('.icon');
        const status = article.querySelector('.forum-row-status');
        const bounds = node => node.getBoundingClientRect();
        const rowStyle = getComputedStyle(article);
        const paddingBottom = parseFloat(rowStyle.paddingBottom);
        return {
          matchesTime: [votes,replies].every(node => ['fontSize','fontWeight','color'].every(prop => getComputedStyle(node)[prop] === getComputedStyle(time)[prop])),
          smallIcons: [voteIcon,replyIcon].every(node => bounds(node).width === 14 && bounds(node).height === 14),
          grouped: Math.abs(bounds(votes).top - bounds(replies).top) < 1 && bounds(votes).right < bounds(replies).left,
          hasStatus: !!status,
          below: !!status && bounds(status).top > bounds(byline).bottom,
          paddingBottom,
          bylineBottomGap: bounds(article).bottom - bounds(byline).bottom - parseFloat(rowStyle.borderBottomWidth),
          wrapped: bounds(votes).top >= bounds(author).bottom,
          wrapLeft: bounds(article.querySelector('.forum-row-engagement')).left === bounds(author).left,
          sameLineNearAuthor: bounds(time).right < bounds(votes).left && bounds(votes).left - bounds(time).right < 48,
        };
      });
      assert.equal(layout.matchesTime && layout.smallIcons && layout.grouped,true);
      if (post.link) assert.equal(layout.below,true);
      else {
        assert.equal(layout.hasStatus,false);
        const otherRowPadding = await feed.locator('.forum-row:has(.forum-row-status)').first().evaluate(row => parseFloat(getComputedStyle(row).paddingBottom));
        assert.equal(layout.paddingBottom,otherRowPadding);
        assert.ok(Math.abs(layout.bylineBottomGap - otherRowPadding) < 0.5);
      }
      if (width === 390 && post.authorName === longName) assert.equal(layout.wrapped && layout.wrapLeft,true);
      else assert.equal(layout.sameLineNearAuthor,true);
    }
    const first = feed.locator('.forum-row').filter({has:page.getByRole('heading',{name:posts[0].title,exact:true})});
    assert.equal(await first.locator('.username b').textContent(),longName);
    const upvote = first.getByRole('button',{name:/^Upvote post/});
    await first.locator('.reply-count').click();
    assert.equal(new URL(page.url()).hash,'#/forum');
    await upvote.click();
    await page.locator('#wallet-menu[data-connected=true] summary').waitFor();
    assert.equal(new URL(page.url()).hash,'#/forum');
    assert.equal(writes,0);
    await upvote.click();
    await first.getByText('19',{exact:true}).waitFor();
    assert.equal(writes,1);
    assert.equal(new URL(page.url()).hash,'#/forum');
    for (const hash of routes) {
      await page.evaluate(hash => location.hash = hash, hash);
      const opener = page.locator('.forum-opener');
      const up = opener.getByRole('button',{name:/^Upvote post/});
      await up.waitFor();
      assert.equal(await opener.getByRole('button',{name:/^Downvote post/}).count(),1);
      assert.equal(await page.locator('.forum-item-side [data-vote]').count(),0);
      assert.equal(await up.locator('.icon').evaluate(node => node.getBoundingClientRect().width),14);
      assert.equal(await opener.locator('.forum-vote-count').evaluate(node => getComputedStyle(node).fontSize),'13px');
      if (hash === '#/decisions/0') {
        assert.equal(await opener.locator('.username a').textContent(),'0x1234…abcd');
        assert.equal(await opener.locator('.username .identicon').count(),1);
      }
    }
    await page.evaluate(() => location.hash = '#/staking');
    await page.waitForURL('**/#/disputes');
    const disputes = page.getByRole('region',{name:'Disputes list'});
    await disputes.getByText('Resolved',{exact:true}).waitFor();
    assert.match(await disputes.locator('.forum-row').first().innerText(), /Keepers voting/);
    assert.match(await disputes.locator('.forum-row').last().innerText(), /Resolved/);
    assert.equal(await disputes.locator('.forum-type').count(),0);
    const headingLeft = await page.getByRole('heading',{name:'Disputes',exact:true}).evaluate(node => node.getBoundingClientRect().left);
    for (const title of await disputes.locator('.forum-row h2').all()) {
      assert.equal(await title.evaluate(node => node.getBoundingClientRect().left),headingLeft);
    }
    assert.equal(await page.locator('.shell-nav a[aria-current="page"]').textContent(),'Disputes');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await page.close();
  }
  console.log('PASS: left-aligned vote and comment groups, narrow wrapping, sign-in, forum voting, Disputes rows, and author fallback at both widths');
} finally {
  await browser.close();
  server.close();
}
