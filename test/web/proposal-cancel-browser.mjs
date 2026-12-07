import assert from 'node:assert/strict';
import { join } from 'node:path';
import { encodeFunctionData, parseAbi } from 'viem';
import { actor, other, withSyntheticBrowser } from './fixture-browser-helper.mjs';

const blockHash = '0x' + 'ab'.repeat(32);
const transactionHash = '0x' + 'cd'.repeat(32);
const abi = parseAbi(['function cancelProposal(uint256 proposalId)']);
const cancelCopy = "Your proposal closes and can't get more support. Your collateral is released. Supporters can withdraw their support afterwards.";
const revertCopy = 'This proposal could not be cancelled. Check that it is still open and you are using the wallet that submitted it.';
const agentNotice = 'Your agent prepared this. Check every detail. Your wallet signs only what you approve.';
const request = (proposalId, options = {}) => 'request/' + Buffer.from(JSON.stringify({
  v:1, chainId:100, account:actor, action:'conviction.cancel', params:{proposalId}, ...options,
})).toString('base64url');

await withSyntheticBrowser({}, async ({page, open}) => {
  await page.addInitScript(({actor, blockHash, transactionHash}) => {
    window.walletCalls = [];
    window.ethereum = { on() {}, request: async call => {
      window.walletCalls.push(call);
      const {method, params} = call;
      if (method === 'eth_accounts') return sessionStorage.getItem('fixture-disconnected') ? [] : [actor];
      if (method === 'eth_chainId') return '0x64';
      if (method === 'eth_getBlockByNumber') return {hash:blockHash};
      if (method === 'eth_sendTransaction') return transactionHash;
      if (method === 'eth_getTransactionReceipt') return {transactionHash:params[0], blockNumber:'0x2', status:'0x1'};
      throw Error('Unexpected wallet request: ' + method);
    }};
  }, {actor, blockHash, transactionHash});

  const unit = 10n ** 18n;
  const funding = {requestedAmount:String(640n * unit)};
  const titles = {
    '6':'Create a garden seed library',
    '7':'Build a neighbourhood tool library',
    '10':'Add a new compost station',
    '14':'Extend the community kitchen',
  };
  const titleFor = id => titles[id] || 'Fixture proposal ' + id;
  const postId = '11111111-1111-4111-8111-111111111111';
  const proposals = {
    '1':{status:'Active', reservedAbstain:true},
    '6':{status:'Active'},
    '7':{status:'Active', ...funding},
    '8':{status:'Active', submitter:other},
    '9':{status:'Executed'},
    '10':{status:'Cancelled'},
    '11':{status:'Paused'},
    '12':{status:'Active'},
    '13':{status:'Executed', ...funding},
    '14':{status:'Cancelled', ...funding},
    '15':{status:'Cancelled'},
  };
  const retainedStake = {'13':String(5n * unit), '14':String(12n * unit)};
  const token = {symbol:'HNY', decimals:18};
  const previews = [], receipts = [];
  let disconnected = false, revert = false, rejectReceipt = false;
  const transaction = id => ({
    intent:{kind:'conviction.cancel', proposalId:id}, from:actor, to:other, value:'0',
    data:encodeFunctionData({abi, functionName:'cancelProposal', args:[BigInt(id)]}),
    chainId:100, contract:'ConvictionVoting', deployment:'test-dao',
    simulation:{status:'success', blockNumber:'1', blockHash},
  });

  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(5);
    const id = path.match(/^proposals\/(\d+)$/)?.[1];
    let json;
    if (path === 'networks') json = {selected:'deployment', networks:[{id:'deployment'}]};
    else if (path === 'signing-binding') json = {allowed:true, chainId:100, checkpoint:{blockNumber:1, blockHash}};
    else if (path === 'auth/session') json = {account:disconnected ? null : actor};
    else if (path === 'proposals') json = {rows:[]};
    else if (path === 'forum-links') json = {rows:[{id:postId}]};
    else if (path === 'forum' && new URL(route.request().url()).searchParams.get('post') === postId) json = {rows:[{
      id:postId, protocol:true, title:'Fixture discussion', author:actor, authorName:'Avery',
      createdAt:1700000000000, votes:4,
      body:'This proposal came out of our monthly neighbourhood meetup. We would start with a small pilot at the community centre and share what we learn at the next meeting.',
      replies:[{id:'r1', author:other, authorName:'Blair', createdAt:1700000000000, text:'I can help with the pilot.'}],
    }]};
    else if (path === 'support-summary') json = {totalStakeRaw:'0', unallocatedRaw:String(80n * unit), token, proposals:[]};
    else if (path === 'wallet-balance') json = {balanceRaw:String(80n * unit), token, block:'1'};
    else if (id && proposals[id]) json = {
      metadata:{title:titleFor(id)},
      accountStakeRaw:retainedStake[id] || '0',
      data:{requestedAmount:'0', stakedTokens:String(125n * unit), submitter:actor, beneficiary:actor, ...proposals[id]},
      tokens:{requested:token, support:token},
      ...(id === '15' && {court:{challengeState:'Accepted'}}),
      ...(id === '7' && {display:{currentShare:.039, neededShare:.044, outcome:'mayPass', blocksToPass:69120}}),
    };
    else if (path === 'preview/conviction-cancel') {
      const input = route.request().postDataJSON();
      assert.deepEqual(input, {id:input.id, account:actor});
      previews.push(input.id);
      if (revert) {
        await route.fulfill({status:422, json:{error:{code:'cancellation-not-ready', message:revertCopy}}});
        return;
      }
      json = {tx:transaction(input.id)};
    } else if (path === 'signing-check') {
      const input = route.request().postDataJSON();
      const tx = transaction(input.intent.proposalId);
      assert.deepEqual(input, {from:actor, intent:tx.intent});
      json = {tx, simulation:tx.simulation};
    } else if (path === 'signing-receipt') {
      const input = route.request().postDataJSON();
      const id = input.intent.proposalId;
      assert.deepEqual(input, {from:actor, intent:transaction(id).intent, hash:transactionHash});
      receipts.push(id);
      if (rejectReceipt) {
        await route.fulfill({status:502, json:{error:{message:'The cancellation receipt could not be verified.'}}});
        return;
      }
      proposals[id].status = 'Cancelled';
      json = {hash:transactionHash, status:'success', blockNumber:'2'};
    }
    if (json) await route.fulfill({json});
    else await route.fallback();
  });

  const panel = page.locator('#cancel-result');
  const support = page.locator('.forum-item-side .support-panel');
  const menu = page.locator('.forum-opener details');
  const more = menu.locator('summary');
  const control = menu.getByRole('button', {name:'Cancel proposal', exact:true, includeHidden:true});
  const confirm = panel.getByRole('button', {name:'Confirm in wallet', exact:true});
  const keep = panel.getByRole('button', {name:'Keep proposal', exact:true});
  const notice = page.locator('main > .notice').filter({hasText:'Proposal cancelled'});
  const card = page.locator('.forum-status-card');
  const opened = id => page.getByRole('heading', {name:id === '1' ? 'Abstain' : titleFor(id), exact:true, level:1}).waitFor();
  const status = text => page.locator('.forum-opener').getByText(text, {exact:true}).waitFor();
  const calls = () => page.evaluate(() => window.walletCalls);
  const sends = async () => (await calls()).filter(call => call.method === 'eth_sendTransaction');
  const chooseCancel = async () => {
    await more.click();
    await control.click();
  };
  const assertReview = async () => {
    await panel.getByRole('heading', {name:'Cancel proposal', exact:true}).waitFor();
    await panel.getByText(cancelCopy, {exact:true}).waitFor();
    await confirm.waitFor();
    assert.equal(await panel.getByText('This proposal can be cancelled.', {exact:true}).count(), 0);
    await keep.waitFor();
    assert.equal(await support.isVisible(), false);
  };
  const assertCancelled = async type => {
    await notice.getByText('Proposal cancelled', {exact:true}).waitFor();
    await notice.getByRole('link', {name:transactionHash, exact:true}).waitFor();
    await status(type + ' · Cancelled');
    assert.equal(await control.count(), 0);
    assert.equal(await panel.isVisible(), false);
    await card.getByText('Cancelled by the proposer', {exact:true}).waitFor();
    assert.equal(await support.count(), 0);
  };

  const output = process.env.HONEY_SCREENSHOT_DIR;
  for (const [width, theme] of [[1280,'light'], [390,'light'], [1280,'dark']]) {
    await page.setViewportSize({width, height:width === 390 ? 980 : 900});
    const capture = async name => {
      if (output) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path:join(output, `proposal-status-${name}-${width}-${theme}.png`), fullPage:true });
      }
    };
    await open('proposal/6');
    await status('Signaling · Open');
    await card.getByText('125 HNY', {exact:true}).waitFor();
    assert.equal(await card.locator('.feed-meter, .feed-rank').count(), 0);
    await capture('open-signaling');

    await open('proposal/10');
    await status('Signaling · Cancelled');
    await card.getByText('Cancelled by the proposer', {exact:true}).waitFor();
    await card.getByText('125 HNY', {exact:true}).waitFor();
    assert.equal(await support.count(), 0);
    await capture('cancelled');

    if (width === 1280 && theme === 'light') {
      await open('proposal/14');
      await status('Funding · Cancelled');
      await card.getByText('Cancelled by the proposer', {exact:true}).waitFor();
      await support.getByRole('button', {name:'Withdraw 12 HNY', exact:true}).waitFor();
      await support.getByText('Withdraw this support to use it elsewhere.', {exact:true}).waitFor();
      await capture('cancelled-with-support');
    }

    await open('proposal/7');
    await status('Funding · Open');
    await card.getByText('3.9% · passes at 4.4%', {exact:true}).waitFor();
    await card.getByText('May pass in about 4 days', {exact:true}).waitFor();
    await card.getByText('640 HNY', {exact:true}).waitFor();
    await card.getByText('125 HNY', {exact:true}).waitFor();
    await support.getByText('80 HNY free', {exact:true}).waitFor();
    await capture('open-funding');
    assert.equal(await control.isVisible(), false);
    await more.click();
    await menu.getByRole('button', {name:'Copy link', exact:true}).waitFor();
    await menu.getByRole('button', {name:'Report', exact:true}).waitFor();
    await control.waitFor();
    assert.equal(await page.locator('.forum-replies [data-review-cancel]').count(), 0);
    await capture('menu');
    await control.click();
    await assertReview();
    assert.equal(await menu.getAttribute('open'), null);
    const layout = await panel.evaluate(panel => {
      const rect = panel.getBoundingClientRect();
      const post = document.querySelector('.forum-opener').getBoundingClientRect();
      const replies = document.querySelector('.forum-replies').getBoundingClientRect();
      return {above:post.bottom <= rect.top && rect.bottom <= replies.top, right:rect.left >= post.right};
    });
    assert.ok(width === 390 ? layout.above : layout.right);
    await capture('cancel-panel');
    await keep.click();
    await support.waitFor();
    assert.equal(await panel.isVisible(), false);
    assert.equal(await more.evaluate(summary => document.activeElement === summary), true);
  }

  for (const [id, label] of [
    ['8', 'Signaling · Open'], ['9', 'Signaling · Carried out'], ['10', 'Signaling · Cancelled'],
    ['11', 'Signaling · Challenged'], ['13', 'Funding · Carried out'], ['14', 'Funding · Cancelled'],
    ['15', 'Signaling · Cancelled'], ['1'],
  ]) {
    await open('proposal/' + id);
    await opened(id);
    if (label) await status(label);
    if (label?.match(/Cancelled|Carried out|Challenged/)) {
      await card.getByText('125 HNY', {exact:true}).waitFor();
      assert.equal(await card.locator('.feed-meter').count(), 0);
    }
    if (id === '9' || id === '13') await card.getByText('Carried out', {exact:true}).waitFor();
    if (id === '9') assert.equal(await support.count(), 0);
    if (id === '13') await support.getByRole('button', {name:'Withdraw 5 HNY', exact:true}).waitFor();
    if (id === '15') {
      const outcome = 'Dispute resolved: the proposal was rejected.';
      await card.getByText(outcome, {exact:true}).waitFor();
      assert.equal(await page.getByText(outcome, {exact:true}).count(), 1);
      assert.equal(await support.count(), 0);
    }
    assert.equal(await control.count(), 0, id);
  }
  disconnected = true;
  await page.evaluate(() => sessionStorage.setItem('fixture-disconnected', '1'));
  await open('proposal/14');
  await page.reload();
  await status('Funding · Cancelled');
  assert.equal(await support.count(), 0);
  await open('proposal/7');
  await opened('7');
  await page.waitForFunction(() => window.walletCalls.some(call => call.method === 'eth_accounts'));
  assert.equal(await control.count(), 0);

  disconnected = false;
  await page.evaluate(() => sessionStorage.removeItem('fixture-disconnected'));
  await page.reload();
  await status('Funding · Open');
  const before = await calls();
  revert = true;
  await chooseCancel();
  await panel.getByText(revertCopy, {exact:true}).waitFor();
  assert.equal(await confirm.count(), 0);
  assert.deepEqual(await calls(), before);
  await keep.click();
  await support.waitFor();

  revert = false;
  await chooseCancel();
  await assertReview();
  assert.deepEqual(await calls(), before);
  await confirm.click();
  await assertCancelled('Funding');
  assert.deepEqual(await sends(), [{method:'eth_sendTransaction', params:[{
    from:actor, to:other, data:transaction('7').data, value:'0x0', chainId:'0x64',
  }]}]);
  assert.deepEqual(receipts, ['7']);
  await page.reload();
  await opened('7');
  assert.equal(await notice.count(), 0);
  await status('Funding · Cancelled');

  const previewCount = previews.length;
  for (const [options, copy] of [
    [{expires:1}, 'This request link has expired.'],
    [{account:other}, 'The connected wallet does not match the account in this request.'],
    [{chainId:1}, 'This request is for a different network.'],
  ]) {
    await open(request('12', options));
    await page.waitForURL('**/#/proposal/12');
    await panel.getByText(agentNotice, {exact:true}).waitFor();
    await panel.getByText(copy, {exact:true}).waitFor();
    assert.equal(await confirm.count(), 0);
    assert.equal(previews.length, previewCount);
    assert.deepEqual(await sends(), []);
  }

  await open(request('8'));
  await page.waitForURL('**/#/proposal/8');
  await panel.getByText('Only the wallet that submitted an open proposal can cancel it.', {exact:true}).waitFor();
  assert.equal(await confirm.count(), 0);
  assert.equal(previews.length, previewCount);

  await open(request('12'));
  await page.waitForURL('**/#/proposal/12');
  await panel.getByText(agentNotice, {exact:true}).waitFor();
  await assertReview();
  await keep.click();
  await support.waitFor();
  assert.equal(await panel.isVisible(), false);
  assert.equal(await page.evaluate(() => history.state), null);

  await open('forum');
  await open(request('12'));
  await page.waitForURL('**/#/proposal/12');
  await panel.getByText(agentNotice, {exact:true}).waitFor();
  await assertReview();
  assert.deepEqual(await sends(), []);
  rejectReceipt = true;
  await confirm.click();
  await panel.getByText('The cancellation receipt could not be verified.', {exact:true}).waitFor();
  assert.equal(await notice.count(), 0);
  assert.equal(await keep.isVisible(), false);
  assert.equal((await sends()).length, 1);

  rejectReceipt = false;
  await panel.getByRole('button', {name:'Check confirmation again', exact:true}).click();
  await assertCancelled('Signaling');
  await notice.getByText("You can tell your agent it's done.", {exact:true}).waitFor();
  assert.equal(await page.evaluate(() => history.state), null);
  assert.equal((await sends()).length, 1);
  assert.deepEqual(receipts, ['7', '12', '12']);
  await page.goBack();
  await page.waitForURL('**/#/forum');
});
