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
  return Number.isFinite(date.getTime()) ? `${date.toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' })} UTC` : null;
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
export async function showAuthorIdentities(root, api) {
  const authors = new Map();
  for (const label of root.querySelectorAll('[data-forum-author]')) {
    const address = label.dataset.forumAuthor.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/i.test(address)) continue;
    if (!authors.has(address)) authors.set(address, []);
    authors.get(address).push(label);
  }
  for (const [address, labels] of authors) {
    const result = await api(`identity?account=${encodeURIComponent(address)}`).catch(() => null);
    const copy = identityCopy(result?.identity);
    if (copy === 'Verified member') {
      for (const label of labels) {
        const user = label.previousElementSibling;
        if (!user?.classList.contains('username')) continue;
        user.insertAdjacentHTML('beforeend', `<span class="verified t-green" title="Verified" role="img" aria-label="Verified">${icon('badge-check')}</span>`);
        label.remove();
      }
    }
  }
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

// A deposit pays tokens in. Locking it for an application is a separate permission that the
// account gives the identity registry. It covers exactly the application deposit.
export function identityLockAmount(action, quote) {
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
