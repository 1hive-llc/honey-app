import { keccak_256 } from '@noble/hashes/sha3';

export const requestRefusal = {
  invalid: 'Invalid request link.',
  tooLong: 'Request link is too long.',
  unsupported: 'Unsupported request action.',
  chain: 'This request is for a different network.',
  expired: 'This request link has expired.',
  account: 'The connected wallet does not match the account in this request.',
  deployment: 'This deployment cannot handle this request yet.',
  connectNetwork: 'Your wallet did not switch networks, so it is not connected.',
};

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasKeys = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const uint256 = 2n ** 256n;
const validId = value => typeof value === 'string' && /^(0|[1-9]\d{0,77})$/.test(value) && BigInt(value) < uint256;

function validAmount(value, positive = false) {
  const match = typeof value === 'string' && /^(0|[1-9]\d{0,58})(?:\.(\d{1,18}))?$/.exec(value);
  if (!match) return false;
  const raw = BigInt(match[1] + (match[2] || '').padEnd(18, '0'));
  return raw < uint256 && (!positive || raw > 0n);
}

function validAccount(value) {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value) || /^0x0{40}$/.test(value)) return false;
  const lower = value.slice(2).toLowerCase();
  if (value === '0x' + lower) return true;
  const hash = keccak_256(new TextEncoder().encode(lower));
  return Array.from(lower).every((digit, index) => {
    const nibble = index % 2 ? hash[index >> 1] & 15 : hash[index >> 1] >> 4;
    return value[index + 2] === (nibble >= 8 ? digit.toUpperCase() : digit);
  });
}

function validLink(value) {
  if (typeof value !== 'string' || !/^(?:https?|ipfs):\/\/[^\s\\]+$/i.test(value)) return false;
  try { return Boolean(new URL(value).hostname); } catch { return false; }
}

export function requestExpired(request, now = Date.now()) {
  return request.expires !== undefined && Math.floor(now / 1000) >= request.expires;
}

export function requestWalletMismatch(request, account) {
  return account.toLowerCase() !== request.account.toLowerCase();
}

export function parseRequestLink(payload) {
  const invalid = () => { throw Error(requestRefusal.invalid); };
  if (payload.length > 2048) throw Error(requestRefusal.tooLong);
  if (!/^[A-Za-z0-9_-]+$/.test(payload)) invalid();

  let request;
  try {
    const base64 = payload.replaceAll('-', '+').replaceAll('_', '/');
    const bytes = atob(base64);
    if (btoa(bytes).replace(/=+$/, '') !== base64) invalid();
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(bytes, char => char.charCodeAt(0)));
    request = JSON.parse(json);
    // Both levels of the schema have disjoint keys. Refuse ambiguous duplicate
    // keys before JSON.parse can silently discard an earlier value.
    const keys = [...json.matchAll(/"(?:[^"\\]|\\[\s\S])*"(\s*:)?/g)]
      .filter(match => match[1]).map(match => JSON.parse(match[0].slice(0, -match[1].length)));
    if (keys.length !== new Set(keys).size) invalid();
  } catch { invalid(); }
  const keys = ['v', 'chainId', 'account', 'action', 'params'];
  if (object(request) && Object.hasOwn(request, 'expires')) keys.push('expires');
  if (!hasKeys(request, keys) || request.v !== 1 || !Number.isSafeInteger(request.chainId) || request.chainId < 1 ||
      !validAccount(request.account) || typeof request.action !== 'string' || !request.action.trim() ||
      (keys.includes('expires') && !Number.isSafeInteger(request.expires))) invalid();
  const { action, params } = request;
  switch (action) {
    case 'proposal.create':
      if (!hasKeys(params, ['title', 'link', 'amount', 'stable']) || typeof params.title !== 'string' ||
          !params.title.trim() || params.title.length > 160 || !validLink(params.link) ||
          !validAmount(params.amount) || params.stable !== false) invalid();
      break;
    case 'conviction.support':
    case 'conviction.withdraw':
      if (!hasKeys(params, ['proposalId', 'amount']) || !validId(params.proposalId) || !validAmount(params.amount, true)) invalid();
      break;
    case 'conviction.cancel':
      if (!hasKeys(params, ['proposalId']) || !validId(params.proposalId)) invalid();
      break;
    case 'decision.vote':
      if (!hasKeys(params, ['voteId', 'supports']) || !validId(params.voteId) || typeof params.supports !== 'boolean') invalid();
      break;
    default:
      throw Error(requestRefusal.unsupported);
  }
  return request;
}

export function decodeRequestLink(payload, now = Date.now()) {
  const request = parseRequestLink(payload);
  if (requestExpired(request, now)) throw Error(requestRefusal.expired);
  return request;
}

// ---- Request review copy -----------------------------------------------------
// Everything below describes the decoded link only. The link is untrusted: it
// names no sender, carries no callback and Honey reports nothing back to the
// place it came from.
export const requestOrigin = 'This request came from a link. Honey cannot tell who made it. Check every detail here, then check the details and fees your wallet shows before you approve.';
export const requestInvalid = 'Honey could not read this link, so nothing was shown to your wallet and nothing was sent. Do not edit the link by hand. Go back to your BB conversation and ask your agent for a new request.';
export const requestReturn = 'Honey sends nothing back to BB. Afterwards, or if you decide not to sign, go back to your BB conversation yourself and tell your agent what you did.';
export const requestDone = 'Honey verified this transaction’s receipt. Honey has not told BB. If you want your agent to know, go back to your BB conversation and tell it yourself.';

const escapeText = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const ending = account => '…' + account.slice(-4);
export const requestNetwork = chainId => ({100:'Gnosis', 10200:'Chiado test network', 31337:'Local test network'})[chainId]
  ? `${({100:'Gnosis', 10200:'Chiado test network', 31337:'Local test network'})[chainId]} (chain ${chainId})` : `Chain ${chainId}`;

export function requestExpiry(request, now = Date.now()) {
  if (request.expires === undefined) return 'No expiry set';
  const date = new Date(request.expires * 1000);
  if (Number.isNaN(date.getTime())) return 'Unreadable';
  // Absolute UTC to the second. No relative time: it would go stale while the panel stays open.
  const at = date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  return request.expires * 1000 <= now ? `Expired ${at}` : at;
}

export function requestAction({action, params, account = ''}, symbol) {
  const unit = symbol || 'tokens';
  const shown = 'Honey shows the change at the top of this review when it can read it, and says so when it cannot.';
  switch (action) {
    case 'conviction.support': return params.proposalId === '1' ? {
      what:`Add ${params.amount} ${unit} to Abstain`,
      effect:`This adds ${params.amount} ${unit} from this account to Abstain. Abstain backs no proposal: it takes part without choosing one, and it raises the support funding proposals need to pass. ${shown} If you have opened this link before, check your wallet’s recent activity first so you do not add it twice.`,
    } : {
      what:`Add ${params.amount} ${unit} of support to proposal #${params.proposalId}`,
      effect:`This adds ${params.amount} ${unit} of support from this account to proposal #${params.proposalId}. ${shown} If you have opened this link before, check your wallet’s recent activity first so you do not add it twice.`,
    };
    case 'conviction.withdraw': return {
      what:`Withdraw ${params.amount} ${unit} of support from ${params.proposalId === '1' ? 'Abstain' : `proposal #${params.proposalId}`}`,
      effect:`${params.proposalId === '1' ? 'Abstain' : `Proposal #${params.proposalId}`} loses this support. ${shown} If you have opened this link before, check your wallet’s recent activity first so you do not withdraw it twice.`,
    };
    case 'conviction.cancel': return {
      what:`Cancel proposal #${params.proposalId}`,
      effect:`This ends proposal #${params.proposalId} for everyone.`,
    };
    case 'decision.vote': return {
      what:`Vote ${params.supports ? 'Yes' : 'No'} on Decision #${params.voteId}`,
      effect:`This asks to record a ${params.supports ? 'Yes' : 'No'} vote from this account on Decision #${params.voteId}. Check that ${params.supports ? 'Yes' : 'No'} is your choice. Look above for a vote already recorded for this account. If it isn’t shown, check before you confirm. If you’ve opened this link before, check your wallet’s recent activity first.`,
    };
    default: {
      const funding = /[1-9]/.test(params.amount);
      return funding ? {
        what:`Create a funding proposal asking for ${params.amount} ${params.stable ? 'stable tokens' : unit}, paid to this account if it passes`,
        effect:`If it passes, the payment goes to the account below (${ending(account)}), the account that signs. This publishes a proposal from this account. It may need you to accept the Agreement and lock a deposit. Honey lists every step and amount before your wallet opens. If you have opened this link before, check your wallet’s recent activity first so you do not create it twice.`,
      } : {
        what:'Create a signaling proposal',
        effect:'No funding is requested. Submitting permanently publishes this account, title, and source URL on-chain. The proposal text stays at the external site and is not fetched or previewed by Honey. It may require accepting the Agreement and locking a collateral deposit, plus network fees. Honey lists every step and amount before your wallet opens. If you have opened this link before, check your wallet’s recent activity first so you do not create it twice.',
      };
    }
  }
}

// state: '' (ready to review) or one of the refusal reasons shown in the panel.
export function requestGuidance(request, state, {connected, boundChainId} = {}) {
  const tail = ' Nothing was sent.';
  if (state === requestRefusal.expired) return 'Nothing can be signed from an expired link. Before you ask for a new one, check your wallet’s recent activity: this action may already have been sent. If you still want it, go back to BB and ask your agent for a new request.';
  if (state === requestRefusal.chain) return `This link is for ${requestNetwork(request.chainId)}${boundChainId ? `, but this Honey works on ${requestNetwork(boundChainId)}` : ''}. It cannot be used here. Go back to BB and tell your agent.`;
  if (state === requestRefusal.account) return `This request is for the account ending ${ending(request.account)}${connected ? `. Your wallet is connected as ${ending(connected)}` : ''}. Switch to that account in your wallet, then connect again. If that account is not yours, do not sign. Go back to BB and tell your agent.`;
  if (state === requestRefusal.deployment) return 'Signing is not available on this Honey right now.' + tail + ' Try the link again later, or go back to BB and tell your agent.';
  if (state === requestRefusal.connectNetwork) return `This request is for ${requestNetwork(request.chainId)}. Switch your wallet to that network, then choose Connect wallet. If your wallet asks to switch, approve it only if it names that network.` + tail;
  if (/^Connect your wallet/.test(state)) return 'Honey opens your wallet only when you choose Connect wallet. Connecting shows your address to Honey. Your wallet may also ask you to switch network or to sign in to Honey. Signing in only proves the account is yours. It does not approve this action: you review the action here next and approve it separately in your wallet.';
  if (/^Switch your wallet/.test(state)) return `This request is for ${requestNetwork(request.chainId)}. Honey asks your wallet to switch only when you choose Switch network.`;
  return '';
}

export function requestReview(request, {state = '', symbol, connected, boundChainId, now} = {}) {
  const {what, effect} = requestAction(request, symbol);
  const rows = [
    ['Asks you to', what],
    ['From account', request.account],
    ['Network', requestNetwork(request.chainId)],
    ['Link expires', requestExpiry(request, now)],
  ];
  if (request.action === 'proposal.create') rows.push(['Title', request.params.title], ['Proposal source', request.params.link]);
  const guidance = requestGuidance(request, state, {connected, boundChainId});
  const blocked = [requestRefusal.expired, requestRefusal.chain, requestRefusal.account, requestRefusal.deployment].includes(state);
  return `<p class="notice request-origin">${escapeText(requestOrigin)}</p>` +
    `<dl class="field-list request-facts">${rows.map(([label, value]) => `<div><dt>${escapeText(label)}</dt><dd>${escapeText(value)}</dd></div>`).join('')}</dl>` +
    (blocked ? '' : `<p class="request-effect">${escapeText(effect)} Check the transaction details and any network fee in your wallet before you approve.</p>`) +
    (guidance ? `<p class="request-guidance${blocked ? ' request-blocked' : ''}">${escapeText(guidance)}</p>` : '') +
    `<p class="notice request-return">${escapeText(requestReturn)}</p>`;
}
