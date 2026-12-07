import assert from 'node:assert/strict';
import { actor, other, withSyntheticBrowser } from './fixture-browser-helper.mjs';

const blockHash = '0x' + 'ab'.repeat(32);
const transactionHash = '0x' + 'cd'.repeat(32);
const agentMessage = "You can tell your agent it's done.";
const request = (action, params, account = actor, chainId = 100) =>
  'request/' + Buffer.from(JSON.stringify({v:1, chainId, account, action, params})).toString('base64url');

const proposalDetail = (title, token) => ({
  metadata:{title},
  data:{status:'Active', requestedAmount:'0', stakedTokens:'0', submitter:actor, beneficiary:actor},
  tokens:{requested:token, support:token},
});

async function assertCompletion(page, destination, title, label, hash) {
  const result = page.locator(`main[data-item-route="#/${destination}"]`);
  const notice = page.locator('main > .notice').filter({hasText:agentMessage});
  await page.waitForURL(`**/#/${destination}`);
  await result.getByRole('heading', {level:1, name:title, exact:true}).waitFor();
  await notice.getByText(label, {exact:true}).waitFor();
  await notice.getByText(agentMessage, {exact:true}).waitFor();
  const link = notice.getByRole('link', {name:hash, exact:true});
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), 'https://gnosisscan.io/tx/' + hash);
  assert.equal(await notice.evaluate(element => document.activeElement === element), true);
  assert.equal(await page.getByRole('dialog', {name:'Confirmation'}).count(), 0);
}

async function assertCompletionHistory(page, destination, {reload = true} = {}) {
  const pageHeading = page.locator(`main[data-item-route="#/${destination}"] h1`);
  const notice = page.getByText(agentMessage, {exact:true});
  if (reload) {
    await page.reload();
    await pageHeading.waitFor();
    assert.equal(await notice.count(), 0);
  }
  await page.goBack();
  await page.waitForURL('**/#/forum');
  assert.equal(await page.getByRole('heading', {name:'Request from your agent'}).count(), 0);
  await page.goForward();
  await pageHeading.waitFor();
  assert.equal(await notice.count(), 0);
}

await withSyntheticBrowser({}, async ({page, open}) => {
  const releaseReceipt = Promise.withResolvers();
  let leaveBeforeReceipt = false;
  await page.addInitScript(({actor, blockHash, transactionHash}) => {
    window.walletMethods = [];
    window.ethereum = { on() {}, request: async ({method, params}) => {
      window.walletMethods.push(method);
      if (method === 'eth_accounts') return [actor];
      if (method === 'eth_chainId') return '0x64';
      if (method === 'eth_getBlockByNumber') return {hash:blockHash};
      if (method === 'eth_sendTransaction') return transactionHash;
      if (method === 'eth_getTransactionReceipt') return {transactionHash:params[0], blockNumber:'0x2', status:'0x1'};
      throw Error('Unexpected wallet request: ' + method);
    }};
  }, {actor, blockHash, transactionHash});

  const previews = [], checked = [];
  let prepared;
  const token = { symbol:'HNY', decimals:18 };
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(5);
    let json;
    if (path === 'networks') json = {selected:'deployment', networks:[{id:'deployment'}]};
    else if (path === 'signing-binding') json = {allowed:true, chainId:100, checkpoint:{blockNumber:1, blockHash}};
    else if (path === 'auth/session') json = {account:actor};
    else if (path === 'proposal-config') json = {creationStatus:'ready', token};
    else if (path === 'proposals/7') json = proposalDetail('Fixture support proposal', token);
    else if (path === 'decisions/3') json = {title:'Fixture Decision', data:{voter:{state:'Absent'}, yea:'0', nay:'0'}, power:'1', token};
    else if (path === 'index-status') json = {};
    else if (path === 'signing-check') {
      assert.deepEqual(route.request().postDataJSON(), {from:actor, intent:prepared.intent});
      json = {tx:prepared, simulation:prepared.simulation};
    } else if (path === 'signing-receipt') {
      const receipt = route.request().postDataJSON();
      assert.deepEqual(receipt, {from:actor, intent:prepared.intent, hash:transactionHash});
      checked.push(receipt.intent.kind);
      if (leaveBeforeReceipt) await releaseReceipt.promise;
      json = {hash:receipt.hash, block:'2'};
    } else if (path.startsWith('preview/')) {
      const input = route.request().postDataJSON();
      previews.push({path, input});
      const intent = path === 'preview/decision-vote' ? {kind:'decision.vote', voteId:'3', supports:input.supports}
        : path === 'preview/proposal-create' ? {kind:'agreement.sign'}
        : path.endsWith('withdraw')
          ? {kind:'conviction.withdraw', proposalId:input.id, amount:'1000000000000000000'}
          : {kind:'conviction.stake', proposalId:input.id, amount:'2500000000000000000'};
      const tx = {
        intent, from:actor, to:other, data:'0x01', value:'0', deployment:'test-dao', chainId:100,
        contract:path === 'preview/decision-vote' ? 'DecisionVoting' : path === 'preview/proposal-create' ? 'Agreement' : 'ConvictionVoting',
        simulation:{status:'success', blockNumber:'1', blockHash},
      };
      prepared = tx;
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

  const confirm = async ({action, params}) => {
    await open('forum');
    await open(request(action, params));
    await page.getByRole('button', {name:'Review in Honey'}).click();
    await page.locator('[data-confirm-action]:visible').click();
  };
  for (const [index, destination, title, label] of [
    [1, 'proposal/7', 'Fixture support proposal', 'Support added'],
    [2, 'proposal/7', 'Fixture support proposal', 'Support lowered'],
    [3, 'decisions/3', 'Fixture Decision', 'Vote recorded'],
  ]) {
    await confirm(cases[index]);
    await assertCompletion(page, destination, title, label, transactionHash);
    await assertCompletionHistory(page, destination);
  }

  leaveBeforeReceipt = true;
  await Promise.all([
    page.waitForRequest('**/api/signing-receipt'),
    confirm(cases[1]),
  ]);
  await open('forum');
  releaseReceipt.resolve();
  await page.getByRole('dialog', {name:'Confirmation'}).getByRole('button', {name:'Done', exact:true}).waitFor();
  assert.equal(new URL(page.url()).hash, '#/forum');
  assert.equal(await page.getByText(agentMessage).count(), 0);
  await open('proposal/7');
  await page.locator('main[data-item-route="#/proposal/7"] h1').waitFor();
  assert.equal(await page.getByText(agentMessage).count(), 0);
  assert.deepEqual(checked, ['conviction.stake', 'conviction.withdraw', 'decision.vote', 'conviction.stake']);
});

const token = {symbol:'DEMOHNY', decimals:18};
const ten = '10000000000000000000', twelve = '12000000000000000000';
const create = {kind:'conviction.addSignalingProposal'};
const deposit = {kind:'agreement.approveAndStake', amount:ten};
const manager = {kind:'agreement.allowCollateralManager', amount:ten};
const intents = [deposit, manager, create];
const hashes = ['11', '22', '33'].map(byte => '0x' + byte.repeat(32));
const targets = ['11', '22', '44'].map(byte => '0x' + byte.repeat(20));
const proposal = request('proposal.create', {title:'Fixture proposal', link:'https://example.test/topic', amount:'0', stable:false});
const labels = ['Deposit 10 DEMOHNY', 'Allow the Agreement to use 10 DEMOHNY as a deposit', 'Create signaling proposal'];

for (const scenario of ['separate', 'amount changed', 'cancel', 'check failed', 'network changed', 'account changed', 'atomic']) {
  await withSyntheticBrowser({}, async ({page, open}) => {
    page.setDefaultTimeout(8_000);
    let mined = 0;
    const checked = [];
    const reviewed = Promise.withResolvers(), releaseReceipt = Promise.withResolvers();
    const calls = () => intents.slice(mined).map((intent, offset) => ({
      intent: scenario === 'amount changed' && mined && intent === manager ? {...intent, amount:twelve} : intent,
      to:targets[mined + offset], data:'0x0' + (mined + offset + 1),
    }));
    const transaction = (call, step) => ({
      ...call, from:actor, value:'0', deployment:'test-dao', chainId:100,
      contract:['Honey', 'AgreementStaking', 'ConvictionVoting'][step],
      ...(step < 2 && {fundingIntent:create}),
      simulation:{status:'success', blockNumber:'1', blockHash},
    });
    await page.exposeFunction('mineFixture', () => { mined++; });
    await page.addInitScript(({actor, blockHash, hashes, atomic}) => {
      const listeners = new Map();
      window.fixture = {sent:[], batches:[], chain:'0x64', account:actor};
      const fixture = window.fixture;
      fixture.switchChain = chain => {
        fixture.chain = chain;
        listeners.get('chainChanged')?.(chain);
      };
      fixture.switchAccount = account => {
        fixture.account = account;
        listeners.get('accountsChanged')?.([account]);
      };
      window.ethereum = {
        on(name, fn) { listeners.set(name, fn); },
        async request({method, params}) {
          if (method === 'eth_accounts') return [fixture.account];
          if (method === 'eth_chainId') return fixture.chain;
          if (method === 'eth_getBlockByNumber') return {hash:blockHash};
          if (method === 'wallet_getCapabilities') return {'0x64':atomic ? {atomic:{status:'supported'}} : {}};
          if (method === 'eth_sendTransaction') {
            fixture.sent.push(params[0]);
            return new Promise(resolve => { fixture.approve = () => resolve(hashes[fixture.sent.length - 1]); });
          }
          if (method === 'eth_getTransactionReceipt') {
            await window.mineFixture();
            return {transactionHash:params[0], blockNumber:'0x2', status:'0x1'};
          }
          if (method === 'wallet_sendCalls') {
            fixture.batches.push(params[0]);
            return new Promise(resolve => { fixture.approve = () => resolve({id:'fixture-batch'}); });
          }
          if (method === 'wallet_getCallsStatus') return {
            id:params[0], chainId:'0x64', atomic:true, status:200,
            receipts:[{transactionHash:hashes[0], status:'0x1'}],
          };
          throw Error('Unexpected wallet request: ' + method);
        },
      };
    }, {actor, blockHash, hashes, atomic:scenario === 'atomic'});
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname.slice(5);
      const input = route.request().postDataJSON();
      let json;
      if (path === 'networks') json = {selected:'deployment', networks:[{id:'deployment'}]};
      else if (path === 'signing-binding') json = {allowed:true, chainId:100, checkpoint:{blockNumber:1, blockHash}};
      else if (path === 'auth/session') json = {account:actor};
      else if (path === 'proposal-config') json = {creationStatus:'ready', token};
      else if (path === 'proposals/42') json = proposalDetail('Fixture proposal', token);
      else if (path === 'wallet-balance') json = {balanceRaw:'20000000000000000000', token};
      else if (path === 'index-status') json = {};
      else if (path === 'preview/proposal-create') {
        if (scenario === 'cancel' && mined === 1) await releaseReceipt.promise;
        const remaining = calls();
        json = {
          step:['stake', 'manager', 'proposal'][mined], collateralRaw:ten,
          sequence:remaining.map(({intent, to}) => ({...intent, to})),
          tx:{...transaction(remaining[0], mined), calls:remaining},
        };
      } else if (path === 'signing-check') {
        const remaining = calls();
        const tx = transaction(remaining[0], mined);
        assert.deepEqual(input.intent, tx.intent);
        json = {tx, simulation:tx.simulation, calls:remaining};
      } else if (path === 'signing-receipt') {
        checked.push(input);
        if (checked.length === 1) reviewed.resolve();
        if (checked.length === 1 && ['check failed', 'network changed', 'account changed'].includes(scenario)) {
          await releaseReceipt.promise;
          if (scenario === 'check failed') {
            return route.fulfill({status:400, json:{error:{message:'The receipt could not be verified.'}}});
          }
        }
        json = {hash:input.hash, block:'2', ...(input.intent.kind === create.kind && {proposalId:'42'})};
      }
      if (json) await route.fulfill({json});
      else await route.fallback();
    });

    await open('forum');
    await open(proposal);
    await page.getByRole('button', {name:'Review in Honey'}).click();
    const dialog = page.getByRole('dialog', {name:'Confirmation'});
    const start = dialog.getByRole('button', {name:'Start wallet confirmation'});
    const status = dialog.locator('.tx-status');
    const wallet = () => page.evaluate(() => ({sent:window.fixture.sent, batches:window.fixture.batches}));
    const approve = () => page.evaluate(() => window.fixture.approve());
    for (const label of labels) await dialog.getByText(label, {exact:true}).waitFor();
    assert.deepEqual(await wallet(), {sent:[], batches:[]});
    await dialog.getByText(scenario === 'atomic' ? '1 wallet confirmation' : '3 wallet confirmations', {exact:true}).waitFor();
    await start.click();

    if (scenario === 'atomic') {
      await status.getByText('Approve all the listed steps in your wallet.', {exact:true}).waitFor();
      const batch = {
        version:'2.0.0', chainId:'0x64', from:actor, atomicRequired:true,
        calls:targets.map((to, index) => ({to, data:'0x0' + (index + 1), value:'0x0'})),
      };
      assert.deepEqual(await wallet(), {sent:[], batches:[batch]});
      await approve();
      await assertCompletion(page, 'proposal/42', 'Fixture proposal', 'Proposal created', hashes[0]);
      assert.deepEqual(checked, intents.map(intent => ({
        from:actor, intent, ...(intent !== create && {fundingIntent:create}), walletBatch:true, hash:hashes[0],
      })));
      assert.deepEqual(await wallet(), {sent:[], batches:[batch]});
      await assertCompletionHistory(page, 'proposal/42', {reload:false});
      return;
    }

    await status.getByText('Step 1 of 3: deposit 10 DEMOHNY. Approve it in your wallet.', {exact:true}).waitFor();
    await approve();
    if (['cancel', 'check failed', 'network changed', 'account changed'].includes(scenario)) {
      await reviewed.promise;
      if (scenario === 'cancel') {
        await status.getByText('Step confirmed. Preparing the next step…', {exact:true}).waitFor();
        await dialog.getByRole('button', {name:'Stop remaining steps'}).click();
      } else if (scenario === 'network changed') {
        await page.evaluate(() => window.fixture.switchChain('0x27d8'));
      } else if (scenario === 'account changed') {
        await page.evaluate(account => window.fixture.switchAccount(account), other);
      }
      releaseReceipt.resolve();
      if (scenario === 'cancel') {
        await status.getByText('Remaining steps stopped. Review in Honey to continue.', {exact:true}).waitFor();
        await dialog.getByRole('button', {name:'Done', exact:true}).click();
        await page.getByRole('button', {name:'Review in Honey'}).click();
        await start.waitFor();
        await dialog.getByText('2 wallet confirmations remaining', {exact:true}).waitFor();
      } else if (scenario === 'check failed') {
        await status.getByText('The receipt could not be verified.', {exact:true}).waitFor();
        await dialog.getByRole('button', {name:'Check confirmation again'}).waitFor();
      } else if (scenario === 'network changed') {
        await status.getByText('The wallet network changed. Switch back and review the request again.', {exact:true}).waitFor();
      } else {
        await status.getByText('The connected account changed. Reconnect and review the request again.', {exact:true}).waitFor();
      }
      assert.equal((await wallet()).sent.length, 1);
      return;
    }
    if (scenario === 'amount changed') {
      await status.getByText('The amount changed. The updated step is “Allow the Agreement to use 12 DEMOHNY as a deposit”. Review the remaining steps to continue.', {exact:true}).waitFor();
      await dialog.getByText('2 wallet confirmations remaining', {exact:true}).waitFor();
      assert.equal((await wallet()).sent.length, 1);
      await start.click();
    }
    await status.getByText(`Step 2 of 3: allow the Agreement to use ${scenario === 'amount changed' ? 12 : 10} DEMOHNY as a deposit. Approve it in your wallet.`, {exact:true}).waitFor();
    assert.equal(checked.length, 1);
    await approve();
    await status.getByText('Step 3 of 3: create signaling proposal. Approve it in your wallet.', {exact:true}).waitFor();
    assert.equal(checked.length, 2);
    await approve();
    await assertCompletion(page, 'proposal/42', 'Fixture proposal', 'Proposal created', hashes[2]);
    assert.deepEqual((await wallet()).sent.map(tx => tx.to), targets);
    assert.deepEqual((await wallet()).batches, []);
    assert.deepEqual(checked.map(({intent, hash}) => [intent, hash]), [
      [deposit, hashes[0]], [scenario === 'amount changed' ? {...manager, amount:twelve} : manager, hashes[1]], [create, hashes[2]],
    ]);
    await assertCompletionHistory(page, 'proposal/42');
  });
}
console.log('PASS: request review, sequential progress, changed amount, cancellation, failed check, network and account changes, atomic batch, result redirects, one-time confirmations, and leaving before verification');
