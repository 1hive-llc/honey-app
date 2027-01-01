import { icon } from './forum-shell.js';

export function formatDuration(value) {
  if (!/^\d+$/.test(String(value ?? ''))) return 'Unavailable';
  let seconds = BigInt(value);
  const parts = [];
  for (const [unit, size] of [['day', 86400n], ['hour', 3600n], ['minute', 60n], ['second', 1n]]) {
    const count = seconds / size;
    if (count) parts.push(`${count} ${unit}${count === 1n ? '' : 's'}`);
    seconds %= size;
  }
  return parts.join(' ') || '0 seconds';
}

export function identityDate(value) {
  if (!/^\d+$/.test(String(value ?? ''))) return null;
  const date = new Date(Number(value) * 1000);
  // Absolute UTC to the second; relative "time left" would go stale while the page stays open.
  return Number.isFinite(date.getTime()) ? `${date.toISOString().replace('T', ' ').slice(0, 19)} UTC` : null;
}

// The registry's status is authoritative for this account, not a linked human.
export function identityCopy(identity) {
  if (!identity || typeof identity !== 'object') return 'Status unavailable';
  switch (identity.applicationStatus) {
    case 'none': return 'Not verified';
    case 'pending': {
      const date = identityDate(identity.challengeDeadline);
      return date ? `Pending` : 'Status unavailable';
    }
    case 'ready-to-finalize': return 'Ready to complete verification';
    case 'challenged': return 'Challenged';
    case 'verified': return identity.verified === true ? 'Verified member' : 'Status unavailable';
    case 'rejected': return 'Rejected';
    default: return 'Status unavailable';
  }
}

// Mark only authors the bound DAO currently recognizes as verified.
export async function showAuthorIdentities(root, api, cache) {
  const authors = new Map();
  for (const label of root.querySelectorAll('[data-forum-author]')) {
    const address = label.dataset.forumAuthor.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/i.test(address)) continue;
    if (!authors.has(address)) authors.set(address, []);
    authors.get(address).push(label);
  }
  await Promise.all([...authors].map(async ([address, labels]) => {
    const cached = cache?.get(address);
    let copy;
    if (cached && cached.until > Date.now()) {
      copy = cached.copy;
    } else {
      const result = await api(`identity?account=${encodeURIComponent(address)}`).catch(() => null);
      copy = identityCopy(result?.identity);
      if (cache && copy !== 'Status unavailable') {
        cache.delete(address);
        if (cache.size >= 256) cache.delete(cache.keys().next().value);
        cache.set(address, { copy, until: Date.now() + 30_000 });
      }
    }
    if (copy === 'Verified member') {
      for (const label of labels) {
        const user = label.previousElementSibling;
        if (!user?.classList.contains('username')) continue;
        user.insertAdjacentHTML('beforeend', `<span class="verified t-green" title="Verified" role="img" aria-label="Verified">${icon('badge-check')}</span>`);
        label.remove();
      }
    }
  }));
}

export function identityPresentation(identity) {
  const copy = identityCopy(identity);
  const state = copy === 'Status unavailable' ? 'unavailable' : identity.applicationStatus;
  const date = identityDate(identity?.challengeDeadline);
  const tones = { none: 'neutral', pending: 'amber', 'ready-to-finalize': 'blue', challenged: 'rose', verified: 'green', rejected: 'neutral', unavailable: 'neutral' };
  const next = {
    none: "This account has not applied for verification. Apply for membership verification.",
    pending: `Anyone can challenge until ${date}. After that you can complete verification.`,
    'ready-to-finalize': 'The challenge window has closed. It becomes verified when verification is complete.',
    challenged: 'Keepers are deciding this in Disputes.',
    verified: 'This account can post, vote, serve as a Keeper and link agents.',
    rejected: "This account is not verified. It can apply again.",
    unavailable: 'Status could not be loaded.'
  };
  return { copy, state, tone: tones[state], next: next[state], date };
}

export function keeperStakeRefusal(eligible, increasing) {
  return increasing && !eligible ? 'This wallet is not eligible to stake as a Keeper. Check its identity verification.' : null;
}

// Actions are derived from one block-pinned quote; a new quote is required to prepare them.
export function identityActions(quote) {
  const own = quote.account.toLowerCase() === quote.member.toLowerCase();
  const now = BigInt(quote.timestamp);
  const app = quote.application, challenge = quote.memberChallenge;
  const empty = value => !value || /^0x0{40}$/i.test(value);
  const isActor = value => value?.toLowerCase() === quote.account.toLowerCase();
  const actions = [];
  if (own && !quote.verified && (!app || app.status === 4)) actions.push({action:'apply', label:'Apply for verification', evidence:true});
  if (app?.status === 1) {
    if (own && now >= BigInt(app.challengeDeadline)) actions.push({action:'finalize', label:'Complete verification', id:app.id});
    if (!own && now < BigInt(app.challengeDeadline)) actions.push({action:'challenge-application', label:'Challenge application', id:app.id, evidence:true});
  }
  if (app?.status === 2) {
    if (own && empty(app.defender) && now < BigInt(app.responseDeadline)) actions.push({action:'defend-application', label:'Defend application', id:app.id, evidence:true, deadline:app.responseDeadline});
    if (isActor(app.challenger) && empty(app.defender) && now >= BigInt(app.responseDeadline)) actions.push({action:'default-application', label:'Claim application default', id:app.id});
    if (!empty(app.defender) && app.rulingReady) actions.push({action:'resolve-application', label:'Resolve application', id:app.id});
  }
  if (!own && quote.verified && !challenge) actions.push({action:'challenge-member', label:'Challenge membership', evidence:true});
  if (challenge?.status === 1) {
    if (own && now < BigInt(challenge.responseDeadline)) actions.push({action:'defend-member', label:'Defend membership', id:challenge.id, evidence:true, deadline:challenge.responseDeadline});
    if (isActor(challenge.challenger) && now >= BigInt(challenge.responseDeadline)) actions.push({action:'default-member', label:'Claim membership default', id:challenge.id});
  }
  if (challenge?.status === 2 && challenge.rulingReady) actions.push({action:'resolve-member', label:'Resolve membership challenge', id:challenge.id});
  return actions;
}

// v0.3.0 single-transaction verification apply mode when the wallet has no existing deposit.
// Returns null on v0.2.0 deployments or whenever existing deposit balance is nonzero.
export function identitySingleTxMode(action, quote) {
  if (action !== 'apply' || quote?.singleTxApplySupported !== true) return null;
  const bond = raw(quote.applicationBond), available = raw(quote.available), regAllowance = raw(quote.registryAllowance);
  if (bond === null || bond <= 0n || available !== 0n || regAllowance === null) return null;
  if (regAllowance >= bond) return { mode:'deposit-and-apply', bond, regAllowance };
  if (regAllowance === 0n) return { mode:quote.approveAndCallSupported === true ? 'approve-and-apply' : 'approve-then-deposit-and-apply', bond, regAllowance };
  return { mode:quote.approveAndCallSupported === true ? 'clear-then-approve-and-apply' : 'clear-then-deposit-and-apply', bond, regAllowance };
}

// A deposit pays tokens in. Locking it for an application is a separate permission that the
// account gives the identity registry. It covers exactly the application deposit.
export function identityLockAmount(action, quote) {
  if (identitySingleTxMode(action, quote)) return null;
  return action === 'apply' && quote?.managerPermissionNeeded === true && /^\d+$/.test(String(quote.applicationBond ?? '')) ? String(quote.applicationBond) : null;
}
export const identityLockLabel = bond => `Allow Honey to lock ${bond} for verification`;
export const identityLockNote = 'This uses your existing deposit. Network fees may apply.';

export async function evidenceDigest(statement, link) {
  const bytes = new TextEncoder().encode(JSON.stringify({statement, link}));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return '0x' + [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function identityEvidenceRefusal(statement, link) {
  if (!statement.trim() && !link.trim()) return 'Enter a statement or evidence link before preparing this action.';
  if (link.trim()) {
    try { if (new URL(link.trim()).protocol !== 'https:') throw Error(); }
    catch { return 'Enter a valid HTTPS evidence link.'; }
  }
  return null;
}

const raw = value => /^\d+$/.test(String(value ?? '')) ? BigInt(value) : null;

// The personalised path for one action, from one chain reading. Every amount, skip and
// step comes from that reading. It mirrors the order in which the steps are prepared.
export function identityPath(action, quote) {
  const singleTx = identitySingleTxMode(action, quote);
  if (singleTx) {
    const steps = [];
    if (singleTx.mode === 'clear-then-approve-and-apply' || singleTx.mode === 'clear-then-deposit-and-apply') {
      steps.push({key:'reset-registry', kind:'permission', state:'needed', amount:'0'});
      if (singleTx.mode === 'clear-then-deposit-and-apply') steps.push({key:'approve-registry', kind:'permission', state:'needed', amount:String(singleTx.bond)});
    } else if (singleTx.mode === 'approve-then-deposit-and-apply') {
      steps.push({key:'approve-registry', kind:'permission', state:'needed', amount:String(singleTx.bond)});
    }
    steps.push({key:'submit', kind:'submit', state:'needed', amount:String(singleTx.bond), singleTx:singleTx.mode});
    return { action, steps, remaining:steps.length, blocked:false, total:String(singleTx.bond), moves:String(singleTx.bond), locks:String(singleTx.bond), fee:null, available:'0' };
  }
  const bond = raw(action === 'apply' ? quote?.applicationBond : action?.startsWith('challenge-') ? quote?.challengeBond : action?.startsWith('defend-') ? quote?.responseBond : '0');
  const available = raw(quote?.available), allowance = raw(quote?.allowance);
  const steps = [], add = (key, kind, needed, amount, reason) => steps.push({key, kind, state:needed ? 'needed' : 'skipped', amount:amount === null ? null : String(amount), ...(needed ? {} : {reason})});
  const feeAction = ['challenge-application','defend-member'].includes(action);
  const feeCost = raw(quote?.feeCost), feeBalance = raw(quote?.feeBalance);
  if (bond === null || (bond > 0n && (available === null || allowance === null)) || (feeAction && (feeCost === null || feeBalance === null))) return null;
  const move = bond > available ? bond - available : 0n;
  const fee = feeAction && feeCost > feeBalance ? feeCost - feeBalance : 0n;
  if (bond > 0n) {
    const short = move > 0n && allowance < move;
    add('reset', 'permission', short && allowance > 0n, 0n, move === 0n ? 'covered' : short ? 'no-allowance' : 'allowed');
    add('approve', 'permission', short, move, move === 0n ? 'covered' : 'allowed');
    add('deposit', 'moves', move > 0n, move, 'covered');
    if (action === 'apply') {
      const lock = identityLockAmount(action, quote);
      // The SDK refuses to apply when it cannot read the lock permission, so that is not "already in place".
      if (quote?.managerPermissionNeeded !== true && quote?.managerPermissionNeeded !== false) steps.push({key:'lock', kind:'locks', state:'unavailable', amount:String(bond), reason:'unavailable'});
      else add('lock', 'locks', lock !== null, lock ?? bond, 'allowed');
    }
    if (feeAction) add('fee', 'fee', fee > 0n, fee, 'funded');
  }
  add('submit', 'submit', true, bond > 0n ? bond : null);
  // `total` is everything that leaves the wallet before network fees: the deposit increment plus the fee.
  return { action, steps, remaining:steps.filter(step => step.state === 'needed').length, blocked:steps.some(step => step.state === 'unavailable'), total:String(move + fee), moves:String(move), locks:String(bond), fee:feeAction ? String(fee) : null, available:String(available ?? 0n) };
}

// The money summary for one path, in display order. Amounts are raw chain values.
export function identityMoney(path, apply) {
  if (!path || path.locks === '0') return null;
  return [
    { key:'total', label:'Total from your wallet', raw:path.total, detail:'Before network fees.' },
    { key:'deposit', label:'Added to your deposit', raw:path.moves, detail:path.moves === '0' ? 'Your deposit already covers the amount locked.' : 'Part of the total above.' },
    { key:'existing', label:'Already in your deposit', raw:path.available, detail:'Counts toward the amount locked.' },
    { key:'locked', label:apply ? 'Locked while your application is open' : 'Locked for this action', raw:path.locks, detail:'Held in your deposit while this is open. Whether a ruling can take it is not shown here.' },
    ...(path.fee !== null ? [{ key:'fee', label:'Shared Disputes fee', raw:path.fee, detail:path.fee === '0' ? 'Already funded. Nothing added.' : 'Part of the total above. Sent to the shared Disputes fee pool. Honey shows no way to get it back.' }] : []),
    { key:'network', label:'Network fees', raw:null, detail:'Not included above. Your wallet shows them before you approve.' },
  ];
}

// Words for one step of the path. `fmt` turns a chain amount into the token's own display.
export function identityStepCopy(step, path, fmt, label) {
  const amount = step.amount === null ? '' : fmt(step.amount);
  const skipped = { covered:'Skipped. Your deposit already covers this.', allowed:'Skipped. This permission is already in place.', 'no-allowance':'Skipped. There is no earlier permission to clear.', funded:'Skipped. The shared fee is already funded.', unavailable:'Unavailable. Honey cannot read this permission on this network, so applying is not available here.' }[step.reason];
  const copy = {
    reset: ['Clear an earlier token permission', 'Permission only. No tokens move. The token needs the earlier permission cleared before a new one is set.'],
    'reset-registry': ['Clear an earlier token permission for verification', 'Permission only. No tokens move. The token needs the earlier permission cleared before applying.'],
    approve: [`Allow a transfer of ${amount}`, 'Permission only. No tokens move yet.'],
    'approve-registry': [`Allow Honey verification to take ${amount}`, 'Permission only. No tokens move yet.'],
    deposit: [`Deposit ${amount}`, `Moves ${amount} from your wallet into your deposit.`],
    lock: [identityLockLabel(amount), 'Permission only. It covers exactly this deposit.'],
    fee: [`Fund ${amount} for the shared Disputes fee`, 'Sent to the shared Disputes fee pool. Honey shows no way to get it back.'],
    submit: [label, step.singleTx ? `Moves and locks ${fmt(path.locks)} from your wallet in one transaction.` : path.locks !== '0' ? `Uses ${fmt(path.locks)} of your deposit.` : 'No tokens move.'],
  }[step.key];
  return { title:copy[0], detail:step.state === 'needed' ? copy[1] : skipped, kind:step.state === 'unavailable' ? 'Unavailable' : {permission:'Permission', moves:'Moves tokens', locks:'Permission', fee:'Fee', submit:path.locks !== '0' ? 'Locks deposit' : 'Final step'}[step.kind] };
}

// Whole units only, largest two, so a wait reads at a glance.
export function identityTimeLeft(deadline, now) {
  const end = raw(deadline), from = raw(now);
  if (end === null || from === null) return null;
  if (end <= from) return 'closed';
  const seconds = end - from;
  if (seconds < 60n) return 'less than a minute';
  const parts = formatDuration(String(seconds - seconds % 60n)).split(' ');
  return parts.slice(0, 4).join(' ');
}

// Where one verification stands, read from the chain record for the profile's account.
// `own` is whether the connected wallet is that account.
export function identityJourney(quote) {
  const own = quote.account.toLowerCase() === quote.member.toLowerCase();
  const app = quote.application, challenge = quote.memberChallenge, now = quote.timestamp;
  const empty = value => !value || /^0x0{40}$/i.test(value);
  let stage = 'apply', wait = null;
  if (quote.verified) stage = challenge ? 'member-challenged' : 'verified';
  else if (app?.status === 1) stage = raw(now) >= raw(app.challengeDeadline) ? 'complete' : 'window';
  else if (app?.status === 2) stage = 'challenged';
  else if (app?.status === 4) stage = 'rejected';
  if (stage === 'window') wait = { kind:'window', deadline:app.challengeDeadline, left:identityTimeLeft(app.challengeDeadline, now) };
  if (stage === 'challenged') wait = empty(app.defender)
    ? { kind:raw(now) < raw(app.responseDeadline) ? 'defend' : 'default', deadline:app.responseDeadline, left:identityTimeLeft(app.responseDeadline, now) }
    : { kind:app.rulingReady ? 'resolve' : 'keepers' };
  if (stage === 'member-challenged') wait = challenge.status === 1
    ? { kind:raw(now) < raw(challenge.responseDeadline) ? 'defend' : 'default', deadline:challenge.responseDeadline, left:identityTimeLeft(challenge.responseDeadline, now) }
    : { kind:challenge.rulingReady ? 'resolve' : 'keepers' };
  const order = ['apply', 'window', 'complete', 'verified'];
  const at = { rejected:0, challenged:1, 'member-challenged':3 }[stage] ?? order.indexOf(stage);
  const steps = order.map((key, index) => ({ key, state:stage === 'verified' || index < at ? 'done' : index === at ? 'current' : 'upcoming' }));
  return { own, stage, wait, steps };
}

// The single next action for whoever is looking at a profile. The registry status is for
// the profile's own account. A sponsor or a linked agent is shown separately.
export function identityNext(identity, { own = false, connected = false, canAct = false } = {}) {
  const view = identityPresentation(identity);
  if (view.state === 'unavailable') return null;
  const date = view.date;
  const label = own ? 'Your next step' : 'What happens next';
  const act = canAct ? 'flow' : null;
  const table = {
    none: own
      ? { title:'Apply for verification', detail:'See your exact steps, what moves and what is locked before you confirm anything.', action:act, button:'See my steps', primary:true }
      : { title:'Waiting for this account to apply', detail:connected ? 'Only this account can apply. Nothing for you to do.' : 'Is this your account? Connect its wallet to apply.' },
    pending: own
      ? { title:date ? `Wait until ${date}` : 'Wait for the challenge window', detail:'Nothing to confirm now. You can leave and come back. After the window closes, complete verification here.', action:act, button:'View progress' }
      : { title:date ? `Open to challenge until ${date}` : 'Open to challenge', detail:'If you doubt this application, you can challenge it before the window closes.', action:connected ? act : null, button:'View challenge terms' },
    'ready-to-finalize': own
      ? { title:'Complete verification', detail:'The challenge window has closed. One step finishes it.', action:act, button:'Complete verification', primary:true }
      : { title:'Waiting for the applicant to complete', detail:'The challenge window has closed. The applicant can now complete verification.' },
    challenged: own
      ? { title:'Your application was challenged', detail:'The current record shows whether a defense is still due, Keepers are deciding or a ruling is ready.', action:act, button:'View what is due', primary:true }
      : { title:'Application challenged', detail:'The current record shows whether a defense is still due, Keepers are deciding or a ruling is ready.', action:connected ? act : null, button:'View progress' },
    verified: own
      ? { title:'You are verified', detail:'You can stake to serve as a Keeper. A membership challenge, if any, shows in the current record.', action:'keeper', button:'Keeper standing' }
      : { title:'Verified member', detail:'This account is a verified member. A membership challenge, if any, shows in the current record.' },
    rejected: own
      ? { title:'Apply again when ready', detail:'The last application was rejected. A new application starts a new challenge window.', action:act, button:'See my steps', primary:true }
      : { title:'Not verified', detail:'The last application was rejected. This account can apply again.' },
  };
  return { key:view.state, tone:view.tone, label, ...table[view.state] };
}

// One plain sentence on what a status does and does not say. Verification is about the account's
// application. It never confirms a display name or who operates the account.
export function identityMeaning(state) {
  return {
    none: 'Not verified means this account has not applied for verification. It is not a judgement about the account.',
    pending: 'Pending means this account has applied and anyone can still challenge the application. It is not a verified member.',
    'ready-to-finalize': 'The challenge window closed without a challenge, but the application has not been completed. This account is not a verified member.',
    challenged: 'Challenged means someone disputed the application and it is not decided. This account is not a verified member.',
    verified: 'Verified member means this account’s application went through the challenge window and was completed. It does not confirm the display name or show who operates the account.',
    rejected: 'Rejected means the last application did not succeed. This account is not a verified member. It can apply again.',
    unavailable: "Verification status couldn't load yet. Try again in a moment.",
  }[state] || '';
}

// What is on record, and what can be done about it, where on-chain transactions cannot be
// prepared: `reason` is 'disabled' when the deployment said so and 'unknown' when Honey could
// not find out. The record never changes with the reason. A closed challenge window is not
// membership; only a completed verification is.
export function identityReadOnlyNext(identity, { own = false, reason = 'disabled' } = {}) {
  const view = identityPresentation(identity);
  if (view.state === 'unavailable') return null;
  const whose = own ? 'Your' : 'This';
  const fact = {
    none: 'This account has not applied for verification.',
    pending: `${whose} application is ${view.date ? `open to challenge until ${view.date}` : 'in its challenge window'}. The window closing does not verify it. Verification still has to be completed afterwards.`,
    'ready-to-finalize': `The challenge window has closed, but ${own ? 'you are' : 'this account is'} not a verified member until ${own ? 'you complete' : 'the applicant completes'} verification.`,
    challenged: `${whose} application was challenged and is not decided.`,
    verified: own ? 'You are a verified member.' : 'This account is a verified member.',
    rejected: 'The last application was rejected, so this account is not verified.',
  }[view.state];
  const step = { none:'Applying', pending:own ? 'Completing verification' : 'Challenging the application', 'ready-to-finalize':'Completing verification', challenged:'Responding to the challenge', rejected:'Applying again' }[view.state];
  const titles = {
    none: own ? 'You cannot apply here' : 'Nothing to do here',
    pending: own ? 'Nothing you can do here' : 'It cannot be challenged here',
    'ready-to-finalize': 'Verification cannot be completed here',
    challenged: own ? 'You cannot respond here' : 'Nothing to do here',
    rejected: own ? 'You cannot apply again here' : 'Nothing to do here',
  };
  const base = { key:view.state, tone:view.tone, label:own ? 'What you can do here' : 'What can be done here', readOnly:reason };
  if (view.state === 'verified') return { ...base, title:'Nothing needed', detail:fact, ...(own ? { action:'keeper', button:'Keeper standing' } : {}) };
  if (reason !== 'disabled') return { ...base, title:'Could not check what is available here', detail:`${fact} Honey could not check whether on-chain actions are available on this deployment, so none are shown.`, recheck:true };
  return { ...base, title:titles[view.state], detail:`${fact} ${step} needs an on-chain transaction, and this deployment does not allow on-chain transactions.` };
}

// The upper card from the same chain reading as the actions below it, so both agree on the
// stage, deadline and who can act. `canAct` is whether signing is available here.
export function identityNextFromQuote(quote, { canAct = false } = {}) {
  const journey = identityJourney(quote), wait = journey.wait, own = journey.own;
  const app = quote.application, member = journey.stage === 'member-challenged';
  const as = identityDate(quote.timestamp), act = canAct ? 'flow' : null;
  const base = { label:own ? 'Your next step' : 'What happens next', asOf:as };
  if (journey.stage !== 'challenged' && !member) {
    const applicationStatus = { apply:'none', window:'pending', complete:'ready-to-finalize', verified:'verified', rejected:'rejected' }[journey.stage];
    const view = identityNext({ applicationStatus, verified:quote.verified === true, challengeDeadline:app?.challengeDeadline ?? null }, { own, connected:true, canAct });
    if (!view) return null;
    if (applicationStatus === 'verified') Object.assign(view, own ? { title:'Nothing needed. You are verified', detail:'You can stake to serve as a Keeper.' } : { title:'Nothing pending', detail:'This account is a verified member with no open membership challenge.' });
    return { ...view, asOf:as };
  }
  const subject = member ? 'membership' : 'application', record = member ? quote.memberChallenge : app;
  const challenger = record?.challenger?.toLowerCase() === quote.account.toLowerCase();
  const date = identityDate(wait?.deadline);
  const at = date ? ` ${date}` : ' the deadline';
  const table = {
    defend: own
      ? { title:`Defend your ${subject} before${at}`, detail:'Add a statement or link below and defend before the deadline. If no defense is given by then, only the challenger can claim the default.', action:act, button:'View what is due', primary:true }
      : { title:`${member ? 'Membership' : 'Application'} challenged. Defense due before${at}`, detail:'Only this account can defend. If it does not, only the challenger can claim the default after the deadline.', action:act, button:'View progress' },
    default: challenger
      ? { title:'Claim the default', detail:`No defense was given before${at}. Only you, the challenger, can claim it. Keepers are not deciding this.`, action:act, button:'View claim', primary:true }
      : { title:'Defense deadline passed', detail:`No defense was given before${at}. Only the challenger can claim the default. Keepers are not deciding this.` },
    keepers: { title:'Keepers are deciding in Disputes', detail:own ? 'A defense is recorded. Nothing to confirm in your wallet now. Come back to this profile for the ruling.' : 'A defense is recorded. Keepers rule in Disputes.' },
    resolve: { title:'Keepers have ruled', detail:'Anyone can resolve this to apply the ruling.', action:act, button:'View ruling step', primary:own },
  }[wait?.kind];
  return table ? { key:member ? 'member-challenged' : 'challenged', tone:wait.kind === 'resolve' ? 'blue' : 'rose', ...base, ...table } : null;
}

// The defense deadline row for the profile record, read from the same quote as both cards.
// Once a defense is recorded or the deadline has passed, the date is worded as history.
export function identityDefenseRow(quote) {
  const journey = identityJourney(quote), kind = journey.wait?.kind;
  if (!['challenged', 'member-challenged'].includes(journey.stage)) return null;
  const record = journey.stage === 'member-challenged' ? quote.memberChallenge : quote.application;
  const date = identityDate(record?.responseDeadline);
  if (!date) return null;
  if (kind === 'defend') return ['Defense due before', date];
  if (kind === 'default') return ['Defense deadline passed', `${date}. No defense was given.`];
  return ['Defense recorded', `The deadline was ${date}. It no longer applies.`];
}

// The steps still to come after the one being confirmed, in the order they are prepared.
// The shared fee stays listed through the permission and deposit steps.
export function identityFollowing({ chosen, input, need, lockLabel, quote, fmt, testDao = false }) {
  if (input.action === chosen.action || ['approve-and-apply', 'deposit-and-apply'].includes(input.action)) return [];
  if (input.action === 'approve-registry') {
    const singleTx = identitySingleTxMode(chosen.action, quote);
    return [
      ...(input.amount === '0' && singleTx?.mode === 'clear-then-deposit-and-apply' ? [`Allow Honey verification to take ${fmt(String(singleTx.bond))}`] : []),
      chosen.label,
    ];
  }
  const feeShort = ['challenge-application','defend-member'].includes(chosen.action) && BigInt(quote.feeBalance) < BigInt(quote.feeCost);
  return [
    ...(input.action === 'approve' ? [...(input.amount === '0' ? [`Allow a transfer of ${fmt(String(need))}`] : []), `Deposit ${fmt(String(need))}`] : []),
    ...(lockLabel && input.action !== 'approve-manager' && !testDao ? [lockLabel] : []),
    ...(feeShort && input.action !== 'fund-fee' ? [`Fund ${fmt(String(BigInt(quote.feeCost) - BigInt(quote.feeBalance)))} for the shared Disputes fee pool`] : []),
    chosen.label,
  ];
}
