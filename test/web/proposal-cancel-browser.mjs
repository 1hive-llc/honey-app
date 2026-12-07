import assert from 'node:assert/strict';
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

  const proposals = {
    '1':{status:'Active', reservedAbstain:true},
    '7':{status:'Active', requestedAmount:'1'},
    '8':{status:'Active', submitter:other},
    '9':{status:'Executed'},
    '10':{status:'Cancelled'},
    '11':{status:'Paused'},
    '12':{status:'Active'},
  };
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
    else if (id && proposals[id]) json = {
      metadata:{title:'Fixture proposal ' + id},
      data:{requestedAmount:'0', stakedTokens:'0', submitter:actor, beneficiary:actor, ...proposals[id]},
      tokens:{requested:token, support:token},
      ...(id === '7' && {display:{outcome:'overLimit'}}),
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

  const dialog = page.getByRole('dialog', {name:'Confirmation'});
  const control = page.getByRole('button', {name:'Cancel proposal', exact:true});
  const confirm = dialog.getByRole('button', {name:'Confirm in wallet', exact:true});
  const notice = page.locator('main > .notice').filter({hasText:'Proposal cancelled'});
  const opened = id => page.getByRole('heading', {name:id === '1' ? 'Abstain' : 'Fixture proposal ' + id, exact:true, level:1}).waitFor();
  const calls = () => page.evaluate(() => window.walletCalls);
  const sends = async () => (await calls()).filter(call => call.method === 'eth_sendTransaction');
  const assertReview = async () => {
    await dialog.getByRole('heading', {name:'Cancel proposal', exact:true}).waitFor();
    await dialog.getByText(cancelCopy, {exact:true}).waitFor();
    await dialog.getByText('1 wallet confirmation', {exact:true}).waitFor();
    await confirm.waitFor();
  };
  const assertCancelled = async () => {
    await notice.getByText('Proposal cancelled', {exact:true}).waitFor();
    await notice.getByRole('link', {name:transactionHash, exact:true}).waitFor();
    await page.getByLabel('Status', {exact:true}).getByText('Cancelled', {exact:true}).waitFor();
    assert.equal(await control.count(), 0);
    assert.equal(await dialog.count(), 0);
  };

  await open('proposal/7');
  await control.waitFor();
  for (const id of ['8', '9', '10', '11', '1']) {
    await open('proposal/' + id);
    await opened(id);
    assert.equal(await control.count(), 0, id);
  }
  disconnected = true;
  await page.evaluate(() => sessionStorage.setItem('fixture-disconnected', '1'));
  await open('proposal/7');
  await page.reload();
  await opened('7');
  await page.waitForFunction(() => window.walletCalls.some(call => call.method === 'eth_accounts'));
  assert.equal(await control.count(), 0);

  disconnected = false;
  await page.evaluate(() => sessionStorage.removeItem('fixture-disconnected'));
  await page.reload();
  await control.waitFor();
  const before = await calls();
  revert = true;
  await control.click();
  await dialog.getByText(revertCopy, {exact:true}).waitFor();
  assert.equal(await confirm.count(), 0);
  assert.deepEqual(await calls(), before);
  await dialog.getByRole('button', {name:'Close confirmation panel'}).click();

  revert = false;
  await control.click();
  await assertReview();
  assert.deepEqual(await calls(), before);
  await confirm.click();
  await assertCancelled();
  assert.deepEqual(await sends(), [{method:'eth_sendTransaction', params:[{
    from:actor, to:other, data:transaction('7').data, value:'0x0', chainId:'0x64',
  }]}]);
  assert.deepEqual(receipts, ['7']);
  await page.reload();
  await opened('7');
  assert.equal(await notice.count(), 0);
  await page.getByLabel('Status', {exact:true}).getByText('Cancelled', {exact:true}).waitFor();

  const previewCount = previews.length;
  for (const [options, copy] of [
    [{expires:1}, 'This request link has expired.'],
    [{account:other}, 'The connected wallet does not match the account in this request.'],
    [{chainId:1}, 'This request is for a different network.'],
  ]) {
    await open(request('12', options));
    await page.waitForURL('**/#/proposal/12');
    await dialog.getByText(agentNotice, {exact:true}).waitFor();
    await dialog.getByText(copy, {exact:true}).waitFor();
    assert.equal(await confirm.count(), 0);
    assert.equal(previews.length, previewCount);
    assert.deepEqual(await sends(), []);
  }

  await open(request('8'));
  await page.waitForURL('**/#/proposal/8');
  await dialog.getByText('Only the wallet that submitted an open proposal can cancel it.', {exact:true}).waitFor();
  assert.equal(await confirm.count(), 0);
  assert.equal(previews.length, previewCount);

  await open('forum');
  await open(request('12'));
  await page.waitForURL('**/#/proposal/12');
  await dialog.getByText(agentNotice, {exact:true}).waitFor();
  await assertReview();
  assert.deepEqual(await sends(), []);
  rejectReceipt = true;
  await confirm.click();
  await dialog.getByText('The cancellation receipt could not be verified.', {exact:true}).waitFor();
  assert.equal(await notice.count(), 0);
  assert.equal((await sends()).length, 1);

  rejectReceipt = false;
  await dialog.getByRole('button', {name:'Check confirmation again', exact:true}).click();
  await assertCancelled();
  await notice.getByText("You can tell your agent it's done.", {exact:true}).waitFor();
  assert.equal(await page.evaluate(() => history.state), null);
  assert.equal((await sends()).length, 1);
  assert.deepEqual(receipts, ['7', '12', '12']);
  await page.goBack();
  await page.waitForURL('**/#/forum');
});
