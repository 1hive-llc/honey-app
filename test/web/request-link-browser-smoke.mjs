import assert from 'node:assert/strict';
import { actor, other, withSyntheticBrowser } from './fixture-browser-helper.mjs';

const blockHash = '0x' + 'ab'.repeat(32);
const request = (action, params, account = actor, chainId = 100) =>
  'request/' + Buffer.from(JSON.stringify({v:1, chainId, account, action, params})).toString('base64url');

await withSyntheticBrowser({}, async ({page, open}) => {
  await page.addInitScript(({actor, blockHash}) => {
    window.walletMethods = [];
    window.ethereum = { on() {}, request: async ({method}) => {
      window.walletMethods.push(method);
      if (method === 'eth_accounts') return [actor];
      if (method === 'eth_chainId') return '0x64';
      if (method === 'eth_getBlockByNumber') return {hash:blockHash};
      throw Error('Unexpected wallet request: ' + method);
    }};
  }, {actor, blockHash});

  const previews = [];
  const token = { symbol:'HNY', decimals:18 };
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(5);
    let json;
    if (path === 'networks') json = {selected:'deployment', networks:[{id:'deployment'}]};
    else if (path === 'signing-binding') json = {allowed:true, chainId:100, checkpoint:{blockNumber:1, blockHash}};
    else if (path === 'auth/session') json = {account:actor};
    else if (path === 'proposal-config') json = {creationStatus:'ready', token};
    else if (path === 'decisions/3') json = {data:{voter:{state:'Absent'}, yea:'0', nay:'0'}, power:'1', token};
    else if (path === 'index-status') json = {};
    else if (path.startsWith('preview/')) {
      const input = route.request().postDataJSON();
      previews.push({path, input});
      const intent = path === 'preview/decision-vote' ? {kind:'decision.vote', voteId:'3', supports:input.supports}
        : path === 'preview/proposal-create' ? {kind:'agreement.sign'}
        : {kind:path.endsWith('withdraw') ? 'conviction.withdraw' : 'conviction.stake', proposalId:input.id};
      const tx = {
        intent, from:actor, to:other, data:'0x01', value:'0', deployment:'test-dao', chainId:100,
        contract:path === 'preview/decision-vote' ? 'DecisionVoting' : path === 'preview/proposal-create' ? 'Agreement' : 'ConvictionVoting',
        simulation:{status:'success', blockNumber:'1', blockHash},
      };
      json = {tx};
      if (path === 'preview/proposal-create') Object.assign(json, {
        step:'sign', collateralRaw:'0', sequence:[{kind:'agreement.sign'}, {kind:'conviction.addSignalingProposal'}],
      });
      if (path.startsWith('preview/conviction-')) json.support = {
        accountBeforeRaw:'1000000000000000000', accountAfterRaw:path.endsWith('withdraw') ? '0' : '3500000000000000000',
        totalBeforeRaw:'1000000000000000000', totalAfterRaw:path.endsWith('withdraw') ? '0' : '3500000000000000000', token,
      };
    }
    if (json) await route.fulfill({json});
    else await route.fallback();
  });

  // Start with the restored wallet, then verify a different intended signer blocks preview.
  await open(request('decision.vote', {voteId:'3', supports:true}, other));
  await page.getByText('The connected wallet does not match the account in this request.', {exact:true}).waitFor();
  assert.equal(await page.getByRole('button', {name:'Review in Honey'}).count(), 0);
  assert.deepEqual(previews, []);

  await open(request('decision.vote', {voteId:'3', supports:true}, actor, 1));
  await page.getByText('This request is for a different network.', {exact:true}).waitFor();
  assert.deepEqual(previews, []);

  const title = '<img src=x onerror=alert(1)> & "Bees"';
  const link = 'https://example.test/topic?one=1&two=2';
  const cases = [
    {action:'proposal.create', params:{title, link, amount:'0', stable:false}, path:'proposal-create',
      input:{from:actor, title, link, amount:'0', stable:false, beneficiary:'0x'+'0'.repeat(40)}},
    {action:'conviction.support', params:{proposalId:'7', amount:'2.5'}, path:'conviction-stake',
      input:{id:'7', account:actor, amount:'2.5'}},
    {action:'conviction.withdraw', params:{proposalId:'7', amount:'1'}, path:'conviction-withdraw',
      input:{id:'7', account:actor, amount:'1'}},
    {action:'decision.vote', params:{voteId:'3', supports:false}, path:'decision-vote',
      input:{id:'3', account:actor, supports:false}},
  ];
  for (const [index, {action, params, path, input}] of cases.entries()) {
    await open(request(action, params));
    await page.getByRole('heading', {name:'Request from your agent'}).waitFor();
    const review = page.getByRole('button', {name:'Review in Honey'});
    await review.waitFor();
    assert.equal(previews.length, index);
    assert.equal(await page.locator('[data-confirm-action]:visible').count(), 0);
    if (action === 'proposal.create') {
      await page.getByRole('heading', {name:`Create '${title}'`, exact:true}).waitFor();
      await page.getByText(link, {exact:true}).waitFor();
      assert.equal(await page.locator('.request-details img').count(), 0);
      assert.equal(await page.getByRole('link', {name:link, exact:true}).count(), 0);
    }
    await review.click();
    await page.locator('[data-confirm-action]:visible').waitFor();
    assert.deepEqual(previews.slice(index), [{path:'preview/' + path, input}]);
    assert.deepEqual(await page.evaluate(() => [...new Set(window.walletMethods)].sort()),
      ['eth_accounts', 'eth_chainId', 'eth_getBlockByNumber']);
    await page.getByRole('button', {name:'Cancel', exact:true}).click();
  }
});
