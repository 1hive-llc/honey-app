import limits from './limits.json' with { type: 'json' };
import { transitionStep, reconcileBatch } from './signing-ledger.js';
import { requiredBalance, confirmationChange } from './confirmation.js';
import { safeMarkdown } from './safe-markdown.js';
import { emptyState } from './empty-state.js';
import { displayError, planError } from './display-error.js';
import { renderCommunityWiki, forgetWikiDrafts } from './community-wiki.js';
import { agentLinksAvailable, linkControls, setAgentLinks, shortAddress } from './session-controls.js';
import { forumPostPage, forumVote, wireForumVotes, wireForumPost, renderForumForm, linkedPostId, findLinkedProposals } from './community-forum.js';
import { feedHref, feedOptions, icon, initShell, postTypes, postTypeNames, relativeTime, postAuthor, username } from './forum-shell.js';
import { validateAppealPreview } from './case-signing.js';
import { caseBrief } from './case-brief.js';
import { formatAmount as formatExactAmount } from "./amount.js";
import { formatGovernanceAmount, neededSupportRaw, supportBuildTime, supportChange } from "./governance-amount.js";
const formatAmount = (value, token) => formatGovernanceAmount(value, token, formatExactAmount);
import { renderWiki } from "./wiki.js";
import { renderSocial } from "./social.js";
import { showAuthorIdentities, formatDuration, evidenceDigest, identityActions, identityDate, identityEvidenceRefusal, identityLockAmount, identityLockLabel, identityLockNote, identitySingleTxMode, identityPresentation, identityPath, identityStepCopy, identityJourney, identityNext, identityReadOnlyNext, identityMeaning, identityNextFromQuote, identityDefenseRow, identityMoney, identityFollowing } from "./identity.js";
import { connect, switchNetwork, signPreview, trackReceipt, walletBatchMode, trackWalletBatch, checkDeployment, validResponseSource, STALE_REFUSAL, HONEY_DEV_ORIGIN, unknownChain } from "./wallet.js";
import { pairWalletConnect, walletConnectAdapter } from './walletconnect.js';
const { FORUM_TEXT_LIMIT } = limits;
const main = document.querySelector("#main");
let appReady = false;
let communityWrites = false;
// Set only by the deployment: signed-in wallets may post, reply and edit their own profile. The server enforces it.
let signedInParticipation = false;
let fixtureTime, publicOrigin;
const walletBinding = () => api(communityWrites && !fullSigning() ? 'wallet-binding' : 'signing-binding');
let network = null, signingAllowed = false, identityFinalizeOnly = false, walletGeneration = 0, boundChainId = null;
// on private Honey Dev the server allows wallet actions only to the signed-in session account, so the answer taken at
// startup (before any session) is asked again once that account is signed in, and dropped whenever that stops being true.
// Identity keeps its finalize-only path: fullSigning() is the ordinary, startup-granted allowance.
let privateSigning = false, signingTurn = 0, publicJuryDraw = false, publicTestDao = false;
const fullSigning = () => signingAllowed && !privateSigning;
const hasPublicJuryDrawBinding = binding => Boolean(binding?.allowed === true && binding.chainId === 100 && Array.isArray(binding.capabilities) && binding.capabilities.includes('jury.draw'));
const publicJuryDrawSubject = address => Boolean(
  publicJuryDraw &&
  network === 'deployment' &&
  boundChainId === 100 &&
  fullSigning() &&
  signingChecked &&
  deploymentValidated &&
  walletConnected &&
  account &&
  (!address || address.toLowerCase() === account.toLowerCase())
);
const isHoneyDevFinalizeBinding = binding => Boolean(binding?.allowed === true && binding.chainId === 31337 && Array.isArray(binding.capabilities) && binding.capabilities.includes('identity.finalize'));
const isPrivateHoneyDev = () => network === 'deployment' && publicOrigin === HONEY_DEV_ORIGIN && boundChainId === 31337;
const canFinalizeIdentity = address => Boolean(!fullSigning() && identityFinalizeOnly && isPrivateHoneyDev() && walletConnected && deploymentValidated && sessionAccount && account && account.toLowerCase() === sessionAccount.toLowerCase() && address && account.toLowerCase() === address.toLowerCase());
const readyFinalizeId = (identity, address) => {
  if (!identity || identity.applicationStatus !== 'ready-to-finalize' || identity.verified !== false) return null;
  if (!/^0x[0-9a-f]{40}$/i.test(identity.account || '') || !address || identity.account.toLowerCase() !== address.toLowerCase()) return null;
  const appId = String(identity.applicationId ?? '');
  return /^[1-9]\d*$/.test(appId) ? appId : null;
};
// the signed-in owner on private Honey Dev may start their OWN application. It needs the validated private-signing
// session for the connected account and the existing finalize capability. It is never fullSigning() and opens nothing else.
const canApplyPrivately = address => Boolean(privateSigning && signingAllowed && !fullSigning() && identityFinalizeOnly && isPrivateHoneyDev() && privateSigningSubject() && canFinalizeIdentity(address));
// A definite "no application" record for exactly this account. Anything else (rejected, unknown, another account) is not it.
const noApplicationFor = (identity, address) => Boolean(identity && typeof identity === 'object' && identity.applicationStatus === 'none' && identity.verified === false &&
  /^0x[0-9a-f]{40}$/i.test(identity.account || '') && address && identity.account.toLowerCase() === address.toLowerCase());
// One quote that supports a private self-application: the actor is the member, nothing is on record, and the deposit ledger
// reports its lock permission. Every amount must be a plain chain integer in a displayable token. Otherwise nothing is offered.
// One answer for both callers: true when the application can go ahead, the missing amount (a positive bigint) when every other
// check holds and the only obstacle is that deposit plus wallet do not cover the bond, and false for anything else.
const privateApplyState = (quote, address) => {
  const digits = value => typeof value === 'string' && /^\d+$/.test(value);
  if (!quote || typeof quote !== 'object' || !address || !account) return false;
  if (![quote.account, quote.member].every(value => typeof value === 'string' && value.toLowerCase() === address.toLowerCase() && value.toLowerCase() === account.toLowerCase())) return false;
  if (quote.verified !== false || quote.application !== null || quote.memberChallenge !== null) return false;
  if (quote.managerPermissionNeeded !== true && quote.managerPermissionNeeded !== false) return false;
  if (![quote.applicationBond, quote.available, quote.allowance, quote.balance, quote.timestamp].every(digits) || BigInt(quote.applicationBond) <= 0n) return false;
  if (formatExactAmount(quote.applicationBond, quote.token).text === 'Unavailable') return false;
  const actions = identityActions(quote);
  if (actions.length !== 1 || actions[0].action !== 'apply') return false;
  // The wallet must hold the exact shortfall, so no permission is asked for a deposit that cannot follow.
  const missing = BigInt(quote.applicationBond) - BigInt(quote.available) - BigInt(quote.balance);
  return missing > 0n ? missing : true;
};
const privateApplyQuote = (quote, address) => privateApplyState(quote, address) === true;
const signingBindingFor = (path, body, tx) => {
  const finalizeRoute = !fullSigning() && identityFinalizeOnly && isPrivateHoneyDev() && ((path === 'preview/identity' && body?.action === 'finalize') || (tx?.intent?.kind === 'identity.finalize' && tx?.deployment === 'test-dao-fork' && tx?.chainId === 31337));
  return api(finalizeRoute ? 'wallet-binding' : 'signing-binding').then(binding => {
    if (!finalizeRoute && fullSigning() && boundChainId === 100) publicJuryDraw = hasPublicJuryDrawBinding(binding);
    return binding;
  }).catch(error => { if (error?.code === 'wallet-actions-disabled' && dropPrivateSigning()) walletHeader(); throw error; });
};
// Whether the deployment gave a definite answer about on-chain actions. A failed check is not a refusal.
let signingChecked = false;
const fixtureAccount = "0x3333333333333333333333333333333333333333";
const disconnectedAccount = () => network === "offline" ? fixtureAccount : "";
let account = "", walletChain = null, walletConnected = false, sessionAccount = null, sessionNetwork = null;
let provider = window.ethereum;
const privateSigningSubject = () => Boolean(walletConnected && deploymentValidated && sessionAccount && account && account.toLowerCase() === sessionAccount.toLowerCase());
const privateCandidate = () => network === 'deployment' && !fullSigning() && signedInParticipation && publicOrigin === HONEY_DEV_ORIGIN && location.origin === HONEY_DEV_ORIGIN && boundChainId === 31337;
function dropPrivateSigning() {
  signingTurn++;
  if (!privateSigning) return false;
  privateSigning = false; signingAllowed = false;
  return true;
}
async function refreshPrivateSigning() {
  const turn = ++signingTurn, expected = sessionAccount, wallet = walletGeneration, chosen = provider;
  const current = () => turn === signingTurn && privateCandidate() && privateSigningSubject() && sessionAccount === expected && walletGeneration === wallet && provider === chosen;
  let allowed = false;
  if (current()) {
    try { const binding = await api('signing-binding'); if (binding.allowed === true && binding.chainId === 31337) { await checkDeployment(chosen, binding); allowed = true; } } catch {}
  }
  if (turn !== signingTurn) return;
  if (allowed && current()) { privateSigning = true; signingAllowed = true; signingChecked = true; }
  else dropPrivateSigning();
  walletHeader();
}
const escapeText = (value) =>
  String(value ?? "Unavailable").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const e = escapeText;
const readTime = () => new Date().toLocaleString('en-US', {timeZone:'UTC', month:'short', day:'numeric', hour:'numeric', minute:'2-digit'}) + ' UTC';
const proposalLink = value => {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try { const url = new URL(value); return ['https:', 'http:', 'ipfs:'].includes(url.protocol) ? value : null; } catch { return null; }
};
function privateProposalHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host === '[::1]') return true;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  const [first, second] = host.split('.').map(Number);
  return first === 127 || first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}
const signaling = p => p && /^0+$/.test(String(p.requestedAmount));
const short = (value) =>
  value ? value.slice(0, 8) + "…" + value.slice(-4) : "Unavailable";
const walletShort = value => value ? `${value.slice(0, 6)}…${value.slice(-4)}` : '';
const displayField = (value) => {
  if (value && typeof value === "object")
    return `<span title="${e(value.title)}" tabindex="0">${e(value.text)}</span>`;
  if (typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value))
    return `<span class="mono" title="${e(value)}" tabindex="0">${e(short(value))}</span>`;
  return e(value);
};
const numberLabel = (value) =>
  /^\d+$/.test(String(value))
    ? BigInt(value).toLocaleString("en-US")
    : "Unavailable";
const fields = (entries) =>
  '<dl class="field-list">' +
  entries
    .map(([a, b]) => `<div><dt>${e(a)}</dt><dd>${displayField(b)}</dd></div>`)
    .join("") +
  "</dl>";
const card = (title, body, source = "") =>
  `<section class="card"><div class="card-h"><h2>${e(title)}</h2>${source ? `<span class="src">${e(source)}</span>` : ""}</div><div class="card-b">${body}</div></section>`;
const panel = (title, body) =>
  `<section class="panel"><h2>${e(title)}</h2>${body}</section>`;
const clientId = crypto.randomUUID().replaceAll('-', '');
// Identical reads asked for at the same time share one request, within one wallet and session: the map is emptied when either changes or ends.
const inFlightReads = new Map();
const queuedReads = [];
let activeReads = 0;
async function scheduledDaoRequest(request, priority, lowPriority = false) {
  // Release the slot after each HTTP response so a review can request its own follow-up reads.
  if (activeReads >= 2) await new Promise(resolve => {
    queuedReads.push({ resolve, priority: Boolean(priority), lowPriority: Boolean(lowPriority), gen: generation });
  });
  else activeReads++;
  try { return await request(); }
  finally {
    if (queuedReads.length) {
      const rank = item => item.priority ? 0
        : !item.lowPriority && item.gen === generation ? 1
        : !item.lowPriority ? 2
        : item.gen === generation ? 3 : 4;
      let best = 0;
      for (let i = 1; i < queuedReads.length; i++) {
        if (rank(queuedReads[i]) < rank(queuedReads[best])) best = i;
      }
      queuedReads.splice(best, 1)[0].resolve();
    } else activeReads--;
  }
}
const pendingWrites = new WeakMap();
// Set only where the sign-in check stopped a profile Save or a Wiki Publish before anything was sent. Memory only: the next draw of any page takes it,
// and it holds the form and route, never text or an account.
let writeEnded = null;
async function api(path, body, statusTarget) {
  if (body && (path.startsWith('write/') || path.startsWith('links/'))) {
    const target = statusTarget || document.activeElement?.closest('form,section') || main;
    const existing = pendingWrites.get(target);
    const key = JSON.stringify([walletGeneration,account,path,body]);
    if (existing) {
      if (existing.key !== key) throw Error('Finish the pending write before saving another change.');
      return existing.request;
    }
    const request = authorizeWrite(path,target).then(() => performApi(path,body));
    pendingWrites.set(target,{key,request});
    try { const result = await request; recentFeed.clear(); feedPagesRead.clear(); feedCache.clear(); viewCache.clear(); authorIdentityCache.clear(); return result; } finally { pendingWrites.delete(target); }
  }
  if (body) {
    const result = await performApi(path, body);
    if (path.startsWith('auth/') || path === 'signing-receipt') { recentFeed.clear(); feedPagesRead.clear(); feedCache.clear(); viewCache.clear(); authorIdentityCache.clear(); }
    return result;
  }
  const key = `${network}:${path}`;
  if (inFlightReads.has(key)) return inFlightReads.get(key);
  const request = performApi(path);
  inFlightReads.set(key, request);
  try { return await request; } finally { if (inFlightReads.get(key) === request) inFlightReads.delete(key); }
}
const performApi = async (path, body, includeWalletBalance, requestGuard, existingBinding = null) => {
  const previewGeneration = walletGeneration;
  let previewBinding = null;
  const trackLoading = Boolean(body && (path.startsWith('preview/') || path === 'signing-plan' || path === 'signing-check'));
  if (trackLoading) setLoadingState(true);
  try {
  if (body && path.startsWith("preview/") && network === "deployment") {
    previewBinding = existingBinding ?? await signingBindingFor(path, body);
    if (!signingAllowed && !(identityFinalizeOnly && path === 'preview/identity' && body?.action === 'finalize' && isHoneyDevFinalizeBinding(previewBinding))) {
      throw Error('On-chain wallet actions are unavailable for this deployment.');
    }
    if (!privateSigning && path === 'preview/case-action' && (body?.action === 'pass-phase' || body?.action === 'draw' || body?.action === 'start-voting')) {
      if (!hasPublicJuryDrawBinding(previewBinding) || !publicJuryDrawSubject(body?.account)) {
        throw Error('This Disputes action is unavailable on this deployment.');
      }
    }
  }
  const compareBalance = Boolean(previewBinding && (includeWalletBalance ?? Boolean(document.querySelector('#wallet-account.has-balance'))));
  const candidateSender = body && (body.account || body.from);
  const prefetchedBalance = compareBalance && typeof candidateSender === 'string' && /^0x[0-9a-f]{40}$/i.test(candidateSender)
    ? api('wallet-balance?account=' + encodeURIComponent(candidateSender)).catch(() => null)
    : null;
  const fetchResponse = async () => {
    if (requestGuard) await requestGuard();
    return fetch("/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "x-honey-read": "1",
        "x-honey-client": clientId,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  };
  const scheduled = network === 'deployment' && path !== 'signing-binding' && (!body || previewBinding);
  const lowPriority = !body && (path === 'index-status' || (path.startsWith('identity?') && !/^#\/u\//.test(location.hash)));
  const request = scheduled ? () => scheduledDaoRequest(fetchResponse, Boolean(body), lowPriority) : fetchResponse;
  let response = await request();
  for (let retry = 0; (!body || previewBinding) && response.status === 429 && retry < 4; retry++) { await new Promise(resolve => setTimeout(resolve, 250 * (retry + 1))); response = await request(); }
  const data = await response.json();
  if (!response.ok) {
    const error = Error(data.error?.message || "Request failed. Try again.");
    error.code = data.error?.code;
    if (path.startsWith('preview/')) error.previewPath = path;
    throw error;
  }
  if (!validResponseSource(path, network, data)) throw Error("Unexpected data source.");
  if (previewBinding && data.tx) {
    if (compareBalance) {
      const reused = prefetchedBalance && candidateSender.toLowerCase() === data.tx.from.toLowerCase() ? await prefetchedBalance : null;
      const balance = reused ?? await api('wallet-balance?account=' + encodeURIComponent(data.tx.from));
      if (previewGeneration !== walletGeneration) throw Error(STALE_REFUSAL);
      data.walletBalance = {balanceRaw:balance.balanceRaw,token:balance.token};
      const shown = formatAmount(balance.balanceRaw,balance.token);
      if (shown.text !== 'Unavailable') document.querySelector('#wallet-balance-value').textContent = shown.text;
    }
    Object.defineProperty(data.tx, "_signingContext", { value: {
      generation:previewGeneration, binding:previewBinding, response:data,
      refresh:(includeBalance = compareBalance, freshBinding = null) => performApi(path,body,includeBalance,requestGuard,freshBinding)
    } });
  }
  return data;
  } finally {
    if (trackLoading) setLoadingState(false);
  }
};
const walletStatus = document.querySelector("#wallet-status");
const walletButton = document.querySelector("#wallet-connect");
const switchButton = document.querySelector("#wallet-switch");
const walletMenu = document.querySelector("#wallet-menu");
const walletConnectLive = document.querySelector("#wallet-connect-live");
const walletConnectError = document.querySelector("#wallet-connect-error");
const walletConnectMessage = document.querySelector("#wallet-connect-message");
function walletPhase(label) { walletButton.innerHTML = `<span class="wallet-spinner" aria-hidden="true"></span>${label}`; walletConnectLive.textContent = label; }
const walletAccount = document.querySelector("#wallet-account");
const options = document.querySelector('#wallet-options');
const otherOptions = document.querySelector('#wallet-other-options');
const announced = new Map();
let connecting = false, deploymentValidated = false, unsupportedBatchProvider;
// Set when the last Connect wallet attempt stopped because the wallet stayed on another network; shown in the request review sheet.
let connectNetworkRefused = false;
let walletSwitchTarget = null;
let walletConnectProjectId, walletConnectProvider, walletConnectCleanup;
let pairingWallet = false;
const walletConnectDialog = document.querySelector('#walletconnect-dialog');
function walletIcon(wallet) {
  // Embedded images are loaded as images; extension markup and remote URLs are never inserted.
  if (/^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[a-z0-9+/=]+$/i.test(wallet?.icon || '')) {
    const icon = document.createElement('img'); icon.alt = ''; icon.src = wallet.icon; return icon;
  }
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('aria-hidden', 'true'); icon.classList.add('wallet-icon');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M4 6h14a2 2 0 0 1 2 2v10H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12M15 11h6v4h-6a2 2 0 0 1 0-4Z');
  path.setAttribute('fill', 'none'); path.setAttribute('stroke', 'currentColor'); path.setAttribute('stroke-width', '1.6'); icon.append(path); return icon;
}
function drawWallets() {
  options.replaceChildren(); otherOptions.replaceChildren();
  const wallets = [...announced.values()];
  if (walletConnectProjectId && window.ethereum && !wallets.some(wallet => wallet.provider === window.ethereum)) {
    wallets.push({ name: 'Browser wallet', provider: window.ethereum });
  }
  for (const wallet of wallets) {
    const makeButton = () => {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-quiet';
      button.append(walletIcon(wallet)); const name = document.createElement('span'); name.textContent = wallet.name; button.append(name);
      button.onclick = () => selectProvider(wallet); return button;
    };
    options.append(makeButton());
    if (wallet.provider !== provider) otherOptions.append(makeButton());
  }
  if (walletConnectProjectId) {
    const makeButton = () => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-quiet';
      button.append(walletIcon(), 'WalletConnect');
      button.onclick = connectWalletConnect;
      return button;
    };
    options.append(makeButton());
    if (!walletConnectProvider) otherOptions.append(makeButton());
  }
  document.querySelector('#wallet-change').hidden = !otherOptions.childElementCount;
}
function useWalletProvider(next) {
  provider?.removeListener?.('accountsChanged', accountsChanged);
  provider?.removeListener?.('chainChanged', chainChanged);
  provider = next;
  provider?.on?.('accountsChanged', accountsChanged);
  provider?.on?.('chainChanged', chainChanged);
}
function hideWalletOptions() {
  options.hidden = true;
  walletButton.setAttribute('aria-expanded', 'false');
  otherOptions.hidden = true;
  walletMenu.open = false;
}
function showWalletConnectError(message) {
  walletConnectMessage.textContent = message;
  walletConnectError.hidden = false;
  walletConnectLive.textContent = message;
}
async function connectWalletConnect() {
  if (connecting || pairingWallet) return;
  pairingWallet = true;
  walletConnectError.hidden = true;
  hideWalletOptions();
  try {
    const paired = await pairWalletConnect(walletConnectDialog, {
      projectId: walletConnectProjectId, origin: publicOrigin ?? location.origin, chainId: boundChainId,
    });
    if (!paired) return;
    const adapter = walletConnectAdapter(paired, message => {
      if (walletConnectProvider === adapter) void leaveWalletConnect(message, { notifyWallet: false });
    });
    try {
      await walletConnectCleanup;
      await clearSession();
    } catch (error) {
      void adapter.disconnect();
      throw error;
    }
    walletConnectProvider = adapter;
    useWalletProvider(adapter);
    walletGeneration++;
    invalidatePreviews();
    walletConnected = false;
    account = disconnectedAccount();
    walletChain = null;
    walletHeader();
    await connectWallet();
  } catch (error) {
    showWalletConnectError(displayError(error));
  } finally {
    pairingWallet = false;
    (walletConnected ? walletAccount : walletButton).focus();
  }
}
async function leaveWalletConnect(message, { notifyWallet = true } = {}) {
  const selected = walletConnectProvider;
  if (!selected) return;
  walletConnectProvider = null;
  useWalletProvider(window.ethereum);
  walletGeneration++;
  const hadPreview = invalidatePreviews(message);
  walletConnected = false;
  account = disconnectedAccount();
  walletChain = null;
  deploymentValidated = false;
  walletMenu.open = false;
  try { localStorage.setItem('honey-wallet-disconnected', '1'); } catch {}
  walletStatus.textContent = message;
  walletHeader();
  if (!hadPreview) void render();
  const signOut = clearSession().catch(() => { walletStatus.textContent = 'Could not end your Honey sign-in. Try reconnecting.'; });
  const disconnect = selected.disconnect().then(ended => {
    if (!ended && notifyWallet && provider === window.ethereum && !walletConnected) {
      walletStatus.textContent = 'WalletConnect could not reach your wallet to sign out. End the session in your wallet.';
    }
  });
  walletConnectCleanup = signOut;
  await Promise.all([signOut, disconnect]);
}
async function selectProvider(wallet) {
  const next = wallet?.provider;
  if (!next || connecting || pairingWallet) return;
  hideWalletOptions();
  if (walletConnectProvider) void leaveWalletConnect('');
  await walletConnectCleanup;
  if (connecting || pairingWallet) return;
  if (next !== provider) {
    useWalletProvider(next);
    walletGeneration++; const hadPreview = invalidatePreviews();
    walletConnected = false; account = disconnectedAccount(); walletChain = null;
    try { await clearSession(); } catch { walletStatus.textContent = 'Could not end the session.'; return; }
    walletHeader(); if (!hadPreview) render();
  }
  try { if (wallet.rdns) localStorage.setItem('honey-wallet-rdns', wallet.rdns); } catch {}
  await connectWallet();
}
window.addEventListener('eip6963:announceProvider', event => {
  const { info, provider: candidate } = event.detail || {};
  if (!info || typeof info.uuid !== 'string' || typeof info.name !== 'string' || typeof candidate?.request !== 'function' || announced.has(info.uuid)) return;
  announced.set(info.uuid, { name: info.name, rdns: typeof info.rdns === 'string' ? info.rdns : '', icon: typeof info.icon === 'string' ? info.icon : '', provider: candidate });
  let preferred = false;
  try { preferred = !!info.rdns && localStorage.getItem('honey-wallet-rdns') === info.rdns; } catch {}
  if (preferred && !connecting && !pairingWallet && !walletConnectProvider && !walletConnected && candidate !== provider) {
    useWalletProvider(candidate);
    walletGeneration++;
    if (appReady) void restoreSession(network).then(() => { if (walletConnected) render({quiet:true}); });
  }
  drawWallets();
});
let wikiIdentity = '';
function walletHeader() {
  if (privateSigning && !privateSigningSubject()) dropPrivateSigning();
  drawWallets();
  // Unsent Wiki text belongs to one connected, signed-in account on one network: forget all of it when that changes or ends.
  const identity = `${network}|${walletConnected ? account.toLowerCase() : ''}|${sessionAccount?.toLowerCase() || ''}`;
  if (identity !== wikiIdentity) { wikiIdentity = identity; forgetWikiDrafts(); inFlightReads.clear(); feedCache.clear(); viewCache.clear(); authorIdentityCache.clear(); }
  walletButton.hidden = !(communityWrites || signingAllowed) || walletConnected;
  const signedIn = walletConnected && sessionAccount?.toLowerCase() === account.toLowerCase();
  const subject = {author:account};
  const actor = account, turn = walletGeneration;
  const current = () => walletConnected && account === actor && walletGeneration === turn;
  const wrong = walletConnected && network === 'deployment' && boundChainId !== null && typeof walletChain === 'string' && /^0x[0-9a-f]+$/i.test(walletChain) && BigInt(walletChain) !== BigInt(boundChainId);
  walletMenu.dataset.connected = String(walletConnected);
  document.querySelectorAll('[data-account-only]').forEach(node => { node.hidden = !walletConnected; });
  document.querySelector('#wallet-session').hidden = !signedIn;
  switchButton.hidden = !wrong;
  switchButton.textContent = boundChainId === 100 ? 'Switch your wallet to Gnosis' : 'Switch your wallet to the configured network';
  const balanceDetail = document.querySelector('#wallet-balance-detail');
  balanceDetail.hidden = !walletConnected;
  walletAccount.classList.remove('has-balance');
  document.querySelector('#wallet-balance-value').textContent = walletConnected ? 'Unavailable' : '';
  const drawIdentity = () => {
    walletAccount.innerHTML = walletConnected
      ? username(subject, actor, e, {you:false}) + (wrong ? '<span class="wallet-warning">Wrong network</span>' : '') + icon('chevron-down')
      : icon('ellipsis');
    walletAccount.title = walletConnected ? 'Account' : 'Settings';
    walletAccount.setAttribute('aria-label', walletConnected ? `Wallet ${actor}, ${signedIn ? 'signed in' : 'not signed in'}` : 'Settings');
    document.querySelector('#wallet-menu-user').innerHTML = walletConnected ? username(subject, actor, e, {you:false}) : '';
  };
  drawIdentity();
  document.querySelector('#wallet-identity').textContent = walletConnected ? walletShort(account) : '';
  const verified = document.querySelector('#wallet-verified');
  verified.hidden = true;
  if (walletConnected && network === 'deployment' && deploymentValidated) {
    api(`wallet-balance?account=${encodeURIComponent(actor)}`).then(result => {
      if (!current() || !deploymentValidated) return;
      const balance = formatAmount(result.balanceRaw, result.token);
      document.querySelector('#wallet-balance-value').textContent = balance.text;
      walletAccount.classList.toggle('has-balance', balance.text !== 'Unavailable');
    }).catch(() => {});
    api(`identity?account=${encodeURIComponent(actor)}`).then(result => {
      if (!current() || !deploymentValidated) return;
      subject.verified = result.identity?.verified === true;
      verified.hidden = !subject.verified;
      drawIdentity();
    }).catch(() => {});
    api(`community-profile?address=${encodeURIComponent(actor)}`).then(result => {
      if (!current() || !deploymentValidated) return;
      subject.authorName = result.profiles?.[actor.toLowerCase()]?.displayName;
      drawIdentity();
    }).catch(() => {});
  }
  if (walletConnected && network === 'offline') {
    api('social').then(result => {
      if (!current()) return;
      subject.authorName = result.profiles?.[actor.toLowerCase()]?.displayName || result.fixtureAccounts?.[actor.toLowerCase()];
      subject.verified = result.voteVerified === true;
      drawIdentity();
    }).catch(() => {});
  }
  document.querySelector('#wallet-network').textContent = wrong ? 'Wrong network' : 'Unable to verify this deployment';
  document.querySelector('#wallet-network-row').classList.toggle('wallet-network-warning', wrong);
  document.querySelector('#wallet-network-row').hidden = !walletConnected || network === 'offline' || deploymentValidated && !wrong;
  document.querySelector('#wallet-profile').href = `#/u/${account}`;
}
async function connectWallet() {
  if (connecting) return;
  connecting = true; connectNetworkRefused = false; walletButton.disabled = true; walletConnectError.hidden = true; walletStatus.textContent = ''; walletPhase('Check wallet…');
  const selected = provider;
  const remote = selected && selected === walletConnectProvider;
  try {
    await walletConnectCleanup;
    let current = walletGeneration;
    if (!(signingAllowed || communityWrites)) throw Error('Writes require a configured and verified deployment.');
    if (!selected) throw Error('No wallet found. Install or unlock a browser wallet to connect.');
    const accounts = await selected.request({method:'eth_requestAccounts'});
    if (!accounts?.length) throw Error('No account available. Unlock your wallet and try again.');
    let chain = null;
    try { chain = await selected.request({method:'eth_chainId'}); }
    catch (error) { if (network !== 'offline') throw error; }
    if (selected !== provider || current !== walletGeneration) throw Error('Wallet changed. Try connecting again.');
    account = accounts[0]; walletChain = chain; deploymentValidated = false;
    try { localStorage.removeItem('honey-wallet-disconnected'); } catch {}
    if (network === 'deployment') {
      const binding = await walletBinding();
      if (selected !== provider || current !== walletGeneration) throw Error('Wallet changed. Try connecting again.');
      if (BigInt(chain) !== BigInt(binding.chainId)) {
        // Only an explicit browser-wallet sign-in on the private Honey Dev origin may offer to add its chain.
        const honeyDev = !remote && location.origin === HONEY_DEV_ORIGIN && binding.chainId === 31337;
        const networkName = binding.chainId === 100 ? 'Gnosis' : honeyDev ? 'Honey Dev' : 'the configured network';
        const switchMessage = 'Switch your wallet to ' + networkName + ' to sign in.';
        walletPhase('Switch wallet network…');
        current = ++walletGeneration;
        invalidatePreviews();
        walletSwitchTarget = '0x' + binding.chainId.toString(16);
        try {
          await switchNetwork(selected, binding, { addGnosis: true, addHoneyDevOn: honeyDev ? location.origin : null });
          if (remote) {
            const switched = await selected.request({method:'eth_accounts'});
            if (!switched?.length) throw Error('Your wallet did not approve an account on the configured network.');
            account = switched[0];
          }
          chain = await selected.request({method:'eth_chainId'});
          if (BigInt(chain) !== BigInt(binding.chainId)) throw Error(switchMessage);
          walletChain = chain; connectNetworkRefused = false;
        } catch (error) {
          connectNetworkRefused = true;
          if (error?.code === 4001 || honeyDev && unknownChain(error)) throw Error(switchMessage);
          throw error;
        } finally {
          walletSwitchTarget = null;
        }
      }
      await checkDeployment(selected, binding);
      if (selected !== provider || current !== walletGeneration) throw Error('Wallet changed. Try connecting again.');
      deploymentValidated = true;
    }
    if (communityWrites && sessionAccount?.toLowerCase() !== account.toLowerCase()) { if (sessionAccount) await clearSession(); walletPhase('Sign in wallet…'); await signInWallet(); }
    walletConnected = true; connectNetworkRefused = false;
    if (privateCandidate()) { await refreshPrivateSigning(); if (selected !== provider || current !== walletGeneration) throw Error('Wallet changed. Try connecting again.'); }
    walletStatus.textContent = ''; walletHeader(); if (remote || !document.querySelector('.tx:not([data-submitted])')) await render();
  } catch (err) {
    if (remote && walletConnectProvider === selected) void leaveWalletConnect('', { notifyWallet: false });
    if (remote) await walletConnectCleanup;
    else try { await clearSession(); } catch { /* Retry remains available if session cleanup fails. */ }
    walletConnected = false; account = disconnectedAccount(); walletChain = null; deploymentValidated = false;
    try { localStorage.setItem('honey-wallet-disconnected', '1'); } catch {}
    walletHeader(); await render();
    showWalletConnectError(displayError(err));
  }
  finally { connecting = false; walletButton.disabled = false; walletButton.textContent = 'Sign in'; if (walletConnected) walletConnectLive.textContent = 'Wallet connected'; }
}
document.addEventListener('click', event => { if (event.target.closest('[data-connect-wallet]')) walletButton.click(); });
walletButton.onclick = async () => {
  if (pairingWallet || connecting) return;
  if (walletConnectProjectId || announced.size > 1) { options.hidden = !options.hidden; walletButton.setAttribute('aria-expanded', String(!options.hidden)); return; }
  if (announced.size === 1) return selectProvider(announced.values().next().value);
  return connectWallet();
};
document.querySelector('#wallet-retry').onclick = () => {
  walletConnectError.hidden = true;
  if (walletConnectProjectId) walletButton.click();
  else void connectWallet();
};
document.querySelector('#wallet-change').onclick = () => { otherOptions.hidden = !otherOptions.hidden; };
document.querySelector('#wallet-copy').onclick = async () => { try { await navigator.clipboard.writeText(account); walletStatus.textContent = 'Address copied.'; } catch { walletStatus.textContent = 'Could not copy address.'; } };
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || walletConnectDialog.open) return;
  if (!otherOptions.hidden) { otherOptions.hidden = true; document.querySelector('#wallet-change').focus(); }
  else if (walletMenu.open) { walletMenu.open = false; walletAccount.focus(); }
  else if (!options.hidden) { options.hidden = true; walletButton.setAttribute('aria-expanded', 'false'); walletButton.focus(); }
});
switchButton.onclick = async () => {
  try { const selected = provider, current = walletGeneration; await switchNetwork(selected, await walletBinding()); const chain = await selected.request({method: "eth_chainId"}); if (selected !== provider || current !== walletGeneration) return; walletChain = chain; deploymentValidated = false; try { await checkDeployment(selected, await walletBinding()); deploymentValidated = true; } catch {} walletHeader(); if (history.state?.requestPayload) await render(); }
  catch (err) { walletStatus.textContent = err.code === 4001 ? "Wallet request rejected." : displayError(err); }
};
async function clearSession() {
  if (!sessionAccount) return;
  const response = await fetch('/api/auth/sign-out', { method:'POST', headers:{'x-honey-read':'1','x-honey-network':sessionNetwork || network,'content-type':'application/json'}, body:'{}' });
  if (!response.ok) throw Error('Could not end the session.');
  sessionAccount = null; sessionNetwork = null; dropPrivateSigning(); forgetWikiDrafts(); inFlightReads.clear();
}
async function signInWallet() {
    const expected = account, current = walletGeneration, selected = network;
    if (selected !== 'offline' && !deploymentValidated) throw Error('Switch to the selected network before connecting.');
    const challenge = await api('auth/challenge', {address:expected});
    const bytes = '0x' + [...new TextEncoder().encode(challenge.message)].map(b => b.toString(16).padStart(2,'0')).join('');
    if (current !== walletGeneration) throw Error('Wallet or network changed. Connect again.');
    let signature;
    try { signature = await provider.request({method:'personal_sign',params:[bytes,expected]}); }
    catch (error) {
      if (error?.code === 4001) throw Error('Signature request rejected.');
      throw error;
    }
    const accounts = await provider.request({method:'eth_accounts'});
    if (!connecting || accounts?.[0]?.toLowerCase() !== expected.toLowerCase() || current !== walletGeneration || account.toLowerCase() !== expected.toLowerCase() || network !== selected) throw Error('Wallet or network changed. Connect again.');
    const result = await api('auth/sign-in', {nonce:challenge.nonce,signature});
    sessionAccount = result.account; sessionNetwork = selected;
    if (!connecting || current !== walletGeneration || account.toLowerCase() !== expected.toLowerCase() || network !== selected) { await clearSession(); throw Error('Wallet or network changed. Connect again.'); }
    walletMenu.open = false;
}
async function authorizeWrite(path, target) {
  if (!walletConnected || sessionAccount?.toLowerCase() !== account.toLowerCase() || (network !== 'offline' && !deploymentValidated)) throw Error('Connect your wallet to continue.');
  const session = await api('auth/session');
  if (!target.isConnected) throw Error('The page changed. Try again.');
  if (session.account?.toLowerCase() !== account.toLowerCase()) {
    sessionAccount = null; sessionNetwork = null; walletConnected = false; account = disconnectedAccount(); walletChain = null;
    try { localStorage.setItem('honey-wallet-disconnected', '1'); } catch {}
    walletHeader();
    if (path === 'write/profile' || path === 'write/page-edit' || path === 'write/page-create') writeEnded = {path, route:location.hash};
    void render(); throw Error('Connect your wallet to continue.');
  }
}
walletMenu.addEventListener('click', event => { if (event.target.closest('a')) walletMenu.open = false; });
document.querySelector("#wallet-disconnect").onclick = async () => {
  if (walletConnectProvider) {
    await leaveWalletConnect('Wallet disconnected from this app.');
    return;
  }
  try { await clearSession(); } catch { walletStatus.textContent = 'Could not end the session. Try disconnecting again.'; return; }
  walletGeneration++; invalidatePreviews();
  walletConnected = false; account = disconnectedAccount(); walletChain = null; walletMenu.open = false;
  try { localStorage.setItem('honey-wallet-disconnected', '1'); } catch {}
  walletStatus.textContent = "Wallet disconnected from this app."; walletHeader(); render();
};
function invalidatePreviews(message, requestChange) {
  const boxes = document.querySelectorAll('.tx:not([data-submitted])');
  for (const box of boxes) {
    box.markStale?.(message, requestChange);
  }
  return boxes.length > 0;
}
// My activity drawn for an account that is no longer connected must not stay readable or usable. Presentation only: its nodes stay in the
// document so an open review or receipt keeps its target, and the render in flight is dropped so it cannot draw that account again.
function clearOwnActivity(previous) {
  const viewed = location.hash.match(/^#\/activity(?:\/(0x[0-9a-fA-F]{40}))?$/);
  if (!viewed || (viewed[1] && viewed[1].toLowerCase() !== String(previous).toLowerCase())) return;
  generation++;
  main.querySelectorAll('.activity-grid').forEach(grid => { grid.inert = true; grid.style.display = 'none'; });
  if (!main.querySelector('[data-activity-cleared]')) main.insertAdjacentHTML('beforeend', `<div data-activity-cleared>${card('Account changed', '<p>The connected account changed, so the previous account’s activity is no longer shown. Open My activity again from the wallet menu.</p>')}</div>`);
}
// Words being written by an account that is no longer connected must not stay readable or usable while the page is not redrawn (an open or
// minimized review holds the redraw back, and sign-out may be slow). Presentation only, like clearOwnActivity: nodes stay in the document, no
// draft is touched. A reply stays in memory with its author; the Profile and Wiki editors keep nothing across identities, as before.
function clearOwnWriting() {
  if (main.querySelector('[data-writing-cleared]')) return;
  main.querySelectorAll('.username > small').forEach(mark => { if (mark.textContent === 'you') mark.hidden = true; });
  const reply = main.querySelector('#forum-reply'), own = reply?.querySelector('.composer-as') ? reply : null;
  const post = main.querySelector('#forum-new'), mine = post?.querySelector('[type=submit]') ? post : null;
  const editor = own || mine || main.querySelector('#forum-edit, #own-profile-form, #page-new, #page-edit');
  const shown = editor?.closest('details.identity-edit') || editor;
  // Edit and Delete are only drawn for the author, so they go with the author even where nothing is being written.
  const gone = [...(shown ? [shown] : []), ...main.querySelectorAll('#forum-edit, [data-edit], [data-delete]' + (own ? ', #forum-reply-focus, [data-reply-to]' : mine ? ', [data-post-discard], [data-post-discarded], [data-post-earlier]' : editor ? ', .identity-can' : ''))];
  const held = gone.some(el => el.contains(document.activeElement));
  // The notice goes where the writer was: at an open edit when focus was in it, otherwise at the composer. It only says what is true:
  // an unsaved edit is gone; reply or post words that exist stay in memory with their author; an empty form is promised nothing.
  const edit = main.querySelector('#forum-edit'), at = edit?.contains(document.activeElement) ? edit : shown || edit;
  const kept = own ? own.elements.text.value.trim() : mine ? [mine.elements.title, mine.elements.body, mine.elements.url].some(field => field.value.trim()) : false;
  gone.forEach(el => { el.inert = true; el.style.display = 'none'; });
  if (!at) return;
  at.insertAdjacentHTML('afterend', `<div data-writing-cleared tabindex="-1" role="status">${card('Account changed', `<p>The connected account changed, so what was being written here is no longer shown.${edit ? ' Unsaved edits won’t be restored.' : ''}${kept ? ` The unsent ${own ? 'reply' : 'post'} stays with the account that wrote it.` : ''} Open this page again to continue.</p>`)}</div>`);
  // Only a writer whose focus was taken away is moved, and then to the middle so the notice is clear of the pinned bars.
  if (held) { at.nextElementSibling.focus({preventScroll:true}); at.nextElementSibling.scrollIntoView({block:'center'}); }
}
async function accountsChanged(accounts) {
  if (!appReady) return;
  if (connecting) { if (!(walletConnectProvider && walletSwitchTarget) && account !== disconnectedAccount() && accounts[0]?.toLowerCase() !== account.toLowerCase()) walletGeneration++; return; }
  if (walletConnectProvider && accounts[0]?.toLowerCase() !== account.toLowerCase()) {
    const message = accounts.length ? 'Your WalletConnect account changed. Reconnect to continue.' : 'WalletConnect disconnected. Reconnect to continue.';
    void leaveWalletConnect(message, { notifyWallet: false });
    return;
  }
  if (walletConnected && accounts[0]?.toLowerCase() === account.toLowerCase()) { walletGeneration++; invalidatePreviews(); walletHeader(); return; }
  walletGeneration++; dropPrivateSigning();
  const pendingRequest = requestSigningPending();
  const hadPreview = invalidatePreviews(undefined, 'The connected account changed. Reconnect and review the request again.');
  const previous = account;
  if (walletConnected) clearOwnWriting();
  walletConnected = false; account = disconnectedAccount(); walletChain = null; walletHeader();
  clearOwnActivity(previous);
  if (sessionAccount && (!accounts[0] || accounts[0].toLowerCase() !== sessionAccount.toLowerCase())) { try { await clearSession(); } catch { walletStatus.textContent = 'Could not end the session.'; return; } }
  try { localStorage.setItem('honey-wallet-disconnected', '1'); } catch {}
  walletHeader(); if (!hadPreview && !pendingRequest) render();
}
async function chainChanged(chain) {
  if (!appReady) return;
  // Connect reads and verifies the requested chain itself. Other chain changes invalidate the attempt.
  if (connecting && (chain === walletSwitchTarget || chain === walletChain)) return;
  deploymentValidated = false; connectNetworkRefused = false;
  walletGeneration++; dropPrivateSigning();
  const pendingRequest = requestSigningPending();
  const hadPreview = invalidatePreviews(undefined, 'The wallet network changed. Switch back and review the request again.');
  walletChain = chain;
  if (connecting) return;
  walletHeader();
  if (network === "deployment") {
    try { const b = await walletBinding(); await checkDeployment(provider, b); deploymentValidated = true; if (!signingAllowed) identityFinalizeOnly = Boolean(identityFinalizeOnly && isHoneyDevFinalizeBinding(b)); walletHeader(); walletStatus.textContent = ""; if (privateCandidate()) await refreshPrivateSigning(); }
    catch (err) { walletStatus.textContent = displayError(err); }
  }
  if (!hadPreview && !pendingRequest) render();
}
provider?.on?.("accountsChanged", accountsChanged);
provider?.on?.("chainChanged", chainChanged);
window.dispatchEvent(new Event('eip6963:requestProvider'));
let changedConfirmation;
let activeSigningPanel;
// Transaction reviews live outside route content so form and card refreshes cannot
// detach an in-flight wallet request. The ledger itself is retained for the page lifetime.
const transactionPanel = document.createElement('section');
transactionPanel.hidden = true;
const transactionLedger = document.createElement('ol');
transactionLedger.className = 'proposal-sequence';
transactionPanel.append(transactionLedger);
const transactionProgress = document.querySelector('#transaction-progress');
transactionProgress.append(transactionPanel);
function adoptTransactionReview(source) {
  if (activeSigningPanel && activeSigningPanel !== transactionPanel && (activeSigningPanel.hasAttribute('data-pending-signature') || activeSigningPanel.querySelector('[data-submitted]:not([data-complete]), [data-confirm-action]:disabled:not([hidden])'))) throw Error('Finish the pending confirmation before starting another action.');
  if (activeSigningPanel === transactionPanel && transactionPanel.querySelector('.tx[data-submitted]:not([data-complete]), .tx:not([data-complete]) [data-confirm-action]:disabled:not([hidden])')) throw Error('Finish the pending confirmation before starting another action.');
  const incoming = source.querySelector('.proposal-sequence');
  if (!incoming) throw Error('Could not prepare the transaction steps.');
  transactionLedger.dataset.walletMode = incoming.dataset.walletMode || 'separate';
  const rows = [...incoming.children];
  for (const [index, row] of rows.entries()) {
    let existing = transactionLedger.children[index];
    if (!existing) { existing = document.createElement('li'); transactionLedger.append(existing); }
    for (const attr of [...existing.attributes]) existing.removeAttribute(attr.name);
    for (const attr of [...row.attributes]) existing.setAttribute(attr.name, attr.value);
    existing.replaceChildren(...row.childNodes);
  }
  while (transactionLedger.children.length > rows.length) transactionLedger.lastElementChild.remove();
  if (transactionLedger.parentElement !== transactionPanel) transactionPanel.prepend(transactionLedger);
  for (const child of [...transactionPanel.children]) if (child !== transactionLedger) child.remove();
  for (const child of [...source.childNodes]) {
    if (child === incoming) child.remove();
    else transactionPanel.append(child);
  }
  if (source.id === 'cancel-preview') source.after(transactionPanel);
  else if (transactionPanel.parentElement !== transactionProgress) transactionProgress.append(transactionPanel);
  transactionPanel.dataset.sourceId = source.id;
  transactionPanel.hidden = false;
  return transactionPanel;
}
const signingIndicator = document.createElement('button');
signingIndicator.type = 'button';
signingIndicator.className = 'btn btn-quiet signing-indicator';
signingIndicator.textContent = 'Confirmation pending';
signingIndicator.hidden = true;
document.querySelector('.shell-account').prepend(signingIndicator);
signingIndicator.onclick = () => { if (activeSigningPanel) { activeSigningPanel.classList.remove('signing-panel-closed'); signingIndicator.hidden = true; (modalReviewBody() ?? (activeSigningPanel.dataset.sourceId === 'identity-result' ? activeSigningPanel.querySelector(':scope > .signing-panel-heading button') : null))?.focus({preventScroll:true}); } };
// A ready request review is modal. Its scrolling body is a labelled tab stop, and Tab wraps inside the review.
function modalReviewBody() {
  const panel = activeSigningPanel;
  return panel?.getAttribute('aria-modal') === 'true' && !panel.hidden && !panel.classList.contains('signing-panel-closed') ? panel.querySelector(':scope > .journey-signing-body') : null;
}
document.addEventListener('keydown', event => {
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]') || !modalReviewBody()) return;
  const stops = [...activeSigningPanel.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex]')].filter(item => !item.disabled && item.tabIndex >= 0 && item.checkVisibility({visibilityProperty:true}));
  const edge = event.shiftKey ? stops[0] : stops.at(-1);
  if (activeSigningPanel.contains(document.activeElement) && document.activeElement !== edge) return;
  event.preventDefault();
  (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
});
// While that review is open, everything outside it is inert: no focus, pointer or assistive-technology access.
// Only nodes made inert here are restored when it closes, so inert set elsewhere is left alone. The cancel journey's
// existing "Keep proposal" exit moves into its open review (last Tab stop) and back to its own panel when the review closes.
const reviewExit = '[data-keep-proposal]';
let inertBackground = [];
function syncReviewInert() {
  const panel = modalReviewBody() ? activeSigningPanel : null, next = [];
  const exit = document.querySelector(reviewExit), home = exit?.closest('.cancel-panel');
  if (panel && home?.contains(panel)) { if (exit.parentElement !== panel) panel.append(exit); }
  else if (home && exit.parentElement !== home) home.append(exit);
  for (let node = panel; node?.parentElement && node !== document.body; node = node.parentElement)
    for (const sibling of node.parentElement.children) if (sibling !== node && (!sibling.inert || inertBackground.includes(sibling))) next.push(sibling);
  for (const node of inertBackground) if (!next.includes(node)) node.inert = false;
  for (const node of next) node.inert = true;
  inertBackground = next;
}
new MutationObserver(syncReviewInert).observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:['aria-modal','class','hidden']});
// A press on the inert background would otherwise move focus to the page; keep it in the review.
document.addEventListener('mousedown', event => { if (modalReviewBody() && !activeSigningPanel.contains(event.target)) event.preventDefault(); }, true);
function signingPending() {
  return activeSigningPanel?.hasAttribute('data-pending-signature') ||
    activeSigningPanel?.querySelector('[data-submitted]:not([data-complete]), [data-confirm-action]:disabled:not([hidden])');
}
function requestSigningPending() {
  return history.state?.requestPayload && activeSigningPanel?.hasAttribute('data-request-review') && signingPending();
}
function openSigningPanel(target, title = 'Review') {
  if (activeSigningPanel && activeSigningPanel !== target) {
    if (signingPending()) throw Error('Finish the pending confirmation before starting another action.');
    const previous = activeSigningPanel;
    dismissSigningPanel(previous);
    if (previous === transactionPanel) { transactionPanel.hidden = true; } else previous.replaceChildren();
  }
  activeSigningPanel = target;
  if (!target.hasAttribute('data-original-role')) target.dataset.originalRole = target.getAttribute('role') || '';
  target.setAttribute('role','dialog'); target.setAttribute('aria-label','Confirmation');
  target.classList.add('signing-panel');
  target.classList.remove('signing-panel-closed');
  signingIndicator.hidden = true;
  target.querySelector('.signing-panel-heading')?.remove();
  const heading = document.createElement('div');
  heading.className = 'signing-panel-heading';
  const label = document.createElement('span'); label.textContent = title;
  const close = document.createElement('button'); close.type = 'button'; close.textContent = '×'; close.setAttribute('aria-label','Close confirmation panel');
  close.onclick = () => {
    signingIndicator.textContent = target.querySelector('.tx[data-complete]') ? 'View confirmation' : target.querySelector('.tx[data-submitted], [data-confirm-action]:disabled:not([hidden])') ? 'Confirmation pending' : 'Review action';
    const modal = modalReviewBody();
    target.classList.add('signing-panel-closed'); signingIndicator.hidden = false; syncReviewInert();
    if (modal || target.dataset.sourceId === 'identity-result') signingIndicator.focus();
  };
  heading.append(label,close); target.prepend(heading);
}
// Escape closes the identity review exactly as its close button does. Wallet menus and dialogs keep their own Escape.
document.addEventListener('keydown', event => {
  const panel = activeSigningPanel;
  if (event.key !== 'Escape' || panel?.dataset.sourceId !== 'identity-result' || panel.hidden || !panel.classList.contains('signing-panel') || panel.classList.contains('signing-panel-closed')) return;
  if (document.querySelector('dialog[open]') || walletMenu.open || options.checkVisibility() || otherOptions.checkVisibility()) return;
  if (!panel.contains(document.activeElement) && document.activeElement?.closest('input, textarea, select, [contenteditable], #wallet-menu')) return;
  panel.querySelector(':scope > .signing-panel-heading button')?.click();
}, true);
function dismissSigningPanel(target) {
  target.stopTracking?.();
  target.classList.remove('signing-panel','signing-panel-closed');
  if (target.dataset.originalRole) target.setAttribute('role',target.dataset.originalRole); else target.removeAttribute('role');
  delete target.dataset.originalRole; target.removeAttribute('aria-label'); target.removeAttribute('aria-modal');
  target.querySelector('.signing-panel-heading')?.remove();
  target.querySelector('.request-notice')?.remove();
  if (activeSigningPanel === target) { activeSigningPanel = null; signingIndicator.hidden = true; }
  syncReviewInert();
}
function showSequence(output, steps, completed, mode = 'separate') {
  const sequence = document.createElement('ol');
  sequence.className = 'proposal-sequence';
  sequence.dataset.walletMode = mode;
  let stepStatus;
  for (const [index,item] of steps.entries()) {
    const li = document.createElement('li'), done = index < completed, current = index === completed;
    const name = document.createElement('strong'), status = document.createElement('small');
    Object.assign(li.dataset,{kind:item.kind ?? '',label:item.label,amount:item.amount ?? '',state:done ? (item.satisfied ? 'satisfied' : 'done') : 'pending',hash:item.receipt?.hash ?? ''});
    name.textContent = item.label;
    status.textContent = done ? (item.satisfied ? 'Satisfied on chain · receipt unavailable' : 'Done') : '';
    li.append(name,status);
    if (current) { li.setAttribute('aria-current','step'); stepStatus = status; }
    if (done && item.receipt) {
      const link = document.createElement('a');
      link.textContent = 'Transaction receipt';
      link.href = 'data:application/json,' + encodeURIComponent(JSON.stringify(item.receipt,null,2));
      link.download = item.receipt.hash + '.json';
      li.append(link);
    }
    sequence.append(li);
  }
  output.append(sequence);
  return stepStatus;
}

const journeySteps = new WeakMap();
const journeyRecoveries = new WeakMap();
async function signStep(owner, target, tx, label, rebuild, next = [], application, onAdvance = rebuild) {
  let completed = journeySteps.get(owner) ?? [];
  const accepted = completed.at(-1)?.remaining;
  const recovery = journeyRecoveries.get(owner);
  const context = tx?._signingContext;
  if (!context) { showSequence(target,[{label},...next.map(label => ({label}))],0); return; }
  context.panelTitle = owner.id === 'support-form' && owner.elements.moveSource?.closest('[data-move-picker]') && !owner.elements.moveSource.closest('[data-move-picker]').hidden ? `Move ${owner.elements.amount.value} ${owner.dataset.symbol} of support here` : owner.id === 'support-form' ? (label === 'Remove all support' ? `Remove all support from ${document.querySelector('.d-title h1')?.textContent || 'Abstain'}` : owner.dataset.proposalId === '1' ? `Set Abstain to ${owner.elements.amount.value} ${owner.dataset.symbol}` : label.startsWith('Lower') ? `${label} on ${document.querySelector('.d-title h1')?.textContent || 'this proposal'}` : BigInt(owner.dataset.current || '0') > 0n ? `Set support to ${owner.elements.amount.value} ${owner.dataset.symbol}` : `Support ${document.querySelector('.d-title h1')?.textContent || 'this proposal'} with ${owner.elements.amount.value} ${owner.dataset.symbol}`) : next.at(-1) || label;
  const keeperReview = context.keeperReview;
  if (keeperReview) context.panelTitle = keeperReview.title;
  // scoped to the private fork's Keeper stake reviews only.
  const privateKeeper = Boolean(keeperReview) && tx.deployment === 'test-dao-fork' && tx.chainId === 31337;
  const terms = {...context.response,...context.observation?.value};
  const costFields = ['challengerCollateralRaw','arbitratorFeeRaw','totalDebitRaw','submitterFeeRaw','applicationBond','challengeBond','responseBond','feeCost','minimumStakeRaw'];
  const costs = Object.fromEntries(costFields.filter(key => terms[key] !== undefined).map(key => [key,String(terms[key])]));
  const first = owner.id === 'support-form' ? {kind:tx.intent?.kind,label:owner.dataset.stepLabel ? owner.dataset.stepLabel : tx.intent?.kind === 'conviction.withdraw' ? 'Change your support' : owner.dataset.proposalId === '1' ? 'Add support to Abstain' : 'Support the proposal',detail:tx.intent?.kind === 'conviction.withdraw' ? 'Reduces the amount counted as your support.' : `Adds ${formatExactAmount(tx.intent?.amount,{decimals:Number(owner.dataset.decimals),symbol:owner.dataset.symbol}).text} of support.`,amount:tx.intent?.amount} : {kind:tx.intent?.kind,label,amount:tx.intent?.amount};
  let steps = [first,...next.map(label => ({label}))], calls = [{intent:tx.intent,to:tx.to,data:tx.data}];
  let batch = false;
  if (tx.deployment === 'test-dao' && (tx.intent?.kind === 'token.approve' || application) && next.length) {
    const input = {from:tx.from,intent:tx.intent,fundingIntent:tx.fundingIntent,application};
    const [plan,mode] = await Promise.all([api('signing-plan',input).catch(error => { throw owner.id === 'identity-flow' ? planError(error) : error; }),!accepted && provider !== unsupportedBatchProvider && walletBatchMode(provider,tx.from,tx.chainId)]);
    if (!target.isConnected || context.generation !== walletGeneration) return;
    calls = plan.calls;
    const token = context.response.walletBalance?.token ?? context.observation?.value?.token ?? context.response.support?.token ?? context.response.token;
    const labels = {'token.approve':'Approve','identity.deposit':'Deposit','identity.apply':'Apply for verification','identity.approveAndApply':'Apply for verification','identity.depositAndApply':'Apply for verification','keeper.stake':'Set Keeper stake to','conviction.stake':'Support with','agreement.challenge':'Challenge','agreement.dispute':'Open Dispute'};
    steps = calls.map(({intent},i) => {
      const amount = intent.amount ?? intent.target ?? intent.offer;
      const value = amount !== undefined && token ? formatExactAmount(amount,token).text : '';
      const name = !i ? label : value ? (labels[intent.kind] || next[i-1]) + ' ' + value : next[i-1] || labels[intent.kind];
      if (i && intent.kind === 'identity.approveManager' && value) return {kind:intent.kind,label:identityLockLabel(value),amount};
      if (intent.kind === 'agreement.challenge' && token && terms.challengerCollateralRaw !== undefined && terms.arbitratorFeeRaw !== undefined) {
        const collateral = formatExactAmount(terms.challengerCollateralRaw,token).text;
        const fee = formatExactAmount(terms.arbitratorFeeRaw,token).text;
        return {kind:intent.kind,label:`Challenge with ${collateral} collateral and ${fee} fee`,amount:terms.totalDebitRaw};
      }
      return {kind:intent.kind,label:name,amount};
    });
    // Only group the actions covered by this checked plan. An additional identity
    // or Dispute action remains visible until it has its own terms and simulation.
    steps.push(...next.slice(calls.length-1).map(label => ({label})));
    batch = accepted || recovery ? false : mode;
    context.plan = input;
    Object.defineProperties(tx,{calls:{value:calls},batch:{value:batch}});
  }
  if (recovery) {
    const sameCosts = JSON.stringify(recovery.costs) === JSON.stringify(costs);
    const resolved = sameCosts && reconcileBatch(recovery.partial, recovery.calls, calls);
    if (!resolved) {
      const message = transactionPanel.querySelector('.tx-status');
      if (message) { message.setAttribute('role','alert'); message.textContent = 'The chain could not confirm which steps are still needed. Check your wallet and retry the chain check.'; }
      return;
    }
    completed = [...completed, ...recovery.steps.slice(0,resolved.satisfied).map(step => ({...step,satisfied:true}))];
    journeySteps.set(owner,completed);
    journeyRecoveries.delete(owner);
    // A partial wallet result always requires review of the fresh plan.
    batch = false;
  }
  context.recordUnconfirmed = partial => journeyRecoveries.set(owner,{partial,calls,steps:steps.slice(0,calls.length),costs});
  const count = document.createElement('p'); count.className = 'confirmation-count';
  const confirmations = steps.length - (batch ? calls.length-1 : 0);
  // The support journey counts every confirmation of the action, including the ones already done.
  const allConfirmations = owner.id === 'support-form' || keeperReview ? completed.length + confirmations : confirmations;
  count.dataset.remaining = String(confirmations); count.dataset.total = String(allConfirmations);
  // Counts planned wallet requests: a batch is one request, sequential steps are one request each.
  count.textContent = privateKeeper && completed.length ? confirmations + ' wallet request' + (confirmations === 1 ? '' : 's') + ' remaining' : allConfirmations + ' wallet request' + (allConfirmations === 1 ? '' : 's') + (completed.length && owner.id !== 'support-form' && !keeperReview ? ' remaining' : ' planned');
  target.append(count);
  const status = showSequence(target,[...completed,...steps],completed.length,batch ? 'batch' : 'separate');
  if (!batch && calls.length > 1) {
    const upcoming = calls[1].intent;
    context.prepareNext = () => api('signing-check',{from:tx.from,intent:upcoming,...(upcoming.kind === 'token.approve' ? {fundingIntent:tx.fundingIntent} : {})}).catch(() => null);
  }
  if (accepted?.length && JSON.stringify(accepted) === JSON.stringify(calls)) context.prechecked = completed.at(-1).prechecked;
  const advance = next.length ? async (receipt,prechecked) => {
    if (!status.isConnected || !owner.isConnected || !target.isConnected || context.generation !== walletGeneration) return;
    if (batch && steps.length === calls.length) {
      return;
    }
    const verified = batch ? context.batchReceipts.map((receipt,i) => ({...steps[i],receipt})) : [{...first,receipt,remaining:calls.slice(1),costs,prechecked}];
    journeySteps.set(owner,[...completed,...verified]);
    await onAdvance();
  } : undefined;
  attachSigning(target,tx,batch ? `Confirm ${calls.length} actions` : label,rebuild,undefined,advance,message => { status.textContent = /wallet/i.test(message) ? 'Waiting for you' : /network|receipt/i.test(message) ? 'Sent' : /complete|confirmed/i.test(message) ? 'Done' : message; },next.length > 0);
  if (keeperReview?.allowed && !privateKeeper && !accepted?.length && !recovery && !transactionPanel.classList.contains('signing-panel-closed')) {
    transactionPanel.querySelector('[data-confirm-action]')?.click();
  }
  if (accepted?.length && !recovery) {
    const unchanged = Object.entries(completed.at(-1).costs).every(([key,value]) => costs[key] === value);
    if (unchanged && !transactionPanel.querySelector('[data-confirm-change]') && JSON.stringify(accepted) === JSON.stringify(calls)) {
      if (transactionPanel.classList.contains('signing-panel-closed')) signingIndicator.textContent = 'Resume action';
      else transactionPanel.querySelector('[data-confirm-action]')?.click();
    }
    else status.textContent = 'The remaining steps or amounts changed. Review them and confirm again.';
  }
}
function markStepDone(row, receipt) {
  if (!row) return;
  row.dataset.state = transitionStep({state:row.dataset.state}, 'done', {receipt}).state;
  row.removeAttribute('aria-current');
  const status = row.querySelector('small');
  if (status) status.textContent = 'Done';
  if (receipt?.hash && !row.querySelector('a[download]')) {
    const link = document.createElement('a');
    link.textContent = 'Transaction receipt';
    link.href = 'data:application/json,' + encodeURIComponent(JSON.stringify(receipt, null, 2));
    link.download = receipt.hash + '.json';
    row.append(link);
  }
}

// Re-read the current route's data and replace its affected cards, leaving the
// route and the independently mounted signing panel intact.
async function refreshTransactionCards(partial = false) {
  const hash = location.hash, route = main.dataset.itemRoute || hash, selected = network, actor = account;
  const staged = document.createElement('div');
  let match;
  const current = () => hash === location.hash && selected === network && actor === account;
  const replace = selector => {
    const old = main.querySelector(selector), fresh = staged.querySelector(selector);
    if (old && fresh) old.replaceWith(fresh);
  };
  if ((match = route.match(/^#\/proposal\/(\d+)$/))) {
    const view = await detail(match[1]); staged.innerHTML = view.html || view; if (!current()) return;
    if (main.querySelector('.forum-item') && !staged.querySelector('.forum-item-side')) {
      await render();
    } else if (main.querySelector('.forum-item')) {
      replace('.forum-opener .forum-type');
      if (partial || main.querySelector('#cancel-result:not([hidden])')) replace('.forum-status-card');
      else if (Boolean(main.querySelector('[data-review-cancel]')) !== Boolean(staged.querySelector('[data-review-cancel]'))) await render();
      else { replace('.forum-item-side'); wireGovernance(match[1]); }
    } else {
      replace('.d-head'); replace('.d-grid .col > .card:first-child');
      if (!partial) { replace('.d-grid > .rail'); wireGovernance(match[1]); }
    }
  } else if ((match = route.match(/^#\/(?:decisions|vote)\/(\d+)$/))) {
    const view = await voteDetail(match[1]); staged.innerHTML = view.html; if (!current()) return;
    if (partial) replace('.forum-status-card');
    else { replace('.forum-item-side'); wireDecision(match[1]); }
  } else if (/^#\/disputes(?:\/change-stake|#keeper-standing)?$/.test(route)) {
    if (!partial) {
      staged.innerHTML = await keeperStanding(); if (!current()) return;
      replace('#keeper-standing'); wireKeeperPage();
    }
  } else if ((match = route.match(/^#\/u\/(0x[0-9a-fA-F]{40})(?:\/attest)?$/))) {
    const status = await api(`identity?account=${encodeURIComponent(match[1])}`); if (!current()) return;
    const view = identityPresentation(status?.identity);
    const identity = status?.identity, heading = main.querySelector('.identity-heading');
    const narrowFinalizeHere = Boolean(canFinalizeIdentity(match[1]) && readyFinalizeId(identity, match[1]));
    const chip = view.state === 'ready-to-finalize' && !fullSigning() && !narrowFinalizeHere ? 'Verification unfinished' : view.copy;
    const journey = main.querySelector('.membership');
    if (journey) {
      if (!privateMemberProfile(match[1])) return;
      // between the steps of a self-application the record is still "none". Keep the wired form so the next step can be prepared.
      if (partial && journey.querySelector('#identity-flow.member-apply') && noApplicationFor(identity, match[1]) && canApplyPrivately(match[1])) return view.state;
      journey.outerHTML = membershipJourney(match[1], identity);
      wireIdentityNext(main);
      main.querySelector('#identity-retry')?.addEventListener('click', render);
      if (!partial) await wireIdentityFlow(match[1], status);
      return view.state;
    }
    let pill = heading?.querySelector('.identity-pill');
    if (view.state === 'unavailable') pill?.parentElement.remove();
    else if (heading) {
      if (!pill) { const wrapper = document.createElement('span'); pill = document.createElement('span'); pill.className = 'pill identity-pill'; wrapper.append(pill); heading.prepend(wrapper); }
      pill.textContent = chip; pill.parentElement.className = `t-${view.tone}`;
    }
    const body = main.querySelector('.social-grid .card .card-b');
    if (body) {
      const label = {none:'Not verified',pending:'Pending','ready-to-finalize':chip,challenged:'Challenged',verified:'Verified member',rejected:'Rejected'}[view.state];
      const date = view.date;
      const rows = [...(label ? [['Status', label]] : []), ...(date && view.state === 'pending' ? [['Challenge window', `Closes ${date}`]] : date && ['ready-to-finalize','verified'].includes(view.state) ? [['Challenge window', `Closed ${date}`]] : []), ...(view.state === 'challenged' && identityDate(identity?.responseDeadline) ? [['Defense deadline', `${identityDate(identity.responseDeadline)} (applies only if no defense is recorded)`, 'defense']] : [])];
      body.innerHTML = view.state === 'unavailable' ? '<p>Could not load the verification status. <button class="text-action" type="button" id="identity-retry">Retry</button></p>' : `${identityNextHtml(identity, match[1])}<div class="rec identity-record">${rows.map(([name,value,key]) => `<div${key ? ` data-record="${key}"` : ''}><span>${e(name)}</span><b>${e(value)}</b></div>`).join('')}</div>`;
      wireIdentityNext(body);
      body.querySelector('#identity-retry')?.addEventListener('click', () => { void refreshTransactionCards(); });
    }
    if (!partial) await wireIdentityFlow(match[1], status);
    return view.state;
  } else if ((match = route.match(/^#\/(case|decision-case)\/(\d+)$/))) {
    if (!partial) {
      const kind = match[1] === 'case' ? 'proposals' : 'votes';
      const view = await caseView(match[2], kind); staged.innerHTML = view.html; if (!current()) return;
      // The brief lives in the opener; replace it from the same fresh read as the sidebar.
      replace('.forum-opener .forum-type');
      replace('.case-brief');
      replace('.forum-item-side');
      await wireKeeperCase(match[2], kind, current);
    }
  } else if ((match = route.match(/^#\/challenge\/(\d+)$/))) {
    if (!partial) {
      staged.innerHTML = await challenge(match[1]); if (!current()) return;
      const oldCard = main.querySelector('.d-grid .col > .card:first-child');
      if (oldCard) {
        const fresh = staged.querySelector('.d-grid .col > .card:first-child');
        if (fresh) oldCard.replaceWith(fresh);
        else { const notice = document.createElement('section'); notice.className = 'card'; notice.innerHTML = staged.innerHTML; oldCard.replaceWith(notice); }
      }
      if (main.querySelector('#quote-form')) wireChallenge(match[1]);
    }
  } else if ((match = route.match(/^#\/activity(?:\/(0x[0-9a-fA-F]{40}))?$/))) {
    staged.innerHTML = await activity(match[1] || null); if (!current()) return;
    for (const selector of ['.activity-wallet','.activity-collateral','.activity-identity']) replace(selector);
    if (!partial) { replace('.activity-needs'); replace('.activity-tracked-area'); wireRetrieve(); wireActivityChallenges(); wireActivityFilters(); }
  }
}

function setSigningValue(value, content) {
  const match = content.match(/^(?:(.*?) → )?([\d,.]+)(?: ([A-Za-z][A-Za-z0-9._-]*))?(?: (of [\d,.]+))?$/);
  if (!match) { value.textContent = content; return; }
  value.replaceChildren();
  if (match[1] !== undefined) { const before = document.createElement('span'); before.className = 'signing-previous'; before.textContent = `${match[1]} → `; value.append(before); }
  const amount = document.createElement('strong'); amount.textContent = match[2]; value.append(amount);
  if (match[3] || match[4]) { const unit = document.createElement('span'); unit.className = 'signing-unit'; unit.textContent = ` ${[match[3],match[4]].filter(Boolean).join(' ')}`; value.append(unit); }
}
// Evidence review: the previewed intent must carry exactly the submitted reference bytes and the submitted subject, or no review opens. What is shown is those verified bytes and that verified subject.
function verifiedEvidence(result, submitted) {
  const refusal = () => Error('Could not verify this action. Review it again.'), intent = result?.tx?.intent;
  if (intent?.kind !== 'agreement.evidence' || typeof intent.evidence !== 'string' || typeof submitted?.reference !== 'string' || !submitted.reference) throw refusal();
  const bytes = new TextEncoder().encode(submitted.reference);
  if (intent.evidence.toLowerCase() !== '0x' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')) throw refusal();
  if (!['proposals','votes'].includes(result.kind) || result.kind !== submitted.kind || typeof result.id !== 'string' || result.id !== String(submitted.id)) throw refusal();
  return {subject:`${result.kind === 'votes' ? 'Decision' : 'Proposal'} #${result.id}`, reference:new TextDecoder('utf-8', {fatal:true}).decode(bytes)};
}
function appendReviewRows(target, rows) {
  rows = rows.filter(([,before,after,keep]) => keep || before !== after);
  if (!rows.length) return;
  const box = document.createElement('div'); box.className = 'support-preview';
  for (const [label,before,after] of rows) box.append(reviewRow(label, `${before} → ${after}`).row);
  target.append(box);
}
// shared review row: every review builds its label and value rows here, so the row and its styles (.review-row in surface.css) change in one place.
function reviewRow(label, value) {
  const row = document.createElement('div'), key = document.createElement('span'), text = document.createElement('b');
  row.className = 'review-row'; key.textContent = label; text.textContent = value; row.append(key, text);
  return {row, text};
}
// mechanical identifiers (full contract addresses, fingerprints) sit in one collapsed Details that is keyboard reachable before Confirm. It is built closed with each review, so nothing carries over between steps.
function reviewDetails(items) {
  const details = document.createElement('details'), summary = document.createElement('summary');
  details.className = 'review-details'; summary.textContent = 'Details'; details.append(summary);
  for (const [label, value] of items) details.append(reviewRow(label, value).row);
  return details;
}
function attachSigning(target, tx, description, rebuild, revalidate = async () => {}, onConfirmed, onProgress = () => {}, intermediateStep = false) {
  const narrowFinalize = !fullSigning() && tx?.intent?.kind === 'identity.finalize' && tx?.deployment === 'test-dao-fork' && tx?.chainId === 31337 && canFinalizeIdentity(tx.from);
  const publicCaseDraw = !privateSigning && ['court.passPhase', 'case.draw', 'case.startVoting'].includes(tx?.intent?.kind);
  if ((!signingAllowed && !narrowFinalize) || network !== "deployment" || !tx) return;
  if (publicCaseDraw && (!publicJuryDrawSubject(tx.from) || tx.deployment !== 'test-dao' || tx.chainId !== 100 || !hasPublicJuryDrawBinding(tx._signingContext?.binding))) return;
  const deploymentName = { 'local-fork': 'Local fork', 'test-dao': 'Test DAO', 'test-dao-fork': 'Honey Dev (private 31337)', production: 'Production' }[tx.deployment];
  if (!deploymentName || typeof tx.contract !== 'string' || !tx.contract.trim() || !tx.from || !tx.to || tx.simulation?.status !== 'success' || !tx.simulation?.blockNumber || !tx.simulation?.blockHash) throw Error('Could not verify this action. Review it again.');
  const contractName = { ConvictionVoting: 'Conviction Voting', DecisionVoting: 'Decision Voting', Agreement: 'Agreement', AgreementStaking: 'Agreement staking', Honey: 'Collateral token', KeeperCore: 'Keepers', KeeperSortition: 'Keepers', DisputeKit: 'Disputes', IdentityRegistry: 'Identity registry', IdentityStakeRegistry: 'Identity stake registry', IdentityArbitrator: 'Identity Disputes' }[tx.contract];
  if (!contractName) throw Error('Could not verify the destination. Review the action again.');
  const requestSequence = tx._signingContext?.requestSequence;
  const canStopRequest = requestSequence && !tx.batch && (intermediateStep || requestSequence.approval);
  const stoppedCopy = 'Remaining steps stopped. Review in Honey to continue.';
  const requestWalletChange = () => {
    if (!walletConnected || account.toLowerCase() !== tx.from.toLowerCase()) return 'The connected account changed. Reconnect and review the request again.';
    if (walletChain && BigInt(walletChain) !== BigInt(tx.chainId)) return 'The wallet network changed. Switch back and review the request again.';
    return STALE_REFUSAL;
  };
  const previewGeneration = tx._signingContext?.generation;
  const originalBinding = tx._signingContext?.binding;
  if (!target.querySelector('.proposal-sequence')) {
    const count = document.createElement('p'); count.className = 'confirmation-count'; count.textContent = '1 wallet request planned'; count.dataset.remaining = '1'; count.dataset.total = '1'; target.append(count);
    showSequence(target,[{label:description}],0);
  }
  const box = document.createElement("section"); box.className = "tx";
  const header = document.createElement("div"); header.className = "tx-h"; header.textContent = "Ready to confirm"; box.append(header);
  const body = document.createElement("div"); body.className = "tx-b";
  const title = document.createElement("h2"); title.className = 'signing-title'; title.textContent = tx._signingContext?.panelTitle || description; body.append(title);
  const state = document.createElement("p"); state.setAttribute("role", "status"); state.className = "tx-status"; body.append(state);
  if (requestSequence?.notice) {
    state.textContent = requestSequence.notice;
    state.dataset.confirmChange = '';
  }
  if (changedConfirmation?.route === location.hash && changedConfirmation.generation === walletGeneration && changedConfirmation.targetId === (target.dataset.sourceId || target.id)) {
    state.textContent = changedConfirmation.message;
    state.dataset.confirmChange = '';
    changedConfirmation = null;
    main.querySelector('[data-confirm-change]')?.remove();
  }
  const supportFlow = ['conviction.stake','conviction.withdraw'].includes(tx.intent?.kind);
  const keeperReview = tx._signingContext?.keeperReview;
  const privateKeeper = Boolean(keeperReview) && tx.deployment === 'test-dao-fork' && tx.chainId === 31337;
  const cancelFlow = tx.intent?.kind === 'conviction.cancel';
  // A request-link transaction the wallet already sent must never read as failed or invite a second approval.
  const requestLinkFlow = Boolean(tx._signingContext?.showRequestNotice);
  const journeyFlow = cancelFlow || supportFlow || Boolean(keeperReview) || ['decision.vote','decision.voteRepresentative','decision.execute','conviction.execute'].includes(tx.intent?.kind);
  const proposalFlow = target.id === 'new-proposal-result';
  const keeperFlow = Boolean(keeperReview);
  const previewRows = supportFlow || proposalFlow || keeperFlow ? [] : [["DAO", deploymentName], ["Account", short(tx.from), tx.from], ...(tx.display?.amounts || []).map(item => [item.label, item.value])];
  const evidenceReview = tx.intent?.kind === 'agreement.evidence' ? tx._evidenceReview : null;
  if (tx.intent?.kind === 'agreement.evidence' && !evidenceReview) throw Error('Could not verify this action. Review it again.');
  if (evidenceReview) previewRows.push(["Dispute on", evidenceReview.subject], ["Evidence reference", evidenceReview.reference]);
  const walletBalance = tx._signingContext?.response.walletBalance;
  if (walletBalance && !supportFlow && !keeperFlow) previewRows.push(["Wallet balance",formatExactAmount(walletBalance.balanceRaw,walletBalance.token).text]);
  if (tx.display?.deadline && /^\d+$/.test(tx.display.deadline)) {
    const deadline = keeperFlow || target.id === 'case-actions-result' ? keeperDate(tx.display.deadline) : identityDate(tx.display.deadline);
    if (deadline) previewRows.push(["Deadline", deadline]);
  }
  let walletBalanceText = walletBalance && (supportFlow || keeperFlow) ? document.createElement("span") : undefined;
  const escalationReview = tx._signingContext?.escalationReview; // set only by the private 31337 Open Dispute flow.
  if (escalationReview) previewRows.splice(2,0,...escalationReview.rows);
  for (const [label, value, full, rowClass] of previewRows) {
    const {row, text} = reviewRow(label, value);
    if (rowClass) row.classList.add(rowClass);
    if (label === 'Wallet balance') walletBalanceText = text;
    setSigningValue(text, value); if (full) text.title = full; body.append(row);
    if (evidenceReview && label === 'Evidence reference') { text.textContent = value; row.dataset.evidenceReference = ''; const record = document.createElement('p'); record.className = 'note evidence-record'; record.textContent = 'Your wallet records this reference on chain under your account. Anyone can read it and it cannot be edited or removed. Honey does not upload or store the file it points to.'; row.append(record); }
  }
  // consent: private self-application reviews name who is permitted and what is recorded. Rows are set only by the identity flow from its checked quote and preview.
  // the row names the verified contract and its consequence. The exact address or fingerprint the flow verified is in Details, before Confirm.
  const consentIdentifiers = [];
  for (const [label, value, explain, identifier] of (previewRows.length ? tx._signingContext?.consentRows || [] : [])) {
    const {row} = reviewRow(label, value); row.dataset.consentRow = ''; body.append(row);
    if (explain) { const note = document.createElement('p'); note.className = 'note'; note.dataset.consentNote = ''; note.textContent = explain; body.append(note); }
    if (identifier) consentIdentifiers.push(identifier);
  }
  if (consentIdentifiers.length) { const details = reviewDetails(consentIdentifiers); details.dataset.consentDetails = ''; body.append(details); }
  if (escalationReview) { const note = document.createElement('p'); note.className = 'escalation-note'; note.textContent = escalationReview.note; body.append(note); }

  const button = document.createElement("button"); button.type = "button"; button.className = "btn btn-primary"; button.dataset.confirmAction = ""; button.textContent = keeperReview?.confirm || (journeyFlow ? "Confirm in wallet" : description); body.append(button);
  let rebuilding = false;
  const refresh = document.createElement("button"); refresh.type = "button"; refresh.className = "btn btn-primary"; refresh.textContent = "Refresh details"; refresh.hidden = true; refresh.onclick = async () => {
    if (rebuilding) return;
    rebuilding = true; refresh.disabled = true;
    try { await new Promise(resolve => setTimeout(resolve, 150)); await rebuild(); }
    catch (err) { state.textContent = `Could not update the details. ${displayError(err)}. Try again.`; }
    finally { rebuilding = false; refresh.disabled = false; }
  }; body.append(refresh);
  box.markStale = (message, requestChange) => {
    if (submittedHash || (requestSequence && batchId)) return;
    if (requestSequence) requestSequence.approval = undefined;
    header.textContent = 'Details have changed';
    state.textContent = message || (requestSequence && requestChange) || STALE_REFUSAL;
    button.hidden = true;
    button.disabled = !message;
    refresh.hidden = false;
    if (message) {
      refresh.textContent = 'Reconnect wallet';
      refresh.onclick = () => {
        dismissSigningPanel(target);
        target.replaceChildren();
        target.hidden = true;
        walletButton.click();
        walletButton.focus();
      };
    }
  };
  const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "btn signing-cancel"; cancel.textContent = "Cancel"; cancel.onclick = () => { const modal = modalReviewBody(); if ((button.disabled || box.dataset.submitted !== undefined) && box.dataset.complete === undefined) { target.classList.add('signing-panel-closed'); signingIndicator.textContent = 'Confirmation pending'; signingIndicator.hidden = false; syncReviewInert(); if (modal) signingIndicator.focus(); return; } dismissSigningPanel(target); const panel = box.closest('#case-actions-panel'); target.hidden = true; if (panel && !panel.querySelector('#case-actions-controls button')) panel.hidden = true; if (modal) { const opener = main.querySelector('[data-review-request]'); (opener?.checkVisibility({visibilityProperty:true}) ? opener : main).focus({preventScroll:true}); } else if (target.dataset.sourceId === 'identity-result') { const opener = main.querySelector('#identity-action [data-action]'); (opener?.checkVisibility({visibilityProperty:true}) ? opener : main).focus({preventScroll:true}); } }; body.append(cancel);
  if (canStopRequest) {
    const dismiss = cancel.onclick;
    cancel.onclick = () => {
      const approval = requestSequence.approval;
      if (!approval || approval.stopped || cancel.textContent !== 'Stop remaining steps') return dismiss();
      approval.stopped = true;
      cancel.disabled = !box.hasAttribute('data-complete');
      if (!cancel.disabled) cancel.textContent = 'Done';
      progress(stoppedCopy);
    };
  }
  box.append(body); target.append(box);
  const wasClosed = activeSigningPanel === transactionPanel && transactionPanel.classList.contains('signing-panel-closed') && transactionPanel.dataset.continuing === 'true';
  delete transactionPanel.dataset.continuing;
  target = adoptTransactionReview(target);
  delete target.dataset.phase; delete target.dataset.rejected;
  target.toggleAttribute('data-keeper-review', keeperFlow);
  target.toggleAttribute('data-request-review', Boolean(tx._signingContext?.guard));
  openSigningPanel(target);
  if (wasClosed) { target.classList.add('signing-panel-closed'); signingIndicator.hidden = false; }
  target.querySelector('.signing-panel-heading').after(title);
  if (tx._signingContext?.consentRows?.length) target.scrollTop = 0; // consent: each prepared review opens at its heading, not where the previous step was left.
  tx._signingContext?.showRequestNotice?.(target);
  if (state.dataset.confirmChange !== undefined) { target.querySelector('.signing-panel-heading span').textContent = 'Review again'; target.querySelector('.support-preview')?.setAttribute('data-changed',''); }
  if (target.querySelector('.support-preview>div')) {
    const caption = document.createElement('p'); caption.className = 'signing-caption'; caption.textContent = keeperReview?.caption || 'What changes'; title.after(caption);
    for (const preview of target.querySelectorAll('.support-preview')) for (const value of preview.querySelectorAll('b')) setSigningValue(value, value.textContent);
  }
  if (journeyFlow) {
    const context = target.querySelector('.signing-panel-heading span');
    if (context && keeperReview) context.textContent = keeperReview.heading;
    if (keeperReview?.allowed) {
      const allowed = document.createElement('p'); allowed.className = 'keeper-allowed'; allowed.setAttribute('role', 'status');
      const heading = document.createElement('strong'); heading.textContent = 'Allowed. One more to confirm';
      allowed.append(heading, 'Disputes can now take the approved amount from your wallet, but nothing has moved yet. Confirm again to stake it.');
      title.after(allowed);
    }
    if (context && supportFlow) { const targetId = main.querySelector('#support-form')?.dataset.proposalId || String(tx.intent?.proposalId || ''); const name = main.querySelector('.d-title h1')?.textContent || titleFor(targetId); context.textContent = targetId === '1' ? 'Abstain' : name.trim().toLowerCase() === `proposal #${targetId}` ? name : `${name} · proposal #${targetId}`; }
    if (context && tx.intent?.kind?.startsWith('decision.')) context.textContent = `Decision #${tx.intent.voteId || ''} · ${main.querySelector('.decision-title')?.textContent || ''}`;
    if (supportFlow && tx.intent?.kind === 'conviction.stake') title.textContent = title.textContent.replace(/^Support .+ with (.+)$/, 'Support with $1');
    if (supportFlow && tx.intent?.kind === 'conviction.withdraw') title.textContent = title.textContent.replace(/^Remove all support from .+$/, 'Withdraw all your support').replace(/^(Lower support to .+?) on .+$/, '$1');
    if (tx.intent?.kind === 'decision.vote') title.textContent = title.textContent.replace(/ on Decision #\d+$/, '');
    if (tx.intent?.kind === 'conviction.execute') title.textContent = 'Carry out this proposal';
    if (!target.querySelector('.signing-caption') && previewRows.length) { const caption = document.createElement('p'); caption.className = 'signing-caption'; caption.textContent = 'What changes'; title.after(caption); }
  }
  const reviewTitle = title.textContent;
  const proposedSupport = journeyFlow ? [...target.querySelectorAll('.support-preview')].flatMap(preview => [...preview.querySelectorAll('b')].map(value => [value, value.textContent])) : [];
  if (target.querySelector('.proposal-sequence a[download]')) { if (!tx._signingContext?.consentRows?.length) button.focus({preventScroll:false}); else if (!wasClosed) { title.tabIndex = -1; title.focus({preventScroll:true}); } } // consent: a continued review opens at its heading and focus rests on that heading (not an action), never on a Confirm that is out of view; a review the person closed is left alone.
  const footer = document.createElement('p'); footer.className = 'signing-help';
  const countTotal = target.querySelector('.confirmation-count')?.dataset.total || '';
  const remainingConfirmations = Number(target.querySelector('.confirmation-count')?.dataset.remaining || 0);
  footer.textContent = tx._signingContext?.showRequestNotice ? 'Approve in your wallet only if it shows this action. Wallets differ in how many prompts they show.' : journeyFlow && remainingConfirmations === 2 ? 'Check each in your wallet before you approve.' : (journeyFlow && remainingConfirmations === 1) || countTotal === '1' ? 'Check it in your wallet before you approve.' : 'Check each step in your wallet before you approve. Your wallet decides how it asks.';
  target.append(footer);
  // After the first half of a move, stopping leaves the moved amount free.
  const firstDone = supportFlow ? target.querySelector('.move-first-done') : null;
  const cancelLabel = keeperReview?.allowed ? 'Stop here. Nothing is staked' : firstDone ? `Stop here and keep ${firstDone.dataset.amount} free` : 'Cancel';
  cancel.textContent = cancelLabel;
  // In the journey the status of a sent step links to its transaction.
  const linkStep = row => {
    const small = row?.querySelector('small'), hash = row?.dataset.hash || '';
    if (!journeyFlow || !small || small.querySelector('a') || tx.chainId !== 100 || !/^0x[0-9a-f]{64}$/i.test(hash) || !['confirming','done','failed'].includes(row.dataset.state)) return;
    const link = document.createElement('a'); link.className = 'step-link'; link.href = 'https://gnosisscan.io/tx/' + hash; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = 'View transaction on GnosisScan'; link.textContent = small.textContent;
    small.replaceChildren(link);
  };
  for (const row of target.querySelectorAll('.proposal-sequence li')) linkStep(row);
  const journeyCopy = (message, failed) => {
    delete state.dataset.heading;
    if (failed) return message;
    if (keeperReview?.allowed && target.dataset.phase === 'waiting') return '';
    if (target.dataset.phase === 'waiting') return 'Check the request in your wallet and confirm there. Nothing changes until you do.';
    if (target.dataset.phase === 'sent') return 'This usually takes under a minute. You can close this panel; it carries on without you.';
    return message;
  };
  const journeyStatus = failed => {
    const row = target.querySelector('.proposal-sequence [aria-current=step]'), small = row?.querySelector('small');
    if (!small || batchId) return;
    const phase = target.dataset.phase;
    const text = failed ? (target.dataset.rejected ? 'Not started' : target.dataset.unverified ? 'Unconfirmed' : 'Failed') : phase === 'waiting' ? 'Waiting for you' : phase === 'sent' ? 'Sent' : '';
    if (text) small.textContent = text;
    linkStep(row);
  };
  let journeyBody = target;
  if (journeyFlow) {
    journeyBody = document.createElement('div'); journeyBody.className = 'journey-signing-body';
    const actions = document.createElement('div'); actions.className = 'journey-signing-footer';
    for (const child of [...target.children]) journeyBody.append(child);
    actions.append(button,refresh,cancel,footer);
    target.append(journeyBody,actions);
    if (tx._signingContext?.showRequestNotice) {
      target.setAttribute('aria-modal','true');
      journeyBody.tabIndex = 0; journeyBody.setAttribute('role','group'); journeyBody.setAttribute('aria-label','Review details. Scroll with the arrow keys.');
      const plan = journeyBody.querySelector('.proposal-sequence');
      if (plan) { plan.tabIndex = 0; plan.setAttribute('aria-label','Planned wallet requests'); }
      if (!wasClosed && !target.contains(document.activeElement)) journeyBody.focus({preventScroll:true});
    }
  }
  const explorer = document.createElement("a");
  explorer.className = "textlink transaction-link";
  explorer.textContent = "View transaction on GnosisScan";
  explorer.target = "_blank";
  explorer.rel = "noopener noreferrer";
  explorer.hidden = true;
  state.after(explorer);
  let minedReceipt, submittedHash, batchId, batchResponseUnknown = false;
  // Display only (): the single row of a one-step private case action. Every other workflow returns null and is untouched.
  const caseSentRow = () => (target.id === 'case-actions-result' || target.dataset.sourceId === 'case-actions-result') && !journeyFlow && !batchId && !requestSequence && !requestLinkFlow && tx.deployment === 'test-dao-fork' && tx.chainId === 31337 && submittedHash
    && target.querySelector('.confirmation-count')?.dataset.total === '1' && target.querySelectorAll('.proposal-sequence li').length === 1 ? target.querySelector('.proposal-sequence [aria-current=step] small') : null;
  const progress = (message, failed = false) => {
    delete state.dataset.confirmChange;
    state.setAttribute("role", failed ? "alert" : "status");
    state.setAttribute("aria-live", failed ? "assertive" : "polite");
    // A closed identity review's indicator follows the outcome reported here: a refusal is not "pending", and only the completed, re-checked verification is a confirmation.
    if (target.dataset.sourceId === 'identity-result' && activeSigningPanel === target && target.classList.contains('signing-panel-closed') && (failed || box.dataset.complete !== undefined)) signingIndicator.textContent = failed ? 'Review action' : 'View confirmation';
    const shown = journeyFlow ? journeyCopy(message, failed) : message;
    if (state.textContent !== shown) state.textContent = shown;
    state.classList.toggle('is-busy', !failed && Boolean(shown) && /^(?:Checking|Waiting for network)/.test(shown));
    footer.hidden = failed || /complete/.test(message);
    const label = target.querySelector('.signing-panel-heading span');
    if (label && !journeyFlow) label.textContent = failed ? 'Needs attention' : /complete/.test(message) ? 'Done' : /wallet/.test(message) ? 'Confirm in your wallet' : 'Review';
    if (journeyFlow && !failed && !footer.hidden) footer.textContent = target.dataset.phase === 'sent' ? 'There is nothing more to do in your wallet.' : target.dataset.phase === 'waiting' ? (firstDone || keeperReview?.allowed ? 'Confirm or reject the second request in your wallet.' : 'Confirm or reject the request in your wallet.') : footer.textContent;
    onProgress(message);
    if (journeyFlow) journeyStatus(failed);
  };
  const received = event => {
    if (event.state === "pending") {
      const step = target.querySelector('.proposal-sequence [aria-current=step]');
      if (step) { step.dataset.state = transitionStep({state:step.dataset.state}, 'confirming').state; step.dataset.hash = event.hash; }
      submittedHash = event.hash;
      { const small = caseSentRow(); if (small) small.textContent = 'Sent'; }
      box.dataset.submitted = '';
      header.textContent = "Transaction sent";
      button.hidden = false; button.disabled = true; button.textContent = 'Waiting to be recorded';
      if (journeyFlow) target.dataset.phase = 'sent';
      if (privateKeeper) target.querySelector('.keeper-allowed')?.remove();
      if (tx.chainId === 100 && /^0x[0-9a-f]{64}$/i.test(event.hash)) {
        explorer.href = "https://gnosisscan.io/tx/" + event.hash;
        explorer.hidden = journeyFlow;
      }
      progress(requestSequence?.approval?.stopped ? stoppedCopy : "Waiting for network confirmation…");
    } else {
      const step = target.querySelector('.proposal-sequence [aria-current=step]');
      if (step) step.dataset.state = step.dataset.state === 'confirming' ? 'confirming' : transitionStep({state:step.dataset.state}, 'confirming').state;
      header.textContent = 'Confirming transaction';
      progress(requestSequence?.approval?.stopped ? stoppedCopy : 'Checking the receipt…');
    }
  };
  button.onclick = async () => {
    if (requestSequence && !submittedHash && !batchId) requestSequence.approval ??= {};
    const approval = requestSequence?.approval;
    if (canStopRequest && approval) cancel.textContent = 'Stop remaining steps';
    const guardApproval = () => {
      if (approval?.stopped) throw Error(stoppedCopy);
    };
    button.disabled = true;
    if (proposedSupport.length) { const caption = target.querySelector('.signing-caption'); if (caption) { caption.hidden = false; caption.textContent = keeperReview?.caption || 'What changes'; } target.querySelectorAll('.support-preview,.journey-signing-body>p.note').forEach(row => row.hidden = false); for (const [value, text] of proposedSupport) setSigningValue(value, text); }
    if (target.dataset.unverified) { const small = caseSentRow(); if (small) small.textContent = 'Sent · checking confirmation'; }
    delete target.dataset.rejected; delete target.dataset.unverified; delete target.dataset.phase; target.querySelector('.request-no-repeat')?.remove();
    if (journeyFlow) cancel.textContent = cancelLabel;
    title.textContent = reviewTitle;
    for (const previous of document.querySelectorAll('#transaction-progress [data-complete]')) previous.remove();
    progress("Checking transaction…");
    const route = location.hash, selectedNetwork = network;

    try {
      if (!submittedHash) tx._signingContext?.guard?.();
      const binding = await signingBindingFor(null, null, tx);
      if (narrowFinalize && (!canFinalizeIdentity(tx.from) || !isHoneyDevFinalizeBinding(binding))) throw Error('Verification finalization is unavailable on this deployment.');
      if (publicCaseDraw && (!publicJuryDrawSubject(tx.from) || !hasPublicJuryDrawBinding(binding))) throw Error('Drawing the jury is unavailable on this deployment.');
      if (!originalBinding || (!submittedHash && previewGeneration !== walletGeneration) || JSON.stringify(originalBinding) !== JSON.stringify(binding)) throw Error(STALE_REFUSAL);
      const check = async () => {
        const context = tx._signingContext;
        const observation = context.observation;
        const needed = requiredBalance(context.response, observation?.value);
        let change;
        const [balance, observedTerms, refreshed] = await Promise.all([
          walletBalance ? api('wallet-balance?account=' + encodeURIComponent(tx.from)) : null,
          observation ? api(observation.path) : null,
          context.refresh(false, binding).then(value => ({value}),error => ({error}))
        ]);
        if (balance) {
          if (!box.isConnected || previewGeneration !== walletGeneration) throw Error(STALE_REFUSAL);
          setSigningValue(walletBalanceText, formatExactAmount(balance.balanceRaw, balance.token).text);
          if (BigInt(balance.balanceRaw) < needed) {
            const message = `Your wallet has ${walletBalanceText.textContent}. You need ${formatExactAmount(String(needed), balance.token).text} for this action. Add funds and try again.`;
            throw Error(message);
          }
        }
        if (refreshed.error) throw refreshed.error;
        const latest = refreshed.value;
        if (requestSequence && latest.step === 'refused') throw Error(latest.message);
        if (balance) latest.walletBalance = {balanceRaw:balance.balanceRaw,token:balance.token};
        if (observation) {
          const terms = observation.select ? observation.select(observedTerms) : observedTerms;
          change = confirmationChange(observation.value, terms, formatExactAmount, needed, observation.requestRaw);
          observation.update?.(terms);
        }
        if (!change) {
          change = requestSequence && latest.sequence && proposalSequenceChange(context.response.sequence, latest.sequence, requestSequence.label);
          if (change) change += ' Review the remaining steps to continue.';
          else change = confirmationChange(context.response, latest, formatExactAmount, needed);
          if (latest.walletBalance && walletBalanceText) setSigningValue(walletBalanceText, formatExactAmount(latest.walletBalance.balanceRaw, latest.walletBalance.token).text);
        }
        if (!box.isConnected || previewGeneration !== walletGeneration) throw Error(STALE_REFUSAL);
        if (change) {
          const notice = document.createElement("p");
          notice.className = "notice";
          notice.setAttribute("role", "status");
          notice.textContent = change;
          main.querySelector('[data-confirm-change]')?.remove();
          notice.dataset.confirmChange = '';
          main.prepend(notice);
          changedConfirmation = {route, generation:walletGeneration, targetId:target.dataset.sourceId || target.id, message:change};
          button.disabled = false;
          await rebuild();
          throw Error(change);
        }
        if (publicCaseDraw) {
          if (!publicJuryDrawSubject(tx.from)) throw Error('Connect the matching wallet to continue this court action.');
        }
        await revalidate();
        if (!tx.intent) throw Error('Could not verify this action. Review it again.');
        const prechecked = await context.prechecked;
        context.prechecked = undefined;
        const needCheck = !(prechecked && prechecked.simulation?.blockHash === latest.tx?.simulation?.blockHash);
        const [fresh, checkedPlan] = await Promise.all([
          needCheck ? api('signing-check', { from: tx.from, intent: tx.intent, ...(tx.fundingIntent ? { fundingIntent: tx.fundingIntent } : {}) }) : prechecked,
          context.plan ? api('signing-plan', context.plan) : null,
        ]);
        const plan = checkedPlan || fresh;
        if ((tx.batch || context.plan) && JSON.stringify(plan.calls) !== JSON.stringify(tx.calls)) throw Error('The remaining transactions changed. Review the steps again.');
        if (!fresh.tx || fresh.tx.chainId !== tx.chainId || fresh.tx.from.toLowerCase() !== tx.from.toLowerCase() || fresh.tx.to.toLowerCase() !== tx.to.toLowerCase() || fresh.tx.data.toLowerCase() !== tx.data.toLowerCase() || fresh.tx.value !== tx.value) throw Error(STALE_REFUSAL);
        const observed = await provider.request({ method: 'eth_getBlockByNumber', params: ['0x' + BigInt(fresh.simulation.blockNumber).toString(16), false] });
        if (!observed?.hash || observed.hash.toLowerCase() !== fresh.simulation.blockHash.toLowerCase()) throw Error('The wallet and the app disagree about this network. Check your network and try again.');
        if (requestSequence && !tx.batch) {
          const accounts = await provider.request({method:'eth_accounts'});
          if (accounts?.[0]?.toLowerCase() !== tx.from.toLowerCase()) throw Error('The connected account changed. Review the request again.');
        }
        const step = target.querySelector('.proposal-sequence [aria-current=step]');
        guardApproval();
        if (step) step.dataset.state = transitionStep({state:step.dataset.state}, 'waiting-wallet').state;
        header.textContent = 'Waiting for your wallet';
        if (journeyFlow) target.dataset.phase = 'waiting';
        button.textContent = 'Waiting for your wallet';
        const steps = target.querySelectorAll('.proposal-sequence li');
        if (requestSequence && !intermediateStep) cancel.textContent = 'Close';
        if (requestSequence && tx.batch) progress('Approve all the listed steps in your wallet.');
        else if (requestSequence && step) {
          const label = step.dataset.label;
          progress(`Step ${[...steps].indexOf(step) + 1} of ${steps.length}: ${label[0].toLowerCase() + label.slice(1)}. Approve it in your wallet.`);
        } else progress('Open your wallet to confirm.');
      };
      if (tx.batch) {
        if (!batchId) {
          await checkDeployment(provider,binding);
          await check();
          const [accounts, chain] = await Promise.all([provider.request({method:'eth_accounts'}),provider.request({method:'eth_chainId'})]);
          tx._signingContext.guard?.();
          if (requestSequence && accounts[0]?.toLowerCase() !== tx.from.toLowerCase()) throw Error('The connected account changed. Review the request again.');
          if (requestSequence && BigInt(chain) !== BigInt(tx.chainId)) throw Error('The wallet network changed. Switch back and review the request again.');
          if (!box.isConnected || previewGeneration !== walletGeneration || BigInt(chain) !== BigInt(tx.chainId) || accounts[0]?.toLowerCase() !== tx.from.toLowerCase()) throw Error(STALE_REFUSAL);
          const chainId = '0x' + tx.chainId.toString(16);
          let sent;
          try { sent = await provider.request({method:'wallet_sendCalls',params:[{version:'2.0.0',chainId,from:tx.from,atomicRequired:tx.batch === 'atomic',calls:tx.calls.map(({to,data}) => ({to,data,value:'0x0'}))}]}); }
          catch (error) {
            if (error?.code === 4001 || error?.walletConnectEnded) throw error;
            if ([4200,-32601].includes(error?.code)) {
              button.disabled = false;
              if (requestSequence) requestSequence.fallback(approval);
              else {
                unsupportedBatchProvider = provider;
                await rebuild();
              }
              return;
            }
            batchResponseUnknown = true;
            throw Error('The wallet did not report whether it sent these transactions. Check your wallet activity.');
          }
          batchId = sent?.id;
          if (!batchId) { batchResponseUnknown = true; throw Error('Check your wallet for the submitted transactions.'); }
          box.dataset.submitted = '';
        }
        header.textContent = 'Transactions sent';
        const rows = [...target.querySelectorAll('.proposal-sequence li')];
        const groupRows = requestSequence ? rows.slice(-tx.calls.length)
          : rows.filter(row => !['done','satisfied'].includes(row.dataset.state)).slice(0,tx.calls.length);
        for (const row of groupRows) {
          if (row.dataset.state === 'done') continue;
          row.dataset.state = 'confirming';
          row.querySelector('small').textContent = 'Confirming';
        }
        button.hidden = true;
        progress('Waiting for network confirmation…');
        const receipts = await trackWalletBatch(provider,batchId, {chainId:tx.chainId, atomicRequired:Boolean(requestSequence)});
        if (receipts.length !== 1 && receipts.length !== tx.calls.length) throw Error('Could not match the wallet receipts to these steps.');
        header.textContent = 'Confirming transactions';
        for (const [index,row] of groupRows.entries()) {
          if (row.dataset.state === 'done') continue;
          row.dataset.state = 'confirming';
          row.querySelector('small').textContent = 'Checking receipt';
          row.dataset.hash = (receipts[index] ?? receipts[0]).transactionHash;
        }
        let finalReceipt;
        tx._signingContext.batchReceipts = [];
        const parent = tx.fundingIntent ?? tx.calls.at(-1).intent;
        for (const [index,call] of tx.calls.entries()) {
          const expectedHash = (receipts[index] ?? receipts[0]).transactionHash;
          finalReceipt = await api('signing-receipt',{from:tx.from,intent:call.intent,...((call.intent.kind === 'token.approve' || !tx._signingContext.plan && call.intent.kind !== parent.kind) ? {fundingIntent:parent} : {}),walletBatch:true,hash:expectedHash});
          // batched receipts must verify as faithful successes for the exact mined hash; any other answer is unverified.
          if (finalReceipt?.status !== 'success' || typeof finalReceipt.hash !== 'string' || finalReceipt.hash.toLowerCase() !== expectedHash.toLowerCase()) {
            throw Object.assign(Error('The receipt could not verify this batched transaction. Do not approve it again; check your wallet activity first.'), {receiptUnverified:true});
          }
          if (requestSequence && index === tx.calls.length - 1 && !/^\d+$/.test(finalReceipt.proposalId || '')) {
            throw Error('The receipt did not identify the new proposal.');
          }
          tx._signingContext.batchReceipts.push(finalReceipt);
          markStepDone(groupRows[index], finalReceipt);
        }
        box.dataset.complete = '';
        cancel.disabled = true;
        header.textContent = 'Transaction confirmed';
        button.remove();
        progress('Your transactions are complete.');
        for (const row of groupRows) if (row.querySelector('small')) row.querySelector('small').textContent = 'Done';
        const hasRemaining = [...target.querySelectorAll('.proposal-sequence li')].some(row => !['done','satisfied'].includes(row.dataset.state));
        if (hasRemaining) target.dataset.continuing = 'true';
        try { if (!tx._signingContext.guard) await refreshTransactionCards(hasRemaining); } catch { if (!hasRemaining) progress('Confirmed. The page could not be updated; refresh it after closing.', true); }
        if (!hasRemaining) { const count = target.querySelector('.confirmation-count'); if (count) count.textContent = `${target.querySelectorAll('.proposal-sequence li').length} steps complete`; cancel.hidden = false; cancel.textContent = 'Done'; }
        try { await onConfirmed?.(finalReceipt); } finally { cancel.disabled = false; if (!hasRemaining) target.scrollTop = 0; }
        return;
      }
      const receipt = minedReceipt ?? (submittedHash
        ? await trackReceipt(provider, submittedHash, tx.from, {status:received})
        : await signPreview(provider, binding, tx, {revalidate:check, isCurrent:() => {
          guardApproval();
          tx._signingContext.guard?.();
          return network === "deployment" && box.isConnected && previewGeneration === walletGeneration && (!narrowFinalize || canFinalizeIdentity(tx.from)) && (!publicCaseDraw || publicJuryDrawSubject(tx.from));
        }, status:received}));
      minedReceipt = receipt;
      const preparedNext = intermediateStep && !approval?.stopped && tx._signingContext.prepareNext?.();
      const checkedReceipt = await api('signing-receipt', { from: tx.from, intent: tx.intent, ...(tx.fundingIntent ? { fundingIntent: tx.fundingIntent } : {}), hash: receipt.transactionHash })
        .catch(error => { error.receiptUnverified = true; throw error; });
      // accept a divergent step receipt only when hash, intent kind, scope, case id, expected and observed
      // values all match the reviewed intent; reject anything untrusted or non-success as unverified.
      const validateDivergence = (intent, walletHash, checked) => {
        if (checked?.status !== 'divergent') return null;
        if (typeof checked.hash !== 'string' || checked.hash.toLowerCase() !== walletHash.toLowerCase()) return null;
        const d = checked.divergence;
        if (!d || typeof d !== 'object') return null;
        if (intent?.kind === 'court.passPhase') {
          const expected = intent.phase === '0' ? 1 : intent.phase === '1' ? 2 : intent.phase === '2' ? 0 : -1;
          if (expected < 0 || d.scope !== 'phase' || d.coreId !== undefined || d.expected !== expected) return null;
          if (!Number.isInteger(d.observed) || d.observed < 0 || d.observed > 2 || d.observed === expected) return null;
          return d;
        }
        if (['case.openAppeal', 'case.closeAppeal', 'case.startVoting'].includes(intent?.kind)) {
          const expected = intent.kind === 'case.startVoting' ? 2 : intent.kind === 'case.openAppeal' ? 3 : 4;
          if (d.scope !== 'period' || typeof intent.coreId !== 'string' || typeof d.coreId !== 'string' || d.coreId !== intent.coreId || d.expected !== expected) return null;
          if (!Number.isInteger(d.observed) || d.observed < 0 || d.observed > 4 || d.observed === expected) return null;
          return d;
        }
        return null;
      };
      const divergence = !narrowFinalize && !cancelFlow && !requestLinkFlow && !requestSequence
        ? validateDivergence(tx.intent, receipt.transactionHash, checkedReceipt) : null;
      const verifiedSuccess = checkedReceipt?.status === 'success'
        && typeof checkedReceipt.hash === 'string'
        && checkedReceipt.hash.toLowerCase() === receipt.transactionHash.toLowerCase();
      if (narrowFinalize && !verifiedSuccess) {
        throw Object.assign(Error('The receipt could not verify this verification.'), {receiptUnverified:true});
      }
      if (cancelFlow && !verifiedSuccess) {
        throw Error('The receipt could not verify this cancellation.');
      }
      // Request links use the same receipt contract: a 200 counts only if it reports success for the hash the wallet sent.
      if (requestLinkFlow && !verifiedSuccess) {
        throw Object.assign(Error('The receipt did not match this transaction.'), {receiptUnverified:true});
      }
      if (!verifiedSuccess && !divergence) {
        throw Object.assign(Error('The receipt could not verify this transaction. Do not approve it again; check your wallet activity first.'), {receiptUnverified:true});
      }
      if (requestSequence && !intermediateStep && !/^\d+$/.test(checkedReceipt.proposalId || '')) throw Error('The receipt did not identify the new proposal.');
      const currentStep = target.querySelector('.proposal-sequence [aria-current=step]');
      if (divergence) {
        box.dataset.hash = checkedReceipt.hash;
        const receiptLink = () => {
          const link = document.createElement('a');
          link.textContent = 'Transaction receipt';
          link.href = 'data:application/json,' + encodeURIComponent(JSON.stringify(checkedReceipt, null, 2));
          link.download = checkedReceipt.hash + '.json';
          return link;
        };
        if (currentStep) {
          currentStep.dataset.hash = checkedReceipt.hash;
          currentStep.removeAttribute('aria-current');
          if (currentStep.querySelector('small')) currentStep.querySelector('small').textContent = 'Different step';
          if (!currentStep.querySelector('a[download]')) currentStep.append(receiptLink());
          linkStep(currentStep);
        } else if (!body.querySelector('a[download]')) {
          body.append(receiptLink());
        }
      } else {
        markStepDone(currentStep, checkedReceipt);
      }
      if (supportFlow) {
        title.textContent = description === 'Remove all support' ? 'Support removed' : description.startsWith('Lower') ? 'Support lowered' : firstDone ? 'Support moved' : 'Support added';
      }
      if (journeyFlow && !divergence) target.dataset.phase = 'done';
      if (privateKeeper) { target.querySelector('.keeper-allowed')?.remove(); if (!intermediateStep) { const count = target.querySelector('.confirmation-count'), steps = target.querySelectorAll('.proposal-sequence li').length; if (count) count.textContent = divergence ? 'Different step recorded' : steps + (steps === 1 ? ' step complete' : ' steps complete'); } }
      if (narrowFinalize) {
        header.textContent = "Confirming verification";
        progress("Receipt confirmed. Updating verification status…");
      } else if (divergence) {
        const approved = tx.intent.kind === 'case.openAppeal' ? 'opening appeals'
          : tx.intent.kind === 'case.closeAppeal' ? 'closing appeals'
          : tx.intent.kind === 'case.startVoting' ? 'starting voting'
          : divergence.expected === 1 ? 'advancing the court to generating'
          : divergence.expected === 2 ? 'advancing the court to drawing' : 'reopening staking';
        const observed = divergence.scope === 'phase'
          ? { 0: 'staking', 1: 'generating', 2: 'drawing' }[divergence.observed]
          : { 0: 'evidence', 1: 'commit', 2: 'voting', 3: 'appeals', 4: 'execution' }[divergence.observed];
        const subject = divergence.scope === 'phase' ? 'court' : 'case';
        progress(`You approved ${approved}. The receipt shows ${observed} instead. Refresh for the latest ${subject} status. Don’t send again.`, true);
        cancel.hidden = false;
        header.textContent = "Different step recorded";
        box.dataset.complete = '';
        cancel.textContent = "Close";
        cancel.disabled = true;
      } else {
        const autoResolve = tx.intent?.kind === 'case.deliverRuling' ? checkedReceipt?.agreementAutoResolve : null;
        progress(autoResolve?.status === 'resolved'
          ? 'Ruling delivered and Agreement challenge resolved automatically.'
          : autoResolve?.status === 'failed'
            ? 'Ruling delivered. Automatic Agreement resolution did not complete — use Resolve Agreement challenge to finish.'
            : 'Your transaction is complete.');
        if (currentStep?.querySelector("small")) currentStep.querySelector("small").textContent = "Done";
        linkStep(currentStep);
        cancel.hidden = false;
        header.textContent = "Transaction confirmed";
        box.dataset.complete = '';
        cancel.textContent = "Done";
        cancel.disabled = true;
      }
      if (journeyFlow && !intermediateStep && !divergence) { const caption = target.querySelector('.signing-caption'); if (caption) caption.textContent = keeperReview?.caption ? 'What you confirmed' : 'What changed'; }
      // on the private fork a confirmed Keeper stake or apply request is not proof the stake changed (it may wait for the draw, and a waiting
      // change can fail when applied). Say what was requested, stay conditional, and only name the stake the refreshed standing actually shows.
      const keeperOutcome = privateKeeper && !intermediateStep && !narrowFinalize && !divergence && ['keeper.stake', 'keeper.applyQueued', 'court.passPhase'].includes(tx.intent?.kind) ? tx.intent.kind : '';
      if (keeperOutcome) {
        const caption = target.querySelector('.signing-caption'); if (caption) caption.textContent = 'What you asked for';
        state.dataset.heading = 'Your request is confirmed';
        state.textContent = keeperOutcome === 'court.passPhase' ? 'No stake has changed. Check your Keeper standing to see whether staking is open.' : keeperOutcome === 'keeper.stake'
          ? 'Your stake may not have changed yet. If a draw is under way, your previous stake can still be drawn, nothing has returned to your wallet, and someone must make the change after the draw ends. Check your Keeper standing.'
          : 'A waiting change can still fail when it is applied. Check your Keeper standing for your current stake.';
        if (!target.querySelector('.signing-keeper-standing')) {
          const link = document.createElement('a'); link.className = 'signing-all-support signing-keeper-standing'; link.href = '#/disputes#keeper-standing'; link.textContent = 'See your Keeper standing';
          link.onclick = () => { dismissSigningPanel(target); target.hidden = true; };
          cancel.after(link);
        }
      }
      if (supportFlow && !intermediateStep) {
        target.querySelectorAll('.journey-signing-body>p.note').forEach(note => note.hidden = true);
        const support = tx._signingContext?.response?.support, proposalId = String(tx.intent?.proposalId ?? '');
        const amount = support && /^\d+$/.test(String(support.accountAfterRaw)) ? formatAmount(support.accountAfterRaw, support.token).text : '';
        const abstain = proposalId === '1', params = lastRead.get(`${network}:${proposalId}`)?.d?.convictionParameters;
        const period = supportBuildTime(params?.decay, params?.base);
        const free = 'Your tokens are still in your wallet and free to use elsewhere.';
        if (tx.intent?.kind === 'conviction.stake') {
          state.dataset.heading = !amount || amount === 'Unavailable' ? 'The change is confirmed' : abstain ? `Your Abstain is now ${amount}` : `You now support this with ${amount}`;
          state.textContent = `${abstain ? '' : `It starts counting now and builds ${period ? `over ${period}` : 'the longer it stays'}. `}Your tokens are still in your wallet, and you can lower or withdraw this at any time.`;
        } else if (description === 'Remove all support') {
          state.dataset.heading = abstain ? 'You no longer abstain' : 'You no longer support this';
          state.textContent = abstain ? free : `${free} What your support built up fades gradually.`;
        } else {
          state.dataset.heading = !amount || amount === 'Unavailable' ? 'The change is confirmed' : abstain ? `Your Abstain is now ${amount}` : `Your support here is now ${amount}`;
          state.textContent = abstain ? free : `${free} What your support built up fades gradually.`;
        }
        if (!tx._signingContext.guard && /^#\/proposal\//.test(route)) {
          cancel.textContent = abstain ? 'Back to Abstain' : 'Back to the proposal';
          cancel.classList.add('btn-primary');
          const all = document.createElement('a'); all.className = 'signing-all-support'; all.href = '#/my-support'; all.textContent = 'See all my support';
          all.onclick = () => { dismissSigningPanel(target); target.hidden = true; };
          cancel.after(all);
        }
      }
      if (!intermediateStep && !divergence && (!journeyFlow || (target.dataset.sourceId || target.id) === 'ballot-result')) { const count = target.querySelector('.confirmation-count'); if (count) { const total = target.querySelectorAll('.proposal-sequence li').length; count.textContent = `${total} ${total === 1 ? 'step' : 'steps'} complete`; } }
      button.remove();
      const walletChanged = requestSequence && intermediateStep && previewGeneration !== walletGeneration;
      const continuing = !divergence && intermediateStep && !walletChanged && !approval?.stopped && location.hash === route && network === selectedNetwork && target.isConnected;
      if (continuing) {
        target.dataset.continuing = 'true';
        progress('Step confirmed. Preparing the next step…');
        if (currentStep?.querySelector('small')) currentStep.querySelector('small').textContent = 'Done';
        linkStep(currentStep);
        if (canStopRequest && approval) {
          cancel.textContent = 'Stop remaining steps';
          cancel.disabled = false;
        } else cancel.hidden = !requestSequence;
        if (!requestSequence) {
          const retryNext = document.createElement('button'); retryNext.type = 'button'; retryNext.className = 'btn btn-quiet'; retryNext.textContent = 'Retry next step';
          retryNext.onclick = async () => { retryNext.disabled = true; try { await rebuild(); } catch (error) { progress(displayError(error), true); } finally { retryNext.disabled = false; } };
          body.append(retryNext);
        }
      }
      if (approval?.stopped) progress(stoppedCopy);
      else if (walletChanged) {
        if (approval) approval.stopped = true;
        progress(requestWalletChange(), true);
      }
      if (location.hash !== route || network !== selectedNetwork) { cancel.disabled = false; return; }
      let refreshedState;
      try { if (!cancelFlow && !tx._signingContext.guard) refreshedState = await refreshTransactionCards(intermediateStep); }
      catch {
        if (narrowFinalize) {
          header.textContent = "Status check needed";
          cancel.hidden = false; cancel.textContent = "Close"; cancel.disabled = false;
          progress('Receipt confirmed, but the updated verification status could not be loaded yet. Refresh the page to check.', true);
          return;
        }
        if (!intermediateStep && !divergence) progress('Confirmed. The page could not be updated; refresh it after closing.', true);
      }
      if (narrowFinalize) {
        if (refreshedState !== 'verified') {
          header.textContent = "Status check needed";
          cancel.hidden = false; cancel.textContent = "Close"; cancel.disabled = false;
          progress('Receipt confirmed, but your profile does not show Verified member yet. Refresh the page to check.', true);
          return;
        }
        if (currentStep?.querySelector("small")) currentStep.querySelector("small").textContent = "Done";
        header.textContent = "Transaction confirmed";
        box.dataset.complete = '';
        cancel.hidden = false; cancel.textContent = "Done"; cancel.disabled = true;
        progress("Your transaction is complete.");
      }
      if (keeperOutcome && target.isConnected && state.dataset.heading === 'Your request is confirmed') {
        // Not awaited: the standing read never delays dismissal or the accepted receipt. Its result is used only if this same completed panel, route, network and wallet are still current.
        const pending = state.textContent, same = value => String(value ?? '').toLowerCase() === String(tx.from).toLowerCase();
        void (async () => {
          const group = await api(`keeper?account=${encodeURIComponent(tx.from)}`), standing = group?.standing, queued = standing?.queuedStakeRaw;
          if (!target.isConnected || !box.isConnected || location.hash !== route || network !== selectedNetwork || !same(account) || state.dataset.heading !== 'Your request is confirmed' || state.textContent !== pending) return;
          if (keeperOutcome === 'court.passPhase') {
            if (group?.stakingOpen !== true) return;
            state.dataset.heading = 'Staking is open again for the court';
            state.textContent = /^[1-9]\d*$/.test(String(group.waitingChanges)) ? 'No stake has changed. A waiting change can now be applied from your Keeper standing, as a separate action.' : 'No stake has changed.';
            return;
          }
          if (!standing || !/^\d+$/.test(String(standing.stakeRaw)) || !Array.isArray(queued)) return;
          const fmt = raw => formatExactAmount(String(raw), group.token).text, now = BigInt(standing.stakeRaw);
          if (keeperOutcome === 'keeper.stake') {
            const want = BigInt(tx.intent.target);
            if (queued.length && BigInt(queued.at(-1)) === want && now !== want) {
              state.dataset.heading = `Your change to ${fmt(want)} is waiting`;
              state.textContent = want < now
                ? `Your Keeper stake is still ${fmt(now)} and can still be drawn. Nothing has returned to your wallet. After the draw ends, someone must make the change; you can do it from your Keeper standing.`
                : `Your Keeper stake is still ${fmt(now)}. The increase counts only once someone makes the change after the draw ends; you can do it from your Keeper standing.`;
            } else if (!queued.length && now === want) {
              state.dataset.heading = `Your Keeper stake is now ${fmt(now)}`;
              state.textContent = 'This is what your Keeper standing shows now.';
            }
          } else if (queued.length) {
            state.dataset.heading = 'A change of yours is still waiting';
            state.textContent = `Your Keeper stake is still ${fmt(now)}. Check your Keeper standing.`;
          } else state.textContent = `Your Keeper standing now shows a stake of ${fmt(now)}. A waiting change can fail when it is applied, so check this is what you expected.`;
        })().catch(() => { /* The conditional wording stays. */ });
      }
      try { if (onConfirmed && !divergence) await onConfirmed(checkedReceipt, preparedNext); } finally { cancel.disabled = false; if (!intermediateStep) target.scrollTop = 0; }
    } catch (err) {
      if (!box.isConnected) return;
      if (requestSequence && !approval?.stopped) requestSequence.approval = undefined;
      const displayed = displayError(err);
      const rejected = /wallet request rejected/i.test(displayed);
      if (rejected) { target.dataset.rejected = 'true'; if (journeyFlow) title.textContent = 'Rejected in wallet'; }
      else if (journeyFlow && err.finished) title.textContent = supportFlow ? (tx.intent?.kind === 'conviction.stake' ? 'Support not added' : 'Support not withdrawn') : 'The change did not go through';
      const timedOut = /^Confirmation timed out\./.test(displayed);
      const unverified = (requestLinkFlow || (!narrowFinalize && tx.deployment === 'test-dao-fork' && tx.chainId === 31337)) && submittedHash && !batchId && !err.finished && (err.receiptUnverified || timedOut);
      if (unverified) { target.dataset.unverified = 'true'; target.querySelector('.keeper-allowed')?.remove(); }
      // Specific server refusals keep their own words; only the generic outage/refusal answer and the timeout are replaced.
      const reason = rejected ? 'You declined the request in your wallet. Nothing was sent. You can try again.'
        : unverified && (timedOut || err.code === 'unavailable') ? `Your wallet sent this transaction, but ${timedOut ? 'it is not confirmed yet' : 'Honey could not verify its receipt, so it may not have done what you approved'}. Do not approve it again. Check your wallet’s activity, then check confirmation again.`
        : displayed;
      const step = target.querySelector('.proposal-sequence [aria-current=step]');
      if (step && !(batchId && err.finished)) step.dataset.state = transitionStep({state:step.dataset.state}, 'failed', {error:reason}).state;
      if (batchId && err.finished) {
        const unconfirmed = [...target.querySelectorAll('.proposal-sequence li:not([data-state=done]):not([data-state=satisfied])')].slice(0,tx.calls.length);
        for (const row of unconfirmed) {
          row.dataset.state = 'unconfirmed';
          const text = row.querySelector('small'); if (text) text.textContent = 'Unconfirmed';
        }
        header.textContent = 'Transaction needs attention';
        const recover = tx._signingContext.recordUnconfirmed;
        if (recover) {
          recover({status:err.batchStatus});
          progress('Some steps are unconfirmed. Check the chain to review what is still needed.',true);
          button.textContent = 'Check remaining steps';
          button.onclick = async () => { delete box.dataset.submitted; button.disabled = false; try { await rebuild(); } catch (error) { progress(displayError(error),true); } };
        } else {
          progress('The wallet could not confirm whether the action finished. Check your wallet, then retry the confirmation check.',true);
          button.textContent = 'Check confirmation again';
        }
        button.hidden = false;
        button.disabled = false;
        return;
      }
      if (journeyFlow && err.finished && /^This transaction failed\./.test(displayed)) {
        const caption = target.querySelector('.signing-caption'); if (caption) caption.hidden = true;
        target.querySelectorAll('.support-preview,.journey-signing-body>p.note').forEach(preview => preview.hidden = true);
      }
      if (err.finished) { submittedHash = null; delete box.dataset.submitted;  }
      header.textContent = "Transaction needs attention";
      progress(reason, reason !== stoppedCopy);
      if (unverified) { const small = caseSentRow(); if (small) { small.textContent = 'Sent · not verified'; const count = target.querySelector('.confirmation-count'); if (count) count.textContent = 'Already sent from your wallet · no new request'; } }
      // A decline sent nothing: bring its reason into view above the sticky retry (scroll-padding keeps it clear); never resend.
      if (rejected) requestAnimationFrame(() => { if (state.isConnected) state.scrollIntoView({block:'nearest'}); });
      target.querySelector('.request-no-repeat')?.remove();
      if (unverified && !/Do not approve it again\./.test(reason)) {
        // A specific refusal keeps its own words; the no-repeat warning sits right under it.
        const warning = document.createElement('p');
        warning.className = 'note request-no-repeat';
        warning.textContent = 'Your wallet already sent this transaction. Do not approve it again. Check your wallet’s activity, then check confirmation again.';
        state.after(warning);
      }
      if (unverified) state.scrollIntoView?.({block:'nearest'});
      if (requestSequence) {
        cancel.disabled = false;
        cancel.textContent = 'Close';
      }
      if (journeyFlow) cancel.textContent = 'Close';
      if (supportFlow && err.finished && /^This transaction failed\./.test(displayed)) {
        const form = main.querySelector('#support-form');
        const still = form && form.dataset.proposalId === String(tx.intent?.proposalId ?? '') && /^\d+$/.test(form.dataset.current || '') ? formatAmount(form.dataset.current, {decimals:Number(form.dataset.decimals),symbol:form.dataset.symbol}).text : '';
        state.textContent = `Nothing has changed. ${still && still !== 'Unavailable' ? `Your support here is still ${still} and your` : 'Your'} tokens are in your wallet. You can try again.`;
      }
      if (!submittedHash && (err.message === STALE_REFUSAL || previewGeneration !== walletGeneration)) {
        box.markStale(err.walletConnectEnded ? reason : undefined, err.message === STALE_REFUSAL ? requestWalletChange() : reason);
      }
      else if (requestLinkFlow && !submittedHash && !batchId && displayed === 'This request link has expired.') {
        // Expired before anything was sent: hold, as on entry. Retrying cannot succeed; nothing was sent.
        button.hidden = true;
        target.querySelector('.request-notice')?.remove();
        tx._signingContext?.showRequestNotice?.(target);
        cancel.hidden = false; cancel.disabled = false; cancel.textContent = 'Close';
      }
      else {
        button.hidden = false;
        button.disabled = false;
        button.textContent = submittedHash || batchId ? "Check confirmation again" : "Try again";
        button.disabled = batchResponseUnknown;
        if (requestSequence && !submittedHash && !batchId && !batchResponseUnknown) {
          button.textContent = 'Review remaining steps';
          button.onclick = () => rebuild();
        }
        cancel.hidden = false;
        if (/^Switch your wallet/.test(reason)) {
          refresh.textContent = tx.chainId === 100 ? "Switch to Gnosis" : "Switch to the configured network";
          refresh.hidden = false;
          refresh.onclick = async () => {
            try { await switchNetwork(provider, originalBinding); await rebuild(); }
            catch (error) { progress(displayError(error), true); }
          };
        }
      }
    }
  };
}
const failure = (err) => {
  main.innerHTML = `<div class="head"><div><h1>Unable to load</h1><p>${e(displayError(err))}</p><a class="textlink" href="#/">Return to proposals</a></div></div>`;
};
const lastRead = new Map();
let generation = 0,
  list = [];
function heading(title, sub, action = '') {
  return `<div class="head"><div><h1>${e(title)}</h1><p>${e(sub)}</p></div>${action}</div>`;
}
function titleFor(id) {
  return list.find((x) => x.id === id)?.title || `Proposal #${id}`;
}
const shareLabel = value => `${(value * 100).toFixed(1)}%`;
const barPosition = value => Math.max(0, Math.min(100, value * 100));
// An open proposal whose dispute ended against it. The proposal read holds both records, and neither is overridden: every place that names the
// proposal's state on its page uses this one test, so the kicker, the status and the feed row cannot tell different stories.
const recordsConflict = d => d?.data?.status === 'Active' && d?.court?.challengeState === 'Accepted';
function proposalStatus(p, d, fallback) {
  if (fallback === 'Challenged' || d?.court?.challengeState === 'Disputed') return ['Challenged', 'Challenged'];
  if (p?.status === 'Paused') return ['Challenged', 'Paused'];
  if (p?.status === 'Active' || fallback === 'Active') {
    if (signaling(p)) return ['Open', 'Active'];
    return d?.display?.outcome === 'passed' ? ['Passed', 'Passed'] : ['Open', 'Active'];
  }
  if (p?.status === 'Executed') return ['Carried out', 'Executed'];
  return [p?.status || fallback, p?.status || fallback];
}
// Proposal page presentation for the staking journey. Figures come from the proposal read; nothing here is invented.
const wholeAmount = value => /^\d+$/.test(String(value ?? ''));
const shortDate = seconds => { if (!wholeAmount(seconds) || Number(seconds) >= 8640000000000) return null; const date = new Date(Number(seconds) * 1000); return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('en-GB', {timeZone:'UTC', day:'numeric', month:'short'}).format(date) : null; };
const passEstimate = blocks => { if (blocks == null) return ''; if (blocks * 5 < 43200) return 'less than a day'; const days = Math.max(1, Math.round(blocks * 5 / 86400)); return `about ${days} ${days === 1 ? 'day' : 'days'}`; };
const friendlyDay = new Intl.DateTimeFormat('en-GB', {timeZone:'UTC', weekday:'short', day:'numeric', month:'short'});
const friendlyClock = new Intl.DateTimeFormat('en-GB', {timeZone:'UTC', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
function friendlyDate(date, includeTime = false) {
  if (!Number.isFinite(date.getTime())) return null;
  const day = friendlyDay.format(date).replace(',', '');
  return includeTime ? `${day}, ${friendlyClock.format(date)}` : day;
}
const journeyCallout = (tone, title, body, extra = '') => `<div class="cv-outcome t-${tone}"><b>${e(title)}</b>${body ? `<p>${e(body)}</p>` : ''}${extra}</div>`;
const journeyStat = (label, value, note = '') => `<div><span>${e(label)}</span><b>${e(value)}</b>${note ? `<small>${e(note)}</small>` : ''}</div>`;
const journeyRows = rows => `<div class="support-rows">${rows.map(([label, value]) => `<div><span>${e(label)}</span><b>${e(value)}</b></div>`).join('')}</div>`;
const journeyPill = label => `<span class="pill journey-pill ${({Open:'t-blue', 'Always open':'t-blue', Passed:'t-green', 'Carried out':'t-green', Challenged:'t-amber', Cancelled:'t-rose'})[label] || 't-neutral'}">${e(label)}</span>`;
const journeyCrumbs = '<nav class="crumbs journey-crumbs"><a href="#/">← Proposals</a></nav>';
const neededSupport = d => d?.display ? neededSupportRaw({stakedTokens:d.data?.stakedTokens, extraSupportNeeded:d.display.extraSupportNeeded, neededShare:d.display.neededShare, effectiveSupplyRaw:d.convictionParameters?.effectiveSupplyRaw}) : null;
const stopsShort = (shortfall, needed) => shortfall !== null && needed !== null && shortfall * 10n <= needed ? 'just short' : 'short';
function journeyStats(d, pending = '') {
  const p = d?.data || {}, params = d?.convictionParameters, signal = signaling(p), abstain = !!p.reservedAbstain, closed = ['Executed','Cancelled'].includes(p.status);
  const poolToken = d?.tokens?.pool, poolKnown = params?.requestToken && poolToken?.address && params.requestToken.toLowerCase() === poolToken.address.toLowerCase() && wholeAmount(params.poolBalanceRaw);
  const requested = formatAmount(p.requestedAmount, d?.tokens?.requested).text;
  const poolShare = !signal && !p.stableRequestAmount && poolKnown && wholeAmount(p.requestedAmount) && BigInt(params.poolBalanceRaw) > 0n ? `${Number((Number(BigInt(p.requestedAmount) * 1000n / BigInt(params.poolBalanceRaw)) / 10).toFixed(1))}% of the common pool` : '';
  // While a proposal is read again, the request from the last read stays: it is fixed when the proposal is created.
  if (pending) return `<div class="proposal-stats">${!d?.data || abstain || signal || requested === 'Unavailable' ? journeyStat('Requested', '–', pending) : journeyStat('Requested', requested, poolShare)}${['Support behind it','Needed to pass','Common pool'].map(label => journeyStat(label, '–', pending)).join('')}</div>`;
  const poolText = poolKnown ? formatAmount(params.poolBalanceRaw, poolToken).text : 'Unavailable';
  const count = d.supporterCount, members = !Number.isSafeInteger(count) ? '' : count === 0 ? 'from no members yet' : `from ${count} ${count === 1 ? 'member' : 'members'}${abstain ? ' today' : ''}`;
  const needed = neededSupport(d), period = supportBuildTime(params?.decay, params?.base);
  const level = abstain || signal ? ['No level',''] : closed ? ['No longer applies',''] : d.display?.outcome === 'overLimit' ? ['No level',''] : needed === null ? ['Unavailable',''] : [formatAmount(String(needed), d.tokens?.support).text, period ? `held for ${period}` : ''];
  return `<div class="proposal-stats">${journeyStat('Requested', abstain || signal ? 'Nothing' : requested, poolShare)}${journeyStat('Support behind it', formatAmount(p.stakedTokens, d.tokens?.support).text, members)}${journeyStat('Needed to pass', ...level)}${journeyStat('Common pool', poolText, poolKnown && p.status === 'Executed' ? 'after paying' : '')}</div>`;
}
function journeyOutcome(d, m) {
  const p = d.data || {}, token = d.tokens?.support, params = d.convictionParameters, change = m.change || null;
  const text = raw => formatAmount(String(raw), token).text;
  const requested = formatAmount(p.requestedAmount, d.tokens?.requested).text;
  const recipient = p.beneficiary && p.submitter && String(p.beneficiary).toLowerCase() !== String(p.submitter).toLowerCase() ? 'beneficiary' : 'proposer';
  const eta = passEstimate(m.blocksToPass), needed = neededSupport(d);
  if (p.status === 'Executed') return journeyCallout('green', 'Carried out', requested === 'Unavailable' ? '' : `${requested} went to the ${recipient}.`);
  if (p.status === 'Cancelled') return journeyCallout('rose', 'Cancelled');
  if (m.outcome === 'paused') {
    const date = d.challengeOpenedAt && friendlyDate(new Date(d.challengeOpenedAt));
    return journeyCallout('amber', date ? `Paused since the challenge on ${date}` : 'Paused while a dispute is settled');
  }
  if (m.outcome === 'signalling') return journeyCallout('blue', 'Open for signaling support');
  if (m.outcome === 'overLimit') {
    const ratio = params && wholeAmount(params.maxRatio) && wholeAmount(params.base) && BigInt(params.base) > 0n ? Number(params.maxRatio) / Number(params.base) * 100 : null;
    return journeyCallout('rose', "Can't pass: the request is above the pool limit", ratio === null ? '' : `Requests must be below ${Number(ratio.toFixed(2))}% of the common pool.`);
  }
  if (m.outcome === 'passed') return journeyCallout('green', 'Passed. Ready to be carried out', `Carrying it out pays ${requested === 'Unavailable' ? 'the requested amount' : requested} to the ${recipient}.`, p.status === 'Active' && !signaling(p) && !p.reservedAbstain ? '<form id="execute-form"></form><div id="execute-result" role="status"></div>' : '');
  const pass = eta ? `may pass in ${eta}` : 'may pass';
  if (change) {
    const shortfall = change.shortfallRaw === null ? '' : `About ${text(change.shortfallRaw)} more would be needed.`;
    const lead = change.kind === 'remove' ? 'Without your support' : change.hadSupport || change.kind !== 'add' ? `At ${change.next}` : `With your ${change.delta}`;
    if (m.outcome === 'mayPass') return journeyCallout('blue', `${lead} this ${pass}`);
    if (change.nobody) return journeyCallout('blue', 'Your support would be the first', shortfall);
    const stops = stopsShort(change.shortfallRaw, needed);
    return journeyCallout(change.kind === 'add' ? 'blue' : 'amber', `${lead} this would stop ${stops}`, shortfall);
  }
  if (m.outcome === 'mayPass') return journeyCallout('green', `May pass${eta ? ` in ${eta}` : ''} at current support`);
  if (m.outcome === 'wontPass') {
    const extra = wholeAmount(m.extraSupportNeeded) && BigInt(m.extraSupportNeeded) > 0n ? BigInt(m.extraSupportNeeded) : null;
    const title = /^0+$/.test(String(p.stakedTokens ?? '')) ? 'Nobody supports this yet' : `As it stands, support stops ${stopsShort(extra, needed)}`;
    return journeyCallout('blue', title, extra === null ? '' : `About ${text(extra)} more is needed.`);
  }
  return '';
}
// SVG geometry keeps these measurements visible under the app's style policy.
const journeyMeterRect = (key, start, width) => `<rect class="cv-${key}" x="${start}" width="${width}" height="10"></rect>`;
function journeyTrack(description, fills, threshold = null) {
  const marker = threshold === null ? '' : `<svg class="cv-pointer" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true"><line class="cv-needle" x1="${threshold}" x2="${threshold}" y1="1" y2="19" vector-effect="non-scaling-stroke"></line></svg>`;
  return `<div class="cv-track" role="img" aria-label="${e(description)}"><svg class="cv-fill" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">${fills}</svg>${marker}</div>`;
}
function journeyMeter(d, m) {
  const p = d.data || {}, token = d.tokens?.support, change = m.change || null;
  const scale = value => barPosition(value / 0.06);
  const own = wholeAmount(d.accountStakeRaw) ? BigInt(d.accountStakeRaw) : 0n;
  const settled = m.forecastShare === null || m.forecastShare === undefined || m.outcome === 'passed';
  const changed = !!change?.hadSupport, mine = changed || (!change && own > 0n && m.yoursShare != null);
  const othersShare = mine ? Math.max(0, m.currentShare - (m.yoursShare ?? 0)) : m.currentShare;
  const yoursShare = changed ? change.nextShare : mine ? m.yoursShare : 0;
  const shown = changed ? othersShare + yoursShare : m.currentShare;
  const adds = change && !changed ? Math.max(0, m.projectedShare || 0) : 0;
  const building = settled ? 0 : Math.max(0, m.forecastShare - shown - adds);
  const needs = m.neededShare === null || m.neededShare === undefined ? null : shareLabel(m.neededShare);
  const tense = changed ? 'would be behind this proposal after your change.' : null;
  const sentence = p.status === 'Executed' ? 'was behind this proposal when it passed.'
    : p.status === 'Cancelled' ? 'was behind this proposal when it was cancelled.'
    : tense || 'is behind this proposal so far.';
  const yoursLabel = changed ? change.next : formatAmount(String(own), token).text;
  const parts = [['others', othersShare, mine ? `Others' support ${shareLabel(othersShare)}` : `Support so far ${shareLabel(othersShare)}`, true],
    ['yours', yoursShare, `Your ${yoursLabel} ${shareLabel(yoursShare)}`, mine && !(changed && change.nextShare === 0)],
    ['forecast', building, `Still building ${shareLabel(building)}`, !settled],
    ['projected', adds, `Your ${change?.delta} adds ${shareLabel(adds)}`, adds > 0]].filter(part => part[3]);
  let edge = 0;
  const fills = parts.map(([key, share]) => {
    const start = scale(edge);
    edge += share;
    return journeyMeterRect(key, start, Math.max(0, scale(edge) - start));
  }).join('');
  const threshold = m.neededShare != null && m.neededShare <= 0.06 ? scale(m.neededShare) : null;
  const description = `${shareLabel(shown)} of all possible support ${sentence}${needs ? ` Needed to pass: ${needs}.` : ''}`;
  const legend = `${parts.map(([key,, label]) => `<span><i class="cv-key ${key}"></i>${e(label)}</span>`).join('')}${needs ? `<span><i class="cv-key threshold"></i>Needed to pass ${needs}</span>` : ''}`;
  return `<div class="cv-display ${change ? 'projected' : ''} ${e(m.outcome)} ${e(String(p.status || '').toLowerCase())}"><div class="status-top"><span class="pct">${shareLabel(shown)}</span><span class="of">of all possible support ${e(sentence)}</span></div>${journeyTrack(description, fills, threshold)}<div class="cv-scale"><span>0%</span><span>6%</span></div><div class="cv-legend">${legend}</div>${journeyOutcome(d, m)}</div>`;
}
function convictionView(d) {
  if (!d?.display || d.display.currentShare == null) return '';
  return journeyMeter(d, d.display);
}
let creationReceipt;
function newProposal(kind, request, editedProposal) {
  const types = `<div class="proposal-types"${kind && !request && !editedProposal ? ' hidden' : ''} role="radiogroup" aria-label="Proposal type">
    <label><input type="radio" name="kind" value="signaling" ${kind !== 'funding' ? 'checked' : ''}><b>Signaling</b><small>Ask for support without requesting funds</small></label>
    <label><input type="radio" name="kind" value="funding" ${kind === 'funding' ? 'checked' : ''}><b>Funding</b><small>Request <span id="pool-symbol">funds</span> from the common pool</small></label>
  </div>`;
  const editor = `<label>Proposal text<select name="source">
    <option value="hosted">Write a proposal post</option><option value="external">Link an existing post</option>
  </select></label>
  <div id="hosted-editor">
    <label>Description<textarea name="description" rows="7" maxlength="${FORUM_TEXT_LIMIT}" required placeholder="Describe the proposal and why it matters."></textarea></label>
    <details><summary>Read formatted text</summary><div class="markdown-preview"></div></details>
    <small>Your draft is saved to this app.</small>
  </div>
  <label hidden>Existing post URL<input name="link" type="url" maxlength="512" disabled placeholder="https://…"></label>`;
  const funding = `<fieldset id="funding-fields" hidden disabled>
    <div class="pool-summary"><div id="pool-facts">Reading the common pool…</div><p class="note" id="pool-warning" role="status" hidden></p></div>
    <label>Requested amount<input name="amount" inputmode="decimal" placeholder="0.00" required></label>
    <label>Token<span id="token-value">Loading token…</span><select name="stable" hidden><option value="false">Loading token…</option><option value="true" disabled>Stable</option></select><small id="stable-availability"></small></label>
    <label>Beneficiary<input name="beneficiary" value="${walletConnected ? e(account) : ''}" required></label>
  </fieldset>`;
  const form = `<form class="form" id="new-proposal">
    <p class="notice" id="proposal-readiness" role="status">Checking proposal availability…</p>
    <fieldset disabled>${types}<label>Title<input name="title" maxlength="160" required></label>${editor}${funding}
      ${request ? '' : '<button class="btn btn-primary" aria-describedby="proposal-readiness">Create proposal</button>'}
    </fieldset>
    ${request ? '<button class="btn btn-primary" data-review-request>Review in Honey</button>' : ''}
  </form><div id="new-proposal-result" role="status"></div>`;
  return `<nav class="crumbs"><a href="#/">Proposals</a> › New proposal</nav>
    ${heading(kind === 'funding' ? 'Funding proposal' : kind === 'signaling' ? 'Signaling proposal' : 'New proposal','')}
    <div class="d-grid${request ? ' proposal-page-request' : ''}"><div class="col">${card('Proposal',form)}</div>
    <aside class="rail">${panel('Agreement','<p class="note">Creating a proposal requires accepting the Agreement and locking a refundable deposit.</p>')}</aside></div>`;
}
function proposalSequenceChange(reviewed, rebuilt, label) {
  if (reviewed.length !== rebuilt.length) return 'The number of remaining steps changed.';
  for (const [index, before] of reviewed.entries()) {
    const after = rebuilt[index];
    if (before.kind !== after.kind) return `A remaining step changed from “${label(before)}” to “${label(after)}”.`;
    if (before.amount !== after.amount) return `The amount changed. The updated step is “${label(after)}”.`;
    if (before.to?.toLowerCase() !== after.to?.toLowerCase()) return `The destination changed for “${label(after)}” to ${after.to}.`;
  }
  return '';
}

function wireNewProposal(postId, request, editedProposal) {
  const form = main.querySelector('#new-proposal'), output = main.querySelector('#new-proposal-result');
  let collateralToken, currentConfig, poolWarning;
  const readiness = form.querySelector('#proposal-readiness');
  const controls = form.querySelector('fieldset');
  const editor = form.querySelector('#hosted-editor');
  const preview = editor.querySelector('.markdown-preview');
  const updatePreview = () => { preview.innerHTML = safeMarkdown(form.elements.description.value,e); };
  form.elements.description.addEventListener('input', updatePreview);
  form.elements.source.onchange = () => {
    const external = form.elements.source.value === 'external';
    editor.hidden = form.elements.description.disabled = external;
    form.elements.link.parentElement.hidden = form.elements.link.disabled = !external;
    form.elements.link.required = external;
  };
  // Private Honey Dev cannot store hosted proposal posts: lead with the supported existing-post link.
  if (isPrivateHoneyDev()) {
    form.elements.source.value = 'external'; form.elements.source.onchange();
    form.elements.source.options[0].hidden = form.elements.source.options[0].disabled = true;
    form.elements.source.parentElement.hidden = true;
    // A member with no post yet needs somewhere to write it: link the discussion composer, whose post page offers “Turn into a proposal”.
    form.elements.link.insertAdjacentHTML('afterend', communityWrites
      ? '<small id="proposal-link-help">No post yet? <a class="textlink" href="#/forum/new" data-proposal-write>Write it as a discussion</a> first, then choose “Turn into a proposal” on it. Or paste a link to an existing post.</small>'
      : '<small id="proposal-link-help">To propose your own discussion, open it in the Feed and choose “Turn into a proposal”. Or paste a link to an existing post.</small>');
  }
  if (postId) api(`forum?post=${encodeURIComponent(postId)}`).then(({rows}) => {
    const post = rows?.[0];
    const sponsoredAgentPost = Boolean(post?.agent && typeof post.sponsor === 'string' && post.sponsor.toLowerCase() === account?.toLowerCase());
    if (!form.isConnected || !post || !walletConnected || post.deleted || (!sponsoredAgentPost && (post.agent || post.author.toLowerCase() !== account.toLowerCase()))) return;
    form.elements.title.value = post.title.slice(0,160);
    form.elements.source.value = 'external'; form.elements.source.onchange();
    form.elements.link.value = (publicOrigin ?? location.origin) + '/' + forumIdHref(postId);
    const help = form.querySelector('#proposal-link-help'); if (help) help.textContent = 'Linked to your discussion. The proposal will point to that post.';
  }).catch(() => {});
  if (request) {
    form.noValidate = true;
    form.elements.beneficiary.value = request.expectedAccount;
    request.symbol = currentConfig?.pool?.symbol;
  }
  const prefill = request?.params ?? editedProposal;
  if (prefill) {
    form.elements.title.value = prefill.title;
    form.elements.amount.value = prefill.amount;
    form.elements.source.value = 'external';
    form.elements.source.onchange();
    form.elements.link.value = prefill.link;
  }
  if (!prefill && !postId && !isPrivateHoneyDev() && sessionAccount && walletConnected) api('proposal-draft').then(({draft}) => {
    if (draft && form.isConnected && !form.elements.title.value && !form.elements.description.value && draft.author.toLowerCase() === account.toLowerCase()) {
      form.elements.title.value = draft.title;
      form.elements.description.value = draft.body;
      if (draft.funding) {
        form.elements.kind.value = 'funding';
        form.elements.amount.value = draft.funding.amount;
        form.elements.beneficiary.value = draft.funding.beneficiary;
        form.elements.stable.value = String(draft.funding.stable);
        form.elements.amount.dispatchEvent(new Event('change',{bubbles:true}));
        form.elements.amount.dispatchEvent(new Event('input',{bubbles:true}));
      }
      updatePreview();
    }
  }).catch(() => {});
  const fundingFields = form.querySelector('#funding-fields');
  const updateFunding = () => { fundingFields.hidden = fundingFields.disabled = form.elements.kind.value !== 'funding'; };
  form.addEventListener('change', updateFunding);
  if (prefill) updateFunding();
  const showConfig = config => {
    if (!form.isConnected) return;
    currentConfig = config;
    if (poolWarning) form.removeEventListener('input',poolWarning);
    collateralToken = config.token;
    form.querySelector('#pool-symbol').textContent = collateralToken.symbol;
    const pool = config.pool;
    const facts = form.querySelector('#pool-facts');
    if (pool) {
      const balance = formatAmount(pool.balance,pool), maximum = formatAmount(pool.maximum,pool);
      const digits = pool.maximum.padStart(pool.decimals+1,'0');
      const fraction = pool.decimals ? digits.slice(-pool.decimals).replace(/0+$/,'') : '';
      maximum.text = (pool.decimals ? digits.slice(0,-pool.decimals) : digits) + (fraction ? '.'+fraction : '') + ' '+pool.symbol;
      const percent = Number(pool.ratio) / Number(pool.base) * 100;
      const boundary = BigInt(pool.maximum)+1n;
      const unit = 10n ** BigInt(pool.decimals);
      const wholeLimit = BigInt(pool.balance)*BigInt(pool.ratio) === boundary*BigInt(pool.base) && boundary%unit === 0n;
      const limit = wholeLimit ? {text:'Under '+(boundary/unit).toLocaleString('en-US')+' '+pool.symbol,title:maximum.text} : maximum;
      facts.innerHTML = fields([['Common pool',balance],[`Request limit (${percent}%)`,limit]]) +
        (wholeLimit ? `<details><summary>Exact maximum</summary><p>${e(maximum.text)}</p></details>` : '');

      form.querySelector('#pool-symbol').textContent = pool.symbol;
      const warn = () => {
        const warning = form.querySelector('#pool-warning');
        const match = /^(\d{1,59})(?:\.(\d{1,18}))?$/.exec(form.elements.amount.value.trim());
        const raw = match && (match[2]?.length || 0) <= pool.decimals ? BigInt(match[1]+(match[2] || '').padEnd(pool.decimals,'0')) : null;
        warning.textContent = form.elements.stable.value === 'true' ? 'The pool limit is in '+pool.symbol+'. Stable requests depend on the oracle rate.' : raw !== null && raw > BigInt(pool.maximum) ? 'This request exceeds the current pool limit. It cannot pass unless the pool or its limit changes.' : '';
        warning.hidden = !warning.textContent;
      };
      poolWarning = warn;
      form.addEventListener('input',warn);
      warn();
    } else facts.textContent = 'The common pool balance and request limit are unavailable.';
    const select = form.elements.stable;
    select.options[0].textContent = collateralToken.symbol;
    select.options[1].disabled = !config.stableAvailable;
    select.hidden = !config.stableAvailable;
    const value = form.querySelector('#token-value');
    value.textContent = collateralToken.symbol;
    value.hidden = config.stableAvailable;
    form.querySelector('#stable-availability').textContent = config.stableAvailable ? '' : 'Stable requests are unavailable on this DAO.';
    const ready = config.creationStatus === 'ready';
    controls.disabled = Boolean(request) || !ready;
    readiness.hidden = ready;
    readiness.textContent = config.creationStatus === 'inactive' ? "Proposal creation opens once this DAO's Agreement is activated." : !ready ? 'Proposal creation is not available on this deployment yet.' : '';
  };
  const prepare = input => request ? request.preview('preview/proposal-create', input) : api('preview/proposal-create', input);
  let revision = 0, completedSteps = [], continuation, proposalRecovery;
  form.addEventListener('input', () => { revision++; completedSteps = []; if (!proposalRecovery) continuation = undefined; output.replaceChildren(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (request ? signingPending() || currentConfig?.creationStatus !== 'ready' : controls.disabled) return;
    const turn = ++revision, actor = account;
    let next = request ? continuation : undefined;
    try {
      request?.guard();
      if (!walletConnected || !signingAllowed) throw Error('Connect a wallet on the selected DAO before preparing a proposal.');
      if (!collateralToken) throw Error('Collateral token metadata is unavailable. Reload and try again.');
      const funding = form.elements.kind.value === 'funding';
      const input = {from:actor, title:form.elements.title.value.trim(), link:form.elements.link.value.trim(), amount:funding ? form.elements.amount.value.trim() : '0', stable:funding && form.elements.stable.value === 'true', beneficiary:funding ? form.elements.beneficiary.value.trim() : '0x' + '0'.repeat(40)};
      if (request) Object.assign(input, request.params, { title:request.params.title.trim(), beneficiary:funding ? actor : input.beneficiary });
      if (!input.title || input.title.length > 160) throw Error('Enter a title of 1–160 characters.');
      if (form.elements.source.value === 'external' && !proposalLink(input.link)) throw Error('Enter a valid HTTP, HTTPS or IPFS off-chain link.');
      if (!/^(0|[1-9]\d{0,58})(?:\.\d{1,18})?$/.test(input.amount)) throw Error('Enter a nonnegative amount with at most 18 decimal places.');
      if (funding && !/[1-9]/.test(input.amount)) throw Error('Enter a funding request greater than zero.');
      if (!/^0x[0-9a-f]{40}$/i.test(input.beneficiary)) throw Error('Enter a valid beneficiary wallet address.');
      next = continuation;
      continuation = undefined;
      if (next) input.link = next.link;
      else if (form.elements.source.value === 'hosted') {
        const draft = await api('write/proposal-post',{
          account:actor,title:input.title,body:form.elements.description.value,
          ...(funding ? {funding:{amount:input.amount,beneficiary:input.beneficiary,stable:input.stable}} : {})
        },output);
        input.link = draft.url;
        if (turn !== revision || !form.isConnected || account !== actor) return;
      }
      if (!completedSteps.length && !request) setStatusPending(output, 'Checking the Agreement and collateral…');
      const prepared = await next?.preview;
      if (request && prepared?.error) throw prepared.error;
      const result = (request ? prepared?.value : prepared) ?? await prepare(input);
      request?.guard();
      if (!form.isConnected || turn !== revision || actor !== account) return;
      if (request && result.step === 'refused') throw Error(result.message);
      if (result.step === 'refused') { output.textContent = result.message; if (proposalRecovery) { const status = transactionPanel.querySelector('.tx-status'); if (status) status.textContent = `Could not check the remaining steps. ${result.message}`; continuation = {link:input.link}; } return; }
      if (proposalRecovery) {
        const resolved = reconcileBatch(proposalRecovery.partial, proposalRecovery.calls, result.tx?.calls);
        if (resolved) for (const row of [...transactionPanel.querySelectorAll('.proposal-sequence li')].slice(0,resolved.satisfied)) {
          row.dataset.state = 'satisfied';
          const text = row.querySelector('small'); if (text) text.textContent = 'Satisfied on chain · receipt unavailable';
        }
        const status = transactionPanel.querySelector('.tx-status');
        if (status) { status.setAttribute('role','alert'); status.textContent = 'The chain cannot establish whether the proposal was created. Check your wallet, then retry the chain check.'; }
        continuation = {link:input.link};
        return;
      }
      output.replaceChildren();
      const collateral = document.createElement('div'); collateral.className = 'support-preview'; collateral.append(reviewRow('Proposal deposit', formatAmount(result.collateralRaw,collateralToken).text).row); output.append(collateral);
      if (result.reusedDeposit && completedSteps.length === 0) { const reused = document.createElement('p'); reused.textContent = 'Existing Agreement stake covers this deposit.'; output.append(reused); }
      if (BigInt(result.collateralRaw) > 0n) { const risk = document.createElement('p'); risk.className = 'signing-risk'; risk.textContent = 'The deposit is held while the proposal is open and may be lost if it is challenged and Keepers rule against it.'; output.append(risk); }
      const stepText = item => {
        if (item.kind === 'conviction.addProposal') return 'Request ' + input.amount + ' ' + (input.stable ? 'stable tokens' : currentConfig.pool?.symbol || 'tokens') + ' for ' + short(input.beneficiary);
        const amount = item.amount === undefined ? '' : formatExactAmount(item.amount,collateralToken).text;
        return ({'agreement.sign':'Accept the Agreement','token.approve': item.amount === '0' ? 'Clear the staking approval' : `Approve ${amount}`, 'agreement.approveAndStake':`Deposit ${amount}`, 'agreement.stakeCollateral':`Deposit ${amount}`, 'agreement.allowCollateralManager':`Allow the Agreement to use ${amount} as a deposit`, 'agreement.increaseCollateralAllowance':`Increase the Agreement deposit allowance by ${amount}`, 'conviction.addProposal':'Create funding proposal', 'conviction.addSignalingProposal':'Create signaling proposal'})[item.kind] || 'Create proposal';
      };
      const steps = [...completedSteps, ...result.sequence].map(item => ({kind:item.kind,amount:item.amount,label:stepText(item), receipt:item.receipt}));
      const selected = provider, reviewedGeneration = walletGeneration;
      const mode = !next && (request || selected !== unsupportedBatchProvider) && result.tx?.calls?.length > 1 &&
        await walletBatchMode(selected, actor, result.tx.chainId, {atomicOnly:Boolean(request)});
      const batch = request && result.tx?.calls?.length !== result.sequence.length ? false : mode;
      if (!form.isConnected || turn !== revision || actor !== account) return;
      request?.guard();
      if (request && (selected !== provider || reviewedGeneration !== walletGeneration)) throw Error(STALE_REFUSAL);
      if (result.tx) Object.defineProperty(result.tx,'batch',{value:batch});
      let change = request && next?.reviewed ? proposalSequenceChange(next.reviewed, result.sequence, stepText) : '';
      if (request && !change && next?.remaining && JSON.stringify(next.remaining) !== JSON.stringify(result.tx?.calls)) {
        change = 'The transaction details changed for the remaining steps.';
      }
      const walletChanged = next?.generation !== undefined && next.generation !== walletGeneration;
      const requestSequence = request && {
        approval: change || walletChanged ? undefined : next?.approval,
        notice: change ? `${change} Review the remaining steps to continue.` : walletChanged ? STALE_REFUSAL : '',
        label: stepText,
        fallback: approval => {
          continuation = {
            link:input.link, reviewed:result.sequence, remaining:result.tx.calls,
            approval, generation:result.tx._signingContext.generation,
          };
          form.requestSubmit();
        },
      };
      if (requestSequence?.approval?.stopped) return;
      const count = document.createElement('p'); count.className = 'confirmation-count';
      const confirmations = batch ? 1 : result.sequence.length;
      count.dataset.total = String(confirmations);
      count.textContent = confirmations + ' wallet request' + (confirmations === 1 ? '' : 's') + (completedSteps.length ? ' remaining' : ' planned');
      output.append(count);
      const stepStatus = showSequence(output, steps, completedSteps.length, batch ? 'batch' : 'separate');
      if (funding && result.tx?._signingContext) {
        // The pool maximum is denominated in its own token. Stable requests depend on the oracle.
        const decimals = currentConfig.pool?.decimals;
        const [whole, fraction = ''] = input.amount.split('.');
        const requestRaw = !input.stable && Number.isInteger(decimals) && fraction.length <= decimals
          ? BigInt(whole + fraction.padEnd(decimals, '0')) : undefined;
        result.tx._signingContext.observation = {path:'proposal-config',value:currentConfig,update:showConfig,requestRaw};
      }
      const requestedAmount = result.tx?.display?.amounts?.find(item => item.label === 'Requested amount');
      if (!batch && result.step !== 'proposal' && result.tx?._signingContext) {
        // Build against mined state while verifying the previous receipt. Only expose the
        // result once the receipt passes and the form still belongs to this account.
        result.tx._signingContext.prepareNext = () => request
          ? prepare(input).then(value => ({value}), error => ({error}))
          : prepare(input).catch(() => null);
      }
      const action = funding ? `Create '${input.title}', asking for ${requestedAmount?.value || input.amount + ' ' + (currentConfig.pool?.symbol || 'tokens')}` : `Create '${input.title}'`;
      if (result.tx?._signingContext) {
        result.tx._signingContext.panelTitle = action;
        if (request) result.tx._signingContext.requestSequence = requestSequence;
        result.tx._signingContext.recordUnconfirmed = partial => {
          proposalRecovery = {partial,calls:result.tx.calls};
          continuation = {link:input.link};
        };
      }
      attachSigning(output,result.tx,request ? 'Start wallet confirmation' : batch ? 'Create proposal' : action,() => form.requestSubmit(),async () => {},async (receipt, preview) => {
        if (result.step !== 'proposal' && (!form.isConnected || turn !== revision || actor !== account)) return;
        if (batch || result.step === 'proposal') {
          if (!/^\d+$/.test(receipt.proposalId || '')) throw Error('The receipt did not identify the new proposal.');
          if (request) { request.complete(receipt); controls.disabled = true; return; }
          creationReceipt = receipt;
          const link = document.createElement('a'); link.href = `#/proposal/${receipt.proposalId}`; link.className = 'btn btn-quiet signing-open-proposal'; link.textContent = 'Open proposal'; transactionPanel.append(link);
          const success = document.createElement('section'); success.className = 'proposal-success';
          const heading = document.createElement('strong'); heading.textContent = 'Proposal created';
          const pageLink = document.createElement('a'); pageLink.href = link.href; pageLink.textContent = 'Open proposal';
          success.append(heading,pageLink); output.replaceChildren(success); controls.disabled = true;
        }
        else {
          completedSteps.push({...result.sequence[0],receipt});
          if (requestSequence?.approval?.stopped) return;
          continuation = {
            link:input.link, preview, remaining:result.tx.calls?.slice(1), collateral:result.collateralRaw,
            ...(request && {reviewed:result.sequence.slice(1), approval:requestSequence.approval, generation:result.tx._signingContext.generation}),
          };
          form.requestSubmit();
        }
      }, message => {
        if (!stepStatus) return;
        const states = {pending:'Not started', 'waiting-wallet':'Waiting for wallet', confirming:'Confirming', done:'Done', failed:'Needs attention'};
        stepStatus.textContent = request ? states[stepStatus.parentElement.dataset.state] ?? stepStatus.textContent : message;
      }, result.step !== 'proposal');
      if (requestSequence?.approval) {
        if (transactionPanel.classList.contains('signing-panel-closed')) {
          requestSequence.approval = undefined;
          signingIndicator.textContent = 'Review remaining steps';
        } else transactionPanel.querySelector('[data-confirm-action]')?.click();
      } else if (!request && next && next.remaining && result.tx && next.collateral === result.collateralRaw &&
          JSON.stringify(next.remaining) === JSON.stringify(result.tx.calls)) {
        if (transactionPanel.classList.contains('signing-panel-closed')) signingIndicator.textContent = 'Resume action';
        else transactionPanel.querySelector('[data-confirm-action]')?.click();
      } else if (!request && next) {
        stepStatus.textContent = 'The remaining steps changed. Review the amounts and confirm again.';
      }
    } catch (err) {
      if (!form.isConnected || turn !== revision) return;
      output.textContent = err.message;
      const status = transactionPanel.querySelector('.tx-status');
      if (request && next && status) {
        continuation = undefined;
        status.setAttribute('role', 'alert');
        status.textContent = `Could not check the remaining steps. ${displayError(err)} Review in Honey to try again.`;
        const stop = transactionPanel.querySelector('.signing-cancel');
        stop.textContent = 'Close';
        stop.onclick = () => { dismissSigningPanel(transactionPanel); transactionPanel.hidden = true; };
      } else if (proposalRecovery && status) status.textContent = `Could not check the chain. ${displayError(err)}. Try again.`;
      else if (request) request.show(output, displayError(err), () => form.requestSubmit());
    }
  });
  if (request) request.show(output, 'Checking the Agreement and collateral…');
  api('proposal-config').then(config => {
    showConfig(config);
    if (!request || !form.isConnected) return;
    if (request.refusal()) return;
    if (config.creationStatus === 'ready') form.requestSubmit();
    else request.show(output, readiness.textContent);
  }).catch(() => {
    readiness.textContent = 'Proposal availability could not be verified. Reload to try again.';
    if (request && form.isConnected) request.show(output, readiness.textContent);
  });
}
const supportWikiLink = () => network === 'offline' ? '' : '<p class="note"><a class="textlink support-wiki-link" href="#/wiki/how-support-works">How support works</a></p>';
function abstainMeter(d, selected = null) {
  const p = d.convictionParameters, raw = d.data?.stakedTokens, own = d.accountStakeRaw;
  if (![raw, own, p?.effectiveSupplyRaw].every(x => /^\d+$/.test(String(x))) || BigInt(p.effectiveSupplyRaw) === 0n) return '<p class="note">Support details are unavailable.</p>';
  const total = BigInt(raw), yours = BigInt(own), next = selected === null ? yours : selected;
  const changed = total + next - yours;
  const totalStake = /^\d+$/.test(String(p.totalStakedRaw)) ? BigInt(p.totalStakedRaw) + next - yours : null;
  const minimum = /^\d+$/.test(String(p.minimumStakeRaw)) ? BigInt(p.minimumStakeRaw) : null;
  const supply = totalStake !== null && minimum !== null ? (totalStake > minimum ? totalStake : minimum) : BigInt(p.effectiveSupplyRaw);
  if (changed < 0n || supply <= 0n) return '';
  const share = Number(changed) / Number(supply), ownShare = Number(next) / Number(supply), otherShare = Math.max(0,share-ownShare);
  const width = value => barPosition(value / .06);
  const otherWidth = width(otherShare);
  const fills = journeyMeterRect('others', 0, otherWidth) + journeyMeterRect('yours', otherWidth, Math.max(0, width(share) - otherWidth));
  const sentence = `${next === yours ? 'is on Abstain.' : 'would be on Abstain after your change.'}`;
  return `<div class="cv-display abstain-meter"><div class="status-top"><span class="pct">${shareLabel(share)}</span><span class="of">of all possible support ${sentence}</span></div>${journeyTrack(`${shareLabel(share)} of all possible support ${sentence}`, fills)}<div class="cv-scale"><span>0%</span><span>6%</span></div><div class="cv-legend"><span><i class="cv-key others"></i>Others' support ${shareLabel(otherShare)}</span>${next > 0n ? `<span><i class="cv-key yours"></i>Your ${e(formatAmount(String(next),d.tokens?.support).text)} ${shareLabel(ownShare)}</span>` : ''}</div></div>`;
}
function supportControl(d, tucked = false) {
  const symbol = e(d.tokens?.support?.symbol || 'tokens'), id = d.id ?? (d.data?.reservedAbstain ? '1' : '');
  return `<section class="panel support-panel"${tucked ? ' hidden' : ''}><h2><span data-support-title>Your support</span><span class="support-free" data-available></span></h2><form class="form" id="support-form" data-proposal-id="${e(id)}" data-current="${e(d.accountStakeRaw ?? '')}" data-status="${e(d.data?.status ?? '')}" data-projection="${e(JSON.stringify({display:d.display,convictionParameters:d.convictionParameters,data:d.data,tokens:d.tokens}))}" data-total="${e(d.data?.stakedTokens ?? '')}" data-decimals="${e(d.tokens?.support?.decimals ?? '')}" data-symbol="${symbol}"><button type="button" class="btn btn-quiet" data-retry-support hidden>Retry balance check</button><label data-move-picker hidden>Move support from<select name="moveSource"></select></label><div class="support-input"><input name="amount" inputmode="decimal" aria-label="Your support amount" autocomplete="off" required disabled><span>${symbol}</span></div><input type="range" name="slider" min="0" max="10000" value="0" aria-label="Your support" disabled><div class="support-bounds"><span>0</span><button type="button" data-max disabled aria-label="Use the most you can"><span data-support-max></span><span data-support-max-unit></span></button></div><p class="support-error" data-support-error role="status" hidden></p><div class="support-rows" data-support-change></div><p class="note support-estimate" data-support-estimate hidden></p><button class="btn btn-primary" type="submit" disabled>Support</button><button type="button" class="btn btn-quiet" data-remove hidden>Withdraw all support</button><button type="button" class="btn btn-primary" data-connect hidden>Connect wallet</button><button type="button" class="btn btn-quiet" data-use-free hidden>Use free ${symbol} instead</button><p class="note" data-support-note></p>${supportWikiLink()}</form><div id="support-result"></div></section>`;
}
const cancelTitle = 'Cancel proposal';
const cancelCopy = "Your proposal closes and can't get more support. Your collateral is released. Supporters can withdraw their support afterwards.";
const cancelUnavailable = 'Only the wallet that submitted an open proposal can cancel it.';

async function detail(id, supplied, request) {
  let d; try { d = await api("proposals/" + encodeURIComponent(id) + (walletConnected ? `?account=${encodeURIComponent(account)}` : "")); } catch { const known = list.find(row => row.id === id)?.title; return `${journeyCrumbs}<div class="d-head journey-head"><div class="d-title"><div class="line1"><span class="meta">Proposal #${e(id)}</span></div><h1>${known ? e(known) : `Proposal #${e(id)}: details unavailable`}</h1>${known ? '' : "<p>This proposal can't be read on this DAO.</p>"}</div></div><div class="d-grid journey-grid"><div class="col">${card('Status unavailable', '<p class="proposal-unread">Nothing about this proposal could be read, so its status, request and support are not shown.</p>')}</div><aside class="rail"><section class="panel support-panel proposal-retry"><button type="button" class="btn btn-primary" data-retry-proposal>Try again</button></section></aside></div>`; }
  const p = d.data;
  if (p.reservedAbstain) {
    if (id !== '1') return `<nav class="crumbs"><a href="#/">Proposals</a></nav><h1>Abstain unavailable</h1><p>This reserved option is not supported on this deployment.</p>`;
    return `${journeyCrumbs}<div class="d-head journey-head abstain-heading"><div class="d-title"><div class="line1">${journeyPill('Always open')}<span class="meta">Not a proposal</span></div><h1>Abstain</h1></div></div><div class="d-grid journey-grid"><div class="col">${card("Abstain", `${abstainMeter(d)}${journeyStats(d)}${network === 'deployment' ? '' : supportWikiLink()}`)}</div><aside class="rail">${request ? requestActionControl(request, d.tokens?.support?.symbol) : signingAllowed ? supportControl({...d,id}) : ''}<section class="journey-where" data-journey-where></section></aside></div>`;
  }
  if (!d.metadata?.title && !list.length) list = (await api('proposals').catch(() => null))?.rows || [];
  const listRow = list.find(row => row.id === id);
  const link = proposalLink(d.metadata?.link || listRow?.link);
  const postId = linkedPostId(link);
  const discussion = await linkedDiscussion('proposal', id, supplied, postId);
  const success = creationReceipt?.proposalId === id ? `<section role="status" class="proposal-success"><strong>Proposal created</strong><span>Confirmed by your wallet network</span><a download="${e(creationReceipt.hash)}.json" href="data:application/json,${encodeURIComponent(JSON.stringify(creationReceipt))}">Transaction receipt</a></section>` : '';
  const isSignal = signaling(p);
  const requested = formatAmount(p.requestedAmount, d.tokens?.requested).text;
  const [label, state] = proposalStatus(p, d, p.status);
  const conflict = recordsConflict(d);
  // In a conflict the kicker keeps the proposal's own status and says whose record it is.
  const status = {label:conflict ? `Proposal record: ${label}` : label || 'Unavailable', tone:conflict ? 't-amber' : {Cancelled:'t-rose', Executed:'t-green', Challenged:'t-amber', Paused:'t-amber'}[state]};
  const closed = ['Cancelled','Executed'].includes(p.status);
  const disputeOutcome = {
    Accepted:'Dispute resolved: the proposal was rejected.',
    Rejected:'Dispute resolved: the proposal stands.',
    Voided:'Dispute voided: the proposal stands.',
  }[d.court?.challengeState];
  const challenge = d.court?.challengeState, inDispute = ['Disputed', 'Accepted', 'Rejected', 'Voided'].includes(challenge);
  const caseLink = inDispute ? `<a class="textlink" href="#/case/${e(id)}">${challenge === 'Disputed' ? 'View dispute' : 'Read the dispute'}${/^\d+$/.test(d.court.coreDispute || '') ? ` · Case #${e(d.court.coreDispute)}` : ''}</a>` : '';
  const rawRef = !link && typeof d.metadata?.link === 'string' && d.metadata.link.trim() && d.metadata.link.trim().length <= 160 ? d.metadata.link.trim() : null;
  const summary = proposalStatusCard(d, isSignal, label ? state : undefined, requested, {id, rawRef, waiting:challenge === 'Waiting', open:challenge === 'Disputed', conflict, outcome:disputeOutcome, link:caseLink || (challenge === 'Waiting' ? challengeResponseLink(d) : ''), challenger:challenge === 'Waiting' ? (d.court.challenger ?? null) : undefined});
  const canCarry = !request && signingAllowed && d.display?.outcome === 'passed' && p.status === 'Active' && !isSignal;
  const carry = canCarry ? `<section class="panel carry-panel"><h2>Carry it out</h2><p class="note">Carrying it out pays ${e(requested)} to the ${p.beneficiary === p.submitter ? 'proposer' : 'beneficiary'}.</p><form id="execute-form"><button class="btn btn-primary" type="submit" form="execute-form">Carry it out</button></form><div id="execute-result" role="status"></div>${network === 'deployment' && walletConnected ? '<button type="button" class="support-toggle" data-change-support aria-expanded="false">Change your support</button>' : ''}</section>` : '';
  const cancelRequest = request?.action === 'conviction.cancel';
  const canCancel = (!request || cancelRequest) && location.hash === `#/proposal/${id}` &&
    signingAllowed && walletConnected && BigInt(id) !== 1n && p.status === 'Active' &&
    p.submitter?.toLowerCase() === account.toLowerCase();
  const canWithdraw = walletConnected && wholeAmount(d.accountStakeRaw) && BigInt(d.accountStakeRaw) > 0n;
  if (request) request.symbol = d.tokens?.support?.symbol;
  const control = request ? requestActionControl(request, d.tokens?.support?.symbol)
    : signingAllowed && !d.creationOnly && (!closed || canWithdraw) ? supportControl({...d,id}, canCarry) : '';
  const cancel = canCancel || cancelRequest ? `<section class="panel cancel-panel" id="cancel-result" hidden><div id="cancel-preview"></div><button type="button" class="text-action" data-keep-proposal>Keep proposal</button></section>` : '';
  const action = !inDispute && (signingAllowed || network === 'offline') && p.status === 'Active' && challenge === 'Unchallenged' ? `<a class="textlink" href="#/challenge/${e(id)}">Challenge</a>` : '';
  const side = summary + carry + control + cancel + '<section class="journey-where" data-journey-where></section>' + (action ? `<p>${action}</p>` : '');
  const title = d.metadata?.title || titleFor(id);
  const fallback = {title, author:d.creator || p.submitter, createdAt:postDate(d.metadata?.createdAt), body:`Proposal #${id}`};
  let body = '';
  if (link) {
    const url = new URL(link);
    if (!(postId && discussion?.rows?.[0]?.id === postId) && !/^#\/forum\/post(?:\/|$)/i.test(url.hash) && !privateProposalHost(url.hostname)) {
      body = `<p><a href="${e(link)}" target="_blank" rel="noopener noreferrer">Proposal source ↗</a></p>`;
    }
  }
  lastRead.set(`${network}:${id}`, {d});
  return itemView(isSignal ? 'signaling' : 'funding', fallback, discussion, {side, before:success, body, status, cancelProposal:canCancel});
}

function wireGovernance(id) {
  wireCancelProposal(id);
  const execute = document.querySelector("#execute-form"); let executeRevision = 0;
  if (execute) execute.onsubmit = async ev => {
    ev.preventDefault(); const output = document.querySelector('#execute-result'), actor = account, version = ++executeRevision;
    output.textContent = 'Checking details…';
    try {
      if (network !== 'deployment') throw Error('Connect to the configured deployment to continue.');
      if (!walletConnected) throw Error('Connect your wallet to continue.');
      const path = 'proposals/' + encodeURIComponent(id);
      const select = record => ({
        requestedAmount:record.data.requestedAmount, beneficiary:record.data.beneficiary, stable:record.data.stableRequestAmount,
        token:record.tokens?.requested, poolToken:record.tokens?.pool, poolBalanceRaw:record.convictionParameters?.poolBalanceRaw, vault:record.convictionParameters?.vault, beneficiaryBalanceRaw:record.beneficiaryBalanceRaw, status:record.data.status, challengeState:record.court?.challengeState
      });
      const terms = select(await api(path));
      const result = await api('preview/conviction-execute',{id,account:actor});
      if (!execute.isConnected || version !== executeRevision || actor !== account) return;
      result.tx._signingContext.observation = {path,value:terms,select};
      const payment = formatExactAmount(terms.requestedAmount,terms.token).text;
      output.replaceChildren();
      const rows = [['Proposal status','Passed','Carried out']];
      if (!terms.stable && terms.vault && terms.beneficiary.toLowerCase() !== terms.vault.toLowerCase() && terms.token?.address && terms.poolToken?.address && terms.token.address.toLowerCase() === terms.poolToken.address.toLowerCase() && /^\d+$/.test(String(terms.requestedAmount))) {
        const amount = BigInt(terms.requestedAmount);
        if (/^\d+$/.test(String(terms.poolBalanceRaw)) && BigInt(terms.poolBalanceRaw) >= amount) rows.push(['Common pool',formatAmount(terms.poolBalanceRaw,terms.poolToken).text,formatAmount(String(BigInt(terms.poolBalanceRaw)-amount),terms.poolToken).text]);
        if (/^\d+$/.test(String(terms.beneficiaryBalanceRaw))) rows.push(['Beneficiary balance',formatAmount(terms.beneficiaryBalanceRaw,terms.token).text,formatAmount(String(BigInt(terms.beneficiaryBalanceRaw)+amount),terms.token).text]);
      }
      appendReviewRows(output,rows); attachSigning(output,result.tx,`Carry out proposal #${id} and pay ${payment} to ${short(terms.beneficiary)}`,() => execute.requestSubmit());
    } catch (err) { if (execute.isConnected && version === executeRevision) output.textContent = displayError(err); }
  };
  const support = document.querySelector("#support-form");
  for (const form of [support]) {
    if (!form) continue;
    const output = form.nextElementSibling;
    const symbol = form.dataset.symbol, decimals = Number(form.dataset.decimals);
    const currentText = form.dataset.current;
    let current, maximum, freeMaximum, summaryObservation, available = 0n, reusableRows = [], moveRows = [], moveSource = null;
    const unit = Number.isInteger(decimals) && decimals >= 0 && decimals <= 18 ? 10n ** BigInt(decimals) : null;
    const decimal = raw => { const whole = raw / unit, fraction = (raw % unit).toString().padStart(decimals,'0').replace(/0+$/,''); return whole.toString() + (fraction ? '.' + fraction : ''); };
    const pretty = raw => { const text = formatAmount(String(raw), {decimals,symbol}).text; return text.endsWith(` ${symbol}`) ? text.slice(0, -symbol.length - 1) : text; };
    const parse = text => { const match = /^(0|[1-9]\d{0,58})(?:\.(\d{1,18}))?$/.exec(text.trim()); if (!match || (match[2]?.length || 0) > decimals) return null; return BigInt(match[1]) * unit + BigInt((match[2] || '').padEnd(decimals,'0') || '0'); };
    const number = form.elements.amount, slider = form.elements.slider, button = form.querySelector('[type=submit]'), change = form.querySelector('[data-support-change]');
    let revision = 0;
    let projection; try { projection = JSON.parse(form.dataset.projection); } catch { /* Missing data disables the estimate. */ }
    const meter = main.querySelector('.journey-grid .cv-display:not(.compact)');
    const estimate = form.querySelector('[data-support-estimate]');
    const initialMeter = meter?.outerHTML;
    const closedStatus = ['Executed','Cancelled'].includes(form.dataset.status), abstainForm = form.dataset.proposalId === '1' && !!projection?.data?.reservedAbstain;
    const amountText = raw => `${pretty(raw)} ${symbol}`, nameFor = proposalId => proposalId === '1' ? 'Abstain' : titleFor(proposalId);
    const errorLine = form.querySelector('[data-support-error]'), noteLine = form.querySelector('[data-support-note]'), removeButton = form.querySelector('[data-remove]'), freeButton = form.querySelector('[data-use-free]');
    const titleLine = form.closest('.panel').querySelector('[data-support-title]'), availableLabel = form.closest('.panel').querySelector('[data-available]'), maxLabel = form.querySelector('[data-support-max]'), maxUnit = form.querySelector('[data-support-max-unit]');
    const project = value => {
      const p = projection?.convictionParameters, m = projection?.display;
      const visible = main.querySelector('.journey-grid .cv-display:not(.compact)');
      if (projection?.data?.reservedAbstain && visible && value !== null && value !== undefined) { visible.outerHTML = abstainMeter({...projection,accountStakeRaw:String(current)},value); return; }
      estimate.hidden = true;
      if (!p || !m || !['mayPass','wontPass','signalling'].includes(m.outcome) || current === undefined || value === null || value === undefined) return;
      if ((!moveSource && value === current) || (moveSource && value === 0n)) { if (visible && initialMeter) visible.outerHTML = initialMeter; return; }
      if (![p.totalStakedRaw,p.minimumStakeRaw,p.effectiveSupplyRaw,p.decay,p.base,projection.data.stakedTokens].every(x => /^\d+$/.test(String(x))) || m.currentShare == null) return;
      const delta = moveSource ? value : value-current, own = current + delta;
      let released=0n; if (!moveSource && delta>available) for (const row of reusableRows) { if (released>=delta-available) break; released+=BigInt(row.stakeRaw); }
      const total=BigInt(p.totalStakedRaw)+(moveSource?0n:delta-released), minimum=BigInt(p.minimumStakeRaw), staked=BigInt(projection.data.stakedTokens), stake=staked+delta;
      if (total<0n || stake<0n || own<0n) return;
      const effective=total>minimum?total:minimum, old=BigInt(p.effectiveSupplyRaw);
      if (!effective || !old) return;
      const factor=Number(old)/Number(effective), currentShare=m.currentShare*factor, forecastShare=Number(stake)/Number(effective), yoursShare=m.yoursShare == null ? null : m.yoursShare*factor;
      const model={...m,currentShare,forecastShare,yoursShare,projectedShare:Math.max(0,forecastShare - Number(staked)/Number(effective)),othersShare:yoursShare === null ? null : Math.max(0,currentShare-yoursShare)};
      let shortfallRaw = null;
      if (m.outcome !== 'signalling' && m.neededShare != null) {
        const alpha=Number(BigInt(p.decay))/Number(BigInt(p.base));
        const ratio=(m.neededShare-forecastShare)/(currentShare-forecastShare);
        const blocks=currentShare>m.neededShare ? 0 : forecastShare>m.neededShare && alpha===0 ? 1 : forecastShare>m.neededShare && alpha>0 && alpha<1 && ratio>0 && ratio<1 ? Math.ceil(Math.log(ratio)/Math.log(alpha)) : null;
        model.outcome=blocks === null ? 'wontPass' : 'mayPass'; model.blocksToPass=blocks;
        model.extraSupportNeeded=null;
        const level = neededSupportRaw({neededShare:m.neededShare,effectiveSupplyRaw:String(effective)});
        if (blocks === null && level !== null && level > stake) shortfallRaw = level - stake;
      }
      model.change = {kind:moveSource ? 'move' : value === 0n ? 'remove' : value < current ? 'lower' : 'add', hadSupport:current > 0n, nextShare:Number(own)/Number(effective), next:amountText(own), delta:amountText(delta < 0n ? -delta : delta), shortfallRaw, nobody:staked === 0n};
      if (!abstainForm && m.outcome !== 'signalling' && model.blocksToPass != null) {
        estimate.textContent = `With your ${amountText(own)}, it could pass in ${passEstimate(model.blocksToPass)}.`;
        estimate.hidden = false;
      }
      if (visible) visible.outerHTML=convictionView({...projection,accountStakeRaw:String(current),convictionParameters:{...p,effectiveSupplyRaw:String(effective)},display:model});
    };
    const update = () => {
      journeySteps.delete(form); revision++; output.replaceChildren();
      // Display only: lets the amount text shrink to stay whole in the card (value is untouched).
      number.style.setProperty('--chars', String(Math.max(number.value.length, 8)));
      const value = unit && parse(number.value);
      const known = value !== null && value !== undefined && current !== undefined;
      const over = known && maximum !== undefined && value > maximum;
      const valid = known && maximum !== undefined && !over && (moveSource ? value > 0n : value !== current);
      button.disabled = !valid;
      if (current !== undefined) {
        const shown = known && !over ? value : moveSource ? 0n : current;
        let rows;
        if (moveSource) { const there = BigInt(moveSource.stakeRaw); rows = [[nameFor(moveSource.proposalId), `${pretty(there)} → ${pretty(there - shown)} ${symbol}`], [abstainForm ? 'Abstain' : 'This proposal', `${pretty(current)} → ${pretty(current + shown)} ${symbol}`]]; }
        else {
          const display = supportChange(current, shown, symbol, pretty, decimal);
          rows = [[abstainForm ? 'Your support on Abstain' : closedStatus ? 'Still set on this proposal' : 'Your support for this proposal', display.text, display.title]];
          if (current > 0n && shown !== current && !closedStatus && maximum !== undefined && available + current - shown >= 0n) rows.push(['Free to use elsewhere', `${pretty(available)} → ${pretty(available + current - shown)} ${symbol}`]);
        }
        change.innerHTML = rows.map(([label, text, title]) => `<div><span>${e(label)}</span><b${title ? ` title="${e(title)}"` : ''}>${e(text)}</b></div>`).join('');
        errorLine.hidden = !over; change.hidden = over || !moveSource && (!known || value === current);
        errorLine.textContent = !over ? '' : moveSource ? `Only ${amountText(maximum)} is there to move. Lower the amount.` : `You have ${amountText(maximum - current)} free. Lower the amount${moveRows.length ? ', or move support here from another proposal' : ''}.`;
        removeButton.hidden = current === 0n || !!moveSource || (!closedStatus && known && value === 0n);
        noteLine.textContent = closedStatus ? (current === 0n ? '' : form.dataset.status === 'Cancelled' ? 'Withdraw this support to use it elsewhere.' : 'This support is freed when you support another proposal, or you can withdraw it now.')
          : moveSource ? 'Two steps, each a separate transaction: lower support there, then add it here.'
          : 'Tokens stay in your wallet.';
      }
      if (known && maximum !== undefined) { slider.value = maximum ? String((over ? maximum : value) * 10000n / maximum) : '0'; }
      slider.style.setProperty('--fill', `${Number(slider.value) / 100}%`);
      project(valid ? value : moveSource ? 0n : current);
      button.textContent = !known ? 'Support' : moveSource ? (value > 0n ? `Move ${amountText(value)}` : 'Move support') : value === current ? (current > 0n ? 'Update support' : 'Support') : value === 0n ? `Withdraw all ${amountText(current)}` : abstainForm ? `Set Abstain to ${amountText(value)}` : value < current ? `Lower to ${amountText(value)}` : `Support with ${amountText(value)}`;
    };
    const showLimits = () => {
      titleLine.textContent = moveSource ? 'Move support here' : 'Your support';
      availableLabel.textContent = moveSource ? `from ${nameFor(moveSource.proposalId)}` : closedStatus || maximum === undefined ? '' : `${amountText(maximum - current)} free`;
      availableLabel.title = moveSource || closedStatus || maximum === undefined ? '' : `${decimal(maximum - current)} ${symbol} free to use here`;
      if (maximum !== undefined) { const total = !moveSource && current !== undefined && current > 0n; maxLabel.textContent = pretty(maximum); maxLabel.title = total ? `${decimal(maximum)} ${symbol} at most in total: your current support plus what is free` : `${decimal(maximum)} ${symbol}`; maxUnit.textContent = moveSource ? ' there' : total ? ' max total' : ' free'; }
      freeButton.hidden = !moveSource;
    };
    removeButton.onclick = () => { if (moveSource) freeButton.click(); number.value = '0'; update(); if (closedStatus) form.requestSubmit(); };
    form.querySelector('[data-connect]').onclick = () => document.querySelector('#wallet-connect')?.click();
    number.addEventListener('input',update);
    slider.addEventListener('input',() => { if (maximum === undefined) return; number.value = decimal(maximum * BigInt(slider.value) / 10000n); update(); });
    form.querySelector('[data-max]').onclick = () => { if (maximum === undefined) return; number.value = decimal(maximum); update(); };
    const toggle = main.querySelector('[data-change-support]');
    if (toggle) toggle.onclick = () => { const panel = form.closest('.panel'); panel.hidden = !panel.hidden; toggle.setAttribute('aria-expanded', String(!panel.hidden)); if (!panel.hidden) number.focus(); };
    if (walletConnected && unit && /^\d+$/.test(currentText)) {
      current = BigInt(currentText); number.value = decimal(current); if (closedStatus) { removeButton.textContent = `Withdraw ${amountText(current)}`; removeButton.className = 'btn btn-primary'; } availableLabel.textContent = 'Reading your balance'; update();
      const actor = account, actorChain = walletChain, actorRoute = location.hash;
      // Only this form's balance read is repeated on retry: the rest of the page (including a verified
      // receipt notice) stays as it is. A result is dropped if the page,
      // account, wallet chain or route changed while it was pending.
      const summaryCurrent = () => form.isConnected && actor === account && walletConnected && actorChain === walletChain && actorRoute === location.hash;
      let summaryPending = false;
      const loadSummary = () => { summaryPending = true; return api('support-summary?account=' + encodeURIComponent(actor)).then(summary => {
        if (!summaryCurrent()) return;
        if (!/^\d+$/.test(String(summary.unallocatedRaw ?? '')) || summary.token?.decimals !== decimals || summary.token?.symbol !== symbol) throw Error('Available balance is unavailable.');
        available = BigInt(summary.unallocatedRaw);
        reusableRows = (summary.proposals || []).some(row => row.status === 'Unknown') ? [] : (summary.proposals || []).filter(row => row.proposalId !== id && ['Executed','Cancelled'].includes(row.status) && /^\d+$/.test(String(row.stakeRaw)));
        const reusable = reusableRows.reduce((sum,row) => sum + BigInt(row.stakeRaw),0n);
        maximum = closedStatus ? current : current + available + reusable;
        freeMaximum = maximum;
        moveRows = closedStatus ? [] : (summary.proposals || []).filter(row => row.proposalId !== id && ['Active','Paused'].includes(row.status) && /^\d+$/.test(String(row.stakeRaw)) && BigInt(row.stakeRaw) > 0n);
        const picker = form.querySelector('[data-move-picker]'), select = form.elements.moveSource;
        select.innerHTML = moveRows.map(row => `<option value="${e(row.proposalId)}">${e(nameFor(row.proposalId))}</option>`).join('');
        const chooseSource = () => { moveSource = moveRows.find(row => row.proposalId === select.value) || null; if (!moveSource) return; picker.hidden = false; maximum = BigInt(moveSource.stakeRaw); number.value = '0'; showLimits(); update(); };
        select.onchange = chooseSource;
        freeButton.onclick = () => { moveSource = null; maximum = freeMaximum; picker.hidden = true; number.value = decimal(current); showLimits(); update(); };
        const where = document.querySelector('[data-journey-where]');
        if (where && moveRows.length) {
          const options = moveRows.map(row => `<button type="button" data-move="${e(row.proposalId)}"><span>${e(nameFor(row.proposalId))}</span><b>${e(amountText(BigInt(row.stakeRaw)))}</b></button>`).join('');
          where.innerHTML = `<h2>Move support from</h2>${options}<a class="textlink" href="#/my-support">My support</a>`;
          for (const trigger of where.querySelectorAll('[data-move]')) trigger.onclick = () => {
            form.closest('.panel').hidden = false;
            toggle?.setAttribute('aria-expanded','true');
            select.value = trigger.dataset.move;
            chooseSource();
            number.focus();
          };
        }
        if (/^\d+$/.test(String(summary.totalStakeRaw)) && /^\d+$/.test(String(summary.walletBalanceRaw))) summaryObservation = {totalStakeRaw:summary.totalStakeRaw,walletBalanceRaw:summary.walletBalanceRaw,token:summary.token,proposals:summary.proposals};
        showLimits();
        number.disabled = slider.disabled = form.querySelector('[data-max]').disabled = false; update();
      }).catch(() => { if (summaryCurrent()) { availableLabel.textContent = ''; noteLine.textContent = 'Your balance could not be read.'; form.querySelector('[data-retry-support]').hidden = false; } })
        .finally(() => { summaryPending = false; }); };
      form.querySelector('[data-retry-support]').onclick = event => {
        if (summaryPending) return;
        if (!summaryCurrent()) { render(); return; }
        event.currentTarget.hidden = true; noteLine.textContent = ''; availableLabel.textContent = 'Reading your balance';
        loadSummary();
      };
      loadSummary();
    } else { form.querySelector('[data-connect]').hidden = walletConnected; noteLine.textContent = walletConnected ? 'Your support could not be read. Reload to try again.' : ''; }
    form.addEventListener("submit", async ev => {
      ev.preventDefault(); const version = ++revision; const actor = account; setStatusPending(output, "Checking details…");
      try {
        if (!walletConnected) throw Error("Connect your wallet to continue.");
        const selected = parse(number.value); if (selected === null || current === undefined || maximum === undefined || selected > maximum || (moveSource ? selected === 0n : selected === current)) throw Error('Enter a different support amount within your available balance.');
        if (moveSource) {
          const source = moveSource, amount = decimal(selected), sourceId = source.proposalId;
          const moveNote = () => { const note = document.createElement('p'); note.className = 'note'; note.textContent = `Amounts are in ${symbol}. Moving is two separate changes: if you stop after the first, the ${pretty(selected)} ${symbol} is simply free to use.`; return note; };
          const nextStep = async () => {
            const fresh = await api('support-summary?account=' + encodeURIComponent(actor));
            const next = await api('preview/conviction-stake', {id,account:actor,amount});
            if (!form.isConnected || actor !== account) return;
            output.replaceChildren();
            const done = document.createElement('p'); done.className = 'note move-first-done'; done.dataset.amount = pretty(selected);
            const doneHeading = document.createElement('strong'), doneText = document.createElement('span');
            doneHeading.textContent = 'First change done. One more to confirm';
            doneText.textContent = `${pretty(selected)} ${symbol} is off ${titleFor(sourceId)} and free. Confirm once more in your wallet to add it here. If you stop now, it stays free.`;
            done.append(doneHeading,doneText); output.append(done);
            const box = document.createElement('div'); box.className = 'support-preview';
            const sourceNow = fresh.proposals?.find(row => row.proposalId === sourceId);
            if (sourceNow && /^\d+$/.test(String(sourceNow.stakeRaw))) box.append(reviewRow('Your support for ' + titleFor(sourceId), `${pretty(BigInt(sourceNow.stakeRaw))}, done`).row);
            for (const [label, before, after] of [...(next.support ? [['Your support for this proposal',BigInt(next.support.accountBeforeRaw),BigInt(next.support.accountAfterRaw)],['All support behind this proposal',BigInt(next.support.totalBeforeRaw),BigInt(next.support.totalAfterRaw)]] : []),...(/^\d+$/.test(String(fresh.unallocatedRaw)) && BigInt(fresh.unallocatedRaw) >= selected ? [['Free to use elsewhere',BigInt(fresh.unallocatedRaw),BigInt(fresh.unallocatedRaw) - selected]] : [])]) { const row = document.createElement('div'), name = document.createElement('span'), value = document.createElement('b'); name.textContent = label; value.textContent = `${pretty(before)} → ${pretty(after)}`; row.append(name,value); box.append(row); }
            output.append(box,moveNote());
            if (next.tx?._signingContext) next.tx._signingContext.observation = {path:'support-summary?account=' + encodeURIComponent(actor),value:{totalStakeRaw:fresh.totalStakeRaw,walletBalanceRaw:fresh.walletBalanceRaw,token:fresh.token,proposals:fresh.proposals},select:value => ({totalStakeRaw:value.totalStakeRaw,walletBalanceRaw:value.walletBalanceRaw,token:value.token,proposals:value.proposals})};
            form.dataset.stepLabel = `Add ${pretty(selected)} of support here`;
            await signStep(form,output,next.tx,`Add ${amount} ${symbol} here`,nextStep);
          };
          const first = await api('preview/conviction-withdraw',{id:sourceId,account:actor,amount});
          if (!form.isConnected || version !== revision || actor !== account) return;
          output.replaceChildren();
          const box = document.createElement('div'); box.className = 'support-preview';
          for (const [label,before,after] of [['Your support for ' + titleFor(sourceId),BigInt(source.stakeRaw),BigInt(source.stakeRaw) - selected],['Your support for this proposal',current,current + selected],...(/^\d+$/.test(form.dataset.total) ? [['All support behind this proposal',BigInt(form.dataset.total),BigInt(form.dataset.total) + selected]] : []),...(summaryObservation ? [['Free to use elsewhere',available,available]] : [])]) box.append(reviewRow(label, before === after ? `${pretty(before)}, unchanged` : `${pretty(before)} → ${pretty(after)}`).row);
          output.append(box,moveNote());
          if (summaryObservation && first.tx?._signingContext) first.tx._signingContext.observation = {path:'support-summary?account=' + encodeURIComponent(actor),value:summaryObservation,select:value => ({totalStakeRaw:value.totalStakeRaw,walletBalanceRaw:value.walletBalanceRaw,token:value.token,proposals:value.proposals})};
          const restartMove = async () => { dismissSigningPanel(transactionPanel); transactionPanel.hidden = true; await render(); const notice = document.createElement('p'); notice.className = 'notice'; notice.setAttribute('role','status'); notice.textContent = 'Your support changed. Review the move again before confirming.'; main.prepend(notice); };
          form.dataset.stepLabel = `Take ${pretty(selected)} off ${titleFor(sourceId)}`;
          await signStep(form,output,first.tx,`Lower support on ${titleFor(sourceId)}`,restartMove,[`Add ${pretty(selected)} of support here`],undefined,nextStep);
          return;
        }
        const direction = selected < current ? 'withdraw' : 'stake';
        const delta = decimal(selected < current ? current - selected : selected - current);
        const result = await api(`preview/conviction-${direction}`, { id, account, amount: delta });
        if (!form.isConnected || version !== revision || actor !== account) return;
        output.replaceChildren();
        if (result.support) {
          const before = formatAmount(result.support.accountBeforeRaw, result.support.token);
          const after = formatAmount(result.support.accountAfterRaw, result.support.token);
          const totalBefore = formatAmount(result.support.totalBeforeRaw, result.support.token);
          const totalAfter = formatAmount(result.support.totalAfterRaw, result.support.token);
          if ([before, after, totalBefore, totalAfter].every(value => value.text !== 'Unavailable')) {
            const symbol = result.support.token.symbol;
            const compact = value => value.text.endsWith(` ${symbol}`) ? value.text.slice(0, -symbol.length - 1) : value.text;
            const box = document.createElement('div'); box.className = 'support-preview';
            for (const [label, left, right] of [[id === '1' ? 'Your Abstain' : 'Your support for this proposal', before, after], [id === '1' ? "Everyone's Abstain" : 'All support behind this proposal', totalBefore, totalAfter]]) {
              box.append(reviewRow(label, `${compact(left)} → ${compact(right)} ${symbol}`).row);
            }
            if (summaryObservation) {
              const allBefore = BigInt(summaryObservation.totalStakeRaw), change = selected - current;
              let released = 0n;
              if (change > available) for (const row of reusableRows) { if (released >= change - available) break; released += BigInt(row.stakeRaw); }
              const allAfter = allBefore + change - released;
              if (allAfter >= 0n) { const row = document.createElement('div'), name = document.createElement('span'), value = document.createElement('b'); name.textContent = 'All your support, everywhere'; value.textContent = `${pretty(allBefore)} → ${pretty(allAfter)} ${symbol}`; row.append(name,value); box.append(row); }
              if (available + released - change >= 0n) { const row = document.createElement('div'), name = document.createElement('span'), value = document.createElement('b'); name.textContent = 'Free to use elsewhere'; value.textContent = `${pretty(available)} → ${pretty(available + released - change)} ${symbol}`; row.append(name,value); box.append(row); }
              if (released) { let shown = 0n; for (const allocation of reusableRows) { if (shown >= change - available) break; shown += BigInt(allocation.stakeRaw); const row = document.createElement('div'), name = document.createElement('span'), value = document.createElement('b'); name.textContent = `${titleFor(allocation.proposalId)} (released)`; value.textContent = `${pretty(BigInt(allocation.stakeRaw))} → 0 ${symbol}`; row.append(name,value); box.append(row); } }
            }
            output.append(box);
          }
        }
        if (summaryObservation && result.tx?._signingContext) result.tx._signingContext.observation = {path:'support-summary?account=' + encodeURIComponent(actor),value:summaryObservation,select:value => ({totalStakeRaw:value.totalStakeRaw,walletBalanceRaw:value.walletBalanceRaw,token:value.token,proposals:value.proposals})};
        if (selected < current && !abstainForm && projection?.display?.outcome !== 'signalling') {
          const explanation = document.createElement('p');
          explanation.className = 'note';
          explanation.textContent = 'What this support built up fades gradually after withdrawal.';
          output.append(explanation);
        }
        const moved = `${pretty(selected < current ? current - selected : selected - current)} ${symbol}`;
        form.dataset.stepLabel = selected === 0n ? (id === '1' ? `Take all ${pretty(current)} ${symbol} off Abstain` : `Take all ${pretty(current)} ${symbol} of support off here`)
          : selected < current ? (id === '1' ? `Take ${moved} off Abstain` : `Take ${moved} of support off here`)
          : id === '1' ? `Add ${moved} to Abstain` : `Add ${moved} of support here`;
        await signStep(form, output, result.tx, selected === 0n ? 'Remove all support' : selected < current ? `Lower support to ${number.value} ${symbol}` : `Support with ${number.value} ${symbol}`, () => form.requestSubmit());
      } catch (err) { if (form.isConnected) output.textContent = displayError(err); }
    });
  }
}
const decisionPercent = (numerator, denominator) => {
  if (!/^\d+$/.test(String(numerator)) || !/^\d+$/.test(String(denominator)) || BigInt(denominator) === 0n) return null;
  return Number(BigInt(numerator) * 1000n / BigInt(denominator)) / 10;
};
const decisionAccount = () => walletConnected ? `?account=${encodeURIComponent(account)}` : '';
async function decisionRead(path) {
  for (let attempt = 0; ; attempt++) {
    try { return await api(path); }
    catch (error) {
      if (error.code !== 'busy' || attempt >= 19) throw error;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
}
function decisionYesShare(row) {
  const v = row.data;
  return wholeAmount(v.yea) && wholeAmount(v.nay) ? decisionPercent(v.yea, BigInt(v.yea) + BigInt(v.nay)) : null;
}
const statusTone = status => ({Open:'t-blue', Active:'t-blue', Passed:'t-green', Enacted:'t-neutral', Executed:'t-neutral', Rejected:'t-rose', Paused:'t-amber', Cancelled:'t-amber', Challenged:'t-amber'})[status] || 't-neutral';
const chip = (label, status = label) => `<span class="pill ${statusTone(status)}">${e(label)}</span>`;
function decisionScript(script, token) {
  if (!/^0x[0-9a-f]*$/i.test(script || '') || script.slice(0,10).toLowerCase() !== '0x00000001') return '<p>Execution script unavailable or unsupported.</p>';
  let pos = 10, calls = [];
  while (pos < script.length) {
    if (pos + 48 > script.length) return '<p>Execution script could not be decoded.</p>';
    const target = '0x' + script.slice(pos,pos+40), size = parseInt(script.slice(pos+40,pos+48),16); pos += 48;
    if (pos + size * 2 > script.length) return '<p>Execution script could not be decoded.</p>';
    const data = script.slice(pos,pos + size * 2); pos += size * 2;
    const selector = data.slice(0,8).toLowerCase();
    let summary = `Call ${short(target)}`;
    if (target.toLowerCase() === token?.address?.toLowerCase() && data.length === 136 && ['095ea7b3','a9059cbb'].includes(selector) && /^0{24}/i.test(data.slice(8,72))) {
      const recipient = '0x' + data.slice(32,72), amount = formatAmount(BigInt('0x' + data.slice(72,136)).toString(), token).text;
      summary = selector === '095ea7b3' ? `Set the allowance for ${short(recipient)} to ${amount}.` : `Transfer ${amount} to ${short(recipient)}.`;
    }
    calls.push(`<div class="decision-call"><p>${e(summary)}</p></div>`);
  }
  return calls.join('');
}
const decisionDelegationEnabled = false;

async function voteDetail(id, supplied, request) {
  const row = await decisionRead(`decisions/${encodeURIComponent(id)}${decisionAccount()}`), vote = row.data;
  const context = proposalLink(row.context), power = formatAmount(row.power,row.token);
  const voter = vote.voter, state = voter?.state === 'Yea' ? 'Yes' : voter?.state === 'Nay' ? 'No' : voter?.state === 'Absent' ? 'Not voted' : 'Unavailable';
  const canVote = walletConnected && voter?.canVote && row.status === 'Open';
  const canRepresent = decisionDelegationEnabled && walletConnected && row.status === 'Open';
  const noPower = walletConnected && row.status === 'Open' && /^\d+$/.test(String(row.power)) && BigInt(row.power) === 0n;
  const hasVoted = state === 'Yes' || state === 'No';
  const symbol = row.token?.symbol || 'voting tokens', hasPower = walletConnected && power.text !== 'Unavailable', closed = !['Open','Paused'].includes(row.status);
  const represent = canRepresent ? `<label>Account you represent${canVote ? ' (optional)' : ''}<input name="principal" placeholder="0x…" autocomplete="off" ${canVote ? '' : 'required'}></label>` : '';
  const actions = '<div class="decision-actions"><button class="btn btn-primary" type="submit" data-choice="yes">Vote Yes</button><button class="btn btn-quiet decision-no" type="submit" data-choice="no">Vote No</button></div>';
  const voteForm = canVote ? `<form class="form" id="decision-form"><input type="hidden" name="choice" value="yes">${actions}<button class="text-action decision-abstain" type="button" data-decision-abstain>Abstain</button><p class="note">Once cast, your vote is final.</p>${canRepresent ? `<details class="decision-represent"><summary>Vote for an account you represent</summary>${represent}</details>` : ''}</form>` : canRepresent ? `<details class="decision-represent"><summary>Vote for an account you represent</summary><form class="form" id="decision-representative-form"><input type="hidden" name="choice" value="yes">${represent}${actions}</form></details>` : '';
  const voted = hasVoted ? `<p>Your vote counted${hasPower ? ` with ${e(power.text)}` : ''}.</p>` : '';
  const ownVote = hasVoted ? `You voted ${state}${hasPower ? ` with ${e(power.text)}` : ''}.` : state === 'Not voted' ? 'You did not vote.' : '';
  const execute = row.status === 'Passed';
  const voteTitle = execute ? 'Carry it out' : hasVoted ? `You voted ${state}` : walletConnected && closed && state === 'Not voted' ? 'You did not vote' : 'Your vote';
  const voteBody = network === 'deployment' && !signingAllowed ? `<p>${signingChecked ? 'Wallet actions on this decision are unavailable here.' : 'Whether wallet actions on this decision are available here could not be checked.'}</p>` : execute
    ? `${vote.canExecute && row.executionScript ? `<p>This is one transaction. It does not use or move your ${e(symbol)}.</p><form class="form" id="decision-execute-form"><input type="hidden" name="script" value="${e(row.executionScript)}"><button class="btn btn-primary">Carry out decision</button></form>` : '<p>This decision cannot be carried out yet. Its short wait may still be running, or what it runs could not be checked.</p>'}<div id="decision-execute-result" role="status"></div>${walletConnected && ownVote ? `<p class="note">${ownVote}</p>` : ''}`
    : !walletConnected ? '<p class="note">Connect your wallet to vote.</p><button class="btn btn-quiet" data-connect-wallet>Connect wallet</button>'
    : hasVoted ? `${voted}${voteForm}`
    : closed ? (state === 'Not voted' ? '<p>Voting has closed.</p>' : '')
    : row.status === 'Paused' ? '<p class="note">Voting is paused while the dispute is considered.</p>'
    : noPower ? `<p>You held no ${e(symbol)} when voting opened, so you cannot vote on this decision.</p>${voteForm}`
    : `${hasPower ? `<p class="decision-vote-power">Your vote counts with ${e(power.text)}, the amount you held when voting opened.</p>` : ''}${voteForm}`;
  const votePanel = request ? requestActionControl(request) : `<section class="panel decision-vote"><h2>${e(voteTitle)}</h2>${voteBody}${execute ? '' : '<div id="decision-result" role="status"></div><div id="decision-execute-result" role="status"></div>'}</section>`;
  const discussion = await linkedDiscussion('decision', id, supplied);
  const href = row.status === 'Paused' && row.court?.coreDispute != null ? `<a class="textlink" href="#/decision-case/${e(id)}">View dispute</a>` : '';
  const side = statusCard(decisionStatusLine(row),href) + votePanel;
  const body = `<div class="decision-runs">${decisionScript(row.executionScript,row.token)}</div>${context ? `<p><a href="${e(context)}" target="_blank" rel="noopener noreferrer">Decision source ↗</a></p>` : ''}`;
  return itemView('decisions', {title:row.title || `Decision #${id}`, author:row.creator, body:`Decision #${id}`, createdAt:postDate(vote.startDate)}, discussion, {side,body});
}

function wireActivityChallenges() {
  document.querySelectorAll('.challenge-actions').forEach(container => {
    const output = container.querySelector('[data-challenge-result]'), actor = account;
    container.querySelector('[data-settle]')?.addEventListener('click', async () => {
      const input = {account:actor,actionId:container.dataset.actionId}; output.textContent = 'Checking details…';
      try { const result = await api('preview/settle',input); if (!container.isConnected || actor !== account) return; output.replaceChildren(); attachSigning(output,result.tx,`Settle challenge`,() => container.querySelector('[data-settle]').click()); }
      catch (error) { if (container.isConnected) output.textContent = displayError(error); }
    });
    container.querySelector('[data-dispute]')?.addEventListener('click', async () => {
      output.textContent = 'Checking details…';
      try {
        const kind = container.dataset.challengeKind, id = container.dataset.challengeId;
        const quote = await api(`escalation/${kind}/${encodeURIComponent(id)}?account=${encodeURIComponent(actor)}`);
        const input = {kind,id,account:actor};
        if (!quote.eligible && !quote.approvalReady) throw Error('This wallet cannot dispute yet. Check the fee balance and response period.');
        const path = quote.approvalReady ? 'preview/escalation-approval' : 'preview/escalation';
        const result = await api(path,input);
        if (!container.isConnected || actor !== account) return;
        result.tx._signingContext.observation = {path:`escalation/${kind}/${id}?account=${actor}`,value:quote};
        const fee = result.tx.display.amounts.find(item => item.label === 'Disputes fee')?.value;
        const open = fee ? `Open Dispute for ${fee}` : 'Open Dispute';
        const clear = result.step === 'clear';
        const approval = result.tx.display.amounts.find(item => item.label === 'Exact approval');
        const label = quote.approvalReady ? (clear ? 'Clear existing allowance' : `Approve ${approval.value}`) : open;
        // private 31337 Open Dispute review says what is approved, for which item, and what stopping leaves behind. Confirmed quote, intent and transaction values only.
        if (result.tx.deployment === 'test-dao-fork' && result.tx.chainId === 31337) {
          const tx = result.tx, approving = Boolean(quote.approvalReady), token = tx._signingContext.response?.walletBalance?.token;
          const subject = /^\d+$/.test(String(id)) ? `${kind === 'votes' ? 'Decision' : 'Proposal'} #${id}` : null;
          const spender = approving && tx.intent?.kind === 'token.approve' && tx.intent.funding === 'agreement.collateral' && /^0x095ea7b3(?:00){12}[0-9a-f]{40}[0-9a-f]{64}$/i.test(tx.data || '') ? `0x${tx.data.slice(34,74)}` : null;
          const destination = !approving && tx.contract === 'Agreement' && tx.intent?.kind === 'agreement.dispute' && /^0x[0-9a-f]{40}$/i.test(tx.to || '') ? tx.to : null;
          const allowance = token && /^\d+$/.test(String(quote.allowanceRaw ?? '')) ? formatExactAmount(String(quote.allowanceRaw),token).text : null;
          const rows = [];
          if (subject) rows.push(['Dispute on',subject]);
          if (spender) rows.push(['Spender · Agreement',spender,undefined,'escalation-address']);
          if (destination) rows.push(['Contract · Agreement',destination,undefined,'escalation-address']);
          if (allowance) rows.push(['Current approval',allowance]);
          const item = subject || 'this item', cost = fee || 'the fee';
          const note = !approving ? `Opens the dispute on ${item} and pays the ${fee ? `${fee} ` : ''}Disputes fee if the transaction succeeds. If you stop now, no dispute is opened and no fee is paid. Any approval already given to the Agreement stays in place.`
            : clear ? `Resets your ${allowance && BigInt(quote.allowanceRaw) > 0n ? `current ${allowance}` : 'existing'} approval for the Agreement to 0, so the next step can approve exactly ${cost}. This does not pay the fee or open the dispute. If you stop after this step, the approval stays at 0.`
            : `Lets the Agreement take up to ${approval.value} from this wallet for the Disputes fee. Approving does not pay the fee or open the dispute. If you stop after this step, this permission stays in place.`;
          tx._signingContext.escalationReview = {rows,note};
        }
        output.replaceChildren();
        await signStep(container, output, result.tx, label, () => container.querySelector('[data-dispute]').click(),
          quote.approvalReady ? [...(clear ? ['Approve fee'] : []), open] : []);
      } catch (error) { if (container.isConnected) output.textContent = displayError(error); }
    });
    const form = container.querySelector('[data-evidence]'); let revision = 0, reviewed = null;
    // The review is shown in the shared confirmation panel, so an edit withdraws that exact review too while it is still only awaiting consent.
    form?.addEventListener('input', () => {
      revision++; output.replaceChildren();
      const panel = activeSigningPanel;
      if (reviewed?.isConnected && panel?.contains(reviewed) && !signingPending() && panel.querySelector('[data-confirm-action]:not(:disabled):not([hidden])')) { dismissSigningPanel(panel); if (panel === transactionPanel) transactionPanel.hidden = true; else panel.replaceChildren(); }
      reviewed = null;
    });
    form?.addEventListener('submit', async event => {
      event.preventDefault(); const version = ++revision; output.textContent = 'Checking details…';
      try {
        const kind = container.dataset.challengeKind, id = container.dataset.challengeId;
        const input = Object.freeze({kind,id,account:actor,reference:form.elements.reference.value});
        const result = await api('preview/evidence',input);
        if (!container.isConnected || actor !== account || version !== revision) return;
        Object.defineProperty(result.tx,'_evidenceReview',{value:verifiedEvidence(result,input)});
          output.replaceChildren(); attachSigning(output,result.tx,'Submit evidence',() => form.requestSubmit()); reviewed = activeSigningPanel?.querySelector('[data-evidence-reference]') ?? null;
      } catch (error) { if (container.isConnected && version === revision) output.textContent = displayError(error); }
    });
  });
}
function depositInput(claimableRaw) {
  return `${claimableRaw / 10n**18n}.${String(claimableRaw % (10n**18n)).padStart(18,'0')}`.replace(/\.?0+$/,'');
}
function wireRetrieve() {
  const form = document.querySelector('#retrieve-form'); if (!form) return;
  document.querySelector('[data-retrieve-focus]')?.addEventListener('click', () => { form.scrollIntoView({block:'center'}); form.requestSubmit(); });
  const output = document.querySelector('#retrieve-result'); let revision = 0;
  form.addEventListener('input', () => { revision++; output.replaceChildren(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const version = ++revision, actor = account;
    const path = 'agreement-deposits?account=' + encodeURIComponent(actor);
    const token = {decimals:18,symbol:form.dataset.token};
    const select = deposits => ({claimableRaw:deposits.claimableRaw,token});
    output.textContent = 'Checking details…';
    try {
      const terms = select(await api(path));
      if (!/^\d+$/.test(terms.claimableRaw) || BigInt(terms.claimableRaw) === 0n) throw Error('There is no deposit to retrieve. Check your activity again later.');
      const amount = depositInput(BigInt(terms.claimableRaw));
      const label = 'Retrieve ' + formatExactAmount(terms.claimableRaw,token).text;
      const result = await api('preview/retrieve', {account:actor,amount});
      if (!form.isConnected || version !== revision || actor !== account) return;
      form.elements.amount.value = amount;
      form.querySelector('button').textContent = label;
      result.tx._signingContext.observation = {path,value:terms,select};
      output.replaceChildren(); attachSigning(output, result.tx, label, () => form.requestSubmit());
    } catch (error) { if (form.isConnected && version === revision) output.textContent = displayError(error); }
  });
}
function decisionReview(output, result, observed, path, supports) {
  const v = observed.data, old = v.voter?.state, power = /^\d+$/.test(String(observed.power)) ? BigInt(observed.power) : null;
  const rows = [];
  if (['Absent','Yea','Nay'].includes(old)) rows.push(['Vote recorded for this account',old === 'Yea' ? 'Yes' : old === 'Nay' ? 'No' : 'None',supports ? 'Yes' : 'No',true]);
  if (power !== null && ['Absent','Yea','Nay'].includes(old) && /^\d+$/.test(String(v.yea)) && /^\d+$/.test(String(v.nay))) {
    const yea = BigInt(v.yea), nay = BigInt(v.nay), yesAfter = yea - (old === 'Yea' ? power : 0n) + (supports ? power : 0n), noAfter = nay - (old === 'Nay' ? power : 0n) + (!supports ? power : 0n);
    if (yesAfter >= 0n && noAfter >= 0n) rows.push(['Yes',formatAmount(String(yea),observed.token).text,formatAmount(String(yesAfter),observed.token).text],['No',formatAmount(String(nay),observed.token).text,formatAmount(String(noAfter),observed.token).text]);
  }
  appendReviewRows(output,rows);
  if (result.tx?._signingContext) { const select = row => ({yea:row.data.yea,nay:row.data.nay,voter:row.data.voter,power:row.power,token:row.token}); result.tx._signingContext.observation = {path,value:select(observed),select}; }
}
function wireDecision(id) {
  const execution = document.querySelector("#decision-execute-form"); let executionRevision = 0;
  if (execution) {
    const resultBox = document.querySelector("#decision-execute-result");
    execution.addEventListener("input", () => { executionRevision++; resultBox.replaceChildren(); });
    execution.addEventListener("submit", async ev => {
      ev.preventDefault(); const version = ++executionRevision, actor = account; resultBox.textContent = "Checking details…";
      try {
        if (!walletConnected) throw Error("Connect your wallet to continue.");
        const result = await api("preview/decision-execute", { id, account: actor, executionScript: execution.elements.script.value });
        if (!execution.isConnected || executionRevision !== version || actor !== account) return;
        resultBox.replaceChildren(); appendReviewRows(resultBox,[['Decision status','Passed','Carried out']]); attachSigning(resultBox, result.tx, `Carry out Decision #${id}`, () => execution.requestSubmit());
      } catch (err) { if (execution.isConnected && executionRevision === version) resultBox.textContent = displayError(err); }
    });
  }
  const form = document.querySelector("#decision-form, #decision-representative-form"); if (!form) return;
  form.querySelectorAll('[data-choice]').forEach(button => button.addEventListener('click', () => { form.elements.choice.value = button.dataset.choice; }));
  const output = document.querySelector("#decision-result"); let revision = 0;
  form.querySelector('[data-decision-abstain]')?.addEventListener('click', () => {
    revision++;
    journeySteps.delete(form);
    output.textContent = 'No vote cast.';
  });
  form.addEventListener("input", () => { journeySteps.delete(form); revision++; output.replaceChildren(); });
  form.addEventListener("submit", async ev => {
    ev.preventDefault(); const version = ++revision, actor = account, choice = form.elements.choice.value; output.textContent = "Checking details…";
    try {
      if (!walletConnected) throw Error("Connect your wallet to continue.");
      const principal = form.elements.principal?.value.trim() || '';
      const input = { id, account: actor, supports: choice === "yes", ...(principal ? {principal} : {}) };
      const path = `decisions/${encodeURIComponent(id)}?account=${encodeURIComponent(principal || actor)}`;
      const observed = await decisionRead(path);
      const result = await api("preview/decision-vote", input);
      if (!form.isConnected || revision !== version || actor !== account) return;
      output.replaceChildren();
      decisionReview(output, result, observed, path, input.supports);
      attachSigning(output, result.tx, `Vote ${choice === "yes" ? "Yes" : "No"} on Decision #${id}${principal ? ` for ${principal}` : ""}`, () => form.requestSubmit());
    } catch (err) { if (form.isConnected && revision === version) output.textContent = displayError(err); }
  });
}
async function challenge(id) {
  const d = await api("proposals/" + encodeURIComponent(id));
  if (d.data.status !== "Active" || d.court.challengeState !== "Unchallenged") {
    const title = d.court.challengeState === "Waiting" ? "Proposal challenged" : "Challenge unavailable";
    return heading(title, d.court.challengeState === "Waiting" ? "The proposer can accept the settlement or open a Dispute." : "This proposal cannot be challenged now.") +
      `<a class="textlink" href="#/proposal/${e(id)}">View proposal #${e(id)}</a>`;
  }
  return `<nav class="crumbs"><a href="#/">Proposals</a> › <a href="#/proposal/${e(id)}">#${e(id)}</a> › Challenge</nav><div class="d-head t-rose"><div class="d-title"><span class="pill">Challenge</span><h1>Challenge proposal #${e(id)}</h1><div class="meta">${e(titleFor(id))}</div></div></div><div class="d-grid"><div class="col">${card("Challenge details", `<p class="notice">A challenge requires collateral and can incur Dispute fees. Enter only public context; it is included in the transaction.</p><form class="form" id="quote-form"><label>Challenger public address<input name="account" required value="${e(account)}" autocomplete="off"></label><button class="btn btn-primary" type="submit">Challenge proposal</button></form><div id="quote"></div>`)}${card("What happens next", `<p class="notice">Review the collateral and fees before confirming in your wallet.</p>${network === 'offline' ? '<a class="textlink" href="#/case/21">Explore the existing Disputes case →</a>' : '<a class="textlink" href="#/disputes">View Disputes →</a>'}`)}</div><aside class="rail">${panel("Challenge proposal", '<p class="note">Review the transaction before signing. Your wallet will ask you to confirm.</p>')}</aside></div>`;
}
function wireChallenge(id) {
  const form = document.querySelector("#quote-form"),
    output = document.querySelector("#quote");
  if (!form) return;
  let revision = 0;
  form.addEventListener("input", () => {
    revision++;
    output.replaceChildren();
  });
  async function loadCosts() {
    const version = ++revision;
    output.textContent = "Checking costs…";
    try {
      const actor = form.elements.account.value;
      const q = await api(
        `challenge/proposals/${id}?account=${encodeURIComponent(actor)}`,
      );
      if (!form.isConnected || revision !== version) return;
      if (
        q.kind !== "proposals" ||
        q.id !== id ||
        q.account.toLowerCase() !== actor.toLowerCase() ||
        !/^0x[0-9a-f]{64}$/i.test(q.blockHash)
      )
        throw Error("Could not verify the challenge costs. Check them again.");
      output.innerHTML = `<h3>Challenge costs</h3>${fields([
        ["Challenger collateral", formatAmount(q.challengerCollateralRaw, q.token)],
        ["Dispute fee", formatAmount(q.arbitratorFeeRaw, q.token)],
        ["Total escrow", formatAmount(q.totalDebitRaw, q.token)],
        ["Maximum settlement offer", formatAmount(q.maximumOfferRaw, q.token)],
      ])}${(q.eligible || q.approvalReady) && q.token ? `<form class="form" id="preview-form"><label>Settlement offer (${e(q.token?.symbol || "units unknown")})<input name="offer" value="0" inputmode="decimal" required></label><label>Public challenge context<textarea name="context" maxlength="500" required></textarea></label><button class="btn btn-primary" type="submit">Challenge proposal</button></form><div id="preview"></div>` : `<p class="notice">${q.eligible ? 'Token units are unavailable; the settlement offer cannot be entered.' : q.approvalReady ? 'Approval is needed before the challenge.' : 'This account is not eligible to challenge right now.'}</p>`}`;
      const rebuild = async () => {
        const original = output.querySelector('#preview-form');
        if (!original) return;
        const offer = original.elements.offer.value, context = original.elements.context.value;
        await loadCosts();
        const updated = output.querySelector('#preview-form');
        if (!updated || original === updated) return;
        updated.elements.offer.value = offer;
        updated.elements.context.value = context;
        updated.requestSubmit();
      };
      const pf = output.querySelector("#preview-form");
      if (!pf) return;
      const needsApproval = network === "deployment" && q.approvalReady;
      if (needsApproval) pf.querySelector('button').dataset.challengeApproval = '';
      let previewRevision = 0;
      pf.addEventListener("input", () => {
        journeySteps.delete(form);
        previewRevision++;
        output.querySelector("#preview").replaceChildren();
      });
      pf.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const previewVersion = previewRevision;
        const target = output.querySelector("#preview");
        target.textContent = "Checking the action…";
        try {
          const offer = pf.elements.offer.value,
            context = pf.elements.context.value.trim();
          if (!new RegExp(`^(0|[1-9]\\d*)(\\.\\d{1,${q.token.decimals}})?$`).test(offer))
            throw Error(
              `Enter a valid ${q.token.symbol} amount with at most ${q.token.decimals} decimal places.`,
            );
          const [whole, frac = ""] = offer.split(".");
          const raw = String(
            BigInt(whole) * 10n ** BigInt(q.token.decimals) + BigInt(frac.padEnd(q.token.decimals, "0") || "0"),
          );
          if (needsApproval) {
            const result = await api("preview/challenge-approval", {kind:"proposals", id, account:actor, offerHny:offer, context});
            if (!pf.isConnected || previewVersion !== previewRevision) return;
            result.tx._signingContext.observation = {path:`challenge/proposals/${id}?account=${actor}`,value:q};
            const clear = result.step === "clear";
            const label = clear ? "Clear the existing token allowance" : `Approve ${formatExactAmount(result.totalDebitRaw, result.token).text}`;
            target.replaceChildren();
            await signStep(form, target, result.tx, label, rebuild, [...(clear ? ["Approve deposit"] : []), "Challenge proposal"]);
            return;
          }
          const result = await api("preview/challenge", {
            kind: "proposals",
            id,
            account: actor,
            offerHny: offer,
            context,
          });
          if (!pf.isConnected || previewVersion !== previewRevision) return;
          if (
            result.submitted !== false ||
            result.id !== id ||
            result.actionId !== q.actionId ||
            result.settlementOfferRaw !== raw
          )
            throw Error("The challenge details changed. Check the costs again.");
          target.innerHTML = `<h3>Challenge costs</h3>${fields([
            ["Settlement offer", formatAmount(result.settlementOfferRaw, result.token)],
            ["Total escrow", formatAmount(result.totalDebitRaw, result.token)],
          ])}<p class="notice">Your wallet will ask you to confirm.</p>`;
          if (result.tx?._signingContext) result.tx._signingContext.observation = {path:`challenge/proposals/${id}?account=${actor}`,value:q};
          await signStep(form, target, result.tx, `Challenge proposal #${id}, ${formatAmount(result.challengerCollateralRaw, result.token).text} collateral and ${formatAmount(result.arbitratorFeeRaw, result.token).text} fee`, rebuild);
        } catch (err) {
          if (pf.isConnected && previewVersion === previewRevision)
            target.textContent = displayError(err);
        }
      });
    } catch (err) {
      if (form.isConnected && version === revision)
        output.textContent = displayError(err);
    }
  }
  form.addEventListener("submit", event => { event.preventDefault(); void loadCosts(); });
}
const keeperPill = (label, tone = 'blue') => `<span class="pill journey-pill t-${tone}">${e(label)}</span>`;
const keeperFacts = rows => `<dl class="keeper-facts">${rows.filter(([,value]) => value != null).map(([name, value]) => `<div><dt>${e(name)}</dt><dd>${e(value)}</dd></div>`).join('')}</dl>`;
const keeperCaseHref = row => row.kind === 'votes' ? `#/decision-case/${e(row.id)}` : `#/case/${e(row.id)}`;
const keeperCaseName = row => `Case #${row.keeper.coreId}`;
function keeperRaw(value) {
  if (!/^(0|[1-9]\d*)(?:\.\d{1,18})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(18, '0'));
}
const keeperInput = raw => {
  const n = BigInt(raw), fraction = (n % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return `${n / 10n ** 18n}${fraction ? '.' + fraction : ''}`;
};

function keeperStep(index, state, title, description, note, control = '') {
  return `<li class="keeper-step" data-state="${state}"${state === 'current' ? ' aria-current="step"' : ''}>${index === null ? '' : `<span class="keeper-step-number" aria-hidden="true">${index}</span>`}<div><h2>${e(title)}</h2>${description ? `<p>${e(description)}</p>` : ''}${note ? `<small>${e(note)}</small>` : ''}${control}</div></li>`;
}
const keeperWikiLink = wrapper => {
  if (network === 'offline') return '';
  const link = '<a class="keeper-text-link" href="#/wiki/become-a-keeper">How Keepers work</a>';
  return wrapper === 'section' ? `<section>${link}</section>` : `<p class="note">${link}</p>`;
};
const keeperLoss = held => journeyCallout('amber', `${held} at risk per seat`, 'Missing a ruling or ruling against the final result costs the held stake. If you miss a ruling or fall below the minimum after a loss, your available stake returns to your wallet and you stop being a Keeper.');
// This app's signing check answered that rulings are not taken here. A failed check is not a refusal and says nothing.
const keeperRulingOffHere = () => network === 'deployment' && signingChecked && !signingAllowed;
const keeperOffHereStatus = ['Ruling due, can’t rule here', 'rose'];
function keeperStakeCaps(group) {
  const maxPerKeeper = group.maxStakePerJurorRaw ? BigInt(group.maxStakePerJurorRaw) : null;
  const maxTotal = group.maxTotalStakedRaw ? BigInt(group.maxTotalStakedRaw) : null;
  const totalStaked = group.totalStakedRaw ? BigInt(group.totalStakedRaw) : 0n;
  const remainingTotal = maxTotal !== null ? (maxTotal > totalStaked ? maxTotal - totalStaked : 0n) : null;
  const current = BigInt(group.standing?.stakeRaw || '0');
  const deposited = BigInt(group.standing?.depositedRaw || '0');
  const otherCourts = deposited > current ? deposited - current : 0n;
  const keeperCap = maxPerKeeper !== null ? (maxPerKeeper > otherCourts ? maxPerKeeper - otherCourts : 0n) : null;
  const totalCap = remainingTotal !== null ? current + remainingTotal : null;
  const effectiveMax = keeperCap !== null && totalCap !== null ? (keeperCap < totalCap ? keeperCap : totalCap) : (keeperCap ?? totalCap);
  const capKind = effectiveMax === null ? null : (totalCap !== null && (keeperCap === null || totalCap < keeperCap) ? 'total' : 'keeper');
  return { effectiveMax, capKind };
}
function keeperWeightLabel(raw, minimum) {
  if (!raw || raw <= 0n || !minimum || minimum <= 0n) return null;
  const scale = minimum >= 10n ** 12n ? 10n ** 12n : 1n;
  const num = Number(raw / scale);
  const den = Number(minimum / scale);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return null;
  const ratio = Math.sqrt(num / den);
  const formatted = ratio >= 10 ? String(Math.round(ratio)) : String(Number(ratio.toFixed(2)));
  return `${formatted}× minimum (√stake)`;
}
function keeperStakeForm(group, active, changing) {
  const { standing, minimumStakeRaw, token } = group;
  const minimum = keeperInput(minimumStakeRaw);
  const threshold = BigInt(minimumStakeRaw);
  const current = BigInt(standing.stakeRaw);
  const { effectiveMax } = keeperStakeCaps(group);
  const fmt = raw => formatExactAmount(String(raw), token).text;
  const options = [[minimum, `${minimum} · minimum`]];
  if (changing) {
    const middle = threshold + ((current - threshold) / (2n * 10n ** 18n)) * 10n ** 18n;
    if (middle > threshold && middle < current) options.push([keeperInput(middle), keeperInput(middle)]);
    options.push(['0', 'Withdraw all']);
  } else if (effectiveMax !== null) {
    if (effectiveMax > threshold) {
      const candidates = ['1', '5', '10', '25', '50', '100', '300', '500']
        .filter(a => {
          const r = keeperRaw(a);
          return r !== null && r > threshold && r < effectiveMax;
        });
      const picks = candidates.length <= 2 ? candidates : [candidates[0], candidates[Math.floor((candidates.length - 1) / 2)]];
      for (const amount of picks) options.push([amount, amount]);
      const maxStr = keeperInput(effectiveMax);
      if (!options.some(([v]) => v === maxStr)) options.push([maxStr, `${maxStr} · max`]);
    }
  } else {
    for (const amount of ['300', '500']) if (keeperRaw(amount) > threshold) options.push([amount, amount]);
  }
  const hint = changing ? '' : `${fmt(standing.balanceRaw)} in your wallet`;
  return `<form class="keeper-form form" id="keeper-stake-form" data-keeper-stake="${e(JSON.stringify(group))}" data-case="${e(active ? keeperCaseName(active) : '')}">
    <div class="keeper-form-head${changing ? ' changing' : ''}"><h3>${changing ? 'Change your stake' : 'Your stake'}</h3>${hint ? `<span>${e(hint)}</span>` : ''}</div>
    <label class="keeper-input"><input name="target" inputmode="decimal" value="${changing ? keeperInput(current) : minimum}" aria-label="Target stake" maxlength="80" autocomplete="off" required><span>${e(token.symbol)}</span></label>
    <div class="keeper-quick">${options.map(([value, label]) => `<button type="button" data-stake-value="${value}">${label}</button>`).join('')}<button type="button" data-stake-other>Other amount</button></div>
    <p class="keeper-warning" data-stake-warning hidden></p><div data-stake-ledger></div>${changing ? '' : keeperLoss(fmt(group.heldPerSeatRaw))}<button class="btn btn-primary" type="submit" disabled>Stake</button><p data-stake-note class="note" role="status"></p>
  </form><div id="keeper-stake-result" role="status"></div>`;
}
function wireKeeperAmount(form) {
  const group = JSON.parse(form.dataset.keeperStake), { token, standing } = group;
  const field = form.elements.target, submit = form.querySelector('[type=submit]');
  const fmt = n => formatExactAmount(String(n), token).text;
  const current = BigInt(standing.stakeRaw), balance = BigInt(standing.balanceRaw);
  const held = BigInt(standing.heldRaw), deposited = BigInt(standing.depositedRaw);
  const minimum = BigInt(group.minimumStakeRaw);
  const caps = keeperStakeCaps(group);
  const warning = form.querySelector('[data-stake-warning]');
  const paint = () => {
    field.style.width = `${Math.max(1, field.value.length)}ch`;
    const raw = keeperRaw(field.value);
    const change = raw === null ? 0n : raw - current;
    const wantExit = raw === 0n && current > 0n;
    const unlocked = deposited > held ? deposited - held : 0n;
    const withdrawal = change < 0n ? (-change < unlocked ? -change : unlocked) : 0n;
    const increases = change > 0n;
    const overCap = increases && caps.effectiveMax !== null && raw > caps.effectiveMax;
    const valid = raw !== null && change !== 0n && (wantExit || raw >= minimum) &&
      !overCap && change <= balance && (!increases || standing.eligible && group.hiddenVotes === false);
    const label = wantExit ? withdrawal ? `Withdraw ${fmt(withdrawal)}` : 'Withdraw your stake' :
      change < 0n ? `Lower stake to ${fmt(raw)}` : increases ? `Stake ${fmt(change)}` : current ? 'Review stake change' : 'Stake';
    submit.disabled = !valid;
    submit.textContent = label;
    for (const button of form.querySelectorAll('[data-stake-value]')) button.setAttribute('aria-pressed', String(field.value === button.dataset.stakeValue));
    warning.hidden = !wantExit;
    warning.textContent = `Withdrawing ends new draws${held > 0n ? ' and leaves any open rulings due' : ''}.`;
    const weight = valid && raw > 0n ? keeperWeightLabel(raw, minimum) : null;
    const rows = wantExit ? [[group.stakingOpen ? 'Back to your wallet now' : 'Back to your wallet when applied', fmt(withdrawal)], ['Held until cases settle', held ? fmt(held) : null]] :
      [['Your Keeper stake after', raw === null ? null : fmt(raw)], ['Draw weight', weight], increases ? ['Left in your wallet', fmt(balance - change)] : ['Back to your wallet', fmt(withdrawal)]];
    form.querySelector('[data-stake-ledger]').innerHTML = valid ? keeperFacts(rows) : '';
    const message = !valid ? raw === current ? 'Choose a new stake amount.' :
      overCap ? (caps.capKind === 'total' ? `The court’s remaining stake limit allows up to ${fmt(caps.effectiveMax)}.` : `Maximum stake per Keeper is ${fmt(caps.effectiveMax)}.`) :
      change > balance ? 'Your wallet does not have enough tokens.' :
      increases && group.hiddenVotes !== false ? 'Changing Keeper stake is unavailable.' : increases && !standing.eligible ? 'Get verified before increasing your stake.' : `Enter at least ${fmt(minimum)} or withdraw all.` :
      increases ? 'Approve the increase, then stake it.' :
      wantExit && held > 0n ? 'Collect any remaining held stake after settlement.' : '';
    form.querySelector('[data-stake-note]').textContent = [message, valid && !group.stakingOpen ? increases && isPrivateHoneyDev() ? 'After the draw, someone must apply the increase before it counts.' : 'The change waits until the draw ends.' : ''].filter(Boolean).join(' ');
  };
  form.addEventListener('input', paint);
  for (const button of form.querySelectorAll('[data-stake-value]')) button.addEventListener('click', () => {
    field.value = button.dataset.stakeValue;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  form.querySelector('[data-stake-other]').addEventListener('click', () => { field.focus(); field.select(); });
  paint();
}
async function keeperStanding() {
  const actor = walletConnected ? account : null;
  const [group, assignments] = await Promise.all([
    api(actor ? `keeper?account=${encodeURIComponent(actor)}` : 'keeper'),
    actor ? api(`keeper-cases?account=${encodeURIComponent(actor)}`).catch(() => null) : Promise.resolve(null),
  ]);
  const { standing, token, hiddenVotes } = group;
  const cases = assignments?.rows?.filter(row => row.keeper && row.status !== 'settled') || [];
  const needsRuling = cases.find(row => row.status === 'ruling-needed' || row.status === 'unavailable');
  const active = needsRuling || cases[0];
  const fmt = raw => formatExactAmount(String(raw), token).text;
  const held = fmt(group.heldPerSeatRaw);
  const minimum = fmt(group.minimumStakeRaw);
  const staked = BigInt(standing?.stakeRaw || '0') > 0n;
  const eligible = standing?.eligible;
  const pending = standing?.queuedStakeRaw?.at(-1);
  const wait = pending !== undefined;
  const canSign = actor && signingAllowed && deploymentValidated;
  const status = needsRuling ? (needsRuling.status === 'unavailable' ? ['Cannot rule here', 'rose'] : keeperRulingOffHere() ? keeperOffHereStatus : ['Ruling needed', 'amber']) : staked ? ['Keeper', 'green'] : wait ? ['Stake waiting'] : isPrivateHoneyDev() && !active && BigInt(standing?.collectRaw || '0') > 0n ? ['No active stake'] : ['Not a Keeper yet'];
  const canApply = canSign && group.stakingOpen && BigInt(group.waitingChanges) > 0n;
  // Reopening staking is its own reviewed action; applying a waiting change stays separate.
  const canReopen = canSign && group.stakingOpen === false && group.reopen?.available === true && group.reopen.action === 'reopen-staking' && Number(group.reopen.phase) === 2 && String(group.reopen.disputesWithoutJurors) === '0';
  const wantsNewStake = !staked && eligible && !wait && hiddenVotes === false && canSign;
  const reopenFirst = canReopen && wantsNewStake;
  const queueButton = canApply ? '<button class="btn btn-primary keeper-step-action" type="button" data-keeper-action="apply-waiting">Make the change now</button><div id="keeper-queue-result" role="status"></div>'
    : canReopen ? '<button class="btn btn-primary keeper-step-action" type="button" data-keeper-action="reopen-staking">Reopen court staking</button><div id="keeper-queue-result" role="status"></div>' : '';
  const waitTitle = wait ? staked ? `Your change to ${fmt(pending)}` : `Your stake of ${fmt(pending)}` : 'Waiting stake changes';
  const waitBanner = wait || canApply || canReopen ? journeyCallout('amber',
    !wait && canReopen ? (reopenFirst ? 'Step 1: Reopen court staking' : 'Staking is closed for the court') : `${waitTitle} ${group.stakingOpen ? 'can be made now' : 'is waiting'}`,
    group.stakingOpen ? '' :
    canReopen ? (wait ? 'Staking is closed for the whole court. Reopening it does not make this change.' : reopenFirst ? 'All open cases have Keepers drawn. Reopen staking first (1 transaction) so your stake counts immediately instead of sitting in a delayed queue.' : 'All open cases have Keepers drawn. Anyone can reopen staking for the whole court.') :
    BigInt(pending) > BigInt(standing.stakeRaw) ? isPrivateHoneyDev() ? 'This increase doesn’t count yet. Anyone can apply it after the draw. Keep enough tokens and allowance available until then.' : 'Keep the tokens and allowance available until the draw ends.' :
    `You can still be drawn with ${fmt(standing.stakeRaw)} until the change is made.`, queueButton) : '';
  const collect = canSign && BigInt(standing.collectRaw) > 0n ? `<button class="btn btn-quiet keeper-step-action" type="button" data-keeper-action="collect">Collect ${e(fmt(standing.collectRaw))}</button><div id="keeper-collect-result" role="status"></div>` : '';
  const changing = staked && location.hash === '#/disputes/change-stake';
  const changeForm = canSign && changing ? keeperStakeForm(group, active, true) : '';
  const changeLink = canSign && staked && !changing ? '<a class="keeper-text-link" href="#/disputes/change-stake">Change your stake</a>' : '';
  const blocked = hiddenVotes !== false ? journeyCallout('rose', isPrivateHoneyDev() ? 'New or increased Keeper stake is unavailable' : 'Keeper stake is unavailable', hiddenVotes === true ? 'Cases here use hidden rulings you cannot cast from this app.' : 'Try again to check whether cases use hidden rulings.') : '';
  const noWallet = !actor ? '<button class="btn btn-primary keeper-step-action" type="button" data-keeper-connect>Connect wallet</button>' : '';
  const stakeForm = wantsNewStake ? (reopenFirst ? `<details class="keeper-delayed-fallback"><summary>Or queue a delayed stake anyway</summary>${keeperStakeForm(group, active, false)}</details>` : keeperStakeForm(group, active, false)) : '';
  const deadline = needsRuling && utcSecondsDate(needsRuling.deadline);
  const caseButton = active && ['ruling-needed', 'unavailable', 'appeal', 'ready-to-settle', 'ruled'].includes(active.status) ?
    `<a class="btn btn-primary keeper-step-action" href="${keeperCaseHref(active)}">Open ${e(keeperCaseName(active))}</a>` : '';
  const nextStep = needsRuling
    ? needsRuling.status !== 'unavailable' && keeperRulingOffHere() ? `Your ruling is due on ${keeperCaseName(needsRuling)}, but you can’t rule here` : `${needsRuling.status === 'unavailable' ? 'Check' : 'Read the evidence and rule on'} ${keeperCaseName(needsRuling)}`
    : active?.status === 'ready-to-settle' ? `${keeperCaseName(active)} is ready to settle`
    : active?.status === 'appeal' ? `Follow the appeal window for ${keeperCaseName(active)}`
    : active?.status === 'ruled' ? `Wait for voting to close on ${keeperCaseName(active)}`
    : active ? `Wait for voting to open on ${keeperCaseName(active)}`
    : assignments?.coverage === 'partial' || !assignments ? 'Check your cases for assignments'
    : 'Wait to be drawn for a case';
  // This app answered that it does not take stakes or rulings here (a checked refusal, not a failed read). Says nothing about the court or other wallet actions.
  const readOnly = network === 'deployment' && signingChecked && !signingAllowed && !staked;
  const readOnlyNote = readOnly ? `<div class="keeper-closed">${journeyCallout('neutral', 'You can read cases here, but can’t stake or rule', 'Open a dispute to read its evidence. No wallet is needed.')}</div>` : '';
  const duties = staked ? `<ol class="keeper-steps">${keeperStep(null, 'current', nextStep, '', deadline ? `Voting can be closed after ${deadline}, or sooner once every seat has voted` : '', caseButton)}</ol>${changeForm}` :
    `<ol class="keeper-steps">
      ${keeperStep(1, eligible ? 'done' : 'current', eligible ? 'You are a verified member' : 'Become a verified member', '', '', actor && !eligible ? `<a class="keeper-text-link" href="#/u/${e(actor)}/attest">Get verified</a>` : readOnly ? noWallet.replace('btn-primary', 'btn-quiet') : noWallet)}
      ${keeperStep(2, eligible && !readOnly ? 'current' : 'ahead', `Stake ${token.symbol}`, 'A stake gives a chance of being drawn, not a guaranteed case.', '', stakeForm)}
      ${keeperStep(3, 'ahead', 'Wait to be drawn for a case', 'Check here for cases you are drawn for.', '')}
      ${keeperStep(4, 'ahead', 'Read the evidence and rule', '', '')}
    </ol>${stakeForm || wait ? '' : keeperLoss(held)}<p class="note keeper-leave">Lowering or withdrawing a stake can wait, and stake held on a case stays held until the case settles.</p>`;
  return `<aside id="keeper-standing" class="keeper-journey keeper-rail" aria-labelledby="keeper-standing-title">
    <section class="panel"><h2 id="keeper-standing-title">Your Keeper standing</h2>${readOnlyNote}
      ${standing ? `<div class="keeper-status">${keeperPill(...status)}<span>Minimum stake ${e(minimum)}</span></div>` : keeperFacts([['Minimum stake', minimum]])}
      ${standing ? keeperFacts([['Verified member', eligible ? 'Yes' : 'Not yet'], ['Keeper stake', fmt(standing.stakeRaw)], ['Held on cases', fmt(standing.heldRaw)]]) : '<p>Connect a wallet to see your standing.</p>'}
      ${wholeAmount(group.totalStakedRaw) ? keeperFacts([['Staked by Keepers',fmt(group.totalStakedRaw)]]) : ''}
      ${collect}${actor ? `<div class="keeper-standing-links"><a class="keeper-text-link" href="#/disputes/your-cases">View your cases</a>${changeLink}</div>` : ''}
      ${readOnly ? '' : keeperWikiLink()}
    </section>
    <section class="panel" aria-label="Keeper duties">${waitBanner}${blocked}${duties}</section>
  </aside>`;
}
const keeperRuling = (choice, kind) => {
  const subject = kind === 'votes' ? 'decision' : 'proposal';
  return { '2': `The ${subject} stands`, '1': `The ${subject} is cancelled`, '0': 'Refuse to rule' }[choice];
};
// Case brief dates and deadlines: absolute UTC to the second, from the chain reading.
function utcSecondsDate(raw) {
  if (!wholeAmount(raw)) return null;
  const timestamp = Number(raw) * 1000;
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return null;
  return new Date(timestamp).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}
function keeperDate(raw, dayOnly = false) {
  if (!wholeAmount(raw)) return null;
  const timestamp = Number(raw) * 1000;
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return null;
  return friendlyDate(new Date(timestamp), !dayOnly);
}
const keeperCaseStatuses = {
  'ruling-needed': ['Ruling needed', 'amber'], ruled: ['You ruled', 'green'],
  unavailable: ['Cannot rule here', 'rose'], appeal: ['Appeal window', 'blue'],
  'ready-to-settle': ['Ready to settle', 'blue'], settled: ['Settled', 'neutral'], waiting: ['Waiting', 'blue']
};
function keeperResultText(result, fmt) {
  if (!result) return 'The case is settled.';
  const lost = result.lostRaw && BigInt(result.lostRaw) > 0n;
  if (lost && fmt(result.lostRaw)) return `You lost ${fmt(result.lostRaw)}.`;
  if (result.lossSeats) return 'You lost held stake.';
  if (BigInt(result.returnedRaw) > 0n) return 'Your held stake was released.';
  return 'The case is settled.';
}
async function yourKeeperCases(page) {
  const crumbs = '<nav class="crumbs"><a href="#/disputes">← Disputes</a></nav>';
  if (!walletConnected) return `<div class="keeper-journey">${crumbs}<header><h1>Your cases</h1><p>Connect a wallet to see cases you were drawn for.</p></header><button class="btn btn-primary" type="button" data-keeper-connect>Connect wallet</button>${keeperWikiLink()}</div>`;
  const address = encodeURIComponent(account);
  const [data, group] = await Promise.all([api(`keeper-cases?account=${address}&page=${page}`), api(`keeper?account=${address}`)]);
  const { standing, token } = group, fmt = raw => formatExactAmount(String(raw), token).text;
  const ranks = ['ruling-needed', 'unavailable', 'ruled', 'appeal', 'ready-to-settle', 'waiting', 'settled'];
  const rows = data.rows.filter(row => row.keeper).toSorted((a, b) => ranks.indexOf(a.status) - ranks.indexOf(b.status));
  const needed = rows.filter(row => row.status === 'ruling-needed'), offHere = keeperRulingOffHere();
  const list = rows.map(row => {
    const { result, ruling } = row.keeper;
    const holding = fmt(BigInt(row.keeper.heldPerSeatRaw) * BigInt(row.seats.length));
    const deadline = utcSecondsDate(row.deadline);
    const final = ruling?.tied ? 'The rulings were tied.' : ruling ? `${keeperRuling(ruling.choice, row.kind)}.` : '';
    const own = row.seats.find(seat => seat.voted);
    const [label, tone] = offHere && row.status === 'ruling-needed' ? keeperOffHereStatus : keeperCaseStatuses[row.status] || keeperCaseStatuses.waiting;
    const held = `${holding} held`;
    const seats = `You hold ${row.seats.length} of ${row.totalSeats} seats. ${held}.`;
    const notes = {
      'ruling-needed': seats,
      unavailable: held,
      ruled: own && row.seats.every(seat => seat.choice === own.choice) ? `Your ruling: ${keeperRuling(own.choice, row.kind)}. ${held}.` : held,
      appeal: `${final} ${held}.`.trim(),
      'ready-to-settle': final,
      settled: [final, result ? keeperResultText(result, fmt) : ''].filter(Boolean).join(' '),
      waiting: seats
    };
    const detail = row.status === 'ruling-needed' && deadline ? `Voting can be closed after ${deadline}, or sooner once every seat has voted` :
      row.status === 'appeal' && deadline ? `Appeal window can be closed from ${deadline}, or from its midpoint if no choice is fully funded` : label;
    const resultTone = row.status === 'settled' && result ? BigInt(result.returnedRaw) > 0n ? 'green' : 'rose' : tone;
    const link = `<a class="${row.status === 'ruling-needed' ? 'btn btn-primary keeper-step-action' : 'keeper-text-link'}" href="${keeperCaseHref(row)}">Open ${e(keeperCaseName(row))}</a>`;
    const subject = row.kind === 'votes' ? 'decision' : 'proposal';
    return `<li class="keeper-step t-${resultTone}" data-state="${row.status === 'ruling-needed' ? 'current' : 'ahead'}"><span class="keeper-step-number" aria-hidden="true">${e(row.keeper.coreId)}</span><div><h2>${e(keeperCaseName(row))} · Should ${e(row.title ? `“${row.title}”` : `${subject} #${row.id}`)} stand?</h2>${notes[row.status] ? `<p>${e(notes[row.status])}</p>` : ''}<small>${e(detail)}</small>${link}</div></li>`;
  });
  return `<div class="keeper-journey">${crumbs}${needed.length ? `<div class="keeper-status">${keeperPill(...(offHere ? keeperOffHereStatus : keeperCaseStatuses['ruling-needed']))}</div>` : ''}<header><h1>Your cases</h1></header>
  <div class="keeper-columns"><section class="keeper-roster"><ol class="keeper-steps keeper-inbox">${list.join('')}</ol>${list.length ? '' : emptyState('No cases on this page', 'When you are drawn for a case, it will appear here.')}${data.coverage === 'partial' ? '<p class="note">Some cases could not be checked. Try again to refresh this page.</p>' : ''}
  ${page > 1 || data.hasNext ? `<nav class="keeper-pages" aria-label="Your cases pages">${page > 1 ? `<a href="#/disputes/your-cases/${page - 1}">Previous</a>` : ''}<span>Page ${page}</span>${data.hasNext ? `<a href="#/disputes/your-cases/${page + 1}">Next</a>` : ''}</nav>` : ''}</section>
  <aside class="keeper-rail"><section><h2>Your Keeper standing</h2>${keeperFacts([['Verified member', standing.eligible ? 'Yes' : 'Not yet'], ['Keeper stake', fmt(standing.stakeRaw)], ['Held on cases', fmt(standing.heldRaw)], ['Cases to rule on this page', needed.length ? String(needed.length) : null]])}</section>${keeperWikiLink('section')}</aside></div></div>`;
}

// The jury read failed while the proposal/decision read succeeded. Render only what that
// primary read states: the Agreement challenge link, its challenger, opening date and
// challenge state. No Keeper, seat, ruling, round, deadline or evidence values, and no controls.
// Anything else (no linked case, evidence page) keeps the original jury error.
async function caseFactsOnly(id, kind, d, supplied, evidencePage, juryError, discussionPromise, decisionRowPromise) {
  if (evidencePage || !d.court || !['Disputed', 'Accepted', 'Rejected', 'Voided'].includes(d.court.challengeState)) throw juryError;
  const isDecision = kind === 'votes', subject = isDecision ? 'decision' : 'proposal', Subject = isDecision ? 'Decision' : 'Proposal';
  const decisionRow = isDecision ? await (decisionRowPromise ?? readAvailable(`decisions/${id}`)) : null;
  const label = d.metadata?.title || d.data?.title || d.title || decisionRow?.title || (!isDecision ? list.find(row => String(row.id) === String(id))?.title : null) || `${Subject} #${id}`;
  const heading = `Should ${label === `${Subject} #${id}` ? label : `“${label}”`} stand?`;
  const caseNumber = /^\d+$/.test(d.court.coreDispute || '') ? `Case #${d.court.coreDispute}` : null;
  const challenger = d.court.challenger || null;
  const opened = d.challengeOpenedAt ? friendlyDate(new Date(d.challengeOpenedAt)) : null;
  const who = challenger ? `<span class="case-party-address" title="${e(challenger)}">${e(walletShort(challenger))}</span>` : 'A member';
  const subjectLink = `<a class="textlink" href="#/${isDecision ? 'decisions' : 'proposal'}/${e(id)}">${Subject} #${e(id)}${label === `${Subject} #${id}` ? '' : ` “${e(label)}”`}</a>`;
  const closedText = { Accepted: `${Subject} #${id} is cancelled.`, Rejected: `${Subject} #${id} stands.`, Voided: `Voided: ${Subject} #${id} stands.` }[d.court.challengeState];
  const outcome = closedText ? `<section class="case-brief-block case-outcome" aria-labelledby="case-outcome-title"><h2 id="case-outcome-title">Outcome</h2><p class="case-outcome-line"><b>${e(closedText)}</b></p><p class="note">From the Agreement challenge record. How Keepers ruled is not shown.</p></section>` : '';

  // Keeper data did not load. Say what is unknown and offer a reload; the Agreement record alone decides whether an outcome is shown.
  const missing = 'Keeper rulings, deadlines and evidence links did not load.';
  const reload = '<p class="case-reload"><button type="button" class="btn btn-quiet" data-case-reload>Reload</button></p>';
  const unknown = closedText ? '' : `<section class="case-brief-block case-standing case-unloaded" data-case-missing aria-labelledby="case-standing-title"><h2 id="case-standing-title">Where it stands</h2><p class="case-standing-line"><b>Current status unknown.</b></p><p>${missing} No ruling is shown.</p>${reload}</section>`;
  const body = `<div class="case-brief"${closedText ? ' data-case-closed' : ''}>${outcome}${unknown}<section class="case-brief-block case-happened" aria-labelledby="case-happened-title"><h2 id="case-happened-title">What happened</h2><p>${who} challenged ${subjectLink}${opened ? ` on ${e(opened)}` : ''}.${caseNumber ? ` The challenge went to Disputes as ${e(caseNumber)}.` : ''}</p></section>${closedText ? `<div class="case-brief-block case-unloaded" data-case-missing><p class="note case-missing">${missing}</p>${reload}</div>` : ''}</div>`;
  const discussion = await (discussionPromise ?? linkedDiscussion(isDecision ? 'decision-case' : 'case', id, supplied));
  return itemView('disputes', {title:heading, body:'', author:d.court.challenger, createdAt:d.challengeOpenedAt && Date.parse(d.challengeOpenedAt)}, discussion, {status:caseKicker(caseNumber, undefined, d.court.state), body});
}

async function caseView(id, kind = 'proposals', supplied, evidencePage = false) {
  const connected = walletConnected, actor = connected ? account : '0x0000000000000000000000000000000000000001';
  const isDecision = kind === 'votes';
  const discussionPromise = evidencePage ? Promise.resolve(null) : linkedDiscussion(isDecision ? 'decision-case' : 'case', id, supplied);
  const decisionRowPromise = isDecision ? readAvailable(`decisions/${id}`) : Promise.resolve(null);
  let juryError = null;
  const [d, j] = await Promise.all([api(`${kind}/${id}`), api(`jury/${kind}/${id}?account=${encodeURIComponent(actor)}`).catch(err => { juryError = err; return null; })]);
  if (!j) return caseFactsOnly(id, kind, d, supplied, evidencePage, juryError, discussionPromise, decisionRowPromise);
  const { jury, keeper } = j;
  const subject = isDecision ? 'decision' : 'proposal';
  const proposalHref = isDecision ? `#/decisions/${e(id)}` : `#/proposal/${e(id)}`;
  if (!d.court || !jury || !['Disputed', 'Accepted', 'Rejected', 'Voided'].includes(d.court.challengeState)) throw Error('No linked Disputes case.');
  const token = isDecision ? d.tokens?.voting : d.tokens?.support;
  const validToken = token?.address && jury.riskToken?.toLowerCase() === token.address.toLowerCase();
  const fmt = raw => validToken && /^\d+$/.test(String(raw ?? '')) ? formatExactAmount(String(raw), token).text : null;
  const owned = connected ? jury.seats : [], pending = owned.filter(seat => !seat.voted);
  const held = fmt(jury.stakeAtRiskRaw ?? (keeper && owned.length ? String(BigInt(keeper.heldPerSeatRaw) * BigInt(owned.length)) : null));
  const phase = jury.period;
  const voting = phase === 'vote' || phase === 'commit';
  const unavailable = owned.length > 0 && pending.length > 0 && voting && (jury.hiddenVotes || jury.paused || !jury.kitActive);
  const ruled = owned.length > 0 && !pending.length;
  const result = keeper?.result;
  const settled = keeper?.settled;
  const currentStake = settled && owned.length ? await api(`stake?account=${encodeURIComponent(actor)}`).catch(() => null) : null;
  const currentAmount = currentStake?.token?.symbol === token?.symbol ? fmt(currentStake?.currentStakeRaw) : null;
  const ready = phase === 'execution' && keeper !== null && keeper !== undefined && !settled;
  const canSign = connected && signingAllowed && deploymentValidated;
  const canRule = canSign && jury.canPreview && !unavailable;
  const offHere = connected && keeperRulingOffHere() && voting && pending.length > 0 && !unavailable;
  const deadline = utcSecondsDate(j.timing?.timeThreshold);
  const outcome = keeper?.ruling?.tied ? 'The rulings were tied' : keeper?.ruling ? keeperRuling(keeper.ruling.choice, kind) : '';
  const ownChoice = ruled && owned.every(seat => seat.choice === owned[0].choice) ? keeperRuling(owned[0].choice, kind) : null;
  const caseNumber = keeper ? `Case #${keeper.coreId}` : /^\d+$/.test(d.court.coreDispute || '') ? `Case #${d.court.coreDispute}` : 'Disputes case';
  const decisionRow = isDecision ? await decisionRowPromise : null, decisionTitle = decisionRow?.title;
  const label = d.metadata?.title || d.data?.title || d.title || decisionTitle || (!isDecision ? list.find(row => String(row.id) === String(id))?.title : null) || `${isDecision ? 'Decision' : 'Proposal'} #${id}`;
  const heading = `Should ${label === `Proposal #${id}` || label === `Decision #${id}` ? label : `“${label}”`} stand?`;
  const amount = !isDecision && !signaling(d.data) ? formatAmount(d.data?.requestedAmount, d.tokens?.requested).text : null;
  const missed = 'You stop being a Keeper and your available stake returns to your wallet.';
  const resultLost = result && (result.lossSeats ? Number(result.lossSeats) > 0 : result.lostRaw && BigInt(result.lostRaw) > 0n);
  const callout = settled ? journeyCallout(result ? resultLost ? 'rose' : 'green' : 'neutral', result ? `Settled. ${keeperResultText(result, fmt)}` : 'Case settled', result?.removed ? '' : outcome) :
    ready ? journeyCallout('blue', `${outcome ? outcome + '. ' : ''}This case can now be settled`) :
    phase === 'appeal' ? journeyCallout('blue', `Voting closed${outcome ? ': ' + outcome.toLowerCase() : ''}`, 'The side that lost has only the first half of the window to fund an appeal.') :
    unavailable ? journeyCallout('rose', jury.hiddenVotes ? 'Hidden rulings cannot be cast here' : 'Ruling is currently unavailable', pending.length ? `Missing your ruling costs the held stake. ${missed}` : '') :
    voting && ruled ? journeyCallout('green', ownChoice ? `You ruled: ${ownChoice.toLowerCase()}` : 'You ruled', 'Voting can close once all seats have ruled.') :
    offHere ? journeyCallout('rose', 'You can’t rule here', `Your ruling is still due. Missing it costs the held stake. ${missed}`) :
    voting && pending.length ? journeyCallout('amber', 'Missing your ruling costs the held stake', missed) :
    phase === 'execution' ? journeyCallout('blue', 'Settlement status unavailable') :
    journeyCallout('blue', voting ? 'Keepers are ruling' : 'Evidence is open');
  const caseHref = `#/${isDecision ? 'decision-case' : 'case'}/${e(id)}`;
  if (evidencePage) {
    const evidenceItems = (j.evidence?.items || []).flatMap(item => {
      const href = proposalLink(item.uri);
      if (!href) return [];
      const sender = item.submitter?.toLowerCase();
      const role = sender && sender === d.court.challenger?.toLowerCase() ? 'the challenger' :
        sender && sender === d.data?.submitter?.toLowerCase() ? 'the proposer' : null;
      return [{ href, title: String(item.uri), by: sender ? `From ${role || walletShort(sender)}` : '', external: true }];
    });
    const evidence = [{ href: proposalHref, title: `${isDecision ? 'Decision' : 'Proposal'} #${id}: ${label}` }, ...evidenceItems];
    const evidenceRows = evidence.map(({ href, title, by, external }) =>
      `<li><a class="textlink${external ? ' evidence-reference' : ''}" href="${e(href)}"${external ? ' rel="noopener noreferrer" target="_blank"' : ''}>${e(title)}${external ? ' ↗' : ''}</a>${by ? `<p class="note">${e(by)}</p>` : ''}</li>`).join('');
    return `<section class="case-evidence-page"><a class="textlink" href="${caseHref}">Back to dispute</a><h1>Evidence</h1><p class="note">${e(caseNumber)}</p>${j.evidence?.status === 'unavailable' ? '<p class="note">Evidence links are unavailable. Reload to try again.</p>' : ''}<ul>${evidenceRows}</ul>${keeperWikiLink()}</section>`;
  }
  const facts = voting && (ruled || !canRule) && !jury.hiddenVotes && jury.votesCast != null ?
    keeperFacts([['Rulings cast so far', `${jury.votesCast} of ${jury.totalSeats} seats`]]) : '';
  const options = [['submitter', '2'], ['challenger', '1'], ['refuse', '0']];
  const caseFacts = keeperFacts([[owned.length > 1 ? 'Held for your seats' : 'Held for your seat',pending.length ? held : null],['Voting can be closed after',(canRule || offHere) && deadline ? `${deadline}, or sooner once every seat has voted` : null]]);
  const ballot = `<form id="ballot-form" class="form" data-keeper-ballot="${e(JSON.stringify({ caseNumber, held, seats: pending.length, totalSeats: jury.totalSeats, deadline, kind, jury }))}"><fieldset class="ballot-choices"><legend class="keeper-screen-reader">Choose your ruling</legend>${options.map(([value, choice], i) => `<label><input type="radio" name="choice" value="${value}" ${i === 0 ? 'required' : ''}><span>${keeperRuling(choice, kind)}</span></label>`).join('')}</fieldset><label>Reason<textarea name="justification" maxlength="500" required></textarea></label>${caseFacts}${facts}<button class="btn btn-primary" type="submit">Cast ruling</button><p class="note">Your ruling and reason are public and final.</p></form><div id="ballot-result" role="status"></div>`;
  const votes = keeper?.tally && !jury.hiddenVotes ? `<ul class="keeper-tally">${options.map(([value, choice]) => `<li>${keeperRuling(choice, kind)} · ${e(keeper.tally[value])}</li>`).join('')}</ul>` : '';
  const resultFacts = result ? keeperFacts([['Held for your seats, released', BigInt(result.returnedRaw) > 0n ? fmt(result.returnedRaw) : null],
    ['Held for your seats, lost', resultLost ? fmt(result.lostRaw) : null], ['Share added to Keeper stake', fmt(result.stakeShareRaw)],
    ['Share paid to wallet', fmt(result.walletShareRaw)], ['Case fee paid to wallet', fmt(result.feeRaw)], ['Your Keeper stake now', currentAmount]]) : '';
  const reasons = (jury.hiddenVotes && voting ? [] : keeper?.reasons || []).map(reason => `<p class="keeper-public-reason">${e(reason)}</p>`).join('');
  const cardTitle = settled ? (owned.length ? 'Your result' : 'Result') : ready ? 'Keeper rewards pending' : phase === 'appeal' ? `Rulings · ${jury.totalSeats} seats` : owned.length ? `Your ruling · ${owned.length} ${owned.length === 1 ? 'seat' : 'seats'}` : 'Rulings';
  const actionPanel = canSign && !isDecision ? '<div id="case-actions-panel" hidden><h2 class="keeper-screen-reader">Disputes actions</h2><div id="case-actions"><div id="case-actions-controls"></div><div id="case-actions-result" role="status"></div></div></div>' : '';
  // Rewards pending on a proposal case whose action panel is withheld from a connected reader. A checked refusal and a failed check are different facts; a reader without a wallet and a decision case are told nothing.
  const settleHere = ready && connected && !isDecision && network === 'deployment' && !signingAllowed ?
    `<p class="note" data-settle-here="${signingChecked ? 'refused' : 'unchecked'}">${signingChecked ? 'You can’t settle rewards here. Check back for the result.' : 'Honey couldn’t check whether you can settle rewards here. Reload to try again.'}</p>` : '';
  const resultReason = result?.removed ? 'You missed a ruling.' :
    resultLost ? (result.lossSeats === owned.length ? 'You ruled against the final result.' : 'Some of your seats ruled against the final result.') :
    ownChoice || outcome;
  // A resolved, settled case read by someone without a seat: the brief already states the result.
  const bareResult = Boolean(settled) && !owned.length && ['Accepted', 'Rejected', 'Voided'].includes(d.court.challengeState);
  const standingLink = settled && owned.length && isPrivateHoneyDev() ? '<p class="note"><a class="textlink" href="#/disputes#keeper-standing" data-keeper-standing-link>View Keeper standing</a></p>' : '';
  const rulingCard = settled ? `${bareResult ? '' : `<p>${e(resultReason)}</p>`}${resultFacts}${standingLink}${actionPanel}` :
    ready ? `<p>Anyone can settle Keeper rewards. Each seat's held stake is released or penalized by its ruling, and it can take more than one step.</p>${settleHere}${facts}${actionPanel}` :
    phase === 'appeal' ? `${votes}${reasons}${facts}${actionPanel}` :
    unavailable ? facts :
    canRule ? ballot + actionPanel : `${reasons}${facts}${votes}${actionPanel}`;
  const panelData = { caseNumber, held, seats: jury.totalSeats, outcome };
  const discussion = await discussionPromise;
  const side = statusCard(`<span class="note">${e(caseNumber)} · Round ${(BigInt(jury.roundId) + 1n).toString()}</span><a class="textlink" href="${caseHref}/evidence">Evidence</a>`) +
    `<div class="keeper-journey keeper-case" data-keeper-case="${e(JSON.stringify(panelData))}"><section class="keeper-roster keeper-ruling${bareResult ? ' keeper-ruling-bare' : ''}">${bareResult ? '' : `<h2>${e(cardTitle)}</h2>`}${canRule ? '' : caseFacts}${rulingCard}${!canRule && !settled && !ready ? callout : ''}</section></div>`;
  const brief = caseBrief({ e, id, kind, label, d, j, connected, account: actor, proposer: d.data?.submitter || decisionRow?.creator || null,
    amount: amount && amount !== 'Unavailable' ? amount : null, canRule, unavailable: unavailable || offHere, caseNumber, date: utcSecondsDate,
    day: iso => iso && friendlyDate(new Date(iso)), short: walletShort, ruling: choice => keeperRuling(choice, kind), link: proposalLink });
  return itemView('disputes', {title:heading, body:'', author:d.court.challenger, createdAt:d.challengeOpenedAt && Date.parse(d.challengeOpenedAt)}, discussion, {status:caseKicker(caseNumber, phase, d.court.state), side, body:brief.html});
}

function keeperLedger(output, tx, review, rows, prose) {
  if (tx?._signingContext) {
    tx._signingContext.keeperReview = review;
    tx._signingContext.panelTitle = review.title;
  }
  output.replaceChildren();
  if (rows.some(([, value]) => value != null)) {
    const ledger = document.createElement('div'); ledger.className = 'support-preview';
    for (const [label, value] of rows) if (value != null) ledger.append(reviewRow(label, value).row);
    output.append(ledger);
  }
  if (prose) {
    const note = document.createElement('p'); note.className = 'note'; note.textContent = prose; output.append(note);
  }
}
function wireBallot(id) {
  const form = document.querySelector('#ballot-form');
  if (!form) return;
  const terms = JSON.parse(form.dataset.keeperBallot), { jury } = terms;
  const output = document.querySelector('#ballot-result');
  const button = form.querySelector('[type=submit]');
  let revision = 0;
  form.addEventListener('input', () => {
    revision++;
    output.replaceChildren();
    const choice = { submitter: '2', challenger: '1', refuse: '0' }[form.elements.choice.value];
    button.textContent = choice ? `Cast ruling: ${keeperRuling(choice, terms.kind)}` : 'Cast ruling';
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const version = ++revision, actor = account, choice = form.elements.choice.value;
    const justification = form.elements.justification.value.trim();
    const label = keeperRuling({ submitter: '2', challenger: '1', refuse: '0' }[choice], terms.kind);
    if (!justification || !label) { output.textContent = 'Choose a ruling and enter your public reason.'; return; }
    output.textContent = 'Checking the action…';
    try {
      const result = await api('preview/jury', { kind: terms.kind, id, account: actor, roundId: jury.roundId,
        voteIds: jury.seats.filter(seat => !seat.voted).map(seat => seat.voteId), choice, justification });
      if (!form.isConnected || version !== revision || actor !== account) return;
      if (result.simulation !== 'success' || result.roundId !== jury.roundId || result.from.toLowerCase() !== actor.toLowerCase())
        throw Error('The ruling details changed. Review your choice again.');
      keeperLedger(output, result.tx, { title: choice === 'refuse' ? label : `Rule that ${label.toLowerCase()}`,
        heading: `${terms.caseNumber} · ${document.querySelector('.forum-opener h1')?.textContent || ''}`, caption: 'What you confirm', confirm: 'Cast ruling' },
        [['Your ruling', label], ['Seats you rule for', `${terms.seats} of ${terms.totalSeats}`],
          ['Held for your seats', terms.held ? `${terms.held}, stays held` : null], ['Voting can be closed after', terms.deadline ? `${terms.deadline}, or sooner once every seat has voted` : null]],
        `Your reason is public: “${justification}” A ruling cannot be changed once it is cast.`);
      attachSigning(output, result.tx, `Cast your ruling on ${terms.caseNumber}`, () => form.requestSubmit(), async () => {
        if (version !== revision) throw Error('Your ruling changed. Review it again.');
      });
    } catch (err) {
      if (form.isConnected && version === revision) output.textContent = displayError(err);
    }
  });
}
function wireKeeperPage() {
  document.querySelector('[data-keeper-connect]')?.addEventListener('click', () => walletButton.click());
  wireKeeperStake();
  for (const button of document.querySelectorAll('[data-keeper-action]')) {
    const action = button.dataset.keeperAction;
    const output = document.querySelector(action === 'collect' ? '#keeper-collect-result' : '#keeper-queue-result');
    button.onclick = async () => {
      const actor = account;
      output.textContent = 'Checking your Keeper standing…';
      button.disabled = true;
      try {
        const result = await api('preview/keeper-action', { account: actor, action });
        if (!button.isConnected || account !== actor) return;
        const group = await api(`keeper?account=${encodeURIComponent(actor)}`);
        if (!button.isConnected || account !== actor) return;
        const fmt = raw => formatExactAmount(String(raw), group.token).text;
        if (action === 'reopen-staking') {
          if (group.stakingOpen !== false || group.reopen?.available !== true) { await refreshTransactionCards(); return; }
          if (result.simulation !== 'success' || result.submitted !== false || result.intent?.kind !== 'court.passPhase' || result.phase?.from !== '2' || result.phase?.to !== '0' || String(result.tx?.from).toLowerCase() !== actor.toLowerCase())
            throw Error('The court details changed. Review reopening again.');
          const title = 'Reopen staking for the court';
          keeperLedger(output, result.tx, { title, heading: 'Keeper court', caption: 'What you confirm', confirm: 'Reopen staking' },
            [['Staking for the court', 'Closed → Open'], ['Your Keeper stake', `${fmt(group.standing?.stakeRaw || '0')}, no change`], ['Waiting stake changes', 'Not applied in this step']],
            'This reopens staking for every Keeper in the court, not only for you. No stake changes in this step. Applying a waiting change is a separate action afterwards.');
          attachSigning(output, result.tx, title, () => button.click());
          return;
        }
        const collect = action === 'collect';
        const label = collect ? `Collect ${fmt(result.collectRaw)}` : 'Make the change now';
        const wallet = BigInt(group.standing.balanceRaw);
        const rows = collect
          ? [['In your wallet', `${fmt(wallet)} → ${fmt(wallet + BigInt(result.collectRaw))}`], ['Available to collect', `${fmt(result.collectRaw)} → ${fmt(0n)}`], ...(isPrivateHoneyDev() && validAddress(result.tx?.from) ? [['Receiving wallet', result.tx.from]] : [])]
          : [['Waiting changes in this step', result.iterations]];
        keeperLedger(output, result.tx, { title: label, heading: 'Your Keeper stake', confirm: collect ? 'Collect' : label }, rows,
          collect ? 'The released tokens go to your wallet.' : 'Anyone can apply the waiting changes. Increases may fail if the wallet balance or allowance has changed.');
        attachSigning(output, result.tx, label, () => button.click());
      } catch (err) { if (output.isConnected) output.textContent = displayError(err); }
      finally { if (button.isConnected) button.disabled = false; }
    };
  }
}
function wireKeeperStake() {
  const form = document.querySelector('#keeper-stake-form');
  if (!form) return;
  wireKeeperAmount(form);
  const group = JSON.parse(form.dataset.keeperStake), output = document.querySelector('#keeper-stake-result');
  let revision = 0;
  form.addEventListener('input', () => { journeySteps.delete(form); revision++; output.replaceChildren(); });
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    const version = ++revision, actor = account, target = form.elements.target.value, raw = keeperRaw(target);
    if (raw === null || !walletConnected) return;
    const live = () => form.isConnected && version === revision && actor === account;
    const walletTurn = walletGeneration, stakeRoute = location.hash, privateDev = isPrivateHoneyDev();
    output.textContent = 'Checking stake…';
    try {
      const path = `stake?account=${encodeURIComponent(actor)}`;
      const current = await api(path);
      if (!live()) return;
      const before = BigInt(current.currentStakeRaw), change = raw - before;
      if (change > 0n && !current.eligible) {
        output.textContent = 'Get verified before increasing your stake.';
        return;
      }
      const allowance = BigInt(current.allowanceRaw);
      const approval = change > allowance, clear = approval && allowance !== 0n;
      const result = approval ? await api('preview/stake-allowance', { account: actor, mode: clear ? 'clear' : 'increase', target })
        : await api('preview/stake', { account: actor, target }).catch(err => {
          if (err?.previewPath !== 'preview/stake' || err.code !== 'simulation' || !privateDev || !isPrivateHoneyDev()
            || change <= 0n || !live() || !walletConnected || walletGeneration !== walletTurn || location.hash !== stakeRoute
            || current.token?.decimals !== 18 || !/^[a-zA-Z0-9._-]{1,16}$/.test(current.token.symbol || '')) throw err;
          // The approved limit can exceed this increase. Keep all 18 decimals when needed.
          const permitted = `${keeperInput(allowance)} ${current.token.symbol}`;
          throw Error(`Honey couldn’t preview this increase. No stake request was sent. At the last check, Disputes had permission to take up to ${permitted}. Reload to check your stake before trying again.`);
        });
      if (!live()) return;
      const context = result.tx._signingContext;
      if (!context) throw Error('Could not verify this action. Review it again.');
      const stakeTerms = value => ({ ...value, keeperWalletRaw: value.balanceRaw });
      context.observation = { path, value: stakeTerms(current), select: stakeTerms };
      if (result.currentStakeRaw !== undefined && result.currentStakeRaw !== current.currentStakeRaw) throw Error('Your stake changed. Review the amount again.');
      const fmt = n => formatExactAmount(String(n), current.token).text;
      const wallet = BigInt(current.balanceRaw), held = BigInt(current.totalLockedRaw), total = BigInt(current.totalStakeRaw);
      const unlocked = total > held ? total - held : 0n;
      const refund = change < 0n ? (-change <= unlocked ? -change : unlocked) : 0n;
      const increase = change > 0n, exit = raw === 0n;
      const immediate = approval ? group.stakingOpen : result.delivery === 'immediate';
      const amount = fmt(increase ? change : refund);
      const actionLabel = increase ? `Stake ${amount}` : exit ? 'Withdraw your Keeper stake' : `Lower your stake to ${fmt(raw)}`;
      const allowLabel = `Allow Disputes to take ${amount}`;
      const completed = journeySteps.get(form) || [];
      const allowed = increase && !approval && completed.some(step => step.kind === 'token.approve' && step.amount === String(change));
      const review = { title: increase && before === 0n ? `${actionLabel} as a Keeper` : actionLabel,
        heading: before === 0n ? 'Become a Keeper' : 'Your Keeper stake', allowed,
        confirm: approval ? 'Continue in your wallet' : increase ? 'Stake' : exit ? 'Withdraw stake' : 'Lower stake' };
      const number = n => fmt(n).replace(` ${current.token.symbol}`, '');
      const rows = [['Your Keeper stake', `${number(before)} → ${number(raw)}`],
        [immediate ? 'In your wallet' : 'In your wallet when applied', `${number(wallet)} → ${number(wallet + (increase ? -change : refund))}`],
        ...(increase ? [['Held for each seat you are drawn for', number(group.heldPerSeatRaw)], ['Minimum stake', number(current.minimumStakeRaw)]]
          : [[form.dataset.case ? 'Held on ' + form.dataset.case : 'Held on cases', held > 0n ? `${number(held)}, stays held` : null]])];
      const note = increase ? `Staked ${current.token.symbol} stays in the court until you withdraw.${immediate ? '' : ' Staking is closed while a draw is active; this change will queue until staking reopens.'}` :
        `Amounts are in ${current.token.symbol}.${immediate ? '' : ' Staking is closed while a draw is active; this change will queue until staking reopens.'}`;
      keeperLedger(output, result.tx, review, rows, note);
      await signStep(form, output, result.tx, approval ? clear ? `Clear the existing ${current.token.symbol} allowance` : allowLabel : actionLabel,
        () => form.requestSubmit(), approval ? [...(clear ? [allowLabel] : []), actionLabel] : []);
    } catch (err) { if (live()) output.textContent = displayError(err); }
  });
}
async function wireKeeperCase(id, kind = 'proposals', current = () => true) {
  if (!current()) return;
  wireBallot(id);
  // Reload keeps keyboard focus on the control when the read fails again.
  document.querySelector('[data-case-reload]')?.addEventListener('click', async () => { viewCache.delete(viewCacheKey(`#/${kind === 'votes' ? 'decision-case' : 'case'}/${id}`)); await render(); document.querySelector('[data-case-reload]')?.focus(); });
  document.querySelector('[data-case-jump]')?.addEventListener('click', ev => {
    const target = document.querySelector(ev.currentTarget.dataset.caseJump);
    target?.scrollIntoView({ block: 'start' }); target?.querySelector('input, textarea, button')?.focus({ preventScroll: true });
  });
  if (kind === 'proposals') await wireCaseActions(id);
}
// Evidence-period jury steps from the server quote's `draw` field. `pass-phase` is the court-wide step shared by every
// case; `draw` and `start-voting` act on this case only. Returns null (nothing shown, nothing offered) unless the private
// session is validated and the quote is coherent: one due step that matches its scope and the single offered action.
const JURY_STEPS = ['pass-phase', 'draw', 'start-voting'];
function juryProgress(quote) {
  const d = quote?.draw, offered = (Array.isArray(quote?.actions) ? quote.actions : []).filter(action => JURY_STEPS.includes(action));
  const privateMode = Boolean(privateSigning && signingAllowed && deploymentValidated);
  const publicDrawMode = !privateMode && typeof quote?.account === 'string' && publicJuryDrawSubject(quote.account);
  if (!d || typeof d !== 'object' || (!privateMode && !publicDrawMode) || quote.period !== 0) return null;
  const when = d.until === undefined ? '' : /^[1-9]\d{0,11}$/.test(d.until) ? keeperDate(d.until) : null;
  if (when === null) return null;
  const view = (offer, scope, title, body, next) => ({ offer, scope, title, body, next, key: [d.step, d.scope, d.from, d.iterations, d.reason, d.until].join('|') });
  if (JURY_STEPS.includes(d.step)) {
    if (offered.length !== 1 || offered[0] !== d.step || d.scope !== (d.step === 'pass-phase' ? 'court' : 'case')) return null;
    if (d.step === 'pass-phase') {
      if (d.from === 0) return view('pass-phase', 'court', 'Prepare the jury draw', 'The court must move on before any jury can be drawn. This step is shared by every open case, not only this one. Anyone can send it.', 'After it confirms: the court waits for its randomness. Nothing is drawn for this case yet.');
      if (d.from === 1) return view('pass-phase', 'court', 'Open jury drawing', 'The court\u2019s randomness is ready. This step opens jury drawing for every case waiting for a jury, not only this one. Anyone can send it.', 'After it confirms: the jury for this case can be drawn.');
      return null;
    }
    if (d.step === 'draw') {
      if (!/^([1-9]|1[0-6])$/.test(d.iterations || '')) return null;
      return view('draw', 'case', 'Draw the jury', `This draws up to ${d.iterations} ${d.iterations === '1' ? 'seat' : 'seats'} from staked Keepers. Anyone can send it.`, 'After it confirms: the drawn seats are fixed. If seats remain, draw again. Voting can start once every seat is drawn and the evidence time has passed.');
    }
    return view('start-voting', 'case', 'Start voting', 'Every seat is drawn and the evidence time has passed. This moves the case into voting. Anyone can send it.', 'After it confirms: Keepers drawn for this case can cast their rulings.');
  }
  if (d.step !== 'wait' || offered.length) return null;
  const until = when ? ` until ${when}` : '';
  if (d.reason === 'min-staking-time' && d.scope === 'court') return view(null, 'court', 'Waiting on the court', `The court keeps stake changes open${until}. There is nothing to send now.`, 'Then the court can be moved on, a step shared by every open case.');
  if (d.reason === 'randomness' && d.scope === 'court') return view(null, 'court', 'Waiting on the court', `The court is waiting for its randomness${until}. There is nothing to send now.`, 'Then the court can open jury drawing, a step shared by every open case.');
  if (d.reason === 'evidence-time' && d.scope === 'case') return view(null, 'case', 'Waiting for evidence time', `The jury is drawn. Evidence stays open${until}. There is nothing to send now.`, 'Then voting can be started for this case.');
  if (d.reason === 'paused' && d.scope === 'case') return view(null, 'case', 'Waiting after a pause', `The court was paused, and this case waits${until}. There is nothing to send now.`, 'Then voting can be started for this case.');
  return null;
}
function juryProgressNode(jury) {
  const box = document.createElement('div'); box.className = 'jury-progress'; box.dataset.juryProgress = jury.offer || 'wait'; box.dataset.juryScope = jury.scope;
  const add = (tag, cls, text) => { const node = document.createElement(tag); node.className = cls; node.textContent = text; box.append(node); };
  add('span', 'jury-scope', jury.scope === 'court' ? 'Whole court' : 'This case only'); add('h3', 'jury-title', jury.title); add('p', 'jury-body', jury.body); add('p', 'jury-next note', jury.next);
  return box;
}
async function wireCaseActions(id) {
  const controls = document.querySelector('#case-actions-controls'), output = document.querySelector('#case-actions-result'), wrapper = document.querySelector('#case-actions-panel');
  if (!controls || !output) return;
  if (!walletConnected) return;
  const actor = account;
  try {
    const quote = await api(`case-actions/${encodeURIComponent(id)}?account=${encodeURIComponent(actor)}`);
    if (!controls.isConnected || actor !== account) return;
    const labels = { 'open-appeal':'Open appeal period', 'close-appeal':'Close appeal period',
      'settle-rewards':'Settle case', 'deliver-ruling':'Deliver Disputes ruling', 'resolve':'Resolve Agreement challenge',
      'pass-phase':'Advance the whole court', 'draw':'Draw the jury for this case', 'start-voting':'Start voting on this case' };
    controls.replaceChildren();
    // Jury steps are shown only from a coherent server quote in the validated private session; anything else offers nothing.
    const jury = juryProgress(quote);
    quote.actions = quote.actions.filter(action => labels[action] && (!JURY_STEPS.includes(action) || jury?.offer === action));
    wrapper.querySelector('[data-jury-progress]')?.remove();
    if (jury) controls.before(juryProgressNode(jury));
    // Guidance names only the actions this quote enables, and drops any stale jump.
    const note = document.querySelector('[data-case-actions-note]');
    document.querySelectorAll('[data-case-actions-jump]').forEach(node => node.remove());
    // The quote lists open-appeal by period alone; only the preview check proves it can open. Never call it available.
    // on public chain-100 test-dao, case.draw is also unsimulated in the quote (preview proves staked Keepers and pin).
    const checkFirst = { 'open-appeal':'Check if the appeal period can open', ...(!privateSigning ? { draw:'Check and draw the jury for this case' } : {}) }, sure = quote.actions.filter(action => !checkFirst[action]);
    if (note) { note.hidden = !quote.actions.length; note.textContent = [sure.length ? `Available now in case actions: ${sure.map(action => labels[action]).join(', ')}.` : '', quote.actions.includes('open-appeal') ? 'In case actions you can check if the appeal period can open. It can open once every seat has voted or the voting time has ended.' : '', !privateSigning && quote.actions.includes('draw') ? 'In case actions you can check and prepare drawing the jury for this case.' : ''].filter(Boolean).join(' '); }
    if (!quote.actions.length) { wrapper.hidden = !jury; if (!jury) output.replaceChildren(); return; }
    wrapper.hidden = false;
    // On phones the case actions sit below the brief; offer the same jump the ballot has.
    const role = document.querySelector('.case-role');
    if (role && !role.querySelector('[data-case-actions-jump]')) {
      const jump = document.createElement('button'); jump.type = 'button'; jump.className = 'btn btn-quiet case-jump'; jump.dataset.caseActionsJump = '';
      jump.textContent = 'Go to case actions';
      jump.addEventListener('click', () => { wrapper.scrollIntoView({ block: 'start' }); controls.querySelector('button')?.focus({ preventScroll: true }); });
      role.append(jump);
    }
    const heading = wrapper.querySelector('h2');
    if (heading) heading.textContent = quote.actions.length === 1 ? checkFirst[quote.actions[0]] || labels[quote.actions[0]] : 'Disputes actions';
    for (const action of quote.actions) {
      const button = document.createElement('button'); button.type = 'button'; button.className = action === 'settle-rewards' ? 'btn btn-primary' : 'btn btn-quiet'; button.textContent = checkFirst[action] || labels[action];
      button.onclick = async () => {
        button.disabled = true; output.textContent = 'Checking the case…';
        try {
          const current = await api(`case-actions/${encodeURIComponent(id)}?account=${encodeURIComponent(actor)}`);
          if (controls.isConnected && actor === account && JURY_STEPS.includes(action) && (!current.actions.includes(action) || juryProgress(current)?.key !== jury?.key)) { await wireCaseActions(id); if (output.isConnected) output.textContent = 'The court or the case changed. Nothing was sent. The current step is shown above.'; return; }
          if (!controls.isConnected || actor !== account || !current.actions.includes(action)) throw Error('The case changed. Refresh and try again.');
          const result = await api('preview/case-action', {id,account:actor,action});
          if (!controls.isConnected || actor !== account) return;
          const settle = action === 'settle-rewards';
          const terms = JSON.parse(wrapper.closest('[data-keeper-case]').dataset.keeperCase);
          if (settle) keeperLedger(output, result.tx, { title: `Settle ${terms.caseNumber}`, heading: terms.outcome ? `${terms.caseNumber} · ${terms.outcome.toLowerCase()}` : terms.caseNumber, confirm: 'Settle case' },
            [['Held for your seats before settling', terms.held], ['Seats on this case', terms.seats ? String(terms.seats) : null]],
            'Settling processes Keeper rewards: what is held for each seat is released or penalized by its ruling, and it can take more than one step. Anyone can settle. It does not deliver the ruling or resolve the Agreement challenge.');
          else output.replaceChildren();
          if (JURY_STEPS.includes(action)) {
            // Both court transitions use pass-phase. Match the preview itself before describing its consequences.
            const step = juryProgress(result), context = result.tx?._signingContext;
            if (!context || result.action !== action || step?.offer !== action || step.key !== jury.key ||
                result.coreId !== current.coreId || result.localId !== current.localId) throw Error('The case changed. Refresh and try again.');
            const consequence = step.offer === 'pass-phase' && result.draw.from === 0
              ? 'This step is shared by every open case. The court then waits for randomness. No Keeper is drawn yet.'
              : `${step.body} ${step.next}`;
            context.panelTitle = step.title;
            context.consentRows = [['Scope', step.scope === 'court' ? 'Whole court' : 'This case only', consequence]];
          }
          attachSigning(output,result.tx,settle ? `Settle ${terms.caseNumber}` : labels[result.action],() => button.click(), async () => {
            await validateAppealPreview(hash => api(`case-actions/${encodeURIComponent(id)}?account=${encodeURIComponent(actor)}&blockHash=${encodeURIComponent(hash)}`), result, provider);
          }, JURY_STEPS.includes(action) ? () => { if (controls.isConnected && actor === account) wireCaseActions(id); } : undefined);
        } catch (err) { if (output.isConnected) output.textContent = action === 'open-appeal' && err?.code === 'simulation' ? 'Honey couldn’t verify that the appeal period can open. Nothing was sent.' : displayError(err); }
        finally { if (button.isConnected) button.disabled = false; }
      };
      controls.append(button);
    }
  } catch (err) { if (controls.isConnected) { wrapper.hidden = false; controls.textContent = displayError(err); } }
}
const identityDrafts = new Map();
// The owner's name and bio editor, beside the account they describe. Nothing typed is kept anywhere
// but the form, so a changed session cannot carry one account's words to another.
let profileSavedFor = null;
function insertProfileAbout(root, content = '') {
  const anchor = root.querySelector('.membership') || root.querySelector('.social-profile');
  anchor.insertAdjacentHTML('afterend', `<div class="identity-about">${content}</div>`);
  return root.querySelector('.identity-about');
}

function ownProfileEditor(root, address, saved, state) {
  root.querySelector('#agent-profile-form')?.closest('details')?.remove();
  const about = root.querySelector('.identity-about') || insertProfileAbout(root);
  const who = address.toLowerCase();
  const signedIn = () => walletConnected && deploymentValidated && account?.toLowerCase() === who && sessionAccount?.toLowerCase() === who;
  if (!signedIn()) { about.insertAdjacentHTML('beforeend', '<p class="identity-can">Sign in with this account to edit its display name and bio.</p>'); return; }
  if (!root.querySelector('.membership')) about.insertAdjacentHTML('beforeend', `<p class="identity-can">Signed in with this account, you can post, reply, and edit the display name and bio shown here.${state === 'verified' ? '' : state === 'unavailable' ? ' That does not make this account a verified member. Verification is a separate application, and its status could not be loaded just now.' : ' That does not make this account a verified member. Verification is a separate application, and its status is below.'}</p>`);
  about.insertAdjacentHTML('beforeend', `${profileSavedFor === who ? '<p class="identity-saved" role="status">Profile saved.</p>' : ''}<details class="identity-edit"><summary>${saved?.displayName ? 'Edit name and bio' : 'Add a name and bio'}</summary><form id="own-profile-form" class="form"><label>Display name <input name="displayName" maxlength="80" required autocomplete="off" value="${e(saved?.displayName || '')}"></label><label>Bio <textarea name="bio" maxlength="1000" rows="4">${e(saved?.bio || '')}</textarea></label><p class="note">Shown alongside your wallet address. Display names aren't unique.</p><div class="identity-edit-actions"><button class="btn btn-primary" type="submit">Save</button><button class="btn btn-quiet" type="button" data-edit-cancel>Cancel</button></div><p class="identity-edit-status" role="status"></p></form></details>`);
  profileSavedFor = null;
  const form = about.querySelector('#own-profile-form'), status = form.querySelector('.identity-edit-status'), save = form.querySelector('[type=submit]');
  form.querySelector('[data-edit-cancel]').addEventListener('click', () => { form.reset(); status.textContent = ''; const details = form.closest('details'); details.open = false; details.querySelector('summary').focus(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    // A different or ended session must not save, or keep, what was typed for this account.
    if (!signedIn()) { form.elements.displayName.value = ''; form.elements.bio.value = ''; writeEnded = {path:'write/profile', route:location.hash}; void render(); return; }
    save.disabled = true; status.textContent = 'Saving…';
    try {
      await api('write/profile', { topic:'community', displayName:form.elements.displayName.value, bio:form.elements.bio.value }, form);
      if (!form.isConnected) return;
      profileSavedFor = who; void render();
    } catch (error) {
      if (!form.isConnected) return;
      if (!signedIn()) { form.elements.displayName.value = ''; form.elements.bio.value = ''; return; }
      save.disabled = false; status.textContent = `${displayError(error)} Nothing was saved. Your text is still here, so you can try again.`;
    }
  });
}
// The whole account, readable and selectable. The first six and last four characters are the
// short form shown next to posts, so they are marked to match by eye.
const fullAccount = address => `<span class="mono identity-account" data-account-address="${e(address)}"><b>${e(address.slice(0, 6))}</b>${e(address.slice(6, -4))}<b>${e(address.slice(-4))}</b></span>`;
// An empty list means "nothing" only when the reads behind it succeeded.
function fillActivityEmpty(empty) {
  const tracked = empty.closest('#activity-tracked'), unread = tracked?.dataset.unread === 'true', other = tracked?.dataset.readOnly === 'true';
  empty.innerHTML = activityFilter !== 'All' ? emptyState('No matching activity', 'Choose another activity filter.')
    : unread ? emptyState('Activity could not be loaded', `Nothing is listed because some records for ${other ? 'this account' : 'your account'} could not be read. That is not the same as no activity.`, '<button class="btn btn-quiet" type="button" data-activity-reload>Try again</button>')
    : other ? emptyState('No tracked activity', 'No proposals, support or challenges are recorded for this account.')
    : emptyState('No tracked activity yet', 'Proposals, support and challenges you take part in will appear here.', '<a class="btn btn-quiet" href="#/">Explore proposals</a>');
  empty.querySelector('[data-activity-reload]')?.addEventListener('click', () => void render());
}

// Private profiles have a narrower set of actions than the public application flow.
function privateMemberProfile(address) {
  return isPrivateHoneyDev() && !fullSigning() && signedInParticipation && communityWrites &&
    deploymentValidated && walletConnected && account?.toLowerCase() === address.toLowerCase() &&
    sessionAccount?.toLowerCase() === address.toLowerCase();
}

function membershipJourney(address, record) {
  const identity = typeof record?.account === 'string' && record.account.toLowerCase() === address.toLowerCase() ? record : null;
  const { state } = identityPresentation(identity);
  const ready = state === 'ready-to-finalize';
  const readyId = readyFinalizeId(identity, address);
  const available = Boolean(readyId && canFinalizeIdentity(address));
  // a signed-in owner with no application on record may start their own here. The flow re-checks all of it.
  const applyHere = Boolean(noApplicationFor(identity, address) && canApplyPrivately(address));
  const deadline = value => Number(value) > 0 ? identityDate(value)?.replaceAll('-', '\u2011').replace(' UTC', '\u00a0UTC') : null;
  const date = deadline(identity?.challengeDeadline);
  const response = deadline(identity?.responseDeadline);
  const chainTime = 'Honey Dev chain time';
  const benefit = 'You can already post and reply. Verified members in good standing can also create and edit Wiki pages.';
  // form first: an application the owner can start shows its fields first. What it replaces in the lead stays here, closed.
  const details = `<details><summary>How verification works</summary>${applyHere ? `
    <p>${benefit}</p>` : ''}
    <p>Applicants say how other members will recognize them. If a bond is required, tokens stay locked while the application is open.</p>
    <p>Anyone can challenge an application during review. A challenge can lead to a dispute or rejection. If the window closes without a challenge, the applicant still needs to confirm in their wallet.</p>
    <p>${applyHere ? 'On Honey Dev you can start your own application and, later, make the final confirmation. ' : ''}Verification applies to the account. It doesn’t confirm a display name or who uses it.</p>
  </details>`;
  if (state === 'verified') return `<section class="membership t-green" aria-labelledby="membership-title">
    <div class="member-lead"><div class="member-receipt">${icon('badge-check')}<div>
      <h2 id="membership-title" class="identity-pill">You’re a verified member</h2>
      <p>Your badge appears beside your posts. As a member in good standing, you can create and edit Wiki pages.</p>
    </div></div><a class="btn btn-primary" href="#/wiki">Explore the Wiki</a></div>
    ${details}</section>`;

  const unknown = state === 'unavailable' || (state === 'pending' && !date) ||
    (ready && !readyId);
  // This journey renders only on private Honey Dev (privateMemberProfile). Unless the owner may start their own (applyHere),
  // a known account without one gets the process for reference, with no current step and no action.
  const closed = state === 'none' && !applyHere;
  const [title, message] = {
    unavailable: ['We couldn’t check your membership', 'Try again to load the status for this account.'],
    none: applyHere
      ? ['Start your application', 'You can join Discord and post on the Forum before becoming a member. Apply once people know you from Discord voice calls and Forum contributions made with this account.']
      : ['New applications are closed on Honey Dev', 'This account has no application to complete.'],
    // the deadline is a chain timestamp. Honey Dev block time can trail wall time, so name the clock; the server's block time alone decides readiness.
    pending: ['Your application is in review', `Anyone can challenge it until ${date}, ${chainTime}. That clock advances only as new blocks are added, so review can end later than your own clock suggests.`],
    'ready-to-finalize': available
      ? ['One confirmation left', 'Review and confirm in your wallet to become a verified member. No new deposit needed.']
      : ['Verification is unfinished', 'The challenge window has closed. Final confirmation is unavailable here.'],
    challenged: ['Your application was challenged', `The outcome is still open. ${response ? `If you haven’t responded, your defense is due by ${response}. ` : ''}You can’t respond here.`],
    rejected: ['Your application was rejected', 'This account is unverified. You can’t apply again here.'],
  }[unknown ? 'unavailable' : state];
  const current = ready ? 2 : closed ? -1 : applyHere ? 0 : 1;
  const stopped = ['challenged','rejected'].includes(state);
  const steps = [
    ['Application', closed ? 'A statement, plus a bond if one is required' : applyHere ? 'Your next step' : 'Submitted'],
    ['Community review', ready ? (date ? `Challenge window closed ${date}, ${chainTime}` : 'Challenge window closed') :
      ({pending:'Open to challenges',challenged:'Challenged',rejected:'Rejected'})[state] || 'Time for challenges'],
    ['Wallet confirmation', ready ? (available ? 'Your next step' : 'Unavailable here') : stopped ? 'Unavailable' : 'Required if unchallenged'],
  ];
  const path = unknown || applyHere ? '' : `${closed ? '<h3 id="membership-outline">How it works, for reference</h3>' : ''}<ol aria-label="Verification steps">${steps.map(([label, note], i) => {
    const done = i < current, active = i === current;
    const mark = closed ? `<i>${i + 1}</i>` : icon(done ? 'check' : ['shield', 'clock', 'badge-check'][i]);
    return `<li class="${done ? 'passed t-green' : active ? 'present' : 'future'}"${active ? ' aria-current="step"' : ''}>
      <span class="member-cell" aria-hidden="true"><svg viewBox="0 0 40 44"><path d="M20 2 38 12V32L20 42 2 32V12Z"/></svg>${mark}</span>
      <div><b>${label}</b><span>${e(note)}</span></div></li>`;
  }).join('')}</ol>`;
  const action = available ? '<div id="identity-flow">Checking available actions…</div>' :
    unknown ? '<button class="btn btn-primary" id="identity-retry" type="button">Retry</button>' :
    state === 'pending' ? '<button class="btn btn-quiet" data-identity-recheck type="button">Check status</button>' :
    !signingChecked && !closed ? '<button class="btn btn-quiet" data-identity-recheck type="button">Check again</button>' : '';
  return `<section class="membership ${closed ? 'member-closed t-neutral' : applyHere ? 'member-form t-neutral' : stopped ? 't-rose' : 't-amber'}" aria-labelledby="membership-title">
    <div class="member-lead"><div>${applyHere ? '' : `
      <div class="member-label">Membership${closed ? ' · Honey Dev' : unknown || stopped ? '' : ` · Step ${current + 1} of 3`}</div>`}
      <h2 id="membership-title">${e(title)}</h2>
      <p>${e(message)}</p>
    </div>${action}</div>
    ${closed ? `<div class="member-why t-blue">${icon('badge-check')}<div><h3>Why membership matters</h3>
      <p>Verified members get a badge beside their posts and, while in good standing, can create and edit Wiki pages. You can already post and reply without it.</p></div></div>`
      : applyHere ? '' : `<p class="member-benefit">${benefit}</p>`}
    ${path}${applyHere ? '<div class="member-apply" id="identity-flow">Checking available actions…</div>' : ''}${details}</section>`;
}

// The one thing this viewer can do next, above the record. The connected wallet decides the wording.
function identityNextHtml(identity, address, quoted) {
  const own = walletConnected && account?.toLowerCase() === address.toLowerCase();
  const finalizeAvailable = canFinalizeIdentity(address) && (quoted ? quoted.key === 'ready-to-finalize' : Boolean(readyFinalizeId(identity, address)));
  const canAct = fullSigning() || finalizeAvailable;
  // Without signing there is no step to offer: say what is on record and why nothing can be done here.
  const view = quoted || (canAct ? identityNext(identity, { own, connected:walletConnected, canAct:true }) : identityReadOnlyNext(identity, { own, reason:signingChecked ? 'disabled' : 'unknown' }));
  if (!view) return '';
  const control = view.recheck ? '<button class="btn btn-quiet" type="button" data-identity-recheck>Check again</button>' : view.action === 'flow' && canAct ? `<button class="btn ${view.primary ? 'btn-primary' : 'btn-quiet'}" type="button" data-identity-jump>${e(view.button)}</button>` : view.action === 'keeper' ? `<a class="btn btn-quiet" href="#/disputes#keeper-standing">${e(view.button)}</a>` : '';
  return `<div class="identity-next t-${view.tone}" data-next="${e(view.key)}"${view.readOnly ? ` data-read-only="${e(view.readOnly)}"` : ''}><span class="identity-next-label">${e(view.label)}</span><b>${e(view.title)}</b><p>${e(view.detail)}</p>${view.asOf ? `<small class="identity-next-asof">As of ${e(view.asOf)}</small>` : ''}${control}</div>`;
}
function wireIdentityNext(root) {
  // The availability of on-chain actions is read once at start, so checking again starts over.
  root.querySelector('[data-identity-recheck]')?.addEventListener('click', () => location.reload());
  root.querySelector('[data-identity-jump]')?.addEventListener('click', () => {
    const flow = document.querySelector('#identity-flow');
    if (!flow) return;
    flow.closest('.card')?.scrollIntoView({block:'start', behavior:'smooth'});
    if (!walletConnected) document.querySelector('#wallet-connect')?.focus();
  });
}

async function wireIdentityFlow(address, initialStatus) {
  const mount = document.querySelector('#identity-flow');
  const narrowMode = !fullSigning() && canFinalizeIdentity(address);
  if (!mount || (!fullSigning() && !narrowMode)) return;
  if (!walletConnected) { mount.textContent = 'Connect a wallet to see available identity actions.'; return; }
  const actor = account;
  const statusPath = `identity?account=${encodeURIComponent(address)}`;
  // the private self-application is chosen only from a fresh status read for this account, never from a cached one.
  // Any other answer, or no answer, leaves the finalize-only path below exactly as it was.
  let privateApply = false;
  if (narrowMode && canApplyPrivately(address) && (!initialStatus || typeof initialStatus !== 'object' || noApplicationFor(initialStatus.identity, address))) {
    const fresh = await api(statusPath).catch(() => null);
    if (!mount.isConnected || actor !== account) return;
    if (fresh && noApplicationFor(fresh.identity, address) && canApplyPrivately(address)) privateApply = true;
    else if (fresh && typeof fresh === 'object') initialStatus = fresh;
  }
  if (narrowMode && !privateApply) {
    try {
      const status = initialStatus && typeof initialStatus === 'object' ? initialStatus : await api(statusPath);
      if (!mount.isConnected || actor !== account) return;
      const appId = readyFinalizeId(status?.identity, address);
      if (!appId || !canFinalizeIdentity(address)) {
        if (mount.closest('.membership')) {
          mount.textContent = status?.identity?.applicationStatus === 'pending' && status.identity.verified === false
            ? 'Your application is on record and in review. Refresh the profile to see when the challenge window closes.'
            : 'The verification record changed. Refresh the profile to check it.';
        } else mount.closest('.card')?.remove();
        return status;
      }
      mount.innerHTML = `<form class="form" id="identity-action"><div class="actions"><button class="btn btn-primary" type="submit" data-action="finalize">Complete verification</button></div></form><div id="identity-result" role="status"></div>`;
      const form = mount.querySelector('form'), output = mount.querySelector('#identity-result');
      let revision = 0;
      form.onsubmit = async ev => {
        ev.preventDefault(); const version = ++revision;
        if (ev.submitter?.dataset.action !== 'finalize') return;
        if (ev.submitter.dataset.expectedId !== undefined && ev.submitter.dataset.expectedId !== appId) { output.textContent = 'The verification record changed. Refresh the profile and try again.'; return; }
        output.textContent = 'Checking verification status…';
        try {
          if (!canFinalizeIdentity(address)) throw Error('Verification finalization is unavailable on this deployment.');
          const fresh = await api(statusPath);
          if (!mount.isConnected || revision !== version || actor !== account) return;
          const freshId = readyFinalizeId(fresh?.identity, address);
          if (!freshId) throw Error('Your verification status changed and is no longer ready to complete. Refresh the profile.');
          if (freshId !== appId) throw Error('Your verification application changed. Refresh the profile and try again.');
          const result = await api('preview/identity', { account: actor, action: 'finalize', id: appId });
          if (!mount.isConnected || revision !== version || actor !== account) return;
          const select = record => ({
            eligible: readyFinalizeId(record?.identity, address) === appId,
            applicationId: String(record?.identity?.applicationId ?? ''),
          });
          result.tx._signingContext.observation = { path: statusPath, value: select(fresh), select };
          output.replaceChildren();
          await signStep(mount, output, result.tx, 'Complete verification', async () => {
            const current = await wireIdentityFlow(address);
            if (!current || readyFinalizeId(current.identity, address) !== appId) {
              const out = mount.querySelector('#identity-result');
              if (out) out.textContent = 'The verification record changed. Refresh the profile and try again.';
              return;
            }
            const next = mount.querySelector('[data-action="finalize"]');
            if (next) { next.dataset.expectedId = appId; next.form.requestSubmit(next); }
          }, []);
        } catch (err) {
          if (!mount.isConnected || revision !== version) return;
          output.textContent = err instanceof TypeError || err instanceof ReferenceError ? 'Could not prepare verification completion. Try again.' : displayError(err);
        }
      };
      return status;
    } catch (err) {
      if (mount.isConnected) {
        mount.replaceChildren(); const result = document.createElement('div'); result.id = 'identity-result'; result.textContent = `Could not check verification status. ${displayError(err)} `;
        const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn btn-quiet btn-sm identity-retry-inline'; retry.textContent = 'Retry'; retry.onclick = () => wireIdentityFlow(address); result.append(retry); mount.append(result);
      }
      return;
    }
  }
  const draftKey = `${actor.toLowerCase()}:${address.toLowerCase()}`;
  const draft = identityDrafts.get(draftKey) || {statement:'', link:''};
  identityDrafts.set(draftKey, draft);
  const quotePath = `identity-flow?account=${encodeURIComponent(actor)}&member=${encodeURIComponent(address)}`;
  try {
    const quote = await api(quotePath);
    if (!mount.isConnected || actor !== account) return;
    if (!quote || !/^0x[0-9a-f]{40}$/i.test(quote.account || '') || !/^0x[0-9a-f]{40}$/i.test(quote.member || '') || !/^\d+$/.test(String(quote.timestamp ?? ''))) throw Error('Could not check identity details');
    const rawActions = identityActions(quote);
    const actions = fullSigning() ? rawActions
      : privateApply ? (canApplyPrivately(address) && privateApplyQuote(quote, address) ? rawActions.filter(item => item.action === 'apply') : [])
      : canFinalizeIdentity(address) ? rawActions.filter(item => item.action === 'finalize') : [];
    if (privateApply && !actions.length) {
      // when funds are the only thing missing, say how much and offer the same re-check the waiting states use.
      const missing = canApplyPrivately(address) ? privateApplyState(quote, address) : false;
      if (typeof missing !== 'bigint') { mount.textContent = 'Applying is unavailable for this account right now. Refresh the profile to check it.'; return quote; }
      const amount = formatExactAmount(missing, quote.token).text;
      mount.replaceChildren(); const result = document.createElement('div'); result.id = 'identity-result';
      result.textContent = `You need ${amount.slice(0, amount.lastIndexOf(' '))} more ${quote.token.symbol} to apply. Ask the test organizer for test tokens, then check again. `;
      const again = document.createElement('button'); again.type = 'button'; again.id = 'identity-recheck'; again.className = 'text-action'; again.textContent = 'Check again';
      again.addEventListener('click', ev => { ev.currentTarget.disabled = true; void wireIdentityFlow(address); }); result.append(again); mount.append(result);
      return quote;
    }
    const journey = identityJourney(quote);
    // Both cards read this one quote, so a refresh or a passed deadline changes them together.
    const upper = document.querySelector('.identity-next');
    if (upper && quote.member.toLowerCase() === address.toLowerCase()) {
      const quotedNext = fullSigning() || actions.length
        ? identityNextFromQuote(quote, { canAct: fullSigning() || actions.length > 0 })
        : identityReadOnlyNext({ applicationStatus: quote.verified ? 'verified' : ({ apply:'none', window:'pending', complete:'ready-to-finalize', challenged:'challenged', rejected:'rejected' }[journey.stage] || 'none'), verified: quote.verified === true, challengeDeadline: quote.application?.challengeDeadline ?? null }, { own: journey.own, reason: 'disabled' });
      const html = identityNextHtml(null, address, quotedNext);
      if (html) { upper.insertAdjacentHTML('beforebegin', html); const fresh = upper.previousElementSibling; upper.remove(); wireIdentityNext(fresh.parentElement); }
      // The record row reads the same quote, so a recorded or missed defense shows its deadline as past.
      const record = document.querySelector('.identity-record'), defense = identityDefenseRow(quote);
      record?.querySelector('[data-record=defense]')?.remove();
      if (record && defense) record.insertAdjacentHTML('beforeend', `<div data-record="defense"><span>${e(defense[0])}</span><b>${e(defense[1])}</b></div>`);
    }
    if (!fullSigning() && !actions.length) { mount.closest('.card')?.remove(); return quote; }
    const fmt = raw => formatExactAmount(raw, quote.token).text;
    const evidenceNeeded = actions.some(action => action.evidence);
    const feeAction = actions.some(item => ['challenge-application','defend-member'].includes(item.action));
    const shortfall = BigInt(quote.feeCost) > BigInt(quote.feeBalance) ? BigInt(quote.feeCost) - BigInt(quote.feeBalance) : 0n;
    const responseDate = identityDate(quote.memberChallenge?.responseDeadline);
    const memberDefense = quote.memberChallenge && quote.verified ? identityDefenseRow(quote) : null;
    const memberNotice = quote.memberChallenge ? `<p class="notice">Membership challenge${quote.memberChallenge.status === 1 ? (memberDefense ? ` · ${e(memberDefense[0])} ${e(memberDefense[1])}` : responseDate ? ` · Response due ${e(responseDate)}` : '') : ' · In Disputes'}</p>` : '';
    const paymentAction = actions.find(item => item.action === 'apply' || /^(challenge|defend)-/.test(item.action));
    const deposit = paymentAction?.action === 'apply' ? quote.applicationBond : paymentAction?.action.startsWith('challenge-') ? quote.challengeBond : quote.responseBond;
    const due = BigInt(deposit) > BigInt(quote.available) ? BigInt(deposit) - BigInt(quote.available) : 0n;
    const amountText = raw => { const text = fmt(raw); return text === 'Unavailable' ? 'the required amount' : text; };
    const primary = paymentAction || actions[0];
    const path = primary ? identityPath(primary.action, quote) : null;
    const blocked = path?.blocked === true;
    const actionButtons = actions.map(item => `<button class="btn btn-primary" type="submit" data-action="${e(item.action)}"${item.action === 'apply' && blocked ? ' disabled' : ''}>${e(item.label)}</button>${item.deadline ? `<p class="note">Respond before ${e(identityDate(item.deadline) || 'the deadline')}.</p>` : ''}`).join('');
    // Steps needed earlier in this visit and no longer needed were completed here.
    const pathKey = primary ? `${primary.action}:${primary.id ?? ''}` : '';
    if (draft.pathKey !== pathKey) { draft.pathKey = pathKey; draft.needed = new Set(); }
    const pathSteps = (path?.steps || []).map(step => ({...step, done:step.state === 'skipped' && draft.needed.has(step.key), copy:identityStepCopy(step, path, amountText, primary.label)}));
    for (const step of pathSteps) if (step.state === 'needed') draft.needed.add(step.key);
    const nextStep = pathSteps.find(step => step.state === 'needed');
    const skipped = pathSteps.filter(step => step.state === 'skipped' && !step.done).length, finished = pathSteps.filter(step => step.done).length;
    let number = 0;
    const pathHtml = path && pathSteps.length > 1 ? `<section class="identity-path" aria-labelledby="identity-path-title"><div class="identity-path-head"><h3 id="identity-path-title">Your steps to ${e(primary.label.toLowerCase())}</h3><p><b>${path.remaining} ${path.remaining === 1 ? 'step' : 'steps'} left</b>${finished ? ` · ${finished} done` : ''}${skipped ? ` · ${skipped} skipped for this wallet` : ''}</p></div><ol class="identity-steps">${pathSteps.map(step => { const state = step.done ? 'done' : step.state === 'skipped' ? 'skipped' : step.state === 'unavailable' ? 'unavailable' : step === nextStep && !blocked ? 'next' : 'upcoming'; if (step.state === 'needed') number++; return `<li data-state="${state}" data-step="${e(step.key)}"${state === 'next' ? ' aria-current="step"' : ''}><span class="identity-step-mark" aria-hidden="true">${state === 'done' ? icon('check') : state === 'skipped' ? '–' : state === 'unavailable' ? '!' : number}</span><div><p class="identity-step-title"><b>${e(step.copy.title)}</b><span class="identity-step-kind" data-kind="${e(step.kind)}">${e(state === 'done' ? 'Done' : state === 'skipped' ? 'Not needed' : state === 'unavailable' ? 'Unavailable' : step.copy.kind)}</span></p><p>${e(state === 'done' ? 'Completed. It stays done if you leave and come back.' : step.copy.detail)}</p></div></li>`; }).join('')}</ol><p class="note" data-identity-path-note>Each step left is a separate transaction. Your wallet decides how and when it asks you to approve them, and some wallets group several. You can stop after any step. Finished steps stay finished, and this page picks up where you left off.</p></section>` : '';
    const money = identityMoney(path, primary?.action === 'apply');
    // Guidance only, from the same quote as the application steps. Never changes signing eligibility.
    let fundingHint = '';
    if (publicTestDao && fullSigning() && primary?.action === 'apply' && address.toLowerCase() === actor.toLowerCase() &&
        quote.account.toLowerCase() === actor.toLowerCase() && quote.member.toLowerCase() === actor.toLowerCase()) {
      fundingHint = 'You pay real network fees in xDAI on Gnosis. The deposit uses test tokens.';
      if (/^\d+$/.test(quote.balance) && due > BigInt(quote.balance)) {
        const missing = fmt(String(due - BigInt(quote.balance)));
        if (missing !== 'Unavailable') fundingHint += ` You need ${missing} more to apply. Ask the test organizer for test tokens, then check again.`;
      }
    }
    const moneyRows = money ? money.map(row => [row.label, row.raw === null ? 'Shown by your wallet' : row.raw === '0' ? 'Nothing' : fmt(row.raw), row.detail, row.key]).filter(([, value]) => value !== 'Unavailable') : [['Your available deposit', fmt(quote.available)]].filter(([, value]) => value !== 'Unavailable');
    const moneyHtml = moneyRows.length ? `<div class="rec identity-money">${moneyRows.map(([label,value,detail,key]) => `<div${key ? ` data-money="${e(key)}"` : ''}><span>${e(label)}${detail ? `<small>${e(detail)}</small>` : ''}</span><b>${e(value)}</b></div>`).join('')}</div>` : '';
    const stageNames = { apply:'Apply', window:'Open to challenge', complete:'Complete', verified:'Verified' };
    const stagesHtml = journey.own || quote.application || quote.verified ? `<ol class="identity-stages" aria-label="Verification progress">${journey.steps.map(step => `<li data-state="${step.state}"${step.state === 'current' ? ' aria-current="step"' : ''}><i aria-hidden="true">${step.state === 'done' ? icon('check') : ''}</i><span>${stageNames[step.key]}</span></li>`).join('')}</ol>` : '';
    const wait = journey.wait, waitDate = identityDate(wait?.deadline), checked = identityDate(quote.timestamp);
    const left = '';
    const waitCopy = journey.stage === 'window' ? (journey.own
        ? ['amber', 'Waiting for the challenge window', `Closes ${waitDate || 'soon'}${left}`, 'Nothing to confirm in your wallet now. Your application is recorded, so you can close this page. Come back to this profile after the window closes and complete verification in one step.']
        : ['amber', 'Open to challenge', `Until ${waitDate || 'the deadline'}${left}`, 'Anyone who doubts this application can challenge it before the window closes. After that the applicant can complete verification.'])
      : journey.stage === 'complete' ? (journey.own
        ? ['blue', 'Ready to complete', 'The challenge window has closed', 'One step left. Complete verification below. No new deposit is needed.']
        : ['blue', 'Ready to complete', 'The challenge window has closed', 'The applicant can now complete verification.'])
      : wait?.kind === 'defend' ? (journey.own
        ? ['rose', journey.stage === 'challenged' ? 'Your application was challenged' : 'Your membership was challenged', `Defend before ${waitDate || 'the deadline'}${left}`, 'Add a statement or link below and defend before the deadline. If no defense is given by then, only the challenger can claim the default.']
        : ['rose', journey.stage === 'challenged' ? 'Application challenged' : 'Membership challenged', `Defense due before ${waitDate || 'the deadline'}${left}`, 'Only this account can defend. After the deadline only the challenger can claim the default.'])
      : wait?.kind === 'default' ? ['rose', 'Defense deadline passed', `Closed ${waitDate || ''}`.trim(), [quote.application, quote.memberChallenge].some(item => item?.challenger?.toLowerCase() === quote.account.toLowerCase()) ? 'No defense was given in time. Only you, the challenger, can claim the default. Keepers are not deciding this.' : 'No defense was given in time. Only the challenger can claim the default. Keepers are not deciding this.']
      : wait?.kind === 'keepers' ? ['rose', 'Keepers are deciding', 'In Disputes', journey.own ? 'Nothing to confirm in your wallet now. You can close this page and come back to this profile for the ruling.' : 'Keepers are deciding this in Disputes.']
      : wait?.kind === 'resolve' ? ['blue', 'Keepers have ruled', 'Ready to resolve', 'Anyone can resolve this to apply the ruling.']
      : journey.stage === 'verified' && journey.own ? ['green', 'You are verified', 'Nothing left to do here', 'Your account is verified. You can stake to serve as a Keeper.']
      : journey.stage === 'rejected' && journey.own ? ['neutral', 'Your application was rejected', 'You can apply again', 'Start a new application below when you are ready.']
      : null;
    const waiting = ['window','keepers'].includes(wait?.kind);
    const doneLinks = journey.stage === 'verified' && journey.own ? `<div class="actions"><a class="btn btn-primary" href="#/disputes#keeper-standing">Become a Keeper</a>${agentLinksAvailable() ? `<a class="btn btn-quiet" href="#/u/${e(address)}" data-identity-agents>Link an agent</a>` : ''}<a class="btn btn-quiet" href="#/forum">Go to the Forum</a></div>` : '';
    const waitHtml = waitCopy ? `<section class="identity-wait t-${waitCopy[0]}" data-wait="${e(wait?.kind || journey.stage)}"><p class="identity-wait-when"><span class="pill">${e(waitCopy[1])}</span><b>${e(waitCopy[2])}</b></p><p>${e(waitCopy[3])}</p>${doneLinks}${waiting || wait?.deadline ? `<p class="identity-wait-foot">${checked ? `<span>As of ${e(checked)}</span>` : ''}<button class="text-action" type="button" id="identity-recheck">Check again</button></p>` : ''}</section>` : '';
    const startHint = nextStep && !blocked && path.remaining > 1 ? `<p class="note identity-start">Starts with step 1 of ${path.remaining}: ${e(nextStep.copy.title)}.</p>` : '';
    const rules = fields([['Challenge deposit', fmt(quote.challengeBond)], ['Defense deposit', fmt(quote.responseBond)], ['Challenge period', formatDuration(quote.challengeDuration)], ['Response period', formatDuration(quote.responseDuration)]]);
    // form first: the private self-application leads with its two fields, then one summary of what applying takes.
    // The step list, the full breakdown, the rules and the exact fingerprint stay available in closed disclosures below the action.
    const applyTerms = privateApply ? [
      ...(money ? [
        ['Locked while your application is open', fmt(path.locks), 'A challenge can lead to a dispute or rejection. Whether a ruling can take this amount is not shown here.', 'locked'],
        ['From your wallet', path.total === '0' ? 'Nothing' : fmt(path.total), path.total === '0' ? 'Your deposit already covers it. Network fees are extra and shown by your wallet.' : 'Network fees are extra and shown by your wallet.', 'wallet'],
        ...money.filter(row => row.key === 'fee' && row.raw !== '0').map(row => [row.label, fmt(row.raw), row.detail, 'fee']),
      ] : moneyRows),
      ...(path ? [['Wallet steps left', String(path.remaining), 'Your wallet may group steps.', 'steps']] : []),
      ['Open to challenge', formatDuration(quote.challengeDuration), 'If unchallenged, confirm once more in your wallet.', 'window'],
    ].filter(([, value]) => value !== 'Unavailable') : [];
    const applyHtml = privateApply ? `${waitHtml}${memberNotice}<form class="form" id="identity-action"><label>How will other members recognize you? <textarea name="statement" maxlength="500" rows="3" placeholder="Your Discord name and something you contributed"></textarea></label><p class="note" data-identity-evidence>Save a copy to share yourself if asked. Honey sends only a public, permanent fingerprint. Anyone who guesses your statement can match it.</p>${applyTerms.length ? `<div class="rec identity-money" data-identity-terms>${applyTerms.map(([label,value,detail,key]) => `<div${key ? ` data-term="${e(key)}"` : ''}><span>${e(label)}${detail ? `<small>${e(detail)}</small>` : ''}</span><b>${e(value)}</b></div>`).join('')}</div>` : ''}${blocked ? '<p class="notice" data-identity-blocked>Applying is unavailable here. Honey cannot read whether the identity registry may lock your deposit on this network.</p>' : ''}<div class="actions">${actionButtons}</div>${startHint}</form><div id="identity-result" role="status"></div><details><summary>Steps and amounts</summary>${pathHtml}${moneyHtml}${rules}</details><details><summary>Statement fingerprint</summary><p class="note">Honey sends only a SHA-256 digest of your statement, not the statement itself, so save a copy you can share yourself if asked.</p><p class="note" data-identity-fingerprint>Statement fingerprint recorded with your application: <span id="identity-evidence-hash" class="mono"></span>. It is public and permanent. Anyone who has or guesses the same statement can match it, so a short statement is not private. Honey cannot show the statement from the fingerprint, and other members only see it if you share it.</p></details>` : '';
    mount.innerHTML = privateApply ? applyHtml : `${stagesHtml}${waitHtml}${memberNotice}${pathHtml}${moneyHtml}${fundingHint ? `<p class="note" data-apply-funds>${e(fundingHint)}</p>` : ''}<details><summary>How verification works</summary>${rules}</details>${feeAction ? `<p class="note">Shared Disputes fee pool: ${e(fmt(quote.feeBalance))} of ${e(fmt(quote.feeCost))} needed. Funding is shared. Honey shows no way to get it back.</p>${shortfall ? `<p class="notice">Your payment includes ${e(fmt(String(shortfall)))} for the shared fee.</p>` : ''}` : ''}${actions.length ? `<form class="form" id="identity-action">${evidenceNeeded ? `<label>Statement <textarea name="statement" maxlength="500" rows="3" placeholder="Explain your application or challenge"></textarea></label><label>Evidence link <input name="link" type="url" maxlength="512" placeholder="https://…"></label><p class="note">Provide a statement or link. Honey sends only a SHA-256 digest of them, not the statement or link itself, so save a copy you can share.</p>${blocked ? '<p class="notice" data-identity-blocked>Applying is unavailable here. Honey cannot read whether the identity registry may lock your deposit on this network.</p>' : ''}<span id="identity-evidence-hash" hidden></span>` : ''}<div class="actions">${actionButtons}</div>${startHint}</form>` : waitCopy ? '' : '<p class="note">No identity action is available for this wallet right now.</p>'}<div id="identity-result" role="status"></div>`;
    mount.querySelector('#identity-recheck')?.addEventListener('click', ev => { ev.currentTarget.disabled = true; void wireIdentityFlow(address); });
    mount.querySelector('[data-identity-agents]')?.addEventListener('click', () => { const editor = document.querySelector('#agent-link-editor'); if (editor) { editor.open = true; editor.scrollIntoView({block:'nearest'}); } });
    const form = mount.querySelector('form'), output = mount.querySelector('#identity-result');
    if (!form) return quote;
    let revision = 0;
    if (evidenceNeeded) {
      // single statement: the private self-application has no link field. Its link is always empty, never a draft left by another flow.
      form.elements.statement.value = draft.statement; if (!privateApply) form.elements.link.value = draft.link;
      const updateEvidence = async () => {
        draft.statement = form.elements.statement.value; if (!privateApply) draft.link = form.elements.link.value;
        const hash = mount.querySelector('#identity-evidence-hash');
        const version = ++revision; output.replaceChildren();
        if (privateApply ? !draft.statement.trim() : !draft.statement.trim() && !draft.link.trim()) { hash.textContent = privateApply ? 'Enter your statement' : 'Enter a statement or link'; return; }
        const digest = await evidenceDigest(draft.statement.trim(), privateApply ? '' : draft.link.trim());
        if (mount.isConnected && version === revision) hash.textContent = digest;
      };
      form.addEventListener('input', updateEvidence); await updateEvidence();
    }
    form.onsubmit = async ev => {
      ev.preventDefault(); const version = ++revision;
      const chosen = actions.find(item => item.action === ev.submitter?.dataset.action);
      if (!chosen) return;
      if (ev.submitter.dataset.expectedId !== undefined && ev.submitter.dataset.expectedId !== String(chosen.id ?? '')) { output.textContent = 'The verification record changed. Choose the action again.'; return; }
      output.textContent = 'Checking the chain…';
      try {
        const statement = draft.statement.trim(), link = privateApply ? '' : draft.link.trim();
        const evidenceError = privateApply ? !statement && 'Say how other members will recognize you before applying.' : chosen.evidence && identityEvidenceRefusal(statement, link);
        if (evidenceError) throw Error(evidenceError);
        const q = await api(quotePath);
        if (!fullSigning() && privateApply) {
          // Fresh status and a fresh quote before every prepared step; both must still say "own account, nothing on record".
          const record = await api(statusPath);
          if (!mount.isConnected || revision !== version || actor !== account) return;
          if (chosen.action !== 'apply' || chosen.id !== undefined || !canApplyPrivately(address) || !noApplicationFor(record?.identity, address) || !privateApplyQuote(q, address)) throw Error('Applying for verification is unavailable for this account right now. Refresh the profile to check it.');
        } else if (!fullSigning() && (!canFinalizeIdentity(address) || chosen.action !== 'finalize' || !q.application || String(q.application.id) !== String(chosen.id))) throw Error('Verification finalization is unavailable on this deployment.');
        if (!identityActions(q).some(item => item.action === chosen.action && item.id === chosen.id)) throw Error('The identity state changed. Refresh the profile before preparing this action.');
        const singleTx = identitySingleTxMode(chosen.action, q);
        const bond = chosen.action === 'apply' ? BigInt(q.applicationBond) : chosen.action.startsWith('challenge-') ? BigInt(q.challengeBond) : chosen.action.startsWith('defend-') ? BigInt(q.responseBond) : 0n;
        const need = bond > BigInt(q.available) ? bond - BigInt(q.available) : 0n;
        const lock = identityLockAmount(chosen.action, q), lockLabel = lock && identityLockLabel(fmt(lock));
        const input = {account:actor, action:chosen.action};
        let label = chosen.label;
        if (singleTx) {
          input.evidenceHash = await evidenceDigest(statement, link);
          if (singleTx.mode === 'approve-and-apply') { input.action = 'approve-and-apply'; input.amount = String(singleTx.bond); }
          else if (singleTx.mode === 'deposit-and-apply') { input.action = 'deposit-and-apply'; }
          else if (singleTx.mode === 'clear-then-approve-and-apply' || singleTx.mode === 'clear-then-deposit-and-apply') { input.action = 'approve-registry'; input.amount = '0'; label = 'Clear an earlier token permission for verification'; }
          else { input.action = 'approve-registry'; input.amount = String(singleTx.bond); label = `Allow Honey verification to take ${fmt(String(singleTx.bond))}`; }
        } else if (need > 0n) {
          if (BigInt(q.allowance) < need) { input.action = 'approve'; input.amount = BigInt(q.allowance) ? '0' : String(need); input.fundingAmount = String(need); label = input.amount === '0' ? 'Clear an earlier token permission' : `Allow a transfer of ${fmt(String(need))}`; }
          else { input.action = 'deposit'; input.amount = String(need); label = `Deposit ${fmt(String(need))}`; }
        } else if (lock) {
          input.action = 'approve-manager'; input.amount = lock; label = lockLabel;
        } else if (['challenge-application','defend-member'].includes(chosen.action) && BigInt(q.feeBalance) < BigInt(q.feeCost)) {
          input.action = 'fund-fee'; input.amount = String(BigInt(q.feeCost) - BigInt(q.feeBalance));
          label = `Fund ${fmt(input.amount)} for the shared Disputes fee pool`;
        } else {
          if (chosen.id) input.id = chosen.id;
          if (chosen.action === 'challenge-member') input.member = address;
          if (chosen.evidence) input.evidenceHash = await evidenceDigest(statement, link);
        }
        // privately, only the self-application steps are ever prepared, each for this account with quote amounts.
        if (privateApply && !fullSigning() && (input.account !== actor || !['approve','deposit','approve-manager','apply','approve-and-apply','deposit-and-apply','approve-registry'].includes(input.action) || ((input.action === 'approve-manager' || input.action === 'approve-and-apply') && input.amount !== q.applicationBond) || (['apply','approve-and-apply','deposit-and-apply','approve-registry'].includes(input.action) && !/^0x[0-9a-f]{64}$/.test(input.evidenceHash || '')))) throw Error('Applying for verification is unavailable for this account right now. Refresh the profile to check it.');
        const result = await api('preview/identity', input);
        if (!mount.isConnected || revision !== version || actor !== account) return;
        if (privateApply && !fullSigning() && (!canApplyPrivately(address) || result.tx?.deployment !== 'test-dao-fork' || result.tx?.chainId !== 31337 || String(result.tx?.from || '').toLowerCase() !== actor.toLowerCase())) throw Error('Applying for verification is unavailable for this account right now. Refresh the profile to check it.');
        const actionDeadline = chosen.deadline ?? (chosen.action === 'challenge-application' ? q.application?.challengeDeadline : undefined);
        if (result.tx?.display) { if (actionDeadline) result.tx.display.deadline = String(actionDeadline); else delete result.tx.display.deadline; }
        const select = record => ({
          eligible: identityActions(record).some(item => item.action === chosen.action && item.id === chosen.id),
          token:record.token, available:record.available, balance:record.balance, allowance:record.allowance,
          ...(chosen.action === 'apply' ? {applicationBond:record.applicationBond, lock:identityLockAmount('apply', record), singleTx:identitySingleTxMode('apply', record)?.mode ?? null, registryAllowance:record.registryAllowance ?? null} : {}),
          ...(chosen.action.startsWith('challenge-') ? {challengeBond:record.challengeBond} : {}),
          ...(chosen.action.startsWith('defend-') ? {responseBond:record.responseBond} : {}),
          ...(feeAction ? {feeCost:record.feeCost,feeBalance:record.feeBalance} : {})
        });
        result.tx._signingContext.observation = {path:quotePath,value:select(q),select};
        // consent: for a private self-application only. Each review must show who is permitted and what is recorded, bound to the SDK-checked preview:
        // exact submitted action, intent, amounts and funding; ledger and registry equal in quote and preview; exact destination; the spender or manager as the
        // exact argument word at its ABI position with exact calldata length; the previewed evidenceHash equal to the submitted one. If any required detail
        // cannot be verified the review is refused before it opens. Display only: nothing here is sent or signed.
        if (privateApply && !fullSigning()) {
          const t = result.tx, intent = t.intent || {}, data = typeof t.data === 'string' ? t.data.toLowerCase() : '', rows = [];
          const addr = (a, b) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) && typeof b === 'string' && a.toLowerCase() === b.toLowerCase() ? a : '';
          const ledger = addr(q.ledger, result.ledger), registry = addr(q.registry, result.registry);
          const dest = a => Boolean(a) && typeof t.to === 'string' && t.to.toLowerCase() === a.toLowerCase();
          const word = (n, a, words) => Boolean(a) && /^0x[0-9a-f]+$/.test(data) && data.length === 10 + 64 * words && data.slice(10 + 64 * (n - 1), 10 + 64 * n) === '000000000000000000000000' + a.slice(2).toLowerCase();
          const amount = typeof input.amount === 'string' && /^\d+$/.test(input.amount) && String(intent.amount) === input.amount;
          if (input.action === 'approve' && intent.kind === 'token.approve' && t.contract === 'Honey' && amount && word(1, ledger, 2) && (input.fundingAmount === undefined ? t.fundingIntent === undefined : intent.funding === 'identity.deposit' && t.fundingIntent?.kind === 'identity.deposit' && String(t.fundingIntent.amount) === input.fundingAmount)) {
            if (input.amount === '0') rows.push(['Permission cleared for', 'Identity stake registry', 'Clears an earlier permission. Grants nothing and moves no tokens.', ['Identity stake registry contract', ledger]]);
            else rows.push(['May transfer', 'Identity stake registry', 'It may move up to this exact amount from your wallet into your deposit. Nothing moves yet. If you stop here, the permission stays in place unused.', ['Identity stake registry contract', ledger]]);
          } else if (input.action === 'approve-registry' && intent.kind === 'token.approve' && intent.funding === 'identity.depositAndApply' && t.contract === 'Honey' && amount && word(1, registry, 2) && t.fundingIntent?.kind === 'identity.depositAndApply' && typeof t.fundingIntent.evidenceHash === 'string' && t.fundingIntent.evidenceHash === input.evidenceHash) {
            if (input.amount === '0') rows.push(['Permission cleared for', 'Identity registry', 'Clears an earlier permission. Grants nothing and moves no tokens.', ['Identity registry contract', registry]]);
            else rows.push(['May transfer', 'Identity registry', 'It may move up to this exact amount from your wallet for verification. Nothing moves yet. If you stop here, the permission stays in place unused.', ['Identity registry contract', registry]]);
          } else if (input.action === 'approve-and-apply' && intent.kind === 'identity.approveAndApply' && t.contract === 'Honey' && amount && input.amount === q.applicationBond && typeof intent.evidenceHash === 'string' && /^0x[0-9a-f]{64}$/.test(intent.evidenceHash) && intent.evidenceHash === input.evidenceHash && Boolean(registry) && /^0x[0-9a-f]+$/.test(data) && data.length === 10 + 64 * 5 && data.slice(10, 74) === '000000000000000000000000' + registry.slice(2).toLowerCase() && data.slice(10 + 64 * 4) === intent.evidenceHash.slice(2).toLowerCase()) {
            rows.push(['Locked by', 'Identity registry', 'Moves and locks this amount from your wallet in one transaction while your application is open.', ['Identity registry contract', registry]]);
            rows.push(['Recorded publicly', 'Statement fingerprint', 'A fingerprint of your statement is recorded with your application. It is public and permanent. Anyone who has or guesses the same statement can match it. Honey sends only the fingerprint.', ['Statement fingerprint (SHA-256)', intent.evidenceHash]]);
          } else if (input.action === 'deposit-and-apply' && intent.kind === 'identity.depositAndApply' && t.contract === 'IdentityRegistry' && dest(registry) && typeof intent.evidenceHash === 'string' && /^0x[0-9a-f]{64}$/.test(intent.evidenceHash) && intent.evidenceHash === input.evidenceHash) {
            rows.push(['Locked by', 'Identity registry', 'Moves and locks this amount from your wallet while your application is open.', ['Identity registry contract', registry]]);
            rows.push(['Recorded publicly', 'Statement fingerprint', 'A fingerprint of your statement is recorded with your application. It is public and permanent. Anyone who has or guesses the same statement can match it. Honey sends only the fingerprint.', ['Statement fingerprint (SHA-256)', intent.evidenceHash]]);
          } else if (input.action === 'deposit' && intent.kind === 'identity.deposit' && t.contract === 'IdentityStakeRegistry' && amount && dest(ledger)) {
            rows.push(['Deposit held by', 'Identity stake registry', 'Moves this amount from your wallet into your deposit. Nothing is locked until you apply.', ['Identity stake registry contract', ledger]]);
          } else if (input.action === 'approve-manager' && intent.kind === 'identity.approveManager' && t.contract === 'IdentityStakeRegistry' && amount && input.amount === q.applicationBond && dest(ledger) && word(2, registry, 3)) {
            rows.push(['May lock', 'Identity registry', 'It may lock up to this exact amount of your deposit for verification. Nothing is locked yet. If you stop here, the permission stays in place unused.', ['Identity registry contract', registry]]);
          } else if (input.action === 'apply' && intent.kind === 'identity.apply' && t.contract === 'IdentityRegistry' && dest(registry) && typeof intent.evidenceHash === 'string' && /^0x[0-9a-f]{64}$/.test(intent.evidenceHash) && intent.evidenceHash === input.evidenceHash) {
            rows.push(['Locked by', 'Identity registry', 'Locks this amount of your deposit while your application is open.', ['Identity registry contract', registry]]);
            rows.push(['Recorded publicly', 'Statement fingerprint', 'A fingerprint of your statement is recorded with your application. It is public and permanent. Anyone who has or guesses the same statement can match it. Honey sends only the fingerprint.', ['Statement fingerprint (SHA-256)', intent.evidenceHash]]);
          }
          if (!rows.length) throw Error('Could not verify this action. Review it again.');
          t._signingContext.consentRows = rows;
        }
        // A checked plan names the permission step from its own calls. Elsewhere it is listed as an upcoming step.
        output.replaceChildren();
        if (lock && need === 0n) { const note = document.createElement('p'); note.className = 'note'; note.textContent = identityLockNote; output.append(note); }
        await signStep(mount, output, result.tx, label, async () => {
          const current = await wireIdentityFlow(address);
          if (!current) return;
          if (!identityActions(current).some(item => item.action === chosen.action && item.id === chosen.id)) {
            const result = mount.querySelector('#identity-result');
            if (result) result.textContent = 'The verification record changed. Choose the action again.';
            return;
          }
          const next = mount.querySelector(`[data-action="${chosen.action}"]`);
          if (next) { next.dataset.expectedId = String(chosen.id ?? ''); next.form.requestSubmit(next); }
        }, identityFollowing({chosen, input, need, lockLabel, quote:q, fmt, testDao:result.tx.deployment === 'test-dao'}), chosen.action === 'apply' && !['apply','approve-and-apply','deposit-and-apply','approve-registry'].includes(input.action) ? {kind:'identity.apply',evidenceHash:await evidenceDigest(statement,link)} : undefined);
      } catch (err) {
        if (!mount.isConnected || revision !== version) return;
        output.textContent = err instanceof TypeError || err instanceof ReferenceError ? 'Could not prepare this identity action. Try again.' : displayError(err);
        if (err?.code === 'plan-unavailable' && ev.submitter?.isConnected) {
          const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn btn-quiet btn-sm identity-retry-inline'; retry.textContent = 'Retry'; retry.onclick = () => form.requestSubmit(ev.submitter); output.append(' ', retry);
        }
      }
    };
    return quote;
  } catch (err) {
    if (mount.isConnected) {
      mount.replaceChildren(); const result = document.createElement('div'); result.id = 'identity-result'; result.textContent = `Could not load identity actions. ${displayError(err)} `;
      const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn btn-quiet btn-sm identity-retry-inline'; retry.textContent = 'Retry'; retry.onclick = () => wireIdentityFlow(address); result.append(retry); mount.append(result);
    }
  }
}

let activityKey = '', activityPageLimit = 1, activityFilter = 'All', activityRowLimit = 6;
async function mySupport() {
  const intro = '<section class="account-support"><h1>My support</h1>';
  if (!walletConnected) return intro + '<button class="btn btn-primary" data-connect-wallet>Sign in</button></section>';
  const summary = await api(`support-summary?account=${encodeURIComponent(account)}`);
  const amount = raw => formatAmount(raw,summary.token).text;
  const allocations = (summary.proposals || []).filter(row => wholeAmount(row.stakeRaw) && BigInt(row.stakeRaw) > 0n);
  const entries = await Promise.all(allocations.map(async row => {
    const id = encodeURIComponent(row.proposalId);
    const d = await api(`proposals/${id}`).catch(() => null);
    const title = row.proposalId === '1' ? 'Support without backing a proposal' : d?.metadata?.title || titleFor(row.proposalId);
    const type = row.proposalId === '1' ? 'Conviction' : !d?.data ? 'Proposal' : signaling(d.data) ? 'Signaling proposal' : 'Funding proposal';
    const author = row.proposalId === '1' || !d ? '' : postAuthor(await namedAuthor(d.creator || d.data?.submitter), forumActor(), e, {link:true, address:true});
    return `<article class="account-support-row"><div><p class="forum-type">${type}</p><h2><a href="#/proposal/${id}">${e(title)}</a></h2>${author}</div><strong>${e(amount(row.stakeRaw))}</strong></article>`;
  }));
  return `${intro}<div class="account-support-total"><strong>${e(amount(summary.totalStakeRaw))}</strong><p>Supporting proposals</p></div>
    ${entries.length ? entries.join('') : '<p>No support yet</p><a class="textlink" href="#/forum?type=funding">Browse funding proposals</a>'}
    ${network === 'deployment' && !allocations.some(row => row.proposalId === '1') ? '<p class="account-abstain"><a class="textlink" href="#/proposal/1">Set support without backing a proposal</a></p>' : ''}</section>`;
}

async function activity(viewedAddress = null) {
  const subject = viewedAddress || (walletConnected ? account : null);
  const readOnly = !!viewedAddress && (!walletConnected || viewedAddress.toLowerCase() !== account.toLowerCase());
  const canAct = signingAllowed && !readOnly;
  // A visitor needs to see whose record this is and a way back to the profile, at every width.
  const head = readOnly
    ? `<nav class="crumbs"><a href="#/u/${e(subject)}">Profile</a> › Participation</nav><div class="head activity-subject"><div><h1>Participation</h1><p>Read-only public activity recorded for account <a class="activity-subject-account" href="#/u/${e(subject)}" title="View this account's profile">${fullAccount(subject)}</a></p></div></div>`
    : heading('My activity', 'What needs you, what you hold, and everything you are part of.');
  if (!subject) return head + `<div class="d-grid activity-grid"><div class="col">${card('Connect your wallet', '<p>Use the wallet menu to see your activity.</p>')}</div></div>`;
  const key = `${network}:${subject.toLowerCase()}`;
  if (key !== activityKey) {activityKey = key; activityPageLimit = 1; activityFilter = 'All'; activityRowLimit = 6;}
  const address = encodeURIComponent(subject);
  // Queue bounded reads so
  // a busy response does not silently turn account data into empty state.
  let activeReads = 0; const waitingReads = [];
  const optional = path => new Promise(resolve => {
    const run = async () => {
      activeReads++;
      try {
        for (let attempt = 0; ; attempt++) {
          try { resolve(await api(path)); break; }
          catch (error) {
            if (error.code !== 'busy' || attempt >= 19) { resolve(null); break; }
            await new Promise(done => setTimeout(done, 250));
          }
        }
      } finally { activeReads--; waitingReads.shift()?.(); }
    };
    if (activeReads < 6) void run(); else waitingReads.push(run);
  });
  const allPages = async (path, maxPages = activityPageLimit) => {
    const rows = []; let page = 1, partial = false, unreadable = 0;
    while (page <= maxPages) {
      const result = await optional(`${path}${path.includes('?') ? '&' : '?'}page=${page}`);
      if (!result || !Array.isArray(result.rows)) return rows.length ? {rows, hasNext:true} : null;
      rows.push(...result.rows);
      unreadable += Number(result.unreadable || 0);
      partial ||= result.coverage === 'partial';
      if (!result.hasNext) return {...result, rows, unreadable, hasNext:false, ...(partial ? {coverage: 'partial'} : {})};
      page++;
    }
    return {rows, unreadable, hasNext:true};
  };
  const [inbox, stake, identity, deposits, social, proposalPage, support, identityBond, agreementDeposits, challenges, titlePage, decisionPage] = await Promise.all([
    allPages(`jury-inbox?account=${address}`), optional(`stake?account=${address}`),
    optional(`identity?account=${address}`), optional(`identity-flow?account=${address}&member=${address}`),
    network === 'offline' ? optional('social') : Promise.resolve(null), allPages(network === 'offline' ? 'proposals' : `account-proposals?account=${address}`), optional(`support-summary?account=${address}`), optional(`identity-bond?account=${address}`), optional(`agreement-deposits?account=${address}`), optional(`own-challenges?account=${address}`), network === 'offline' ? Promise.resolve(null) : optional('proposals?page=1'), allPages(`decisions?account=${address}`, 100),
  ]);
  const cases = (Array.isArray(inbox?.rows) ? inbox.rows : []).filter(row => ['proposals', 'votes'].includes(row.kind) && /^\d+$/.test(String(row.id)));
  const details = await Promise.all(cases.map(row => optional(`${row.kind}/${encodeURIComponent(row.id)}`)));
  const caseHref = row => `#/${row.kind === 'votes' ? 'decision-case' : 'case'}/${encodeURIComponent(row.id)}`;
  const amount = (raw, token) => { const value = formatAmount(raw, token); return value.text === 'Unavailable' ? null : value.text; };
  const honeyToken = support?.token ?? stake?.token;
  const labels = { 'vote-needed': 'Vote needed', voted: 'Vote submitted', waiting: 'Waiting', appeal: 'Appeal', unsupported: 'In progress' };
  const actions = cases.map((row, i) => ({row, detail: details[i]})).filter(({row}) => row.status === 'vote-needed');
  const decisionActions = (decisionPage?.rows || []).filter(row => row.status === 'Open' && row.data.voter?.canVote && row.data.voter.state === 'Absent');
  // Same condition the Decision and case pages use to withhold wallet actions. A refusal that was verified and a check that failed are different facts.
  const hereRefused = network === 'deployment' && !signingAllowed && signingChecked, hereUnknown = network === 'deployment' && !signingAllowed && !signingChecked;
  const decisionRows = decisionActions.map(row => `<div class="activity-action"><span class="activity-icon decision" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2"></rect><path d="m8 12 3 3 5-6"></path></svg></span><div><b>${row.title ? `Decision #${e(row.id)} · ${e(row.title)}` : `Decision #${e(row.id)}`}</b><p>You are eligible to vote</p></div><div class="activity-status"><b>Voting open</b>${hereRefused ? '<p>You can’t vote here</p>' : hereUnknown ? '<p>Whether you can vote here could not be checked</p>' : ''}</div><a class="btn btn-primary" href="#/decisions/${e(row.id)}">${hereRefused || hereUnknown ? 'View decision' : 'Vote'}</a></div>`).join('');
  const actionRows = actions.map(({row, detail}) => {
    const caseId = detail?.court?.coreDispute;
    const round = /^\d+$/.test(String(row.roundId ?? '')) ? (BigInt(row.roundId) + 1n).toString() : null;
    const title = `Review ${/^\d+$/.test(String(caseId ?? '')) ? `case #${caseId}` : 'case'}${round ? ` · Round ${round}` : ''}`;
    return `<div class="activity-action"><span class="activity-icon case" aria-hidden="true"><svg class="icon"><use href="#i-scale"></use></svg></span><div><b>${e(title)}</b><p>You were drafted as a Keeper</p></div><div class="activity-status">${hereRefused ? '<b>Ruling due</b><p>You can’t rule here</p>' : hereUnknown ? '<b>Ruling due</b><p>Whether you can rule here could not be checked</p>' : '<b>Ruling needed</b>'}</div><a class="btn btn-primary" href="${e(caseHref(row))}">Review case</a></div>`;
  }).join('');
  const proposed = (Array.isArray(proposalPage?.rows) ? proposalPage.rows : []).filter(row => /^\d+$/.test(String(row.id)));
  const proposalDetails = await Promise.all(proposed.map(row => optional(`proposals/${encodeURIComponent(row.id)}`)));
  const ownProposals = proposed.map((row, i) => ({row, detail: proposalDetails[i]})).filter(({detail}) => detail?.data?.submitter?.toLowerCase() === subject.toLowerCase());
  const waitingOwn = readOnly ? [] : ownProposals.filter(({detail}) => detail.court?.challengeState === 'Waiting' && /^\d+$/.test(String(detail.court.actionId ?? '')));
  const respondable = canAct ? waitingOwn : [];
  const respondIds = new Set(respondable.map(({row}) => String(row.id)));
  // An own proposal that could not be read might be challenged; that is unknown, not zero.
  const respondUnknown = !readOnly && (!proposalPage || proposalPage.hasNext || proposalPage.unreadable > 0 || proposalDetails.some(detail => !detail));
  const proposalDeposits = await Promise.all(ownProposals.map(({row}) => optional(`action-deposit/proposals/${encodeURIComponent(row.id)}?account=${address}`)));
  const proposalTitle = (id, title) => !title || title === `Proposal #${id}` ? `Proposal #${id}` : title.startsWith(`#${id} `) ? title : `#${id} ${title}`;
  const knownTitle = id => proposed.find(row => String(row.id) === String(id))?.title || titlePage?.rows?.find(row => String(row.id) === String(id))?.title || list.find(row => String(row.id) === String(id))?.title;
  const activityProgress = detail => {
    const display = detail?.display;
    const ratio = display && Number.isFinite(display.currentShare) && Number.isFinite(display.neededShare) && display.neededShare > 0 ? Math.max(0,display.currentShare / display.neededShare * 100) : null;
    const days = display?.outcome === 'mayPass' && Number.isFinite(display.blocksToPass) ? Math.max(1,Math.round(display.blocksToPass * 5 / 86400)) : null;
    return ratio === null ? '' : `<span class="activity-progress"><span>${e(ratio.toFixed(0))}% of threshold${days === null ? '' : ` · May pass in about ${days} ${days === 1 ? 'day' : 'days'} at current support`}</span><progress aria-label="${e(ratio.toFixed(0))}% of threshold" max="100" value="${Math.min(100,ratio)}"></progress></span>`;
  };
  const supportForId = id => support?.proposals?.find(item => String(item.proposalId) === String(id) && /^\d+$/.test(String(item.stakeRaw)) && BigInt(item.stakeRaw) > 0n);
  const proposedRows = ownProposals.map(({row, detail}, index) => `<div class="activity-item" data-category="Proposed${supportForId(row.id) ? ' Supporting' : ''}"${respondIds.has(String(row.id)) ? ` tabindex="-1" data-respond-target="${e(row.id)}" aria-label="${e(`Proposal #${row.id}: challenge waiting for your response`)}"` : ''}><a class="activity-tracked" href="#/proposal/${e(row.id)}"><span class="t-blue"><span class="pill">Proposed</span></span><div><b>${e(proposalTitle(row.id,row.title || knownTitle(row.id)))}</b><p>${amount(detail.data.requestedAmount,detail.tokens?.requested) ? `${e(amount(detail.data.requestedAmount,detail.tokens?.requested))} · Common pool` : readOnly ? 'Proposal by this account' : 'Your proposal'}</p>${supportForId(row.id) ? `<p>${e(amount(supportForId(row.id).stakeRaw,support.token) || '')} ${readOnly ? 'of support from this account' : 'of your support'}</p>${activityProgress(detail)}` : ''}</div><span>${e(detail.data.status || 'Open')}</span><span aria-hidden="true">›</span></a>${canAct && ['Waiting','Disputed'].includes(detail.court?.challengeState) && /^\d+$/.test(String(detail.court.actionId ?? '')) ? `<div class="challenge-actions" data-challenge-kind="proposals" data-challenge-id="${e(row.id)}" data-action-id="${e(detail.court.actionId)}">${detail.court.challengeState === 'Waiting' ? '<button class="btn btn-quiet btn-sm" type="button" data-settle>Settle challenge</button> <button class="btn btn-quiet btn-sm" type="button" data-dispute>Open Dispute</button>' : '<details class="activity-evidence"><summary>Add evidence</summary><form class="form" data-evidence><label>IPFS evidence link<input name="reference" type="url" placeholder="ipfs://…" required aria-describedby="evidence-format-proposed-' + e(row.id) + '"></label><p class="note evidence-format" id="evidence-format-proposed-' + e(row.id) + '">Paste ipfs:// followed by the content ID only, with no gateway address or path. Honey records the link; it does not upload or store the file.</p><button class="btn btn-quiet btn-sm">Add evidence</button></form></details>'}<div role="status" data-challenge-result></div></div>` : ''}</div>`);
  const caseRows = cases.map((row, i) => ({row, detail: details[i]})).filter(({row}) => row.status !== 'vote-needed').map(({row, detail}) => {
    const id = detail?.court?.coreDispute;
    return `<div class="activity-item" data-category="Disputes"><a class="activity-tracked" href="${e(caseHref(row))}"><span class="t-rose"><span class="pill">Disputes</span></span><div><b>${/^\d+$/.test(String(id ?? '')) ? `Case #${e(id)}` : 'Disputes case'}</b><p>Keeper assignment</p></div><span>${e(labels[row.status] || 'In progress')}</span><span aria-hidden="true">›</span></a></div>`;
  });
  const allocations = Array.isArray(support?.proposals) ? support.proposals.filter(item => /^\d+$/.test(String(item.proposalId)) && /^\d+$/.test(String(item.stakeRaw)) && BigInt(item.stakeRaw) > 0n) : [];
  const supportDetails = await Promise.all(allocations.map(item => optional(`proposals/${encodeURIComponent(item.proposalId)}?account=${address}`)));
  const supportRows = allocations.map((item,index) => {
    if (ownProposals.some(({row}) => String(row.id) === String(item.proposalId))) return '';
    const row = proposed.find(proposal => String(proposal.id) === String(item.proposalId));
    const value = amount(item.stakeRaw, support.token);
    const progress = supportDetails[index]?.data?.reservedAbstain ? '' : activityProgress(supportDetails[index]);
    return `<div class="activity-item" data-category="Supporting"><a class="activity-tracked" href="#/proposal/${e(item.proposalId)}"><span class="t-blue"><span class="pill">Supporting</span></span><div><b>${e(supportDetails[index]?.data?.reservedAbstain ? 'Abstain' : proposalTitle(item.proposalId,row?.title || knownTitle(item.proposalId)))}</b><p>${readOnly ? (value ? `${e(value)} of support from this account` : 'Support from this account') : value ? `${e(value)} of your support` : 'Your support'}</p>${supportDetails[index]?.data?.reservedAbstain ? `<p>${e(abstainTransferCopy)}</p>` : ''}</div>${progress || '<span></span>'}<span aria-hidden="true">›</span></a></div>`;
  }).filter(Boolean);
  const challengeItems = (Array.isArray(challenges?.rows) ? challenges.rows : []).filter(row => ['proposals','votes'].includes(row.kind) && /^\d+$/.test(String(row.appId)));
  const challengeRows = challengeItems.map(row => `<div class="activity-item" data-category="Challenged"><a class="activity-tracked" href="#/${row.state === 'Disputed' ? (row.kind === 'votes' ? 'decision-case' : 'case') : (row.kind === 'votes' ? 'decisions' : 'proposal')}/${e(row.appId)}"><span class="t-rose"><span class="pill">Challenged</span></span><div><b>${row.kind === 'votes' ? `Decision #${e(row.appId)}` : e(proposalTitle(row.appId,knownTitle(row.appId)))}</b><p>${readOnly ? 'Challenge by this account' : 'Your challenge'}</p></div><span>${e(row.state)}</span><span aria-hidden="true">›</span></a>${row.active && canAct ? `<div class="challenge-actions" data-challenge-kind="${e(row.kind)}" data-challenge-id="${e(row.appId)}" data-action-id="${e(row.actionId)}">${row.state === 'Waiting' ? '<button class="btn btn-quiet btn-sm" type="button" data-settle>Settle challenge</button>' : row.state === 'Disputed' ? '<details class="activity-evidence"><summary>Add evidence</summary><form class="form" data-evidence><label>IPFS evidence link<input name="reference" type="url" placeholder="ipfs://…" required aria-describedby="evidence-format-challenged-' + e(row.kind) + '-' + e(row.appId) + '"></label><p class="note evidence-format" id="evidence-format-challenged-' + e(row.kind) + '-' + e(row.appId) + '">Paste ipfs:// followed by the content ID only, with no gateway address or path. Honey records the link; it does not upload or store the file.</p><button class="btn btn-quiet btn-sm">Add evidence</button></form></details>' : ''}<div role="status" data-challenge-result></div></div>` : ''}</div>`);
  const groups = [proposedRows, challengeRows, supportRows, caseRows];
  const trackedRows = Array.from({length:Math.max(0,...groups.map(group => group.length))}, (_, index) => groups.map(group => group[index] || '').join('')).join('');
  const counts = { All: ownProposals.length + cases.length - actions.length + supportRows.length + challengeItems.length, ...(proposalPage ? { Proposed: ownProposals.length } : {}), ...(challenges ? { Challenged: challengeItems.length } : {}), ...(support ? { Supporting: allocations.length } : {}) };
  const incompleteTracked = !proposalPage || !support || !challenges || !inbox || proposalPage.hasNext || proposalPage.unreadable > 0 || inbox.hasNext || inbox.coverage === 'partial' || inbox.scope === 'configured-records' || challenges.complete === false;
  // A read that failed leaves its part of the list unknown, which is different from empty.
  const unreadTracked = !proposalPage || !support || !challenges || !inbox;
  const tracked = `<section class="activity-section"><div class="activity-heading"><h2>Tracked</h2><span>Proposals, challenges and support</span></div><div class="card"><div class="activity-tabs" role="group" aria-label="Filter tracked activity">${Object.entries(counts).map(([name,count]) => `<button type="button" data-activity-filter="${name}" aria-pressed="${name === 'All'}">${name}${name === 'All' && unreadTracked ? '' : ` <span>${count}</span>`}</button>`).join('')}</div><div class="card-b" id="activity-tracked" data-incomplete="${incompleteTracked ? 'true' : 'false'}" data-unread="${unreadTracked ? 'true' : 'false'}" data-read-only="${readOnly ? 'true' : 'false'}">${unreadTracked && trackedRows ? '<p class="note activity-unread">Some activity could not be read, so this list may be incomplete.</p>' : ''}${proposalPage?.unreadable ? '<p class="note">Some proposals could not be read on this DAO and were skipped.</p>' : ''}${trackedRows}<button class="btn btn-quiet" id="activity-more" type="button" data-proposal-more="${proposalPage?.hasNext ? 'true' : 'false'}" data-case-more="${inbox?.hasNext ? 'true' : 'false'}" hidden>Show more</button><div id="activity-empty" ${trackedRows || incompleteTracked ? 'hidden' : ''}></div></div></div></section>`;
  const validRaw = value => /^\d+$/.test(String(value ?? ''));
  const availableRaw = validRaw(stake?.balanceRaw) ? BigInt(stake.balanceRaw) : null;
  const claimableRaw = validRaw(agreementDeposits?.claimableRaw) ? BigInt(agreementDeposits.claimableRaw) : null;
  const tokenAddress = support?.token?.address || agreementDeposits?.token;
  const challengeLocks = (Array.isArray(challenges?.rows) ? challenges.rows : []).filter(row => row.active && validRaw(row.collateralRaw) && row.collateralToken && tokenAddress && row.collateralToken.toLowerCase() === tokenAddress.toLowerCase());
  const activeChallenges = (Array.isArray(challenges?.rows) ? challenges.rows : []).filter(row => row.active);
  const blocks = [stake?.block, agreementDeposits?.block, identityBond?.block, challenges?.block, deposits?.block].filter(value => value !== undefined && value !== null).map(String);
  const consistent = network === 'offline' || (blocks.length === 5 && new Set(blocks).size === 1);
  const attributionKnown = proposalDeposits.every(item => validRaw(item?.lockedRaw) && (network === 'offline' || String(item.block) === String(agreementDeposits?.block)));
  const attributedRaw = attributionKnown ? proposalDeposits.reduce((sum,item) => sum + BigInt(item.lockedRaw),0n) : null;
  const lockedComplete = consistent && !!challenges?.complete && challengeLocks.length === activeChallenges.length && validRaw(stake?.totalStakeRaw) && validRaw(stake?.totalLockedRaw) && BigInt(stake.totalLockedRaw) <= BigInt(stake.totalStakeRaw) && validRaw(agreementDeposits?.lockedRaw) && attributedRaw !== null && attributedRaw === BigInt(agreementDeposits.lockedRaw) && validRaw(identityBond?.totalLockedRaw) && validRaw(identityBond?.lockedRaw) && BigInt(identityBond.totalLockedRaw) === BigInt(identityBond.lockedRaw) && validRaw(deposits?.available) && BigInt(deposits.available) === 0n;
  const lockedRaw = lockedComplete ? BigInt(stake.totalStakeRaw) + BigInt(agreementDeposits.lockedRaw) + BigInt(identityBond.totalLockedRaw) + challengeLocks.reduce((sum,row) => sum + BigInt(row.collateralRaw),0n) : null;
  const totalRaw = availableRaw !== null && lockedRaw !== null && claimableRaw !== null ? availableRaw + lockedRaw + claimableRaw : null;
  const fmtRaw = raw => raw === null ? null : amount(String(raw), honeyToken);
  const available = fmtRaw(availableRaw), locked = fmtRaw(lockedRaw), claimable = fmtRaw(claimableRaw), total = fmtRaw(totalRaw);
  const segment = totalRaw !== null && totalRaw > 0n ? `<svg class="activity-wallet-bar" viewBox="0 0 10000 8" preserveAspectRatio="none" role="img" aria-label="${e(`Available ${available}; collateral held ${locked}; claimable ${claimable}`)}"><rect class="available" x="0" width="${Number(availableRaw * 10000n / totalRaw)}" height="8"></rect><rect class="locked" x="${Number(availableRaw * 10000n / totalRaw)}" width="${Number(lockedRaw * 10000n / totalRaw)}" height="8"></rect><rect class="claimable" x="${Number((availableRaw + lockedRaw) * 10000n / totalRaw)}" width="${Number(claimableRaw * 10000n / totalRaw)}" height="8"></rect></svg>` : '';
  const retrieveValue = claimableRaw === null ? '' : depositInput(claimableRaw);
  const retrieve = !readOnly && claimableRaw !== null && claimableRaw > 0n ? `<form class="form activity-retrieve" id="retrieve-form" data-token="${e(honeyToken?.symbol || 'tokens')}"><input type="hidden" name="amount" value="${e(retrieveValue)}"><button class="btn btn-quiet" ${canAct ? '' : 'disabled'}>Retrieve ${e(claimable || '')}</button></form><div id="retrieve-result" role="status"></div>` : '';
  const walletRows = [['Available',available],['Collateral held',locked],['Claimable',claimable]].filter(([,value]) => value !== null);
  const wallet = walletRows.length || stake?.eligible === true ? card('Wallet', `${total ? `<p class="activity-wallet-total">${e(total)}</p>` : ''}${segment}<div class="rec">${walletRows.map(([label,value]) => `<div><span>${e(label)}</span><b>${e(value)}</b></div>`).join('')}</div>${retrieve}${stake?.eligible === true ? '<p class="t-green"><span class="pill">Keeper eligible</span></p>' : ''}${readOnly ? '' : '<p class="activity-wallet-note">Your wallet confirms every transaction. Check the amounts before signing.</p>'}`) : '';
  const collateralRows = [];
  for (const row of challengeLocks) { const value = amount(row.collateralRaw,honeyToken); if (value) collateralRows.push([`Challenge on #${row.appId}`,value,'After settlement or ruling']); }
  for (let i=0; i<ownProposals.length; i++) { const raw = proposalDeposits[i]?.lockedRaw; if (validRaw(raw) && BigInt(raw)>0n && (network === 'offline' || String(proposalDeposits[i].block) === String(agreementDeposits?.block))) {const value=amount(raw,honeyToken); if (value) collateralRows.push([`Proposal #${ownProposals[i].row.id} deposit`,value,'Returned if it passes · On close']);} }
  if (stake && validRaw(stake.totalStakeRaw) && BigInt(stake.totalStakeRaw)>0n) {const value=amount(stake.totalStakeRaw,honeyToken), risk=validRaw(stake.totalLockedRaw) && BigInt(stake.totalLockedRaw)>0n ? amount(stake.totalLockedRaw,honeyToken) : null; if(value) collateralRows.push(['Keeper stake',value,risk ? `${risk} held for Disputes` : '']);}
  if (identityBond && validRaw(identityBond.lockedRaw) && BigInt(identityBond.lockedRaw)>0n) {const value=amount(identityBond.lockedRaw,honeyToken); if(value) collateralRows.push(['Identity deposit',value,'']);}
  const collateral = card('Collateral held', collateralRows.length ? `<div class="activity-collateral-list">${collateralRows.map(([label,value,release]) => `<div><span><b>${e(label)}</b>${release ? `<small>${e(release)}</small>` : ''}</span><strong>${e(value)}</strong></div>`).join('')}</div>` : !stake || !agreementDeposits || !identityBond || !challenges ? '<p class="note">Collateral could not be read.</p>' : '<p class="note">No attributed collateral.</p>');
  const state = identity ? identityPresentation(identity.identity) : null;
  const fixtureName = social?.fixtureAccounts?.[subject.toLowerCase()];
  const human = fixtureName && social?.humans?.[fixtureName];
  const deposit = deposits ? amount(deposits.available, honeyToken) : human ? amount(human.depositRaw, social.config?.token) : null;
  const identityRows = [...(state && state.state !== 'unavailable' ? [['Status', state.copy]] : human ? [['Status', human.attested ? 'Verified member' : 'Not verified']] : []), ...(deposit !== null ? [[deposits ? 'Available identity deposit' : 'Humanity deposit', deposit]] : [])];
  const identityCard = identityRows.length ? card('Human identity', `<div class="rec">${identityRows.map(([label,value]) => `<div><span>${e(label)}</span><b>${e(value)}</b></div>`).join('')}</div><p><a class="textlink" href="#/u/${e(fixtureName || subject)}">View profile →</a></p>`) : '';
  const retrieveAction = !readOnly && claimableRaw !== null && claimableRaw > 0n ? `<div class="activity-action"><span class="activity-icon deposit" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"></circle><path d="M12 7v9m-3-3 3 3 3-3"></path></svg></span><div><b>Deposit ready to retrieve</b><p>${e(claimable || '')}</p></div><div class="activity-status"><b>Ready now</b></div><button class="btn btn-quiet" type="button" data-retrieve-focus ${canAct ? '' : 'disabled'}>Retrieve</button></div>` : '';
  const respondRows = respondable.map(({row, detail}) => `<div class="activity-action" data-respond-action="${e(row.id)}"><span class="activity-icon case" aria-hidden="true"><svg class="icon"><use href="#i-scale"></use></svg></span><div><b>${e(proposalTitle(row.id,row.title || knownTitle(row.id)))}</b><p>${validAddress(detail.court.challenger) ? `Challenged by <span title="${e(detail.court.challenger)}">${e(walletShort(detail.court.challenger))}</span>` : 'Your proposal was challenged'}</p></div><div class="activity-status"><b>Waiting for your response</b></div><button class="btn btn-quiet" type="button" data-respond-row="${e(row.id)}">Show in Tracked</button></div>`).join('');
  // Waiting challenges the proposer can see but cannot answer here still count. A verified refusal and a signing check that failed are different facts.
  const waitingNotice = !canAct && waitingOwn.length ? `<p class="note" data-waiting-readonly="${signingChecked ? 'refused' : 'unchecked'}">${waitingOwn.length === 1 ? `A challenge on your proposal #${e(waitingOwn[0].row.id)} is waiting.` : `Challenges on ${waitingOwn.length} of your proposals are waiting.`} ${signingChecked ? 'You can’t respond here.' : 'Whether you can respond here could not be checked.'}</p>` : '';
  const needCount = actions.length + decisionActions.length + waitingOwn.length + (retrieveAction ? 1 : 0);
  const respondNote = respondUnknown ? '<p class="note" data-respond-unknown>Some of your proposals could not be read, so a challenge waiting for you may be missing here.</p>' : '';
  const nothing = waitingNotice || respondUnknown ? '' : '<p class="note">Nothing needs you right now.</p>';
  const actionSection = !readOnly && (decisionPage || (inbox && ['page', 'partial'].includes(inbox.coverage)) || retrieveAction || respondRows || waitingNotice || respondUnknown) ? `<section class="activity-section"><div class="activity-heading"><h2>Needs your action</h2><span>${needCount === 0 && respondUnknown ? 'Not fully read' : `${needCount} ${needCount === 1 ? 'item' : 'items'}`}</span></div><div class="card"><div class="card-b">${actionRows || decisionRows || respondRows || retrieveAction ? actionRows + decisionRows + respondRows + retrieveAction : nothing}${waitingNotice}${respondNote}<p class="note" role="status" data-respond-limit></p>${decisionPage?.hasNext ? '<p class="note">Showing recent decisions only.</p>' : ''}</div></div></section>` : '';
  return head + `<div class="d-grid activity-grid${readOnly ? ' activity-readonly' : ''}"><div class="activity-col"><div class="activity-needs">${actionSection}</div><div class="activity-tracked-area">${tracked}</div></div><div class="activity-col"><div class="activity-wallet">${wallet}</div><div class="activity-collateral">${collateral}</div><div class="activity-identity">${identityCard}</div></div></div>`;
}

function wireActivityFilters() {
  const more = main.querySelector('#activity-more');
  const empty = main.querySelector('#activity-empty');
  if (!more || !empty) return;
  const apply = () => {
    const items = [...main.querySelectorAll('.activity-item')];
    const matches = items.filter(row => activityFilter === 'All' || row.dataset.category.split(' ').includes(activityFilter));
    items.forEach(row => { row.hidden = !matches.slice(0, activityRowLimit).includes(row); });
    const hasMore = activityPageLimit < 100 && (activityFilter === 'All' ? more.dataset.proposalMore === 'true' || more.dataset.caseMore === 'true' : activityFilter === 'Proposed' && more.dataset.proposalMore === 'true');
    more.hidden = matches.length <= activityRowLimit && !hasMore;
    fillActivityEmpty(empty);
    empty.hidden = matches.length > 0;
    main.querySelectorAll('[data-activity-filter]').forEach(item => item.setAttribute('aria-pressed', String(item.dataset.activityFilter === activityFilter)));
  };
  main.querySelectorAll('[data-activity-filter]').forEach(button => button.addEventListener('click', () => { activityFilter = button.dataset.activityFilter; activityRowLimit = 6; apply(); }));
  more.addEventListener('click', () => {
    const matches = [...main.querySelectorAll('.activity-item')].filter(row => activityFilter === 'All' || row.dataset.category.split(' ').includes(activityFilter));
    const hasMore = activityPageLimit < 100 && (activityFilter === 'All' ? more.dataset.proposalMore === 'true' || more.dataset.caseMore === 'true' : activityFilter === 'Proposed' && more.dataset.proposalMore === 'true');
    if (matches.length > activityRowLimit) { activityRowLimit += 6; apply(); }
    else if (hasMore) { activityPageLimit++; activityRowLimit += 6; void render(); }
  });
  apply();
  wireRespondGuide(apply);
}
const forumActor = () => walletConnected && (network === 'offline' || deploymentValidated) ? account : null;
const governanceRoute = post => /^#\/(proposal|decisions|case|decision-case)\/\d+$/.test(post?.link?.href || '') ? post.link.href : null;
const forumIdHref = id => `#/forum/post/${encodeURIComponent(id)}`;
const postDate = value => /^\d+$/.test(String(value)) ? Number(value) * 1000 : undefined;
const compactMeter = (fill, max, threshold = null) => {
  const position = value => Math.min(100, Math.max(0, (value / max) * 100));
  return `<svg class="feed-meter" viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true">
    <rect class="meter-base" y="4" width="100" height="4" rx="2"/><rect class="meter-fill" y="4" width="${position(fill)}" height="4" rx="2"/>
    ${threshold === null ? '' : `<line x1="${position(threshold)}" x2="${position(threshold)}" y1="1" y2="11" vector-effect="non-scaling-stroke"/>`}
    </svg>`;
};

function fundingMeter(m, emphasize = false) {
  if (!Number.isFinite(m?.currentShare)) return '<span>Support unavailable</span>';
  const threshold = Number.isFinite(m.neededShare) ? m.neededShare : null;
  const bar = compactMeter(m.currentShare, Math.max(.001, (threshold ?? 0.06) / .9, m.currentShare), threshold);
  const share = shareLabel(m.currentShare);
  const figures = `<span>${emphasize ? `<strong>${share}</strong>` : share}${threshold === null ? '' : ' · passes at ' + shareLabel(threshold)}</span>`;
  return `<span class="feed-status t-blue">${bar}${figures}</span>`;
}
const overPoolLimit = d => d.creationOnly || d.display?.outcome === 'overLimit';
// A feed row already holds the proposal read, so it uses the same test as the proposal page and shows no progress toward passing.
const recordsDisagree = '<span class="feed-phase t-amber">Records disagree</span>';
const poolLimitStatus = '<span class="feed-phase t-rose">Over pool limit</span>';

function fundingStatus(detail) {
  const p = detail?.data;
  if (!p) return '<span>Support unavailable</span>';
  if (recordsConflict(detail)) return recordsDisagree;
  const [label, state] = proposalStatus(p, detail, p.status);
  if (state !== 'Cancelled' && overPoolLimit(detail)) return poolLimitStatus;
  if (state && state !== 'Active') return `<span class="feed-phase ${statusTone(state)}">${e(label)}</span>`;
  return fundingMeter(detail.display);
}

// Proposal status for a reader: the state in plain words, what that state means, the figures, then any challenge or dispute as a separate matter.
// Each sentence restates a field of the proposal read. A field that is missing removes its sentence; nothing is inferred, and nothing says funds were or will be paid.
const validAddress = value => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
// The proposer's response controls live on their own My activity row. This is an ordinary link there, shown only under the conditions that row uses.
const challengeResponseLink = d => walletConnected && signingAllowed && typeof d.data?.submitter === 'string' && d.data.submitter.toLowerCase() === account.toLowerCase() && /^\d+$/.test(String(d.court?.actionId ?? ''))
  ? '<a class="textlink" href="#/activity" data-respond-link>Respond in My activity</a>' : '';
// "Respond" in Needs your action shows the proposer's own loaded row through the tracked list's own filter and row limit, then focuses the row
// itself. It chooses nothing: the row's existing controls follow it in tab order. A row that is not loaded is said, not fetched.
function wireRespondGuide(apply) {
  main.querySelectorAll('[data-respond-row]').forEach(button => button.addEventListener('click', () => {
    const id = button.dataset.respondRow, status = main.querySelector('[data-respond-limit]');
    const row = [...main.querySelectorAll('.activity-item[data-respond-target]')].find(item => item.dataset.respondTarget === id);
    if (!row) { if (status) status.textContent = `The row for proposal #${id} is not in the loaded list. Use Show more under Tracked.`; return; }
    const matching = () => [...main.querySelectorAll('.activity-item')].filter(item => activityFilter === 'All' || item.dataset.category.split(' ').includes(activityFilter));
    if (!matching().includes(row)) activityFilter = 'Proposed';
    activityRowLimit = Math.max(activityRowLimit, matching().indexOf(row) + 1);
    apply();
    if (status) status.textContent = '';
    row.scrollIntoView({block:'center'});
    row.focus();
  }));
}
function proposalStatusCard(d, signal, state, requested, matter = {}) {
  const p = d.data, paused = p.status === 'Paused' ? ' Support is paused.' : '';
  const kind = signal ? 'This is a signaling proposal. It asks for support, not funds.' : `This is a funding proposal.${requested === 'Unavailable' ? '' : ` It asks for ${requested}.`}`;
  let headline = state, meaning = '', figures = '';
  if (!state) [headline, meaning] = ['Status unavailable', "This proposal's status couldn't be read, so nothing is shown about where it stands."];
  // The two records are shown side by side and neither is preferred: an open proposal next to a dispute that ended against it.
  else if (matter.conflict) [headline, meaning] = ['Records disagree', "The proposal record shows this proposal as open. The Agreement challenge record shows its dispute resolved with the proposal rejected. The dispute's case page shows what happened."];
  else if (state === 'Cancelled') [headline, meaning] = ['Cancelled', 'This proposal was cancelled and is closed.'];
  else if (state === 'Executed') [headline, meaning] = ['Carried out', 'This proposal was carried out and is closed.'];
  else if (state === 'Challenged' || state === 'Paused') {
    headline = matter.open ? 'In dispute' : 'Challenged';
    meaning = (matter.open ? `This proposal was challenged and the challenge went to a dispute.${paused}` : matter.waiting ? `This proposal has been challenged.${paused}` : paused).trim();
  } else if (!signal && overPoolLimit(d)) [headline, meaning] = ['Over pool limit', d.display?.outcome === 'overLimit' ? "It can't pass as it stands: the request is above the pool limit." : ''];
  else if (state === 'Passed') [headline, meaning] = ['Passed', 'It has the support it needed and has not been carried out yet.'];
  else if (state === 'Active') {
    headline = 'Open for support'; meaning = kind;
    if (!signal) {
      const eta = d.display?.outcome === 'mayPass' && passEstimate(d.display.blocksToPass);
      figures = Number.isFinite(d.display?.currentShare) ? fundingMeter(d.display, true) + (eta ? `<p class="note">May pass in ${e(eta)}</p>` : '')
        : '<p class="note">How close it is to passing is unavailable right now.</p>';
    }
  }
  const nonZeroAddress = value => validAddress(value) && !/^0x0{40}$/i.test(value);
  const poolShare = (reqRaw, poolRaw) => {
    if (!wholeAmount(reqRaw) || !wholeAmount(poolRaw)) return '';
    const pool = BigInt(poolRaw), req = BigInt(reqRaw);
    if (pool <= 0n || req <= 0n) return '';
    const tenths = (req * 1000n) / pool;
    if (tenths === 0n) return '<0.1% of pool';
    const whole = tenths / 10n, frac = tenths % 10n;
    return `${whole}${frac ? `.${frac}` : ''}% of pool`;
  };
  const addrLink = addr => `<a class="addr" href="#/u/${e(addr)}" title="${e(addr)}">${e(walletShort(addr))}</a>`;
  const share = !signal ? poolShare(p.requestedAmount, d.convictionParameters?.poolBalanceRaw) : '';
  const supportText = formatAmount(p.stakedTokens, d.tokens?.support).text;
  const supporters = Number.isInteger(d.supporterCount) ? ` · ${d.supporterCount} ${d.supporterCount === 1 ? 'supporter' : 'supporters'}` : '';
  const showBeneficiary = !signal && nonZeroAddress(p.beneficiary);
  const showSubmitter = nonZeroAddress(p.submitter) && (!showBeneficiary || p.submitter.toLowerCase() !== p.beneficiary.toLowerCase());
  const rows = [
    ...(matter.id !== undefined ? [['Proposal', e(`#${matter.id} · ${signal ? 'Signaling' : 'Funding'}`)]] : []),
    ...(!signal ? [['Requested', e(requested) + (share ? ` <span class="proposal-share">(${e(share)})</span>` : '')]] : []),
    ...(showBeneficiary ? [['Beneficiary', addrLink(p.beneficiary)]] : []),
    ...(showSubmitter ? [['Submitter', addrLink(p.submitter)]] : []),
    ['Support', e(supportText + supporters)],
    ...(!signal && state === 'Active' && d.display?.outcome === 'wontPass' && wholeAmount(d.display?.extraSupportNeeded) && BigInt(d.display.extraSupportNeeded) > 0n
      ? [['More support needed', e(formatAmount(d.display.extraSupportNeeded, d.tokens?.support).text)]] : []),
    ...(!signal && state === 'Active' && wholeAmount(d.convictionParameters?.poolBalanceRaw)
      ? [['Common pool', e(formatAmount(d.convictionParameters.poolBalanceRaw, d.tokens?.pool).text)]] : []),
    ...(matter.rawRef ? [['Reference', e(matter.rawRef)]] : []),
  ];
  const terms = `<dl class="support-rows proposal-terms">${rows.map(([k, v]) => `<div><dt>${e(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
  const note = matter.waiting ? 'Waiting for the proposer to respond.' : matter.open ? 'Keepers rule on whether the proposal stands.' : matter.outcome;
  // Who challenged comes only from the Agreement challenge record. A missing or malformed address is said, never guessed.
  const who = matter.challenger === undefined ? '' : validAddress(matter.challenger) ? `<p data-challenger>Challenged by <span class="case-party-address" title="${e(matter.challenger)}">${e(walletShort(matter.challenger))}</span>.</p>` : '<p data-challenger="unknown">Who challenged it could not be read.</p>';
  const aside = note || matter.link ? `<div class="proposal-matter"><h3>${matter.waiting ? 'Challenge' : 'Dispute'}</h3>${who}${note ? `<p>${e(note)}</p>` : ''}${matter.link || ''}</div>` : '';
  return `<section class="panel forum-status-card proposal-reading" aria-label="Status"><h2 class="proposal-state">${e(headline)}</h2>${figures}${meaning ? `<p class="proposal-meaning">${e(meaning)}</p>` : ''}${terms}${aside}</section>`;
}


function rankSignals(details) {
  const signals = details.filter(d => signaling(d?.data) && !d.data.reservedAbstain && d.data.status === 'Active' && wholeAmount(d.data.stakedTokens))
    .sort((a,b) => BigInt(a.data.stakedTokens) > BigInt(b.data.stakedTokens) ? -1 : BigInt(a.data.stakedTokens) < BigInt(b.data.stakedTokens) ? 1 : 0);
  return new Map(signals.map((d, index) => [String(d.id), `#${index + 1} of ${signals.length}`]));
}
function signalStatus(d, ranks) {
  if (recordsConflict(d)) return recordsDisagree;
  const [label, state] = proposalStatus(d.data, d, d.data?.status);
  if (state && state !== 'Active') return `<span class="feed-phase ${statusTone(state)}">${e(label)}</span>`;
  const rank = ranks.get(String(d.id));
  return `<span class="feed-status">${rank ? `<b class="feed-rank t-blue">${e(rank)}</b>` : ''}<span>${e(formatAmount(d.data?.stakedTokens,d.tokens?.support).text)} support</span></span>`;
}
function decisionStatusLine(row) {
  if (!row?.data) return 'Voting details unavailable';
  if (row.status !== 'Open') return `<span class="feed-phase ${statusTone(row.status)}">${e({Enacted:'Carried out',Rejected:'Not passed'}[row.status] || row.status)}</span>`;
  const yes = decisionYesShare(row), closes = shortDate(row.closeAfter);
  return `<span class="feed-status t-green">${compactMeter(yes ?? 0,100)}<span>${yes === null ? 'No votes yet' : `Yes ${yes}% · No ${Number((100-yes).toFixed(1))}%`}${closes ? ` · Closes ${e(closes)}` : ''}</span></span>`;
}
function disputeStatusLine(period, state) {
  const label = state === 'Resolved' ? 'Resolved' : ({evidence:'Evidence open', vote:'Keepers voting', commit:'Keepers voting', appeal:'Appeal window', execution:'Ruling ready'})[period]
    || (state === 'Awaiting Agreement resolution' ? 'Ruling ready' : 'Disputed');
  return `<span class="feed-phase ${state === 'Resolved' ? 't-green' : 't-amber'}"><i></i>${label}</span>`;
}

const recentFeed = new Map();
// What each Active feed page last returned in this visit. Search uses it to know which page it has not read in full yet,
// and reads that one page only when asked (or, as before, when nothing has been loaded at all).
const feedPagesRead = new Map();
async function searchFeed(more) {
  const unread = () => { let page = 1; for (let read; (read = feedPagesRead.get(page)) && !read.unavailable; page++) if (!read.hasNext) return 0; return page; };
  const page = unread();
  if (page && (more || !recentFeed.size)) await loadForumFeed(page, 'active', page > 1);
  const next = unread();
  return {posts:[...recentFeed.values()], next, failed:Boolean(feedPagesRead.get(next)?.unavailable), partial:[...feedPagesRead.values()].some(read => read.partial)};
}
const readAvailable = path => api(path).catch(() => null);

async function namedAuthor(author) {
  if (!/^0x[0-9a-f]{40}$/i.test(author) || network === 'offline') return {author};
  const key = author.toLowerCase();
  const result = await readAvailable(`community-profile?address=${encodeURIComponent(author)}`);
  const authorName = result?.profiles?.[key]?.displayName;
  return {author, authorName};
}

async function observeDispute(row, related, read = readAvailable) {
  if (!['votes','proposals'].includes(row.kind) || !/^\d+$/.test(String(row.id)) || row.state === 'Unknown') return null;
  const isDecision = row.kind === 'votes';
  const href = `#/${isDecision ? 'decision-case' : 'case'}/${row.id}`;
  const detail = related?.detail || await read(`${row.kind}/${row.id}`);
  const decision = isDecision && !related?.title && !row.title ? await read(`decisions/${row.id}`) : null;
  const title = related?.title || row.title || detail?.metadata?.title || decision?.title;
  const court = row.court || detail?.court;
  const state = court?.state || row.state;
  // The case list already projects the bound Agreement period, including for signed-out users.
  const period = court?.period || (await readAvailable(`jury/${row.kind}/${row.id}?account=${encodeURIComponent(forumActor() || '0x0000000000000000000000000000000000000001')}`))?.jury?.period;
  return {href, type:'disputes', title:title ? `Should “${title}” stand?` : `Dispute #${row.id}`,
    author:detail?.court?.challenger || court?.challenger,
    createdAt:detail?.challengeOpenedAt ? Date.parse(detail.challengeOpenedAt) : undefined,
    status:disputeStatusLine(period,state), resolved:state === 'Resolved'};
}

function forumRow(post, weights, {showType = true} = {}) {
  const count = post.replyCount ?? post.replies?.length ?? 0;
  const body = showType && !post.deleted && !post.moderation?.hidden ? post.body?.trim().replace(/\s+/g, ' ') : '';
  const excerpt = body?.length > 240 ? body.slice(0, 240).trimEnd() + '…' : body;
  const kind = showType && post.type !== 'discussions' ? postTypeNames(post.type)[1] : '';
  // The age beside the author is when the post was made. A later reply is stated separately, from the same activity time the Active sort uses.
  const repliedAt = count > 0 && (post.activityAt || post.replies?.at(-1)?.createdAt) || 0;
  const lastReply = repliedAt > (post.createdAt || 0) ? relativeTime(repliedAt, '', fixtureTime) : '';
  return `<article class="community-post forum-row">
    <div class="forum-row-open">
      <h2><a href="${e(post.href)}">${e(post.title)}</a></h2>
      ${excerpt ? `<p class="forum-row-excerpt">${e(excerpt)}</p>` : ''}
    </div>
    <div class="post-byline">
      <div class="forum-row-author">
        ${postAuthor(post, forumActor(), e, {address:true})}
        ${post.pinned ? '<span class="forum-row-pinned">Pinned</span>' : ''}
        <span class="forum-row-time">${e(relativeTime(post.createdAt,post.when || '',fixtureTime))}</span>
      </div>
      <div class="forum-row-engagement">
        ${forumVote(post, forumActor(), e, weights)}
        <span class="reply-count" aria-label="${e(count)} ${count === 1 ? 'reply' : 'replies'}">${icon('message-square')}${e(count)}</span>
        ${lastReply ? `<span class="forum-row-last">last reply ${e(lastReply.toLowerCase())}</span>` : ''}
      </div>
    </div>
    ${kind || post.status ? `<div class="forum-row-status">${kind ? `<span class="forum-row-kind">${kind}</span>` : ''}${post.status || ''}</div>` : ''}
  </article>`;
}

function registerPosts(posts) {
  for (const post of posts) recentFeed.set(post.href, post);
}

const feedCache = new Map();
const viewCache = new Map();
const authorIdentityCache = new Map();
const FEED_CACHE_TTL_MS = 60_000;
const VIEW_CACHE_TTL_MS = 60_000;
const feedCacheKey = (page, sort) => `${network}:${page}:${sort}:${sessionAccount || ''}:${walletConnected ? account : ''}`;
const viewCacheKey = routeKey => `${network}:${routeKey}:${sessionAccount || ''}:${walletConnected ? account : ''}:${Number(signingAllowed)}:${Number(signingChecked)}:${Number(deploymentValidated)}:${Number(privateSigning)}`;
function updatingPillHtml(label) {
  return `<div class="feed-updating" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>${e(label)}</span></div>`;
}
function rememberViewCache(key, entry) {
  viewCache.delete(key);
  if (viewCache.size >= 16) viewCache.delete(viewCache.keys().next().value);
  viewCache.set(key, { at: Date.now(), ...entry });
}
function userEditingView() {
  return Boolean(signingPending() || main.querySelector('#keeper-stake-form input:focus, #ballot-form :is(input,textarea):focus, #forum-reply-form textarea:focus') || [...main.querySelectorAll('#ballot-form textarea, #forum-reply-form textarea')].some(el => el.value.trim()));
}
function paintDisputes(html, { updating = false, preserveScroll = false } = {}) {
  const prevY = preserveScroll ? window.scrollY : 0;
  main.innerHTML = html;
  if (updating) main.querySelector('.disputes-page .forum-feed')?.insertAdjacentHTML('afterbegin', updatingPillHtml('Refreshing disputes…'));
  wireKeeperPage();
  wireForumVotes(main, api);
  if (!updating) void showAuthorIdentities(main, api, authorIdentityCache);
  if (preserveScroll && prevY > 0) window.scrollTo(0, prevY);
}
function setStatusPending(el, text) {
  el.innerHTML = `<span class="loading-indicator" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>${e(text)}</span></span>`;
}
function rememberFeedCache(key, model) {
  if (model.unavailable) return;
  feedCache.delete(key);
  if (feedCache.size >= 10) feedCache.delete(feedCache.keys().next().value);
  feedCache.set(key, { at: Date.now(), model });
}
function feedDigest(html) {
  let hash = 2166136261;
  for (let i = 0; i < html.length; i++) hash = Math.imul(hash ^ html.charCodeAt(i), 16777619);
  return `${html.length}:${(hash >>> 0).toString(36)}`;
}
async function runBounded(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
let loadingOps = 0;
function setLoadingState(busy) {
  if (busy) loadingOps++;
  else loadingOps = Math.max(0, loadingOps - 1);
  document.body.classList.toggle('is-loading', loadingOps > 0);
}

async function disputesPage() {
  const cases = new Map();
  let partial = false;
  async function readCasePages() {
    for (let page = 1; page <= 100; page++) {
      const result = await readAvailable(`cases?include=resolved&page=${page}`);
      if (!result?.rows) { partial = true; return; }
      partial ||= result.coverage === 'partial';
      for (const row of result.rows) cases.set(`${row.kind}/${row.id}`, row);
      if (!result.hasNext) return;
    }
    partial = true;
  }
  const standing = keeperStanding().catch(() => '<aside id="keeper-standing" class="keeper-rail"><section class="panel"><h2>Your Keeper standing</h2><p>Keeper standing is unavailable.</p></section></aside>');
  const firstDisputeForum = network === 'deployment' ? readAvailable('forum?page=1&type=dispute&include=body') : Promise.resolve(null);
  await readCasePages();
  const rows = [...cases.values()];
  const observations = (await runBounded(rows, 3, row => observeDispute(row))).filter(Boolean);
  const byHref = new Map();
  let weights;
  if (network === 'deployment' && observations.length) {
    const first = await firstDisputeForum;
    if (first?.rows) {
      weights = first.voteWeights;
      for (const post of first.rows) if (post.link?.type === 'dispute') byHref.set(post.link.href, post);
      if (first.hasNext) {
        for (let page = 2; page <= 100; page++) {
          const result = await readAvailable(`forum?page=${page}&type=dispute&include=body`);
          if (!result?.rows) break;
          weights = result.voteWeights;
          for (const post of result.rows) if (post.link?.type === 'dispute') byHref.set(post.link.href, post);
          if (!result.hasNext) break;
        }
      }
    }
  }
  const names = new Map();
  const named = author => names.get(author) || names.set(author, namedAuthor(author)).get(author);
  const posts = await runBounded(observations, 3, async observation => {
    const stored = byHref.get(observation.href);
    if (!stored) return {...observation, ...await named(observation.author)};
    return {...await observedAuthor(stored, observation.author, named), ...observation, author:observation.author || stored.author, createdAt:stored.createdAt || observation.createdAt};
  });
  posts.sort((a,b) => Number(a.resolved) - Number(b.resolved) || (b.createdAt || 0) - (a.createdAt || 0));
  registerPosts(posts);
  return `<section class="disputes-page"><h1>Disputes</h1>
    <div class="disputes-columns"><section class="social-feed forum-feed" aria-label="Disputes list">
      ${posts.map(post => forumRow(post, weights, {showType:false})).join('') || (partial ? '' : '<p class="feed-empty">No disputes yet</p>')}
      ${partial ? '<p class="note">Some disputes could not be loaded.</p>' : ''}
    </section>${await standing}</div>
  </section>`;
}
async function observedAuthor(post, author, named = namedAuthor) {
  if (!author || post.author?.toLowerCase() === author.toLowerCase()) return post;
  return {...post, ...await named(author), walletAddress:null, agent:false, verified:false};
}
async function loadForumFeed(page, sort, forSearch, onForumReady) {
  const read = readAvailable;
  // A detail read that fails leaves a post without its title, opening text, author or date. The feed still shows what it has; search must not call that page complete.
  let missed = false;
  let settled = false;
  const detail = path => read(path).then(result => { if (!result) missed = true; return result; });
  // One profile read per person in a page, however many of its posts are theirs.
  const names = new Map();
  const named = author => names.get(author) || names.set(author, namedAuthor(author)).get(author);
  const recency = post => (sort === 'new' ? post.createdAt : post.activityAt || post.replies?.at(-1)?.createdAt || post.createdAt) || 0;
  // Start /api/forum first so it claims the first queue slot and can paint immediately while chain reads resolve.
  const forumPromise = network === 'deployment'
    ? read(`forum?page=${page}&include=body${sort === 'new' ? '&sort=new' : ''}`)
    : read('social').then(data => data && ({rows:page === 1 ? data.posts.map(post => offlinePost(post,data)) : [], hasNext:false}));
  const proposalsPromise = read(page === 1 ? 'proposals' : `proposals?page=${page}`);
  const casesPromise = read(`cases?include=resolved&page=${page}`);
  const decisionsPromise = read(page === 1 ? 'decisions' : `decisions?page=${page}`);
  if (onForumReady && !forSearch) {
    void forumPromise.then(forum => {
      if (settled || !forum?.rows?.length) return;
      const earlyPosts = forum.rows.map(post => ({
        ...withoutFiller(post),
        href: governanceRoute(post) || forumIdHref(post.id),
        type: ({decision:'decisions', dispute:'disputes', proposal:'proposal'})[post.link?.type] || 'discussions',
      }));
      earlyPosts.sort((a,b) => (sort === 'active' ? Number(!!b.pinned) - Number(!!a.pinned) : 0) || recency(b) - recency(a));
      onForumReady({posts:earlyPosts, weights:forum.voteWeights, hasNext:Boolean(forum.hasNext), unavailable:false});
    });
  }
  // Chain proposal detail reads as soon as the proposals list lands, without waiting for cases or decisions.
  const proposalDetailsPromise = proposalsPromise.then(async proposalsPage => {
    const rows = proposalsPage?.rows || [];
    const details = await runBounded(rows, 3, row => detail(`proposals/${encodeURIComponent(row.id)}`));
    return { proposalsPage, details };
  });
  const [{ proposalsPage, details }, decisionsPage, casesPage, forum] = await Promise.all([
    proposalDetailsPromise, decisionsPromise, casesPromise, forumPromise,
  ]);
  if (proposalsPage?.rows && !forSearch) list = proposalsPage.rows;
  const observations = new Map();
  const decisions = new Map();
  for (const row of decisionsPage?.rows || []) {
    const href = `#/decisions/${row.id}`;
    decisions.set(href, row);
    observations.set(href, {type:'decisions', title:row.title || `Decision #${row.id}`, author:row.creator, createdAt:postDate(row.data?.startDate), status:decisionStatusLine(row)});
  }
  const proposalDetails = [];
  // A proposal that was not read could be a signaling proposal, so no rank is stated for the others.
  let unreadProposal = false;
  (proposalsPage?.rows || []).forEach((row, offset) => {
    const d = details[offset];
    if (d?.data?.reservedAbstain || String(row.id) === '1') return;
    if (d) proposalDetails.push({...d,id:String(row.id)});
    if (!d?.data) unreadProposal = true;
    observations.set(`#/proposal/${row.id}`, {
      type:!d?.data ? 'proposal' : signaling(d.data) ? 'signaling' : 'funding', title:d?.metadata?.title || row.title || `Proposal #${row.id}${d ? '' : ': details unavailable'}`,
      author:d?.creator || d?.data?.submitter, createdAt:postDate(d?.metadata?.createdAt), postId:linkedPostId(d?.metadata?.link || row.link), detail:d,
    });
  });
  const ranks = rankSignals(proposalDetails);
  for (const item of observations.values()) {
    if (item.type === 'funding' || item.type === 'proposal') item.status = fundingStatus(item.detail);
    if (item.type === 'signaling') item.status = signalStatus(item.detail, proposalsPage?.hasNext || page > 1 || unreadProposal ? new Map() : ranks);
  }
  const disputes = await runBounded(casesPage?.rows || [], 3, row => {
    const related = row.kind === 'votes' ? decisions.get(`#/decisions/${row.id}`) : observations.get(`#/proposal/${row.id}`);
    return observeDispute(row, related, detail);
  });
  for (const dispute of disputes) if (dispute) observations.set(dispute.href, dispute);
  const byPostId = new Map([...observations].filter(([,item]) => item.postId).map(([href,item]) => [item.postId,href]));
  const matched = new Set();
  const forumRows = forum?.rows || [];
  for (const post of forumRows) {
    if (!post.agent && post.author && post.authorName && !names.has(post.author)) {
      names.set(post.author, Promise.resolve({ author: post.author, authorName: post.authorName }));
    }
  }
  const matchedPosts = await runBounded(forumRows, 3, async post => {
    const href = governanceRoute(post) || byPostId.get(post.id) || forumIdHref(post.id);
    const observed = observations.get(href);
    const type = observed?.type || ({decision:'decisions', dispute:'disputes', proposal:'proposal'})[post.link?.type] || 'discussions';
    matched.add(href);
    return {...await observedAuthor(withoutFiller(post), observed?.author, named), href, type, status:observed?.status, createdAt:post.createdAt || observed?.createdAt,
      title:post.protocol && observed && !post.deleted && !post.moderation?.hidden ? observed.title : post.title};
  });
  const unmatched = [...observations].filter(([href]) => !matched.has(href));
  const extraPosts = await runBounded(unmatched, 3, async ([href, observation]) => {
    const [, kind, id] = href.split('/');
    const discussion = await linkedDiscussion(kind === 'decisions' ? 'decision' : kind, id, null, observation.postId, () => { missed = true; });
    const stored = discussion?.rows?.[0];
    return stored
      ? {...observation, ...await observedAuthor(withoutFiller(stored), observation.author, named), href, title:stored.protocol && !stored.deleted && !stored.moderation?.hidden ? observation.title : stored.title}
      : {...observation, ...await named(observation.author), href, replyCount:0};
  });
  const posts = [...matchedPosts, ...extraPosts];
  posts.sort((a,b) => (sort === 'active' ? Number(!!b.pinned) - Number(!!a.pinned) : 0) || recency(b) - recency(a));
  settled = true;
  registerPosts(posts);
  const model = {posts, weights:forum?.voteWeights, hasNext:[forum, proposalsPage, decisionsPage, casesPage].some(result => result?.hasNext),
    unavailable:!forum || !proposalsPage || network === 'deployment' && (!decisionsPage || !casesPage)};
  if (sort === 'active') feedPagesRead.set(page, {hasNext:model.hasNext, unavailable:model.unavailable, partial:missed});
  return model;
}

function showForumFeed({posts, weights, hasNext, unavailable}, {type, sort, page}, {updating = false, updatingLabel = '', preserveScroll = false} = {}) {
  const visible = type === 'all' ? posts : posts.filter(post => post.type === type);
  // Proposals of unread type could belong under Funding or Signaling, so neither filter says it has none.
  const untyped = ['funding','signaling'].includes(type) ? posts.filter(post => post.type === 'proposal').length : 0;
  const empty = `<h1 class="feed-empty">${unavailable ? 'Posts unavailable' : untyped ? 'No confirmed matches' : `No ${(postTypes[type]?.[0] || 'proposals').toLowerCase().replace(/^all$/, 'posts')} yet`}</h1>`;
  const rowsHtml = visible.map(post => forumRow(post, weights)).join('') || empty;
  const digest = feedDigest(`${rowsHtml}|${hasNext}|${unavailable}|${untyped}`);
  const updatingHtml = updating ? `<div class="feed-updating" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>${e(updatingLabel || 'Refreshing feed…')}</span></div>` : '';
  const existingFeed = main.querySelector('.forum-feed');
  if (preserveScroll && existingFeed && existingFeed.dataset.feedDigest === digest) {
    const pill = existingFeed.querySelector('.feed-updating');
    if (updating && pill) pill.lastElementChild.textContent = updatingLabel || 'Refreshing feed…';
    else if (updating) existingFeed.insertAdjacentHTML('afterbegin', updatingHtml);
    else if (pill) pill.remove();
    if (!updating) void showAuthorIdentities(main, api, authorIdentityCache);
    return;
  }
  const prevY = preserveScroll ? window.scrollY : 0;
  main.innerHTML = `<section class="social-feed forum-feed" aria-label="Feed" data-feed-digest="${digest}">${updatingHtml}${rowsHtml}</section>
  ${visible.length && unavailable ? '<p class="note">Some posts could not be loaded.</p>' : ''}
  ${untyped ? `<p class="note">${untyped === 1 ? 'One proposal is hidden because its type is unknown.' : `${untyped} proposals are hidden because their types are unknown.`} <a href="${feedHref('all', sort, page)}">Show all posts</a></p>` : ''}
  ${page > 1 || hasNext ? `<nav class="feed-pages" aria-label="Feed pages">${page > 1 ? `<a href="${feedHref(type,sort,page - 1)}">Previous</a>` : ''}${hasNext ? `<a href="${feedHref(type,sort,page + 1)}">Next</a>` : ''}</nav>` : ''}`;
  wireForumVotes(main, api);
  const identities = updating ? null : showAuthorIdentities(main, api, authorIdentityCache);
  // Back to this feed entry: the post that was at the top returns to where it was, and focus to the link that was followed.
  const feed = main.querySelector('.forum-feed'), entry = feedEntry(), place = feedPlaces.get(entry), hash = location.hash;
  feedReading = {entry, hash, feed};
  if (preserveScroll && prevY > 0) {
    window.scrollTo(0, prevY);
    return;
  }
  if (place && feedReturning === entry && place.hash === hash && place.y > 0) {
    feedPlaces.delete(entry); feedReturning = null;
    const row = [...feed.children].find(item => feedRowKey(item) === place.row);
    if (row) {
      const settle = () => { if (row.isConnected && location.hash === hash) window.scrollBy(0, row.getBoundingClientRect().top - place.top); };
      settle();
      const link = place.href && [...feed.querySelectorAll('a[href]')].find(a => a.getAttribute('href') === place.href);
      // Nothing to hand focus back to: it rests on the first post that starts below the header, so Tab carries on from what is in view.
      const bar = document.querySelector('.shell-bar')?.getBoundingClientRect().bottom || 0;
      const seat = [...feed.children].find(item => item.getBoundingClientRect().top >= bar) || row;
      if (link) link.focus({preventScroll:true}); else { seat.tabIndex = -1; seat.focus({preventScroll:true}); }
      const y = window.scrollY; void Promise.resolve(identities).then(() => { if (Math.abs(window.scrollY - y) < 2) settle(); }, () => {});
    }
  }
}
// Where the reader was in the feed, so Back after a detour picks it up there. Memory only, per history entry, post links only.
// Noted as the navigation starts, before the app moves the page. Without the Navigation API nothing is noted and a return starts at the top, as before.
const feedEntry = () => globalThis.navigation?.currentEntry?.key || null;
const feedRowKey = row => row.querySelector('a[href]')?.getAttribute('href') || null;
const feedPlaces = new Map();
let feedReading = null, feedReturning = null;
globalThis.navigation?.addEventListener('navigate', event => {
  feedReturning = event.navigationType === 'traverse' ? event.destination?.key || null : null;
  const {entry, hash, feed} = feedReading || {};
  if (!feed?.isConnected || !entry || entry !== feedEntry()) return;
  const row = [...feed.children].find(item => item.getBoundingClientRect().bottom > 0);
  const link = document.activeElement?.closest?.('.forum-feed a[href]');
  feedPlaces.delete(entry);
  if (row && feedRowKey(row)) feedPlaces.set(entry, {hash, row:feedRowKey(row), top:row.getBoundingClientRect().top, y:window.scrollY, href:link?.getAttribute('href') || null});
  if (feedPlaces.size > 40) feedPlaces.delete(feedPlaces.keys().next().value);
});

function offlinePost(post, social) {
  const byName = new Map(Object.entries(social.fixtureAccounts || {}).map(([address, name]) => [name, address]));
  function identify(item) {
    const address = byName.get(item.author) || item.author;
    return {...item, walletAddress:address, authorName:social.profiles?.[address.toLowerCase()]?.displayName || social.fixtureAccounts?.[address.toLowerCase()]};
  }
  return {...identify(post), replies:post.replies?.map(identify), revision:post.revisions?.length || 1};
}

function newPostChoices() {
  return `<section class="new-post-choice"><h1>New post</h1>
    ${communityWrites ? `<a href="#/forum/new">General discussion${icon('chevron-right')}</a>` : ''}
    ${signingAllowed ? `<a href="#/proposal/new?type=funding">Funding proposal${icon('chevron-right')}</a>
    <a href="#/proposal/new?type=signaling">Signaling proposal${icon('chevron-right')}</a>` : '<p>On-chain wallet actions are unavailable for this deployment.</p>'}
  </section>`;
}

async function readForumPost(id, page = 1) {
  if (network !== 'offline') return api(`forum?post=${encodeURIComponent(id)}&replyPage=${Math.max(page,1)}`).catch(() => null);
  const social = await api('social');
  const post = social.posts.find(row => row.id === id);
  return {rows:post ? [offlinePost(post,social)] : []};
}
async function linkedDiscussion(kind, id, supplied, preferred, missed) {
  if (supplied?.rows?.[0]) return supplied;
  if (network === 'offline') return preferred ? readForumPost(preferred).catch(() => null) : null;
  const result = await api(`forum-links?kind=${kind}&id=${encodeURIComponent(id)}`).catch(() => null);
  if (!result) missed?.();
  const candidates = [...new Set([preferred, ...(result?.rows || []).map(row => row.id)])].filter(id => /^[a-f0-9-]{36}$/i.test(id));
  for (const candidate of candidates) {
    const discussion = await readForumPost(candidate);
    if (!discussion) missed?.();
    if (discussion?.rows?.[0]) return discussion;
  }
  return null;
}
// Kicker under "Dispute": the Disputes case number (distinct from the proposal number) and its state.
const caseKicker = (caseNumber, period, state) => ({ label: `${caseNumber && caseNumber !== 'Disputes case' ? caseNumber + ' · ' : ''}${state === 'Resolved' ? 'Resolved' : ({evidence:'Evidence open', vote:'Keepers voting', commit:'Keepers voting', appeal:'Appeal window', execution:'Ruling ready'})[period] || (state === 'Awaiting Agreement resolution' ? 'Ruling ready' : 'Disputed')}`, tone: state === 'Resolved' ? 't-green' : 't-amber' });
// Openers the server writes for chain items say nothing the page does not; drop them at render.
const protocolFiller = new Set(['A member challenged this item. See the evidence in the dispute record.', 'This proposal was submitted on-chain.', 'Voting opened on this decision.']);
const withoutFiller = post => post?.protocol && protocolFiller.has(post.body) ? {...post, body:''} : post;
const statusCard = (status, facts = '') => `<section class="panel forum-status-card" aria-label="Status">${status}${facts}</section>`;
async function itemView(type, fallback, discussion, options) {
  const stored = discussion?.rows?.[0];
  const post = stored ? await observedAuthor(stored, fallback.author) : {...fallback, ...await namedAuthor(fallback.author)};
  const opener = stored?.protocol && !stored.deleted && !stored.moderation?.hidden ? {...withoutFiller(post),title:fallback.title} : post;
  return {data:discussion, html:forumPostPage({data:discussion, post:opener, type, actor:forumActor(), e, now:fixtureTime, writes:communityWrites, ...options})};
}

function loadingIndicator(label) {
  return `<div class="loading-indicator"><span class="loading-spinner" aria-hidden="true"></span><span>${e(label)}</span></div>`;
}
function loadingRowMarkup() {
  return '<div class="loading-row" aria-hidden="true"><span class="skel-bar loading-row-title"></span><span class="skel-bar loading-row-line"></span><span class="skel-bar loading-row-line loading-row-short"></span><div class="loading-row-byline"><span class="skel-avatar"></span><span class="skel-bar loading-row-meta"></span></div><span class="skel-bar loading-row-status"></span></div>';
}
function loadingFeedMarkup(label) {
  return `<section class="skeleton loading-shell loading-feed" role="status" aria-label="Loading page">${loadingIndicator(label)}${loadingRowMarkup().repeat(4)}</section>`;
}
function loadingItemMarkup(label, knownTitle = '') {
  const titleHtml = knownTitle ? `<h1>${e(knownTitle)}</h1>` : '<span class="skel-bar loading-heading-bar" aria-hidden="true"></span>';
  return `<section class="skeleton loading-shell loading-item" role="status" aria-label="Loading page"><div class="loading-main">${loadingIndicator(label)}${titleHtml}<div class="loading-prose" aria-hidden="true"><span class="skel-bar"></span><span class="skel-bar"></span><span class="skel-bar"></span><span class="skel-bar"></span></div><div class="loading-divider" aria-hidden="true"></div><span class="skel-bar loading-row-meta" aria-hidden="true"></span></div><aside class="loading-side" aria-hidden="true"><div class="panel"><span class="skel-bar loading-side-head"></span><div class="loading-side-kv"><span class="skel-bar"></span><span class="skel-bar"></span></div><div class="loading-side-kv"><span class="skel-bar"></span><span class="skel-bar"></span></div><div class="loading-side-kv"><span class="skel-bar"></span><span class="skel-bar"></span></div><span class="skel-bar loading-side-btn"></span></div></aside></section>`;
}
function loadingDisputesMarkup() {
  return `<section class="skeleton loading-shell disputes-page loading-disputes" role="status" aria-label="Loading page"><h1>Disputes</h1><div class="disputes-columns"><div class="loading-disputes-feed">${loadingIndicator('Loading disputes…')}${loadingRowMarkup().repeat(3)}</div><aside class="loading-side" aria-hidden="true"><div class="panel"><span class="skel-bar loading-side-head"></span><div class="loading-side-kv"><span class="skel-bar"></span><span class="skel-bar"></span></div><div class="loading-side-kv"><span class="skel-bar"></span><span class="skel-bar"></span></div><span class="skel-bar loading-side-btn"></span></div></aside></div></section>`;
}
function loadingPageMarkup(title, label) {
  return `<section class="skeleton loading-shell loading-page" role="status" aria-label="Loading page">${title ? `<h1>${e(title)}</h1>` : ''}${loadingIndicator(label)}<div class="loading-page-card" aria-hidden="true"><span class="skel-bar"></span><span class="skel-bar"></span><span class="skel-bar"></span></div><div class="loading-page-card" aria-hidden="true"><span class="skel-bar"></span><span class="skel-bar"></span><span class="skel-bar"></span></div></section>`;
}
function loadingView(route = location.hash) {
  const target = !route || route === '#/' ? '#/forum' : route;
  if (/^#\/forum(?:\?|$|\/page\/)/.test(target)) {
    const type = feedOptions(target).type;
    const label = ({funding:'Loading funding proposals…', signaling:'Loading signaling proposals…', decisions:'Loading decisions…', disputes:'Loading disputes…', discussions:'Loading discussions…'})[type] || 'Loading feed…';
    main.innerHTML = loadingFeedMarkup(label);
    return;
  }
  const proposal = target.match(/^#\/proposal\/(\d+)$/);
  if (proposal) {
    const known = list.find(x => x.id === proposal[1])?.title || '';
    main.innerHTML = loadingItemMarkup('Loading proposal…', known);
    return;
  }
  if (/^#\/(?:decisions|vote)\/\d+$/.test(target)) { main.innerHTML = loadingItemMarkup('Loading decision…'); return; }
  if (/^#\/(?:case|decision-case)\/\d+(?:\/evidence)?$/.test(target)) { main.innerHTML = loadingItemMarkup('Loading dispute…'); return; }
  if (/^#\/forum\/post\//.test(target)) { main.innerHTML = loadingItemMarkup('Loading post…'); return; }
  if (/^#\/disputes(?:\/|$|#)/.test(target)) { main.innerHTML = loadingDisputesMarkup(); return; }
  if (/^#\/wiki(?:\/|$)/.test(target)) { main.innerHTML = loadingPageMarkup('Wiki', 'Loading wiki…'); return; }
  if (/^#\/(?:u|agent)(?:\/|$)/.test(target)) { main.innerHTML = loadingPageMarkup('', 'Loading profile…'); return; }
  if (target === '#/account/support') { main.innerHTML = loadingPageMarkup('My support', 'Loading support…'); return; }
  if (/^#\/activity(?:\/|$)/.test(target)) { main.innerHTML = loadingPageMarkup('My activity', 'Loading activity…'); return; }
  if (/^#\/proposal\/new(?:\?|$)/.test(target)) { main.innerHTML = loadingPageMarkup('New proposal', 'Loading…'); return; }
  main.innerHTML = loadingFeedMarkup('Loading…');
}

let requestConfirmation;

const requestRoute = ({action, params}) => action === 'proposal.create' ? '#/proposal/new'
  : action === 'decision.vote' ? `#/decisions/${params.voteId}` : `#/proposal/${params.proposalId}`;
const proposalKind = ({amount}) => /[1-9]/.test(amount) ? 'funding' : 'signaling';
let renderedRoute, renderedRequest;

function requestContext(route, payload, request, { requestExpired, requestRefusal, requestWalletMismatch, requestReview, requestDone }) {
  const { action, params } = request;
  const proposal = action === 'proposal.create';
  const decision = action === 'decision.vote';
  const withdraw = action === 'conviction.withdraw';
  const connectCopy = 'Connect your wallet to review this request.';
  const switchCopy = 'Switch your wallet to the configured network to review this request.';
  const summary = proposal ? params.title : decision ? `Vote ${params.supports ? 'Yes' : 'No'}`
    : action === 'conviction.cancel' ? cancelTitle : `${withdraw ? 'Withdraw' : 'Add'} ${params.amount} of support`;
  let source;
  const current = () => source?.isConnected && route === location.hash && history.state?.requestPayload === payload;
  const refusal = () => {
    if (requestExpired(request)) return requestRefusal.expired;
    if (boundChainId !== null && request.chainId !== boundChainId) return requestRefusal.chain;
    if (network !== 'deployment' || !signingAllowed) return requestRefusal.deployment;
    if (!walletConnected) return connectNetworkRefused ? requestRefusal.connectNetwork : connectCopy;
    if (requestWalletMismatch(request, account)) return requestRefusal.account;
    if (walletChain && BigInt(walletChain) !== BigInt(request.chainId)) return switchCopy;
    if (!deploymentValidated) return 'This wallet could not verify the configured network.';
    return '';
  };
  const guard = () => {
    if (!current()) throw Error(STALE_REFUSAL);
    const reason = refusal();
    if (reason) throw Error(reason);
  };
  const showNotice = target => {
    const note = document.createElement('div');
    note.className = 'request-notice';
    const state = refusal();
    note.dataset.requestState = state ? 'held' : 'ready';
    note.innerHTML = `${requestReview(request, {state, symbol:context.symbol, connected:walletConnected ? account : undefined, boundChainId})}<button type="button" class="btn btn-quiet" data-edit-request>Edit</button>`;
    note.querySelector('[data-edit-request]').onclick = () => {
      if (!current() || signingPending()) return;
      history.replaceState(null, '', route);
      // The review and its Edit button are gone after this render. Hand focus to the page, as a route change does.
      void render({editedProposal:proposal ? params : undefined}).then(() => { if (document.activeElement === document.body) main.focus({preventScroll:true}); });
    };
    target.querySelector('.signing-panel-heading').after(note);
    // Keep the change up front (before the long facts), so a phone shows it without scrolling past Confirm.
    const delta = state ? null : target.querySelector('.request-unknown') ?? target.querySelector('.support-preview');
    if (delta) note.querySelector('.request-facts')?.before(delta);
  };
  const show = (output, message, retry) => {
    source = output;
    if (!current() || signingPending()) return;
    const reason = refusal();
    const status = reason || message;
    const connect = status === connectCopy || status === requestRefusal.connectNetwork || status === requestRefusal.account;
    output.innerHTML = `<h2 class="signing-title">${e(summary)}</h2><p role="status">${e(status)}</p>${
      connect ? '<button type="button" class="btn btn-primary" data-connect-wallet>Connect wallet</button>'
        : status === switchCopy ? '<button type="button" class="btn btn-primary" data-request-switch>Switch network</button>'
        : !reason && retry ? '<button type="button" class="btn btn-primary" data-request-retry>Review in Honey</button>' : ''}`;
    output.toggleAttribute('data-request-review', true);
    openSigningPanel(output);
    showNotice(output);
    output.querySelector('[data-connect-wallet]')?.addEventListener('click', () => {
      if (!output.closest('#cancel-result')) output.querySelector('.signing-panel-heading button').click();
    });
    output.querySelector('[data-request-switch]')?.addEventListener('click', () => switchButton.click());
    output.querySelector('[data-request-retry]')?.addEventListener('click', retry);
  };
  const preview = async (path, body) => {
    guard();
    const generation = walletGeneration, selected = provider;
    const checkWallet = async () => {
      guard();
      const [accounts, chain] = await Promise.all([
        selected.request({method:'eth_accounts'}), selected.request({method:'eth_chainId'})
      ]);
      if (!accounts?.[0] || requestWalletMismatch(request, accounts[0])) throw Error(requestRefusal.account);
      if (BigInt(chain) !== BigInt(request.chainId)) throw Error(switchCopy);
      guard();
      if (generation !== walletGeneration || selected !== provider) throw Error(STALE_REFUSAL);
    };
    let result;
    try { result = await performApi(path, body, undefined, checkWallet); }
    catch (error) {
      if (['wallet-actions-disabled','writes-disabled'].includes(error.code)) throw Error(requestRefusal.deployment);
      throw error;
    }
    guard();
    if (generation !== walletGeneration) throw Error(STALE_REFUSAL);
    if (!result.tx && (!proposal || result.step !== 'refused')) throw Error(requestRefusal.deployment);
    if (result.tx) {
      if (result.tx.chainId !== request.chainId) throw Error(requestRefusal.chain);
      if (!result.tx.from || requestWalletMismatch(request, result.tx.from)) throw Error(requestRefusal.account);
      result.tx._signingContext.guard = guard;
      result.tx._signingContext.showRequestNotice = showNotice;
    }
    return result;
  };

  const complete = receipt => {
    const hash = receipt.hash;
    if (!current() || !/^0x[0-9a-f]{64}$/i.test(hash)) return;
    const destination = decision ? `#/decisions/${params.voteId}`
      : `#/proposal/${proposal ? receipt.proposalId : params.proposalId}`;
    const labels = {
      'proposal.create':'Proposal created',
      'conviction.support':'Support added',
      'conviction.withdraw':'Support lowered',
      'conviction.cancel':'Proposal cancelled',
      'decision.vote':'Vote recorded',
    };
    showActionConfirmation(destination, labels[action], hash, request.chainId, requestDone);
  };

  const context = { action, params, expectedAccount:request.account, refusal, guard, preview, complete, show, symbol:undefined };
  return context;
}

function showActionConfirmation(destination, description, hash, chainId, agentRequest = false) {
  const notice = document.createElement('p');
  notice.className = 'notice request-confirmation';
  notice.tabIndex = -1;
  const label = document.createElement('strong');
  label.textContent = description;
  const explorer = {100:'https://gnosisscan.io/tx/', 10200:'https://blockscout.chiadochain.net/tx/'}[chainId];
  const transaction = document.createElement(explorer ? 'a' : 'span');
  transaction.textContent = hash;
  if (explorer) {
    transaction.href = explorer + hash;
    transaction.target = '_blank'; transaction.rel = 'noopener noreferrer';
  }
  notice.append(label, ' · ', transaction);
  // One instruction, shown only after Honey verified the receipt. Honey does not notify the sender.
  if (typeof agentRequest === 'string') {
    const back = document.createElement('span');
    back.className = 'request-return';
    back.textContent = agentRequest;
    notice.append(document.createElement('br'), back);
  }
  requestConfirmation = { destination, notice };
  const route = location.hash;
  if (agentRequest) history.replaceState(null, '', destination);
  dismissSigningPanel(transactionPanel);
  transactionPanel.hidden = true;
  if (destination !== route) window.scrollTo(0, 0);
  void render();
}

function requestActionControl({action, params}, symbol) {
  if (action === 'conviction.cancel') return '';
  const decision = action === 'decision.vote';
  const label = action === 'conviction.withdraw' ? 'Support to withdraw' : 'Support to add';
  const input = decision ? `<p>Vote ${params.supports ? 'Yes' : 'No'}</p>`
    : `<label>${label} (${e(symbol || 'tokens')})<input name="amount" value="${e(params.amount)}" readonly></label>`;
  return `<section class="panel ${decision ? 'decision-vote' : 'support-panel'}">
    <h2>${decision ? 'Your vote' : 'Your support'}</h2><div class="form">${input}
    <button type="button" class="btn btn-primary" data-review-request>Review in Honey</button></div>
    <div id="${decision ? 'decision-result' : 'support-result'}"></div></section>`;
}

function wireCancelProposal(id, request) {
  const panel = main.querySelector('#cancel-result');
  const review = main.querySelector('[data-review-cancel]');
  if (!panel) {
    if (request) showUnavailableRequest(request, cancelUnavailable);
    return;
  }
  const output = panel.querySelector('#cancel-preview');
  const keep = panel.querySelector('[data-keep-proposal]');
  let actionPanels = [];
  const menu = review?.closest('details');
  let preparing = false, revision = 0;
  const closeReview = () => {
    if (panel.contains(transactionPanel)) {
      dismissSigningPanel(transactionPanel);
      transactionPanel.hidden = true;
      transactionProgress.append(transactionPanel);
    } else if (activeSigningPanel === output) dismissSigningPanel(output);
  };
  const restore = () => {
    if (signingPending()) return;
    closeReview();
    panel.hidden = true;
    revision++;
    preparing = false;
    output.replaceChildren();
    for (const action of actionPanels) action.hidden = false;
    if (request) history.replaceState(null, '', location.hash);
    const route = location.hash;
    if (request) void render().then(() => { if (route === location.hash && !history.state?.requestPayload) main.querySelector('.forum-opener details > summary')?.focus(); });
    else if (!walletConnected) void render();
    else menu?.querySelector('summary').focus();
  };
  keep.onclick = restore;
  const show = (message, retry) => {
    if (request) {
      request.show(output, message, retry);
      return;
    }
    output.innerHTML = `<h2 class="signing-title">${cancelTitle}</h2><p class="note">${cancelCopy}</p><p role="status">${e(message)}</p>`;
    openSigningPanel(output);
  };
  const prepare = async () => {
    if (!output.isConnected || preparing || signingPending()) return;
    const route = location.hash, actor = account, version = walletGeneration;
    const turn = ++revision;
    const current = () => output.isConnected && !panel.hidden && route === location.hash && turn === revision;
    const focus = panel.hidden;
    if (focus) actionPanels = [...main.querySelectorAll('.forum-item-side > :is(.support-panel, .carry-panel):not([hidden])')];
    if (menu) menu.open = false;
    closeReview();
    for (const action of actionPanels) action.hidden = true;
    panel.hidden = false;
    preparing = true;
    try {
      show(review ? 'Checking details…' : cancelUnavailable);
      if (focus) {
        const title = output.querySelector('.signing-title');
        title.tabIndex = -1;
        title.focus();
      }
      if (!review) return;
      const body = {id, account:actor};
      const path = 'preview/conviction-cancel';
      const {tx} = request ? await request.preview(path, body) : await performApi(path, body, false);
      if (!current() || walletGeneration !== version) return;
      if (tx?.intent?.kind !== 'conviction.cancel' || tx.intent.proposalId !== id ||
          tx.contract !== 'ConvictionVoting' || tx.from?.toLowerCase() !== actor.toLowerCase()) {
        throw Error('Could not verify this cancellation. Review it again.');
      }
      if (!request) tx._signingContext.guard = () => {
        if (!current() || history.state?.requestPayload) throw Error(STALE_REFUSAL);
      };
      const moveFocus = output.contains(document.activeElement);
      output.innerHTML = `<p class="note">${cancelCopy}</p>`;
      attachSigning(output, tx, cancelTitle, prepare, undefined, receipt => {
        if (request) request.complete(receipt);
        else if (route === location.hash && !history.state?.requestPayload) {
          showActionConfirmation(route, 'Proposal cancelled', receipt.hash, tx.chainId);
        }
      });
      if (moveFocus && !modalReviewBody()) transactionPanel.querySelector('[data-confirm-action]').focus();
    } catch (error) {
      if (current() && walletGeneration === version) show(displayError(error), prepare);
    } finally { if (turn === revision) preparing = false; }
  };
  if (review) review.onclick = prepare;
  if (request) void prepare();
}

function wireRequestAction(request) {
  if (request.action === 'conviction.cancel') {
    wireCancelProposal(request.params.proposalId, request);
    return;
  }
  const { action, params } = request;
  const decision = action === 'decision.vote', withdraw = action === 'conviction.withdraw';
  const output = main.querySelector(decision ? '#decision-result' : '#support-result');
  if (!output) {
    showUnavailableRequest(request, 'Details are unavailable. Reload to try again.');
    return;
  }
  const review = main.querySelector('[data-review-request]');
  const prepare = async () => {
    if (!output.isConnected || review.disabled || signingPending()) return;
    review.disabled = true;
    request.show(output, 'Checking details…');
    try {
      request.guard();
      const actor = account;
      let result, description;
      if (decision) {
        const path = `decisions/${params.voteId}?account=${encodeURIComponent(actor)}`;
        const observed = await decisionRead(path);
        result = await request.preview('preview/decision-vote', {id:params.voteId, account:actor, supports:params.supports});
        output.replaceChildren();
        decisionReview(output, result, observed, path, params.supports);
        description = `Vote ${params.supports ? 'Yes' : 'No'} on Decision #${params.voteId}`;
      } else {
        const id = params.proposalId;
        result = await request.preview(withdraw ? 'preview/conviction-withdraw' : 'preview/conviction-stake', {id, account:actor, amount:params.amount});
        output.replaceChildren();
        const support = result.support;
        const token = support?.token;
        const readable = support && token && ['accountBeforeRaw','accountAfterRaw','totalBeforeRaw','totalAfterRaw'].every(key => /^\d+$/.test(String(support[key] ?? '')));
        if (!readable) {
          const unknown = document.createElement('p'); unknown.className = 'note request-unknown';
          unknown.textContent = 'Honey could not read the support before and after this change. Check the amount your wallet shows before you approve.';
          output.append(unknown);
        } else {
          appendReviewRows(output, [
            [id === '1' ? 'Your Abstain' : 'Your support for this proposal',
              formatExactAmount(support.accountBeforeRaw, token).text, formatExactAmount(support.accountAfterRaw, token).text],
            [id === '1' ? "Everyone's Abstain" : 'All support behind this proposal',
              formatExactAmount(support.totalBeforeRaw, token).text, formatExactAmount(support.totalAfterRaw, token).text],
          ]);
        }
        const amount = token ? params.amount + ' ' + token.symbol : params.amount;
        description = !withdraw ? `Support with ${amount}` : support?.accountAfterRaw === '0' ? 'Remove all support'
          : support && token ? `Lower support to ${formatExactAmount(support.accountAfterRaw, token).text}` : `Withdraw ${amount} of support`;
      }
      attachSigning(output, result.tx, description, prepare, undefined, request.complete);
    } catch (error) {
      request.show(output, displayError(error), prepare);
    } finally { review.disabled = false; }
  };
  review.onclick = prepare;
  void prepare();
}

function showUnavailableRequest(request, message) {
  const output = document.createElement('div');
  main.append(output);
  request.show(output, message);
}

function scheduleFreshnessCheck(turn) {
  const freshness = document.querySelector('#index-freshness');
  if (!freshness) return;
  freshness.hidden = true;
  setTimeout(() => {
    if (turn !== generation) return;
    void api('index-status').then(({status}) => {
      if (turn !== generation) return;
      const text = status?.lagSeconds !== null && status?.lagSeconds !== undefined ? `Updated ${status.lagSeconds} s ago` : status?.errors ? 'Some information may be incomplete.' : '';
      freshness.textContent = text;
      freshness.hidden = !text;
    }).catch(() => {});
  }, 250);
}
async function render({editedProposal, quiet = false} = {}) {
  const redirects = {'':'#/forum', '#/':'#/forum', '#/proposals':'#/forum',
    '#/decisions':'#/forum?type=decisions', '#/votes':'#/forum?type=decisions', '#/cases':'#/disputes',
    '#/my-support':'#/account/support', '#/staking':'#/disputes', '#/keepers':'#/disputes',
    '#/keepers/change-stake':'#/disputes/change-stake'};
  const legacyCases = /^#\/keepers\/cases(\/\d+)?$/.exec(location.hash);
  const redirect = redirects[location.hash] || (legacyCases && `#/disputes/your-cases${legacyCases[1] || ''}`);
  if (redirect) location.replace(redirect);
  let route = redirect || location.hash;
  renderedRoute = route;
  renderedRequest = history.state?.requestPayload;
  const turn = ++generation;
  const ended = writeEnded?.route === route ? writeEnded.path : null;
  writeEnded = null;
  // Keep any in-flight cancellation available when its proposal page is replaced.
  // An open review holds that page's "Keep proposal"; hand it back so it is replaced with the page that owns it.
  const cancelHome = transactionPanel.closest('#cancel-result');
  if (cancelHome) { const exit = transactionPanel.querySelector(`:scope > ${reviewExit}`); if (exit) cancelHome.append(exit); transactionProgress.append(transactionPanel); }
  if (activeSigningPanel?.hasAttribute('data-request-review') && !signingPending()) {
    const panel = activeSigningPanel;
    dismissSigningPanel(panel);
    panel.hidden = true;
  }
  main.onclick = null;
  delete main.dataset.itemRoute;
  main.classList.toggle('community-surface', network === 'deployment' && /^#\/wiki(?:\/|$)/.test(route));
  main.classList.toggle('social-surface', /^#\/(u|agent)(?:\/|$)/.test(route));
  updateShell(route);
  const isFeedRoute = /^#\/forum(?:\?|$|\/page\/)/.test(route);
  const initialFeedOptions = isFeedRoute ? feedOptions(route) : null;
  const cachedFeed = initialFeedOptions ? feedCache.get(feedCacheKey(initialFeedOptions.page, initialFeedOptions.sort)) : null;
  const isDisputesRoute = /^#\/disputes(?:\/change-stake|#keeper-standing)?$/.test(route);
  const disputesCacheRoute = route.startsWith('#/disputes/change-stake') ? '#/disputes/change-stake' : '#/disputes';
  const caseRouteMatch = !route.startsWith('#/request') && !history.state?.requestPayload ? route.match(/^#\/(case|decision-case)\/(\d+)$/) : null;
  const activeViewCacheKey = isDisputesRoute ? viewCacheKey(disputesCacheRoute) : caseRouteMatch ? viewCacheKey(`#/${caseRouteMatch[1]}/${caseRouteMatch[2]}`) : null;
  const cachedView = activeViewCacheKey ? viewCache.get(activeViewCacheKey) : null;
  const hasFreshViewCache = Boolean(cachedView && Date.now() - cachedView.at < VIEW_CACHE_TTL_MS);
  const hasFreshCache = Boolean((cachedFeed && Date.now() - cachedFeed.at < FEED_CACHE_TTL_MS) || hasFreshViewCache);
  setLoadingState(true);
  if (!quiet && !hasFreshCache) loadingView(route);
  if (requestConfirmation?.destination !== route) requestConfirmation = undefined;
  let request;
  try {
    const publicRequest = route === '#/request' || route.startsWith('#/request/');
    const payload = publicRequest ? route.slice('#/request/'.length) : history.state?.requestPayload;
    if (publicRequest || payload) {
      const requestLink = await import('./request-link.js');
      if (turn !== generation) return;
      let parsed;
      try { parsed = requestLink.parseRequestLink(payload); }
      catch (error) { main.innerHTML = `<div class="head"><div><h1>Request link</h1></div></div><section class="panel request-refused"><p role="alert"><strong>${e(error.message)}</strong></p><p>${e(requestLink.requestInvalid)}</p><a class="textlink" href="#/forum">Open Honey without this request</a></section>`; return; }
      const destination = requestRoute(parsed);
      if (publicRequest) {
        history.replaceState({requestPayload:payload}, '', destination);
        route = renderedRoute = destination;
        renderedRequest = payload;
        updateShell(route);
      }
      if (route === destination) request = requestContext(route, payload, parsed, requestLink);
    }
    if (route === '#/new-post') { main.innerHTML = newPostChoices(); return; }
    if (route === '#/forum/new') { renderForumForm(main, api, forumActor(), network === 'offline'); return; }
    if (isFeedRoute) {
      const options = initialFeedOptions;
      const cacheKey = feedCacheKey(options.page, options.sort);
      let earlyShown = false;
      if (hasFreshCache) {
        earlyShown = true;
        showForumFeed(cachedFeed.model, options, {updating:true, updatingLabel:'Refreshing feed…'});
      }
      const model = await loadForumFeed(options.page, options.sort, false, hasFreshCache ? null : early => {
        if (turn !== generation) return;
        const visible = options.type === 'all' ? early.posts : early.posts.filter(post => post.type === options.type);
        if (!visible.length) return;
        earlyShown = true;
        showForumFeed(early, options, {updating:true, updatingLabel:'Loading proposals and disputes…'});
      });
      rememberFeedCache(cacheKey, model);
      if (turn === generation) showForumFeed(model, options, {updating:false, preserveScroll:earlyShown});
      return;
    }
    const forumMatch = route.match(/^#\/forum\/post\/([a-z0-9-]+)(?:\/replies\/(\d{1,6}))?$/i);
    let discussion;
    let itemRoute = route;
    if (forumMatch) {
      discussion = await readForumPost(forumMatch[1], Number(forumMatch[2] || 1));
      if (turn !== generation) return;
      const post = discussion?.rows?.[0];
      if (!post) { main.innerHTML = '<h1>Post unavailable</h1><a class="textlink" href="#/forum">Back to feed</a>'; return; }
      let linked = governanceRoute(post);
      if (!linked && network === 'deployment' && !post.link) {
        const {matches} = await findLinkedProposals(api, post.id);
        if (turn !== generation) return;
        if (matches.length) linked = `#/proposal/${matches[0].id}`;
      }
      if (!linked) {
        main.innerHTML = forumPostPage({data:discussion, post, type:'discussions', actor:forumActor(), e, now:fixtureTime, writes:communityWrites});
        wireForumPost(main, discussion, api, e, render, {actor:forumActor(), audience:network});
        return;
      }
      itemRoute = linked;
    }
    if (/^#\/(u|agent)(?:\/|$)/.test(route)) {
      if (network !== "offline") {
        const match = location.hash.match(/^#\/u\/(0x[0-9a-fA-F]{40})(\/attest)?$/);
        if (!match) {
          const result = await api("identity-actors");
          if (turn !== generation) return;
          const labels = {proposer: 'Proposer', challenger: 'Challenger', verifiedKeeper: 'Verified Keeper', pendingApplicant: 'Pending applicant'};
          main.innerHTML = heading('Profiles', 'View on-chain identity and Keeper status.') + (walletConnected && signingAllowed ? `<p><a class="btn btn-quiet" href="#/u/${e(account)}">My Keeper identity</a></p>` : '') + card('Keeper profiles', result.actors ? Object.entries(labels).map(([key,label]) => `<p><a href="#/u/${e(result.actors[key])}">${username({author:result.actors[key],authorName:label},forumActor(),e)}</a> <span class="mono identity-address">${e(result.actors[key])}</span></p>`).join('') : '<p>Open a profile from its account link.</p>');
          return;
        }
        const address = match[1];
        const [status, actorResult] = await Promise.all([
          api(`identity?account=${encodeURIComponent(address)}`).catch(() => null),
          api('identity-actors').catch(() => null),
        ]);
        if (turn !== generation) return;
        const { copy, state, tone, next, date } = identityPresentation(status?.identity);
        const labels = {proposer: 'Proposer', challenger: 'Challenger', verifiedKeeper: 'Verified Keeper', pendingApplicant: 'Pending applicant'};
        const actor = Object.entries(actorResult?.actors || {}).find(([, value]) => typeof value === 'string' && value.toLowerCase() === address.toLowerCase());
        const shortAccount = `${address.slice(0, 6)}…${address.slice(-4)}`;
        const title = actor ? labels[actor[0]] : shortAccount;
        const block = status && /^\d+$/.test(String(status.block)) ? String(status.block) : null;
        const identity = status?.identity;
        // "Ready to complete" is an offer. Where it cannot be completed, show the record: it is unfinished.
        const narrowFinalizeHere = Boolean(canFinalizeIdentity(address) && readyFinalizeId(identity, address));
        const chip = state === 'ready-to-finalize' && !fullSigning() && !narrowFinalizeHere ? 'Verification unfinished' : copy;
        const statusLabel = { none: 'Not verified', pending: 'Pending', 'ready-to-finalize': chip, challenged: 'Challenged', verified: 'Verified member', rejected: 'Rejected' }[state];
        const rows = [
          ...(statusLabel && state !== 'unavailable' ? [['Status', e(statusLabel)]] : []),
          ...(date && state === 'pending' ? [['Challenge window', `Closes ${e(date)}`]] : date && ['ready-to-finalize', 'verified'].includes(state) ? [['Challenge window', `Closed ${e(date)}`]] : []),
          ...(state === 'challenged' && identityDate(identity?.responseDeadline) ? [['Defense deadline', e(`${identityDate(identity.responseDeadline)} (applies only if no defense is recorded)`), 'defense']] : []),
        ];
        const meaning = `<p class="note identity-meaning">${e(identityMeaning(state))}</p>`;
        const summary = state === 'unavailable' ? `<p>Could not load the verification status. <button class="btn btn-quiet btn-sm identity-retry-inline" type="button" id="identity-retry">Retry</button></p>${meaning}` : `${identityNextHtml(identity, address)}<div class="rec identity-record">${rows.map(([label,value,key]) => `<div${key ? ` data-record="${key}"` : ''}><span>${label}</span><b>${value}</b></div>`).join('')}</div>${meaning}`;
        const networkLabel = isPrivateHoneyDev() ? 'Honey Dev (private 31337)' : '1Hive on Gnosis';
        const flowCard = fullSigning()
          ? card(walletConnected && account?.toLowerCase() === address.toLowerCase() && state !== 'verified' ? 'Verify your identity' : 'Identity actions', '<p>A Keeper helps resolve Disputes. Apply with a deposit and a statement or link. Only a digest of your statement or link is recorded, so share them yourself if reviewers need them. Once verified, you can stake tokens to become a Keeper.</p><div id="identity-flow">Checking available actions…</div>')
          : narrowFinalizeHere
            ? card('Complete your verification', '<p>Complete your ready verification on private Honey Dev (31337). No other on-chain actions are available on this deployment.</p><div id="identity-flow">Checking available actions…</div>')
            : '';
        const personal = privateMemberProfile(address);
        const header = `<h1>${username({author:address,authorName:title},forumActor(),e)}</h1><p class="social-muted identity-account-line" title="${e(address)}"><span>Account</span> ${fullAccount(address)} <span aria-hidden="true">·</span> <span>${e(networkLabel)}</span></p><div class="identity-roles"></div>`;
        const profile = personal
          ? `<div class="social-profile identity-profile member-profile"><div class="identity-heading">${header}</div></div>${membershipJourney(address, identity)}`
          : `<div class="social-profile identity-profile"><div class="identity-heading">${state === 'unavailable' ? '' : `<span class="t-${tone}"><span class="pill identity-pill">${e(chip)}</span></span>`}${header}</div><div class="actions"><a class="btn btn-quiet" href="#/u/${e(address)}${match[2] ? '' : '/attest'}">${match[2] ? 'View profile' : 'View identity'}</a></div></div>`;
        main.innerHTML = `<nav class="crumbs">${match[2] ? `<a href="#/u/${e(address)}">Profile</a> › Verification` : 'Profile'}</nav>${profile}<div class="social-grid"><div class="col">${personal ? '' : card('Identity verification', summary) + flowCard}</div></div>`;
        main.querySelector('#identity-retry')?.addEventListener('click', render);
        wireIdentityNext(main);
        const community = await api(`community-profile?address=${encodeURIComponent(address)}`).catch(() => null);
        if (turn !== generation) return;
        const ownProfile = walletConnected && account?.toLowerCase() === address.toLowerCase();
        // Visitors read what the account has contributed straight after its status. The owner's own steps stay first.
        const placeContributions = html => ownProfile ? main.querySelector('.col').insertAdjacentHTML('beforeend', html) : main.querySelector('.col > .card').insertAdjacentHTML('afterend', html);
        const contributions = posts => `<section class="card identity-contributions"><div class="card-h"><h2>Contributions</h2><span class="src">Public activity by this account</span></div><div class="card-b"><h3>Discussion posts</h3>${posts}<h3>Proposals, support and challenges</h3><p class="note">What this account has proposed, supported or challenged, as recorded for the DAO.</p><p><a class="btn btn-quiet" href="#/activity/${e(address)}">View participation</a></p></div></section>`;
        if (!community || !Array.isArray(community.posts) || !Array.isArray(community.links) || !community.profiles || !community.fixtureAccounts) {
          // Failing to load is not the same as having nothing, and the way to participation does not depend on it.
          placeContributions(contributions('<p>Posts, display name and linked agents for this account could not be loaded. That is not the same as none. <button class="btn btn-quiet btn-sm identity-retry-inline" type="button" id="community-retry">Retry</button></p>'));
          main.querySelector('#community-retry')?.addEventListener('click', render);
        } else {
          const displayName = community.profiles[address.toLowerCase()]?.displayName;
          if (displayName) {
            const name = main.querySelector('.identity-heading h1');
            if (personal && displayName.length > 20) name.classList.add('member-long-name');
            name.innerHTML = username({author:address,authorName:displayName},forumActor(),e);
          }
          community.moderator = community.moderator && community.account?.toLowerCase() === account?.toLowerCase();
          community.account = walletConnected && deploymentValidated ? account : null;
          community.currentParticipant = community.account;
          const recent = community.posts.filter(p => !p.deleted && !p.moderation?.hidden && p.author.toLowerCase() === address.toLowerCase()).slice(0,10);
          // The read returns at most ten posts, so ten shown may not be all of them.
          placeContributions(contributions(recent.length ? `<ul class="identity-posts">${recent.map(p => `<li><a href="#/forum/post/${e(p.id)}">${e(p.title)}</a>${p.agent ? '<span>Posted by a linked agent</span>' : ''}</li>`).join('')}</ul><p class="note">${community.posts.length >= 10 ? `Showing ${recent.length} posts. This list stops at 10, so there may be more.` : `${recent.length} ${recent.length === 1 ? 'post' : 'posts'} by this account.`}</p>` : '<p>No posts yet.</p>'));
          main.querySelector('.col').insertAdjacentHTML('beforeend', `<section class="card identity-agents"><div class="card-h"><h2>Linked agent accounts</h2><span class="src">Links this account signed</span></div><p class="note identity-agents-note">This account signed a scoped link for each address below. A link lets that address act for this account with only the permissions listed, until it expires or is revoked. It does not show who operates the address, and the address is not a verified member itself.</p><div class="agents"></div></section>`);
          // Forward grants only: what this wallet signed. A link does not show who operates the linked address.
          const roles = main.querySelector('.identity-roles');
          const showRoles = () => {
            const live = link => !link.revoked && link.expiry * 1000 > Date.now();
            const agents = new Set(community.links.filter(link => link.human.toLowerCase() === address.toLowerCase() && live(link)).map(link => link.agent.toLowerCase()));
            if (roles) roles.innerHTML = agents.size ? `<span class="identity-role" data-role="sponsor"><svg class="icon" aria-hidden="true"><use href="#i-person"></use></svg>Linked ${agents.size} agent ${agents.size === 1 ? 'account' : 'accounts'}</span>` : '';
          };
          linkControls(main, community, api, e, address, () => provider, showRoles);
          showRoles();
          // The name and bio are the account's own words, so they sit with the account and say so.
          const bio = main.querySelector('.identity-agents .profile-note:not(#agent-link-result)');
          if (displayName || bio) {
            insertProfileAbout(main, displayName ? '<p class="identity-name-note">Self-chosen display name; the wallet address above identifies this account.</p>' : '');
            // The name already leads the page, so only the bio is repeated here.
            if (bio) { const words = community.profiles[address.toLowerCase()]?.bio; bio.classList.add('identity-bio'); bio.textContent = words || ''; bio.hidden = !words; main.querySelector('.identity-about').append(bio); }
          }
          if (signedInParticipation && communityWrites && ownProfile) ownProfileEditor(main, address, community.profiles[address.toLowerCase()], state);
          // Save was stopped because the sign-in ended or changed: say so once, where the editor was.
          if (ended === 'write/profile' && !main.querySelector('#own-profile-form')) {
            if (!main.querySelector('.identity-about')) insertProfileAbout(main);
            main.querySelector('.identity-about').insertAdjacentHTML('afterbegin', '<p class="identity-saved" role="status" tabindex="-1" data-write-ended>Your sign-in ended or changed, so your changes were not saved. Sign in again to edit your name and bio.</p>');
            main.querySelector('[data-write-ended]').focus();
          }
          const agentsCard = main.querySelector('.identity-agents');
          if (agentsCard && !agentsCard.querySelector('.agent')) {
            if (agentsCard.querySelector('#agent-link-editor')) agentsCard.querySelector('.identity-agents-note').textContent = 'No agents are linked. If you link one, the agent acts for you with only the permissions you choose, until the link expires or you revoke it. It is not a verified member itself.';
            else if (agentsCard.querySelector('.profile-note strong')) { agentsCard.querySelector('.agents')?.remove(); agentsCard.querySelector('.identity-agents-note')?.remove(); agentsCard.querySelector('.card-h').innerHTML = '<h2>About this account</h2>'; }
            else agentsCard.remove();
          }
        }
        await wireIdentityFlow(address, status);
        return;
      }
      const data = await api("social");
      if (walletConnected) { data.moderator = data.moderator && data.account?.toLowerCase() === account?.toLowerCase(); data.account = account; data.currentParticipant = data.fixtureAccounts?.[account.toLowerCase()] || account; }
      if (turn === generation) renderSocial(main, data, api, e, card, panel, () => provider);
      return;
    }
    if (route === '#/account/support') {
      const html = await mySupport();
      if (turn === generation) { main.innerHTML = html; void showAuthorIdentities(main, api, authorIdentityCache); }
      return;
    }
    const activityMatch = location.hash.match(/^#\/activity(?:\/(0x[0-9a-fA-F]{40}))?$/);
    if (activityMatch) { const viewedAddress=activityMatch[1] || null; const html = await activity(viewedAddress); if (turn === generation) { main.innerHTML = html; if (!viewedAddress || walletConnected && viewedAddress.toLowerCase() === account.toLowerCase()) { wireRetrieve(); wireActivityChallenges(); } main.querySelector("#activity-connect")?.addEventListener("click", () => walletButton.click()); const more = main.querySelector('#activity-more'); if (!more) return; const hasMorePages = () => activityPageLimit < 100 && (activityFilter === 'All' ? more.dataset.proposalMore === 'true' || more.dataset.caseMore === 'true' : activityFilter === 'Proposed' && more.dataset.proposalMore === 'true'); const updateTracked = () => { const items = [...main.querySelectorAll('.activity-item')], matches = items.filter(row => activityFilter === 'All' || row.dataset.category.split(' ').includes(activityFilter)); items.forEach(row => { row.hidden = !matches.slice(0,activityRowLimit).includes(row); }); more.hidden = matches.length <= activityRowLimit && !hasMorePages(); const empty = main.querySelector('#activity-empty'); fillActivityEmpty(empty); empty.hidden = matches.length > 0; main.querySelectorAll('[data-activity-filter]').forEach(item => item.setAttribute('aria-pressed', String(item.dataset.activityFilter === activityFilter))); }; main.querySelectorAll('[data-activity-filter]').forEach(button => button.addEventListener('click', () => { activityFilter = button.dataset.activityFilter; activityRowLimit = 6; updateTracked(); })); more.addEventListener('click', () => { const matches = [...main.querySelectorAll('.activity-item')].filter(row => activityFilter === 'All' || row.dataset.category.split(' ').includes(activityFilter)); if (matches.length > activityRowLimit) {activityRowLimit += 6; updateTracked();} else if (hasMorePages() && activityPageLimit < 100) {activityPageLimit++; activityRowLimit += 6; void render();} }); updateTracked(); wireRespondGuide(updateTracked); } return; }
    if (location.hash.startsWith("#/wiki")) {
      if (network !== 'offline') { await renderCommunityWiki(main, api, e, card, walletConnected && deploymentValidated ? account : null, () => turn === generation, ended === 'write/page-edit' || ended === 'write/page-create'); return; }
      const data = await api("wiki");
      if (walletConnected) { data.account = account; data.currentParticipant = data.fixtureAccounts?.[account.toLowerCase()] || account; }
      if (turn === generation) renderWiki(main, data, api, e, card, panel);
      return;
    }
    if (isDisputesRoute) {
      if (hasFreshViewCache) {
        paintDisputes(cachedView.html, { updating: true });
        if (route.endsWith('#keeper-standing')) document.querySelector('#keeper-standing')?.scrollIntoView({block:'start'});
      }
      const html = await disputesPage();
      const digest = feedDigest(html);
      rememberViewCache(activeViewCacheKey, { html, digest });
      if (turn !== generation) return;
      if (hasFreshViewCache && (digest === cachedView.digest || userEditingView())) {
        main.querySelector('.feed-updating')?.remove();
        void showAuthorIdentities(main, api, authorIdentityCache);
      } else {
        paintDisputes(html, { updating: false, preserveScroll: hasFreshViewCache });
        if (!hasFreshViewCache && route.endsWith('#keeper-standing')) document.querySelector('#keeper-standing')?.scrollIntoView({block:'start'});
      }
      return;
    }
    const keeperCasesMatch = route.match(/^#\/disputes\/your-cases(?:\/(\d+))?$/);
    if (keeperCasesMatch) {
      const html = await yourKeeperCases(Number(keeperCasesMatch[1] || 1));
      if (turn === generation) {
        main.innerHTML = html;
        main.querySelector('[data-keeper-connect]')?.addEventListener('click', () => walletButton.click());
      }
      return;
    }
    const newProposalMatch = route.match(/^#\/proposal\/new(?:\?(.*))?$/i);
    if (newProposalMatch) {
      if (!request && !signingAllowed) { main.innerHTML = heading('New proposal', 'On-chain wallet actions are unavailable for this deployment.'); return; }
      const params = new URLSearchParams(newProposalMatch[1]), post = params.get('post');
      const prefill = request?.params ?? editedProposal;
      const kind = prefill ? proposalKind(prefill) : params.get('type');
      main.innerHTML = newProposal(['funding','signaling'].includes(kind) ? kind : null, request, prefill);
      wireNewProposal(/^[a-f0-9-]{36}$/i.test(post || '') ? post : null, request, prefill);
      return;
    }
    const postProposals = route.match(/^#\/proposals\/by-post\/([0-9a-f-]{36})$/i);
    if (postProposals) { location.replace(forumIdHref(postProposals[1])); return; }
    const evidence = route.match(/^#\/(case|decision-case)\/(\d+)\/evidence$/);
    if (evidence) {
      const html = await caseView(evidence[2], evidence[1] === 'case' ? 'proposals' : 'votes', undefined, true);
      if (turn === generation) main.innerHTML = html;
      return;
    }
    const decision = itemRoute.match(/^#\/(?:decisions|vote)\/(\d+)$/);
    const match = itemRoute.match(/^#\/(proposal|challenge|case|decision-case)\/(\d+)$/);
    const id = decision?.[1] ?? match?.[2];
    const kind = match?.[1] === 'decision-case' ? 'votes' : 'proposals';
    if (!id) { main.innerHTML = '<h1>Page unavailable</h1><a class="textlink" href="#/forum">Back to feed</a>'; return; }
    const isCaseItem = !request && !decision && (match?.[1] === 'case' || match?.[1] === 'decision-case');
    const caseCacheKey = isCaseItem && !forumMatch ? activeViewCacheKey : null;
    const useCaseCache = Boolean(caseCacheKey && hasFreshViewCache);
    if (useCaseCache) {
      main.dataset.itemRoute = itemRoute;
      main.innerHTML = cachedView.html;
      (main.querySelector('.forum-item') || main).insertAdjacentHTML('afterbegin', updatingPillHtml('Refreshing dispute…'));
      if (cachedView.data || main.querySelector('[data-review-cancel]')) wireForumPost(main, cachedView.data, api, e, render, {actor:forumActor(), audience:network});
      else if (main.querySelector('.forum-item')) void showAuthorIdentities(main, api, authorIdentityCache);
      void wireKeeperCase(id, kind, () => turn === generation);
    }
    const view = decision ? await voteDetail(id, discussion, request)
      : match[1] === 'proposal' ? await detail(id, discussion, request)
      : match[1] === 'challenge' ? await challenge(id)
      : await caseView(id, kind, discussion);
    if (turn !== generation) return;
    const freshHtml = typeof view === 'string' ? view : view.html;
    const freshDigest = isCaseItem ? feedDigest(freshHtml) : null;
    if (caseCacheKey && !freshHtml.includes('data-case-missing')) {
      rememberViewCache(caseCacheKey, { html: freshHtml, data: view.data, digest: freshDigest });
    }
    if (useCaseCache && (freshDigest === cachedView.digest || userEditingView())) {
      main.querySelector('.feed-updating')?.remove();
      return;
    }
    const prevCaseY = useCaseCache ? window.scrollY : 0;
    main.dataset.itemRoute = itemRoute;
    main.innerHTML = freshHtml;
    if (view.data || main.querySelector('[data-review-cancel]')) wireForumPost(main, view.data, api, e, render, {actor:forumActor(), audience:network});
    else if (main.querySelector('.forum-item')) void showAuthorIdentities(main, api, authorIdentityCache);
    if (request) wireRequestAction(request);
    else if (decision) wireDecision(id);
    else if (match[1] === 'proposal') {
      wireGovernance(id);
      main.querySelector('[data-retry-proposal]')?.addEventListener('click', render);
    } else if (match[1] === 'challenge') wireChallenge(id);
    else await wireKeeperCase(id, kind, () => turn === generation);
    if (useCaseCache && prevCaseY > 0) window.scrollTo(0, prevCaseY);
  } catch (err) {
    if (turn === generation) {
      failure(err);
      if (request) showUnavailableRequest(request, displayError(err));
    }
  } finally {
    setLoadingState(false);
    if (turn === generation) {
      scheduleFreshnessCheck(turn);
      if (route === location.hash && requestConfirmation?.destination === route) {
        const { notice } = requestConfirmation;
        requestConfirmation = undefined;
        main.prepend(notice);
        notice.focus();
      }
    }
  }
}
async function startApp() {
  try {
    const prefetchedSession = api('auth/session').catch(() => null);
    const data = await api('networks');
    if (data.networks?.length !== 1 || data.networks[0].id !== data.selected || !['offline','deployment'].includes(data.selected)) throw Error('Could not verify the configured DAO.');
    network = data.selected;
    publicOrigin = data.publicOrigin;
    walletConnectProjectId = data.walletConnectProjectId;
    fixtureTime = network === 'offline' && Number.isFinite(data.fixtureTime) ? data.fixtureTime : undefined;
    communityWrites = data.communityWrites === true;
    signedInParticipation = data.signedInParticipation === true;
    const networkFinalizeOnly = data.identityFinalizeOnly === true;
    setAgentLinks(data.agentLinks !== false);
    document.querySelector('#deployment-verification').hidden = data.verificationPaused !== true;
    account = disconnectedAccount();
    let prefetchedBinding = null;
    if (network === 'deployment') {
      try {
        const binding = await api('signing-binding');
        prefetchedBinding = binding;
        if (binding.allowed === true && binding.chainId === 31337 && signedInParticipation && publicOrigin === HONEY_DEV_ORIGIN && location.origin === HONEY_DEV_ORIGIN) throw Object.assign(Error('Private signing waits for wallet validation.'), {code:'wallet-actions-disabled'});
        signingAllowed = binding.allowed === true;
        identityFinalizeOnly = false;
        signingChecked = true;
        boundChainId = binding.chainId;
        publicTestDao = signingAllowed && binding.chainId === 100 && binding.testDao === true;
        publicJuryDraw = hasPublicJuryDrawBinding(binding);
      } catch (error) {
        signingAllowed = false;
        publicTestDao = false;
        publicJuryDraw = false;
        signingChecked = error?.code === 'wallet-actions-disabled';
        if (communityWrites || networkFinalizeOnly) {
          const binding = await api('wallet-binding').catch(() => null);
          if (!prefetchedBinding) prefetchedBinding = binding;
          boundChainId = binding?.chainId ?? null;
          identityFinalizeOnly = Boolean(networkFinalizeOnly && publicOrigin === HONEY_DEV_ORIGIN && isHoneyDevFinalizeBinding(binding));
        } else identityFinalizeOnly = false;
      }
    }
    appReady = true;
    walletHeader();
    let restored = false;
    const restorePromise = restoreSession(network, prefetchedSession, prefetchedBinding).then(() => { restored = true; });
    const beforeRestore = `${walletConnected}|${account}|${sessionAccount}`;
    await Promise.race([restorePromise, new Promise(resolve => setTimeout(resolve, 350))]);
    render();
    if (!restored) void restorePromise.then(() => {
      if (`${walletConnected}|${account}|${sessionAccount}` !== beforeRestore) void render({quiet:true});
    });
  } catch (error) { failure(error); }
}
async function restoreSession(selected, prefetchedSession, prefetchedBinding) {
  try {
    const data = prefetchedSession ? (await prefetchedSession) || await api('auth/session') : await api('auth/session');
    if (network !== selected || connecting) return;
    sessionAccount = data.account || null; sessionNetwork = data.account ? selected : null;
    let disconnected = false;
    try { disconnected = localStorage.getItem('honey-wallet-disconnected') === '1'; } catch {}
    if (disconnected && sessionAccount) await clearSession();
    if (!disconnected && provider) {
      const chosen = provider, generation = walletGeneration;
      const accounts = await chosen.request({method:'eth_accounts'});
      if (network !== selected || chosen !== provider || generation !== walletGeneration || connecting) return;
      if (!accounts?.[0] && sessionAccount) await clearSession();
      if (accounts?.[0]) {
        const chain = await chosen.request({method:'eth_chainId'});
        if (network !== selected || chosen !== provider || generation !== walletGeneration || connecting) return;
        if (!sessionAccount || sessionAccount.toLowerCase() !== accounts[0].toLowerCase()) { if (sessionAccount) await clearSession(); walletHeader(); return; }
        account = accounts[0]; walletConnected = true; walletChain = chain;
        if (selected === 'deployment') { try { await checkDeployment(chosen, prefetchedBinding || await walletBinding()); deploymentValidated=true; } catch { deploymentValidated=false; } }
      }
    }
  } catch { /* A provider may be unavailable; preserve the server session for a later connection. */ }
  if (network === selected && !connecting && privateCandidate()) await refreshPrivateSigning();
  walletHeader();
}
document.addEventListener('pointerdown', event => {
  if (walletMenu.open && !walletMenu.contains(event.target)) walletMenu.open = false;
  if (!document.querySelector('#wallet-control').contains(event.target)) walletConnectError.hidden = true;
});
const updateShell = initShell({e, actor:forumActor, markAuthors:root => showAuthorIdentities(root, api, authorIdentityCache), loadPosts:searchFeed});
window.addEventListener('pagehide', () => {
  requestConfirmation = undefined;
  main.querySelector('.request-confirmation')?.remove();
});
window.addEventListener('popstate', () => {
  // Different entries can have the same action hash, so hashchange alone misses Back/Forward.
  if (appReady && renderedRoute === location.hash && (renderedRequest || history.state?.requestPayload)) void render();
});
window.addEventListener("hashchange", () => {
  for (const receipt of document.querySelectorAll("#transaction-progress [data-complete]")) if (!activeSigningPanel?.contains(receipt)) receipt.remove();
  walletMenu.open = false;
  window.scrollTo(0, 0);
  main.focus({preventScroll:true});
  if (appReady) render();
});
loadingView();
void startApp();
