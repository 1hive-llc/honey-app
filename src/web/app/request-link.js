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
export const requestOrigin = 'Your agent prepared this. Check every detail. Your wallet signs only what you approve.';
export const requestInvalid = 'This link could not be read, so nothing was sent. Ask your agent for a new request link.';
export const requestReturn = "Honey doesn't report back automatically. Let your agent know once you sign or cancel.";
export const requestDone = "You can tell your agent it's done.";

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
  switch (action) {
    case 'conviction.support': return params.proposalId === '1' ? {
      what:`Add ${params.amount} ${unit} to Abstain`,
      effect:`Adds ${params.amount} ${unit} to Abstain, raising the support funding proposals need to pass.`,
    } : {
      what:`Add ${params.amount} ${unit} of support to proposal #${params.proposalId}`,
      effect:`Adds ${params.amount} ${unit} of support to proposal #${params.proposalId}.`,
    };
    case 'conviction.withdraw': return {
      what:`Withdraw ${params.amount} ${unit} of support from ${params.proposalId === '1' ? 'Abstain' : `proposal #${params.proposalId}`}`,
      effect:`Removes ${params.amount} ${unit} of support from ${params.proposalId === '1' ? 'Abstain' : `proposal #${params.proposalId}`}.`,
    };
    case 'conviction.cancel': return {
      what:`Cancel proposal #${params.proposalId}`,
      effect:`Closes proposal #${params.proposalId} and unlocks its deposit.`,
    };
    case 'decision.vote': return {
      what:`Vote ${params.supports ? 'Yes' : 'No'} on Decision #${params.voteId}`,
      effect:`Records a ${params.supports ? 'Yes' : 'No'} vote on Decision #${params.voteId} from this account.`,
    };
    default: {
      const funding = /[1-9]/.test(params.amount);
      return funding ? {
        what:`Create a funding proposal asking for ${params.amount} ${params.stable ? 'stable tokens' : unit}, paid to this account if it passes`,
        effect:`If it passes, ${params.amount} ${params.stable ? 'stable tokens' : unit} is paid to ${ending(account)} (this account). Submitting may require signing the Agreement and locking a deposit.`,
      } : {
        what:'Create a signaling proposal',
        effect:'Publishes a signaling proposal on-chain with no funding requested. Submitting may require signing the Agreement and locking a deposit.',
      };
    }
  }
}

// state: '' (ready to review) or one of the refusal reasons shown in the panel.
export function requestGuidance(request, state, {connected, boundChainId} = {}) {
  if (state === requestRefusal.expired) return 'Expired links cannot be signed. Ask your agent for a new request link if you still want to do this.';
  if (state === requestRefusal.chain) return `This link is for ${requestNetwork(request.chainId)}${boundChainId ? `, but this app is on ${requestNetwork(boundChainId)}` : ''}. Ask your agent for a link on the right network.`;
  if (state === requestRefusal.account) return `This request is for ${ending(request.account)}${connected ? `, while your wallet is on ${ending(connected)}` : ''}. Switch accounts in your wallet or ask your agent for a new link.`;
  if (state === requestRefusal.deployment) return 'Signing is unavailable here right now. Nothing was sent.';
  if (state === requestRefusal.connectNetwork) return `Switch your wallet to ${requestNetwork(request.chainId)}, then connect. Nothing was sent.`;
  if (/^Connect your wallet/.test(state)) return 'Connect your wallet to review this request. Connecting only shares your address; nothing is sent until you confirm.';
  if (/^Switch your wallet/.test(state)) return `Switch your wallet to ${requestNetwork(request.chainId)} to continue.`;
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
    (blocked ? '' : `<p class="request-effect">${escapeText(effect)}</p>`) +
    (guidance ? `<p class="request-guidance${blocked ? ' request-blocked' : ''}">${escapeText(guidance)}</p>` : '');
}
