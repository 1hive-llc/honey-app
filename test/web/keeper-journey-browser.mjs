// Deterministic, synthetic API and wallet fixture for Keeper design captures.
import assert from 'node:assert/strict';
import { startApp } from './browser-server.mjs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const outputDir = process.env.HONEY_SCREENSHOT_DIR;

const account = '0x1200000000000000000000000000000000003456';
const core = '0x' + '21'.repeat(20), kit = '0x' + '32'.repeat(20), other = '0x' + '43'.repeat(20);
const hash = '0x' + 'aa'.repeat(32), txHash = '0x' + 'bb'.repeat(32);
const token = { address: '0x' + '54'.repeat(20), decimals: 18, symbol: 'DEMOHNY' };
const raw = n => String(BigInt(n) * 10n ** 18n);
const unix = date => String(Date.parse(date) / 1000);
const dates = {
  vote: unix('2026-12-01T22:00:00Z'), appeal: unix('2026-12-04T22:00:00Z'),
  execution: unix('2026-12-07T22:00:00Z'), settled: unix('2026-12-08T12:00:00Z')
};
const reason = 'Proposal #5 paid for a draft only. The invoice shows the final files are new work.';
const planToStake = { kind: 'keeper.stake', courtId: '1', target: raw(300) };
const ballot = { kind: 'keeper.ballot', disputeId: '4', roundId: '0', voteIds: ['0'], choice: '2', salt: '0', justification: reason };

function assignment({ id = '9', coreId = '4', title = 'Pay for the logo redesign', state = 'ruling-needed', period = 2, votes = '1',
  seatCount = 1, ruling = null, result = null, deadline = dates.appeal } = {}) {
  const ownChoice = ['ruled', 'appeal', 'ready-to-settle', 'settled'].includes(state) && !result?.removed ?
    (result?.lossSeats ? (ruling?.choice === '2' ? '1' : '2') : '2') : null;
  return { kind: 'proposals', id, title, status: state, totalSeats: '3', roundId: '0', votesCast: votes, deadline,
    seats: Array.from({ length: seatCount }, (_, i) => ({ voteId: String(i), voted: ownChoice !== null, choice: ownChoice })),
    keeper: { coreId, periodIndex: period, periodStartedAt: period === 3 ? dates.appeal : dates.vote,
      heldPerSeatRaw: raw(10), tally: period >= 3 ? { submitter: '2', challenger: '1', refuse: '0' } : null,
      ruling, settled: state === 'settled', reasons: ownChoice ? [reason] : [],
      dates: { vote: dates.vote, ...(period >= 3 ? { appeal: dates.appeal } : {}),
        ...(period === 4 ? { execution: dates.execution } : {}), ...(state === 'settled' ? { settled: dates.settled } : {}) }, result } };
}
const received = { returnedRaw: raw(10), lostRaw: raw(0), lossSeats: 0, removed: false, stakeShareRaw: raw(5), feeRaw: String(BigInt(raw(9)) / 2n) };
const lost = { returnedRaw: raw(0), lostRaw: raw(10), lossSeats: 1, removed: true };

function keeperFixture(board) {
  const onboarding = board <= 3 || board === 19;
  const queued = board === 3 ? [raw(300)] : board === 8 || board === 9 ? [raw(200)] : [];
  const drawn = board >= 5 && board <= 18;
  const excluded = board === 18 || board === 20;
  const balance = onboarding ? 1650 : board === 10 ? 120 : excluded ? 1640 : 1350;
  const balanceRaw = board === 17 ? String(BigInt(raw(balance)) + BigInt(received.feeRaw)) : raw(balance);
  const stake = onboarding || excluded ? 0 : board === 11 ? 280 : board === 17 ? 305 : 300;
  const held = board === 11 ? 40 : drawn && board <= 16 ? (board === 7 ? 20 : 10) : 0;
  const standing = {
    account, eligible: board !== 1, stakeRaw: raw(stake), heldRaw: raw(held), depositedRaw: raw(stake),
    balanceRaw, queuedStakeRaw: queued, collectRaw: raw(board === 20 ? 10 : 0)
  };
  const group = { block: '18', token, minimumStakeRaw: raw(100), totalStakedRaw: raw(onboarding ? 6200 : 6500), heldPerSeatRaw: raw(10),
    hiddenVotes: [14, 19].includes(board), stakingOpen: ![3, 8].includes(board), waitingChanges: String(queued.length), standing };
  const status = ({ 13: 'ruled', 14: 'unavailable', 15: 'appeal', 16: 'ready-to-settle', 17: 'settled', 18: 'settled' })[board] || 'ruling-needed';
  const period = board >= 16 ? 4 : board === 15 ? 3 : 2;
  const ruling = period >= 3 ? { choice: '2', tied: false } : null;
  const row = assignment({ state: status, period, ruling, seatCount: board === 7 ? 2 : 1,
    votes: board === 13 ? '1' : period >= 3 ? board === 18 ? '2' : '3' : '0',
    result: board === 17 ? received : board === 18 ? lost : null });
  const rows = board === 11 ? [
    assignment({ id: '21', coreId: '11', title: 'Pay for the community call host', deadline: unix('2026-12-18T22:00:00Z') }),
    assignment({ id: '20', coreId: '10', title: 'Fund the spring meetup', state: 'ruled', deadline: unix('2026-12-17T18:00:00Z') }),
    assignment({ id: '19', coreId: '9', title: 'Buy a new server', state: 'appeal', period: 3, ruling: { choice: '1', tied: false }, deadline: unix('2026-12-19T22:00:00Z') }),
    assignment({ id: '17', coreId: '7', title: 'Translate the handbook', state: 'ready-to-settle', period: 4, ruling }),
    assignment({ id: '15', coreId: '5', title: 'Sponsor the hack day', state: 'settled', period: 4, ruling: { choice: '1', tied: false }, result: { ...lost, removed: false } }),
    assignment({ state: 'settled', period: 4, ruling: { choice: '2', tied: false }, result: received })
  ] : drawn ? [row] : [];
  return { group, standing, rows, row, result: row.keeper.result };
}
const server = await startApp();
const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  args: ['--disable-background-networking']
});
const url = `http://127.0.0.1:${server.address().port}`;
const screenshots = outputDir && join(outputDir, 'keepers');
if (screenshots) await mkdir(screenshots, { recursive: true });

function preview(intent, contract, discriminator = 'a') {
  return { from: account, to: contract === 'Honey' ? token.address : contract === 'DisputeKit' ? kit : core,
    chainId: 31337, value: '0', data: '0x' + discriminator.repeat(8), deployment: 'local-fork', contract,
    intent, ...(intent.kind === 'token.approve' ? { fundingIntent: planToStake } : {}),
    simulation: { status: 'success', blockNumber: '18', blockHash: hash } };
}

async function capture(name, board, panel, width, theme) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(12000);
  const { group, standing, rows, row, result } = keeperFixture(board);
  const changing = [6, 7].includes(board);
  const casePage = board >= 12 && board <= 18;
  const approvalTx = preview({ kind: 'token.approve', amount: raw(300), funding: 'keeper.stake' }, 'Honey', 'a');
  const stakeTx = preview(changing ? { ...planToStake, target: raw(board === 7 ? 0 : 200) } : planToStake, 'KeeperCore', 'b');
  const ballotTx = preview(ballot, 'DisputeKit', 'c');
  const settleTx = preview({ kind: 'case.settleRewards', coreId: '4', roundId: '0', iterations: '7' }, 'KeeperCore', 'd');
  const collectTx = preview({ kind: 'keeper.collect', account, amount: raw(10) }, 'KeeperSortition', 'e');
  const queueTx = preview({ kind: 'keeper.applyQueued', iterations: '1' }, 'KeeperSortition', 'f');
  const targets = [approvalTx, stakeTx, ballotTx, settleTx, collectTx, queueTx];
  let approved = false;
  await page.addInitScript(({ account, hash, txHash, theme }) => {
    localStorage.setItem('honey-theme', theme);
    window.ethereum = { on() {}, async request({ method, params }) {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [account];
      if (method === 'eth_chainId') return '0x7a69';
      if (method === 'eth_getBlockByNumber') return { hash };
      if (method === 'wallet_getCapabilities') return {};
      if (method === 'eth_sendTransaction') {
        if (params[0].data === '0xaaaaaaaa') return txHash;
        return new Promise(() => {});
      }
      if (method === 'eth_getTransactionReceipt') return { transactionHash: txHash, status: '0x1', blockNumber: '0x12' };
      if (method === 'personal_sign') return new Promise(() => {});
      throw Error(`Unexpected wallet method: ${method}`);
    } };
  }, { account, hash, txHash, theme });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(5);
    const body = route.request().postDataJSON();
    const jury = { seats: row.seats, roundId: '0', canPreview: board === 12, hiddenVotes: board === 14, kitActive: true,
      period: row.keeper.periodIndex === 4 ? 'execution' : row.keeper.periodIndex === 3 ? 'appeal' : 'vote',
      totalSeats: '3', votesCast: row.votesCast, riskToken: token.address, stakeAtRiskRaw: raw(10) };
    const stake = { account, currentStakeRaw: standing.stakeRaw, eligible: true, token, balanceRaw: standing.balanceRaw,
      minimumStakeRaw: raw(100), totalLockedRaw: standing.heldRaw, totalStakeRaw: standing.depositedRaw,
      allowanceRaw: approved ? raw(300) : raw(0), block: '18', blockHash: hash };
    const quote = { id: '9', account, coreId: '4', localId: '7', block: '18', blockHash: hash, actions: board === 16 ? ['settle-rewards'] : [] };
    let data = {
      networks: { networks: [{ id: 'deployment', enabled: true, label: 'Local fork' }], selected: 'deployment' },
      'signing-binding': { allowed: true, chainId: 31337, checkpoint: { blockNumber: 1, blockHash: hash } },
      'auth/session': { account }, 'wallet-balance': { token, balanceRaw: standing.balanceRaw },
      keeper: group, 'keeper-cases': { rows, coverage: 'page', hasNext: false, block: '18' },
      proposals: { rows: [row] }, identity: { identity: { applicationStatus: 'verified' } }, stake,
      'proposals/9': { block: '18', challengeOpenedAt: '2026-11-28T12:00:00Z', data: { title: row.title, requestedAmount: raw(800), submitter: account },
        court: { state: result ? 'Resolved' : 'Active dispute', challenger: other, coreDispute: '4', challengeState: result ? 'Rejected' : 'Disputed' }, tokens: { support: token, requested: token } },
      'jury/proposals/9': { jury, keeper: row.keeper, block: '18', appealDuration: '259200',
        evidence: { status: 'complete', items: ['challenge', 'reply', 'invoice'].map((name, i) => ({ uri: `https://example.org/${name}`, submitter: i ? account : other })) },
        timing: { timeThreshold: board === 15 ? dates.execution : dates.appeal } },
      'case-actions/9': quote,
      'preview/stake-allowance': { ...stake, chainId: 31337, mode: 'increase', approvalRaw: raw(300), tx: approvalTx },
      'preview/stake': { ...stake, targetStakeRaw: stakeTx.intent.target, delivery: 'immediate', tx: stakeTx },
      'preview/jury': { from: account, simulation: 'success', roundId: '0', tx: ballotTx },
      'preview/case-action': { ...quote, action: 'settle-rewards', tx: settleTx },
      'preview/keeper-action': body?.action === 'collect'
        ? { account, action: 'collect', collectRaw: raw(10), tx: collectTx }
        : { account, action: 'apply-waiting', iterations: '1', tx: queueTx }
    }[path] || {};
    if (path === 'signing-check') {
      const tx = targets.find(item => item.intent.kind === body.intent.kind);
      data = { tx, simulation: tx.simulation };
    }
    if (path === 'signing-receipt') { approved = true; data = { status: 'success', hash: txHash, blockNumber: '18' }; }
    await route.fulfill({ json: data });
  });
  try {
    const path = board === 11 ? 'keepers/cases' : casePage ? 'case/9' : changing ? 'keepers/change-stake' : 'keepers';
    await page.goto(`${url}/#/${path}`);
    await page.locator('#wallet-account:visible').waitFor();
    await page.locator('#main h1').waitFor();
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    if (board === 2 || changing) {
      const form = page.locator('#keeper-stake-form');
      await form.waitFor();
      await form.locator('[name=target]').fill(board === 2 ? '300' : board === 7 ? '0' : '200');
      if (panel) await form.locator('[type=submit]').click();
    }
    if (board === 19) {
      await page.getByText('Cases here use hidden rulings', { exact: false }).waitFor();
      assert.equal(await page.locator('#keeper-stake-form').count(), 0);
    }
    if (panel === 6) await page.getByRole('button', { name: 'Make the change now', exact: true }).click();
    if (panel === 8) await page.getByRole('button', { name: 'Collect 10 DEMOHNY', exact: true }).click();
    if (board === 12) {
      await page.locator('#ballot-form [value=submitter]').check();
      await page.locator('#ballot-form textarea').fill(reason);
      if (panel) await page.locator('#ballot-form [type=submit]').click();
    }
    if (board === 16) {
      await page.locator('#case-actions-controls button').filter({ hasText: 'Settle case' }).waitFor();
      if (panel) await page.getByRole('button', { name: 'Settle case', exact: true }).click();
    }
    const drawer = page.locator('.signing-panel:not(.signing-panel-closed)');
    if (panel) await drawer.waitFor().catch(async error => {
      throw Error(`${name}: ${await page.locator('#main').innerText()}`, { cause: error });
    });
    if (panel === 2) {
      await drawer.locator('[data-confirm-action]').click();
      await drawer.locator('.keeper-allowed').waitFor();
      await drawer.locator('[data-confirm-action]:disabled').waitFor();
      assert.equal(await drawer.locator('.proposal-sequence li').count(), 2);
    }
    await page.evaluate(async () => { await document.fonts.ready; document.activeElement?.blur(); });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} overflows at ${width}`);
    const journey = page.locator('.keeper-journey');
    const owner = panel ? drawer : journey;
    assert.equal(await owner.getByText('Technical details', { exact: true }).count(), 0, name);
    assert.doesNotMatch(await owner.innerText(), /\bUTC\b/, name);
    if (panel === 3) await drawer.getByText('Fri 4 Dec, 22:00', { exact: true }).waitFor();
    if (!panel) {
      if (!casePage) assert.equal(await journey.getByRole('link', { name: 'How Keepers work', exact: true }).count(), 1, name);
      assert.equal(await journey.getByText('at risk per seat', { exact: false }).count(), [1, 2, 19, 20].includes(board) ? 1 : 0, name);
      if (board === 2) assert.equal(await journey.locator('#keeper-stake-form .cv-outcome + button[type=submit]').count(), 1, name);
      if (board === 5) {
        assert.equal(await journey.locator('.keeper-roster .keeper-step').count(), 1, name);
        assert.equal(await journey.locator('.keeper-roster .keeper-step-number').count(), 0, name);
        const standingLinks = journey.locator('.keeper-rail .keeper-standing-links');
        await standingLinks.getByRole('link', { name: 'Change your stake' }).waitFor();
        await standingLinks.getByRole('link', { name: 'View your cases' }).waitFor();
        await journey.getByRole('heading', { name: 'Read the evidence and rule on Case #4' }).waitFor();
        await journey.getByText('Voting can close by Fri 4 Dec, 22:00').waitFor();
      }
      if (board === 12) {
        await journey.getByText('Your ruling and reason are public and final.', { exact: true }).waitFor();
        assert.equal(await journey.getByText('After you rule', { exact: true }).count(), 0, name);
      }
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name);
    if (screenshots) await (panel ? drawer : page).screenshot({ path: join(screenshots, name) });
  } finally { await page.close(); }
}

try {
  for (const width of [1280, 390]) {
    for (const board of [1, 4, 11, 12, 17, 19, 20]) await capture(`keeper-${board}-${width}.png`, board, 0, width, 'light');
    for (const [board, panel] of [[2, 1], [2, 2], [12, 3], [16, 4], [6, 5], [9, 6], [7, 7], [20, 8]]) {
      await capture(`keeper-drawer-${panel}-${width}.png`, board, panel, width, 'light');
    }
  }
} finally {
  await browser.close();
  await new Promise(done => server.close(done));
}
