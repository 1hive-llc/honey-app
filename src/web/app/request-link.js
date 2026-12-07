import { keccak_256 } from '@noble/hashes/sha3';

export const requestRefusal = {
  invalid: 'Invalid request link.',
  tooLong: 'Request link is too long.',
  unsupported: 'Unsupported request action.',
  chain: 'This request is for a different network.',
  expired: 'This request link has expired.',
  account: 'The connected wallet does not match the account in this request.',
  deployment: 'This deployment cannot handle this request yet.',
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
