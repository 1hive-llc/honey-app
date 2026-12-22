import limits from './limits.json' with { type: 'json' };
import { transitionStep, reconcileBatch } from './signing-ledger.js';
import { requiredBalance, confirmationChange } from './confirmation.js';
import { safeMarkdown } from './safe-markdown.js';
import { emptyState } from './empty-state.js';
import { displayError, planError } from './display-error.js';
import { renderCommunityWiki } from './community-wiki.js';
import { linkControls } from './session-controls.js';
import { forumPostPage, forumVote, wireForumVotes, wireForumPost, renderForumForm, linkedPostId, findLinkedProposals } from './community-forum.js';
import { feedHref, feedOptions, icon, initShell, postTypes, relativeTime, postAuthor, username } from './forum-shell.js';
import { validateAppealPreview } from './case-signing.js';
import { formatAmount as formatExactAmount } from "./amount.js";
import { formatGovernanceAmount, neededSupportRaw, supportBuildTime, supportChange } from "./governance-amount.js";
const formatAmount = (value, token) => formatGovernanceAmount(value, token, formatExactAmount);
import { renderWiki } from "./wiki.js";
import { renderSocial } from "./social.js";
import { showAuthorIdentities, formatDuration, evidenceDigest, identityActions, identityDate, identityEvidenceRefusal, identityLockAmount, identityLockLabel, identityLockNote, identityPresentation } from "./identity.js";
import { connect, switchNetwork, signPreview, trackReceipt, walletBatchMode, trackWalletBatch, checkDeployment, validResponseSource, STALE_REFUSAL } from "./wallet.js";
import { pairWalletConnect, walletConnectAdapter } from './walletconnect.js';
const { FORUM_TEXT_LIMIT } = limits;
const main = document.querySelector("#main");
let appReady = false;
let communityWrites = false;
let fixtureTime, publicOrigin;
const walletBinding = () => api(communityWrites && !signingAllowed ? 'wallet-binding' : 'signing-binding');
let network = null, signingAllowed = false, walletGeneration = 0, boundChainId = null;
const fixtureAccount = "0x3333333333333333333333333333333333333333";
const disconnectedAccount = () => network === "offline" ? fixtureAccount : "";
let account = "", walletChain = null, walletConnected = false, sessionAccount = null, sessionNetwork = null;
let provider = window.ethereum;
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
const inFlightReads = new Map();
const queuedReads = [];
let activeReads = 0;
async function scheduledDaoRequest(request, priority) {
  // Release the slot after each HTTP response so a review can request its own follow-up reads.
  if (activeReads >= 2) await new Promise(resolve => {
    if (priority) queuedReads.unshift(resolve);
    else queuedReads.push(resolve);
  });
  else activeReads++;
  try { return await request(); }
  finally {
    const next = queuedReads.shift();
    if (next) next();
    else activeReads--;
  }
}
const pendingWrites = new WeakMap();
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
    try { const result = await request; recentFeed.clear(); return result; } finally { pendingWrites.delete(target); }
  }
  if (body) return performApi(path, body);
  const key = `${network}:${path}`;
  if (inFlightReads.has(key)) return inFlightReads.get(key);
  const request = performApi(path);
  inFlightReads.set(key, request);
  try { return await request; } finally { if (inFlightReads.get(key) === request) inFlightReads.delete(key); }
}
const performApi = async (path, body, includeWalletBalance, requestGuard) => {
  const previewGeneration = walletGeneration;
  const previewBinding = body && path.startsWith("preview/") && network === "deployment" ? await api("signing-binding") : null;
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
  const request = scheduled ? () => scheduledDaoRequest(fetchResponse, Boolean(body)) : fetchResponse;
  let response = await request();
  for (let retry = 0; (!body || previewBinding) && response.status === 429 && retry < 4; retry++) { await new Promise(resolve => setTimeout(resolve, 250 * (retry + 1))); response = await request(); }
  const data = await response.json();
  if (!response.ok) { const error = Error(data.error?.message || "Request failed. Try again."); error.code = data.error?.code; throw error; }
  if (!validResponseSource(path, network, data)) throw Error("Unexpected data source.");
  if (previewBinding && data.tx) {
    const compareBalance = includeWalletBalance ?? Boolean(document.querySelector('#wallet-account.has-balance'));
    if (compareBalance) {
      const balance = await api('wallet-balance?account=' + encodeURIComponent(data.tx.from));
      if (previewGeneration !== walletGeneration) throw Error(STALE_REFUSAL);
      data.walletBalance = {balanceRaw:balance.balanceRaw,token:balance.token};
      const shown = formatAmount(balance.balanceRaw,balance.token);
      if (shown.text !== 'Unavailable') document.querySelector('#wallet-balance-value').textContent = shown.text;
    }
    Object.defineProperty(data.tx, "_signingContext", { value: {
      generation:previewGeneration, binding:previewBinding, response:data,
      refresh:(includeBalance = compareBalance) => performApi(path,body,includeBalance,requestGuard)
    } });
  }
  return data;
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
    if (appReady) void restoreSession(network).then(() => { if (walletConnected) render(); });
  }
  drawWallets();
});
function walletHeader() {
  drawWallets();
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
  connecting = true; walletButton.disabled = true; walletConnectError.hidden = true; walletStatus.textContent = ''; walletPhase('Check wallet…');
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
        const networkName = binding.chainId === 100 ? 'Gnosis' : 'the configured network';
        const switchMessage = 'Switch your wallet to ' + networkName + ' to sign in.';
        walletPhase('Switch wallet network…');
        current = ++walletGeneration;
        invalidatePreviews();
        walletSwitchTarget = '0x' + binding.chainId.toString(16);
        try {
          await switchNetwork(selected, binding, { addGnosis: true });
          if (remote) {
            const switched = await selected.request({method:'eth_accounts'});
            if (!switched?.length) throw Error('Your wallet did not approve an account on the configured network.');
            account = switched[0];
          }
          chain = await selected.request({method:'eth_chainId'});
          if (BigInt(chain) !== BigInt(binding.chainId)) throw Error(switchMessage);
          walletChain = chain;
        } catch (error) {
          if (error?.code === 4001) throw Error(switchMessage);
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
    walletConnected = true;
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
  sessionAccount = null; sessionNetwork = null;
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
    walletHeader(); void render(); throw Error('Connect your wallet to continue.');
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
async function accountsChanged(accounts) {
  if (!appReady) return;
  if (connecting) { if (!(walletConnectProvider && walletSwitchTarget) && account !== disconnectedAccount() && accounts[0]?.toLowerCase() !== account.toLowerCase()) walletGeneration++; return; }
  if (walletConnectProvider && accounts[0]?.toLowerCase() !== account.toLowerCase()) {
    const message = accounts.length ? 'Your WalletConnect account changed. Reconnect to continue.' : 'WalletConnect disconnected. Reconnect to continue.';
    void leaveWalletConnect(message, { notifyWallet: false });
    return;
  }
  if (walletConnected && accounts[0]?.toLowerCase() === account.toLowerCase()) { walletGeneration++; invalidatePreviews(); walletHeader(); return; }
  walletGeneration++;
  const pendingRequest = requestSigningPending();
  const hadPreview = invalidatePreviews(undefined, 'The connected account changed. Reconnect and review the request again.');
  walletConnected = false; account = disconnectedAccount(); walletChain = null; walletHeader();
  if (sessionAccount && (!accounts[0] || accounts[0].toLowerCase() !== sessionAccount.toLowerCase())) { try { await clearSession(); } catch { walletStatus.textContent = 'Could not end the session.'; return; } }
  try { localStorage.setItem('honey-wallet-disconnected', '1'); } catch {}
  walletHeader(); if (!hadPreview && !pendingRequest) render();
}
async function chainChanged(chain) {
  if (!appReady) return;
  // Connect reads and verifies the requested chain itself. Other chain changes invalidate the attempt.
  if (connecting && (chain === walletSwitchTarget || chain === walletChain)) return;
  deploymentValidated = false;
  walletGeneration++;
  const pendingRequest = requestSigningPending();
  const hadPreview = invalidatePreviews(undefined, 'The wallet network changed. Switch back and review the request again.');
  walletChain = chain;
  if (connecting) return;
  walletHeader();
  if (network === "deployment") {
    try { await checkDeployment(provider, await walletBinding()); deploymentValidated = true; walletHeader(); walletStatus.textContent = ""; }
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
signingIndicator.onclick = () => { if (activeSigningPanel) { activeSigningPanel.classList.remove('signing-panel-closed'); signingIndicator.hidden = true; } };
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
    target.classList.add('signing-panel-closed'); signingIndicator.hidden = false;
  };
  heading.append(label,close); target.prepend(heading);
}
function dismissSigningPanel(target) {
  target.stopTracking?.();
  target.classList.remove('signing-panel','signing-panel-closed');
  if (target.dataset.originalRole) target.setAttribute('role',target.dataset.originalRole); else target.removeAttribute('role');
  delete target.dataset.originalRole; target.removeAttribute('aria-label');
  target.querySelector('.signing-panel-heading')?.remove();
  target.querySelector('.request-notice')?.remove();
  if (activeSigningPanel === target) { activeSigningPanel = null; signingIndicator.hidden = true; }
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
    status.textContent = done ? (item.satisfied ? 'Satisfied on chain · receipt unavailable' : 'Done') : 'Not started';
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
    const labels = {'token.approve':'Approve','identity.deposit':'Deposit','identity.apply':'Apply for verification','keeper.stake':'Set Keeper stake to','conviction.stake':'Support with','agreement.challenge':'Challenge','agreement.dispute':'Open Dispute'};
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
    batch = keeperReview || accepted || recovery ? false : mode;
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
  count.dataset.remaining = String(confirmations);
  count.textContent = allConfirmations + ' wallet confirmation' + (allConfirmations === 1 ? '' : 's') + (completed.length && owner.id !== 'support-form' && !keeperReview ? ' remaining' : '');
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
  if (keeperReview?.allowed && !accepted?.length && !recovery && !transactionPanel.classList.contains('signing-panel-closed')) {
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
    let pill = heading?.querySelector('.identity-pill');
    if (view.state === 'unavailable') pill?.parentElement.remove();
    else if (heading) {
      if (!pill) { const wrapper = document.createElement('span'); pill = document.createElement('span'); pill.className = 'pill identity-pill'; wrapper.append(pill); heading.prepend(wrapper); }
      pill.textContent = view.copy; pill.parentElement.className = `t-${view.tone}`;
    }
    const body = main.querySelector('.social-grid .card .card-b');
    if (body) {
      const label = {none:'Not verified',pending:'Pending','ready-to-finalize':'Ready to complete verification',challenged:'Challenged',verified:'Verified member',rejected:'Rejected'}[view.state];
      const date = view.date;
      const rows = [...(label ? [['Status', label]] : []), ...(date && view.state === 'pending' ? [['Challenge window', `Closes ${date}`]] : date && ['ready-to-finalize','verified'].includes(view.state) ? [['Challenge window', `Closed ${date}`]] : []), ...(view.state === 'challenged' && identityDate(identity?.responseDeadline) ? [['Response deadline', identityDate(identity.responseDeadline)]] : [])];
      body.innerHTML = view.state === 'unavailable' ? '<p>Could not load the verification status. <button class="text-action" type="button" id="identity-retry">Retry</button></p>' : `<div class="rec identity-record">${rows.map(([name,value]) => `<div><span>${e(name)}</span><b>${e(value)}</b></div>`).join('')}</div><p class="social-muted">${e(view.next)}</p>`;
      body.querySelector('#identity-retry')?.addEventListener('click', () => { void refreshTransactionCards(); });
    }
    if (!partial) await wireIdentityFlow(match[1]);
  } else if ((match = route.match(/^#\/(case|decision-case)\/(\d+)$/))) {
    if (!partial) {
      const kind = match[1] === 'case' ? 'proposals' : 'votes';
      const view = await caseView(match[2], kind); staged.innerHTML = view.html; if (!current()) return;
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
function appendReviewRows(target, rows) {
  rows = rows.filter(([,before,after]) => before !== after);
  if (!rows.length) return;
  const box = document.createElement('div'); box.className = 'support-preview';
  for (const [label,before,after] of rows) { const row = document.createElement('div'), name = document.createElement('span'), value = document.createElement('b'); name.textContent = label; value.textContent = `${before} → ${after}`; row.append(name,value); box.append(row); }
  target.append(box);
}
function attachSigning(target, tx, description, rebuild, revalidate = async () => {}, onConfirmed, onProgress = () => {}, intermediateStep = false) {
  if (!signingAllowed || network !== "deployment" || !tx) return;
  const deploymentName = { 'local-fork': 'Local fork', 'test-dao': 'Test DAO', production: 'Production' }[tx.deployment];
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
    const count = document.createElement('p'); count.className = 'confirmation-count'; count.textContent = '1 wallet confirmation'; count.dataset.remaining = '1'; target.append(count);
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
  const cancelFlow = tx.intent?.kind === 'conviction.cancel';
  const journeyFlow = cancelFlow || supportFlow || Boolean(keeperReview) || ['decision.vote','decision.voteRepresentative','decision.execute','conviction.execute'].includes(tx.intent?.kind);
  const proposalFlow = target.id === 'new-proposal-result';
  const keeperFlow = Boolean(keeperReview);
  const previewRows = supportFlow || proposalFlow || keeperFlow ? [] : [["DAO", deploymentName], ["Account", short(tx.from), tx.from], ...(tx.display?.amounts || []).map(item => [item.label, item.value])];
  const walletBalance = tx._signingContext?.response.walletBalance;
  if (walletBalance && !supportFlow && !keeperFlow) previewRows.push(["Wallet balance",formatExactAmount(walletBalance.balanceRaw,walletBalance.token).text]);
  if (tx.display?.deadline && /^\d+$/.test(tx.display.deadline)) {
    const deadline = keeperFlow || target.id === 'case-actions-result' ? keeperDate(tx.display.deadline) : identityDate(tx.display.deadline);
    if (deadline) previewRows.push(["Deadline", deadline]);
  }
  let walletBalanceText = walletBalance && (supportFlow || keeperFlow) ? document.createElement("span") : undefined;
  for (const [label, value, full] of previewRows) {
    const row = document.createElement("div"), key = document.createElement("span"), text = document.createElement("b");
    if (label === 'Wallet balance') walletBalanceText = text;
    key.textContent = label; setSigningValue(text, value); if (full) text.title = full; row.append(key, text); body.append(row);
  }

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
  const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "btn signing-cancel"; cancel.textContent = "Cancel"; cancel.onclick = () => { if ((button.disabled || box.dataset.submitted !== undefined) && box.dataset.complete === undefined) { target.classList.add('signing-panel-closed'); signingIndicator.textContent = 'Confirmation pending'; signingIndicator.hidden = false; return; } dismissSigningPanel(target); const panel = box.closest('#case-actions-panel'); target.hidden = true; if (panel && !panel.querySelector('#case-actions-controls button')) panel.hidden = true; }; body.append(cancel);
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
    if (context && supportFlow) { const targetId = main.querySelector('#support-form')?.dataset.proposalId || String(tx.intent?.proposalId || ''); context.textContent = targetId === '1' ? 'Abstain' : `${main.querySelector('.d-title h1')?.textContent || titleFor(targetId)} · proposal #${targetId}`; }
    if (context && tx.intent?.kind?.startsWith('decision.')) context.textContent = `Decision #${tx.intent.voteId || ''} · ${main.querySelector('.decision-title')?.textContent || ''}`;
    if (supportFlow && tx.intent?.kind === 'conviction.stake') title.textContent = title.textContent.replace(/^Support .+ with (.+)$/, 'Support with $1');
    if (supportFlow && tx.intent?.kind === 'conviction.withdraw') title.textContent = title.textContent.replace(/^Remove all support from .+$/, 'Withdraw all your support').replace(/^(Lower support to .+?) on .+$/, '$1');
    if (tx.intent?.kind === 'decision.vote') title.textContent = title.textContent.replace(/ on Decision #\d+$/, '');
    if (tx.intent?.kind === 'conviction.execute') title.textContent = 'Carry out this proposal';
    if (!target.querySelector('.signing-caption') && previewRows.length) { const caption = document.createElement('p'); caption.className = 'signing-caption'; caption.textContent = 'What changes'; title.after(caption); }
  }
  const reviewTitle = title.textContent;
  const proposedSupport = journeyFlow ? [...target.querySelectorAll('.support-preview')].flatMap(preview => [...preview.querySelectorAll('b')].map(value => [value, value.textContent])) : [];
  if (target.querySelector('.proposal-sequence a[download]')) button.focus({preventScroll:false});
  const footer = document.createElement('p'); footer.className = 'signing-help';
  const countText = target.querySelector('.confirmation-count')?.textContent || '';
  const remainingConfirmations = Number(target.querySelector('.confirmation-count')?.dataset.remaining || 0);
  footer.textContent = journeyFlow && remainingConfirmations === 2 ? 'Your wallet will ask you to confirm twice, one after the other.' : /^1 wallet/.test(countText) || (journeyFlow && remainingConfirmations === 1) ? 'Your wallet will ask you to confirm once.' : 'Your wallet will ask you to confirm each step.';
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
    const text = failed ? (target.dataset.rejected ? 'Not started' : 'Failed') : phase === 'waiting' ? 'Waiting for you' : phase === 'sent' ? 'Sent' : '';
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
  }
  const explorer = document.createElement("a");
  explorer.className = "textlink transaction-link";
  explorer.textContent = "View transaction on GnosisScan";
  explorer.target = "_blank";
  explorer.rel = "noopener noreferrer";
  explorer.hidden = true;
  state.after(explorer);
  let minedReceipt, submittedHash, batchId, batchResponseUnknown = false;
  const progress = (message, failed = false) => {
    delete state.dataset.confirmChange;
    state.setAttribute("role", failed ? "alert" : "status");
    state.setAttribute("aria-live", failed ? "assertive" : "polite");
    const shown = journeyFlow ? journeyCopy(message, failed) : message;
    if (state.textContent !== shown) state.textContent = shown;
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
      box.dataset.submitted = '';
      header.textContent = "Transaction sent";
      button.hidden = false; button.disabled = true; button.textContent = 'Waiting to be recorded';
      if (journeyFlow) target.dataset.phase = 'sent';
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
    delete target.dataset.rejected; delete target.dataset.phase;
    if (journeyFlow) cancel.textContent = cancelLabel;
    title.textContent = reviewTitle;
    for (const previous of document.querySelectorAll('#transaction-progress [data-complete]')) previous.remove();
    progress("Checking transaction…");
    const route = location.hash, selectedNetwork = network;

    try {
      if (!submittedHash) tx._signingContext?.guard?.();
      const binding = await api("signing-binding");
      if (!originalBinding || (!submittedHash && previewGeneration !== walletGeneration) || JSON.stringify(originalBinding) !== JSON.stringify(binding)) throw Error(STALE_REFUSAL);
      const check = async () => {
        const context = tx._signingContext;
        const observation = context.observation;
        const needed = requiredBalance(context.response, observation?.value);
        let change;
        const [balance, observedTerms, refreshed] = await Promise.all([
          walletBalance ? api('wallet-balance?account=' + encodeURIComponent(tx.from)) : null,
          observation ? api(observation.path) : null,
          context.refresh(false).then(value => ({value}),error => ({error}))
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
        await revalidate();
        if (!tx.intent) throw Error('Could not verify this action. Review it again.');
        const prechecked = await context.prechecked;
        context.prechecked = undefined;
        const fresh = prechecked && prechecked.simulation?.blockHash === latest.tx?.simulation?.blockHash ? prechecked : await api('signing-check', { from: tx.from, intent: tx.intent, ...(tx.fundingIntent ? { fundingIntent: tx.fundingIntent } : {}) });
        const plan = context.plan ? await api('signing-plan',context.plan) : fresh;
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
          finalReceipt = await api('signing-receipt',{from:tx.from,intent:call.intent,...((call.intent.kind === 'token.approve' || !tx._signingContext.plan && call.intent.kind !== parent.kind) ? {fundingIntent:parent} : {}),walletBatch:true,hash:(receipts[index] ?? receipts[0]).transactionHash});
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
          return network === "deployment" && box.isConnected && previewGeneration === walletGeneration;
        }, status:received}));
      minedReceipt = receipt;
      const preparedNext = intermediateStep && !approval?.stopped && tx._signingContext.prepareNext?.();
      const checkedReceipt = await api('signing-receipt', { from: tx.from, intent: tx.intent, ...(tx.fundingIntent ? { fundingIntent: tx.fundingIntent } : {}), hash: receipt.transactionHash });
      if (cancelFlow && (checkedReceipt.status !== 'success' || checkedReceipt.hash?.toLowerCase() !== receipt.transactionHash.toLowerCase())) {
        throw Error('The receipt could not verify this cancellation.');
      }
      if (requestSequence && !intermediateStep && !/^\d+$/.test(checkedReceipt.proposalId || '')) throw Error('The receipt did not identify the new proposal.');
      const currentStep = target.querySelector('.proposal-sequence [aria-current=step]');
      markStepDone(currentStep, checkedReceipt);
      if (supportFlow) {
        title.textContent = description === 'Remove all support' ? 'Support removed' : description.startsWith('Lower') ? 'Support lowered' : firstDone ? 'Support moved' : 'Support added';
      }
      if (journeyFlow) target.dataset.phase = 'done';
      progress("Your transaction is complete.");
      if (currentStep?.querySelector("small")) currentStep.querySelector("small").textContent = "Done";
      linkStep(currentStep);
      cancel.hidden = false;
      header.textContent = "Transaction confirmed";
      box.dataset.complete = '';
      cancel.textContent = "Done";
      cancel.disabled = true;
      if (journeyFlow && !intermediateStep) { const caption = target.querySelector('.signing-caption'); if (caption) caption.textContent = keeperReview?.caption ? 'What you confirmed' : 'What changed'; }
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
      if (!intermediateStep && !journeyFlow) { const count = target.querySelector('.confirmation-count'); if (count) { const total = target.querySelectorAll('.proposal-sequence li').length; count.textContent = `${total} ${total === 1 ? 'step' : 'steps'} complete`; } }
      button.remove();
      const walletChanged = requestSequence && intermediateStep && previewGeneration !== walletGeneration;
      const continuing = intermediateStep && !walletChanged && !approval?.stopped && location.hash === route && network === selectedNetwork && target.isConnected;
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
      try { if (!cancelFlow && !tx._signingContext.guard) await refreshTransactionCards(intermediateStep); }
      catch { if (!intermediateStep) progress('Confirmed. The page could not be updated; refresh it after closing.', true); }
      try { if (onConfirmed) await onConfirmed(checkedReceipt, preparedNext); } finally { cancel.disabled = false; if (!intermediateStep) target.scrollTop = 0; }
    } catch (err) {
      if (!box.isConnected) return;
      if (requestSequence && !approval?.stopped) requestSequence.approval = undefined;
      const displayed = displayError(err);
      const rejected = /wallet request rejected/i.test(displayed);
      if (rejected) { target.dataset.rejected = 'true'; if (journeyFlow) title.textContent = 'Rejected in wallet'; }
      else if (journeyFlow && err.finished) title.textContent = supportFlow ? (tx.intent?.kind === 'conviction.stake' ? 'Support not added' : 'Support not withdrawn') : 'The change did not go through';
      const reason = rejected ? 'You declined the request in your wallet. Nothing was sent. You can try again.' : displayed;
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
    <div class="d-grid"><div class="col">${card('Proposal',form)}</div>
    <aside class="rail">${panel('Agreement','<p class="note">The Agreement may require a signature and collateral before the proposal can be submitted. Your wallet signs each step.</p>')}</aside></div>`;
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
  if (postId) api(`forum?post=${encodeURIComponent(postId)}`).then(({rows}) => {
    const post = rows?.[0];
    if (!form.isConnected || !post || !walletConnected || post.agent || post.deleted || post.author.toLowerCase() !== account.toLowerCase()) return;
    form.elements.title.value = post.title.slice(0,160);
    form.elements.source.value = 'external'; form.elements.source.onchange();
    form.elements.link.value = (publicOrigin ?? location.origin) + '/' + forumIdHref(postId);
  }).catch(() => {});
  if (request) {
    form.noValidate = true;
    form.elements.beneficiary.value = request.expectedAccount;
  }
  const prefill = request?.params ?? editedProposal;
  if (prefill) {
    form.elements.title.value = prefill.title;
    form.elements.amount.value = prefill.amount;
    form.elements.source.value = 'external';
    form.elements.source.onchange();
    form.elements.link.value = prefill.link;
  }
  if (!prefill && !postId && sessionAccount && walletConnected) api('proposal-draft').then(({draft}) => {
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
      if (!completedSteps.length && !request) output.textContent = 'Checking the Agreement and collateral…';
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
      const collateral = document.createElement('div'); collateral.className = 'support-preview'; const collateralRow = document.createElement('div'); const collateralLabel = document.createElement('span'); const collateralValue = document.createElement('b'); collateralLabel.textContent = 'Proposal deposit'; collateralValue.textContent = formatAmount(result.collateralRaw,collateralToken).text; collateralRow.append(collateralLabel,collateralValue); collateral.append(collateralRow); output.append(collateral);
      if (result.reusedDeposit && completedSteps.length === 0) { const reused = document.createElement('p'); reused.textContent = 'Your deposit from an earlier proposal is reused'; output.append(reused); }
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
      count.textContent = confirmations + ' wallet confirmation' + (confirmations === 1 ? '' : 's') + (completedSteps.length ? ' remaining' : '');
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
  return `<section class="panel support-panel"${tucked ? ' hidden' : ''}><h2><span data-support-title>Your support</span><span class="support-free" data-available></span></h2><form class="form" id="support-form" data-proposal-id="${e(id)}" data-current="${e(d.accountStakeRaw ?? '')}" data-status="${e(d.data?.status ?? '')}" data-projection="${e(JSON.stringify({display:d.display,convictionParameters:d.convictionParameters,data:d.data,tokens:d.tokens}))}" data-total="${e(d.data?.stakedTokens ?? '')}" data-decimals="${e(d.tokens?.support?.decimals ?? '')}" data-symbol="${symbol}"><button type="button" class="btn btn-quiet" data-retry-support hidden>Try again</button><label data-move-picker hidden>Move support from<select name="moveSource"></select></label><div class="support-input"><input name="amount" inputmode="decimal" aria-label="Your support amount" autocomplete="off" required disabled><span>${symbol}</span></div><input type="range" name="slider" min="0" max="10000" value="0" aria-label="Your support" disabled><div class="support-bounds"><span>0</span><button type="button" data-max disabled aria-label="Use the most you can"><span data-support-max></span><span data-support-max-unit></span></button></div><p class="support-error" data-support-error role="status" hidden></p><div class="support-rows" data-support-change></div><p class="note support-estimate" data-support-estimate hidden></p><button class="btn btn-primary" type="submit" disabled>Support</button><button type="button" class="btn btn-quiet" data-remove hidden>Withdraw all support</button><button type="button" class="btn btn-primary" data-connect hidden>Connect wallet</button><button type="button" class="btn btn-quiet" data-use-free hidden>Use free ${symbol} instead</button><p class="note" data-support-note></p>${supportWikiLink()}</form><div id="support-result"></div></section>`;
}
const cancelTitle = 'Cancel proposal';
const cancelCopy = "Your proposal closes and can't get more support. Your collateral is released. Supporters can withdraw their support afterwards.";
const cancelUnavailable = 'Only the wallet that submitted an open proposal can cancel it.';

async function detail(id, supplied, request) {
  let d; try { d = await api("proposals/" + encodeURIComponent(id) + (walletConnected ? `?account=${encodeURIComponent(account)}` : "")); } catch { const known = list.find(row => row.id === id)?.title; return `${journeyCrumbs}<div class="d-head journey-head"><div class="d-title"><div class="line1"><span class="meta">Proposal #${e(id)}</span></div><h1>${known ? e(known) : `Proposal #${e(id)}: details unavailable`}</h1>${known ? '' : "<p>This proposal can't be read on this DAO.</p>"}</div></div><div class="d-grid journey-grid"><div class="col">${card('Support', `<div class="cv-display unread"><div class="status-top"><span class="pct">–</span><span class="of">Support figures unavailable</span></div><div class="cv-track"></div><div class="cv-scale"><span>0%</span><span>6%</span></div></div>${journeyStats(null,'not available')}${supportWikiLink()}`)}</div><aside class="rail"><section class="panel support-panel"><h2>Your support</h2><button type="button" class="btn btn-primary" data-retry-proposal>Try again</button></section></aside></div>`; }
  const p = d.data;
  if (p.reservedAbstain) {
    if (id !== '1') return `<nav class="crumbs"><a href="#/">Proposals</a></nav><h1>Abstain unavailable</h1><p>This reserved option is not supported on this deployment.</p>`;
    return `${journeyCrumbs}<div class="d-head journey-head abstain-heading"><div class="d-title"><div class="line1">${journeyPill('Always open')}<span class="meta">Not a proposal</span></div><h1>Abstain</h1></div></div><div class="d-grid journey-grid"><div class="col">${card("Abstain", `${abstainMeter(d)}${journeyStats(d)}${network === 'deployment' ? '' : supportWikiLink()}`)}</div><aside class="rail">${request ? requestActionControl(request, d.tokens?.support?.symbol) : signingAllowed ? supportControl({...d,id}) : ''}<section class="journey-where" data-journey-where></section></aside></div>`;
  }
  const link = proposalLink(d.metadata?.link || list.find(row => row.id === id)?.link);
  const postId = linkedPostId(link);
  const discussion = await linkedDiscussion('proposal', id, supplied, postId);
  const success = creationReceipt?.proposalId === id ? `<section role="status" class="proposal-success"><strong>Proposal created</strong><span>Confirmed by your wallet network</span><a download="${e(creationReceipt.hash)}.json" href="data:application/json,${encodeURIComponent(JSON.stringify(creationReceipt))}">Transaction receipt</a></section>` : '';
  const isSignal = signaling(p);
  const requested = formatAmount(p.requestedAmount, d.tokens?.requested).text;
  const [label, state] = proposalStatus(p, d, p.status);
  const status = {label:label || 'Unavailable', tone:{Cancelled:'t-rose', Executed:'t-green', Challenged:'t-amber', Paused:'t-amber'}[state]};
  const closed = ['Cancelled','Executed'].includes(p.status);
  const disputeOutcome = {
    Accepted:'Dispute resolved: the proposal was rejected.',
    Rejected:'Dispute resolved: the proposal stands.',
    Voided:'Dispute voided: the proposal stands.',
  }[d.court?.challengeState];
  const summary = proposalStatusCard(d, isSignal, state, requested, closed ? disputeOutcome : undefined);
  const canCarry = !request && signingAllowed && d.display?.outcome === 'passed' && p.status === 'Active' && !isSignal;
  const carry = canCarry ? `<section class="panel carry-panel"><h2>Carry it out</h2><p class="note">Carrying it out pays ${e(requested)} to the ${p.beneficiary === p.submitter ? 'proposer' : 'beneficiary'}.</p><form id="execute-form"><button class="btn btn-primary" type="submit" form="execute-form">Carry it out</button></form><div id="execute-result" role="status"></div>${network === 'deployment' && walletConnected ? '<button type="button" class="support-toggle" data-change-support aria-expanded="false">Change your support</button>' : ''}</section>` : '';
  const cancelRequest = request?.action === 'conviction.cancel';
  const canCancel = (!request || cancelRequest) && location.hash === `#/proposal/${id}` &&
    signingAllowed && walletConnected && BigInt(id) !== 1n && p.status === 'Active' &&
    p.submitter?.toLowerCase() === account.toLowerCase();
  const canWithdraw = walletConnected && wholeAmount(d.accountStakeRaw) && BigInt(d.accountStakeRaw) > 0n;
  const control = request ? requestActionControl(request, d.tokens?.support?.symbol)
    : signingAllowed && !d.creationOnly && (!closed || canWithdraw) ? supportControl({...d,id}, canCarry) : '';
  const cancel = canCancel || cancelRequest ? `<section class="panel cancel-panel" id="cancel-result" hidden><div id="cancel-preview"></div><button type="button" class="text-action" data-keep-proposal>Keep proposal</button></section>` : '';
  const dispute = d.court?.challengeState === 'Waiting' ? 'Waiting for the proposer to respond.' : !closed && disputeOutcome;
  const action = d.court?.challengeState === 'Disputed' ? `<a class="textlink" href="#/case/${e(id)}">View dispute</a>`
    : (signingAllowed || network === 'offline') && p.status === 'Active' && d.court?.challengeState === 'Unchallenged' ? `<a class="textlink" href="#/challenge/${e(id)}">Challenge</a>` : dispute ? e(dispute) : '';
  const side = summary + carry + control + cancel + '<section class="journey-where" data-journey-where></section>' + (action ? `<p>${action}</p>` : '');
  if (!d.metadata?.title && !list.length) list = (await api('proposals').catch(() => null))?.rows || [];
  const title = d.metadata?.title || titleFor(id);
  const fallback = {title, author:d.creator || p.submitter, createdAt:postDate(d.metadata?.createdAt), body:`Proposal #${id}`};
  let body = '';
  if (link) {
    const url = new URL(link);
    if (postId && discussion?.rows?.[0]?.id === postId) {
      body = `<p><a href="${e(forumIdHref(postId))}">Proposal source</a></p>`;
    } else if (!/^#\/forum\/post(?:\/|$)/i.test(url.hash) && !privateProposalHost(url.hostname)) {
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
          : moveSource ? 'Two wallet confirmations: lower support there, then add it here.'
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
      if (maximum !== undefined) { maxLabel.textContent = pretty(maximum); maxLabel.title = `${decimal(maximum)} ${symbol}`; maxUnit.textContent = moveSource ? ' there' : ' free'; }
      freeButton.hidden = !moveSource;
    };
    removeButton.onclick = () => { if (moveSource) freeButton.click(); number.value = '0'; update(); if (closedStatus) form.requestSubmit(); };
    form.querySelector('[data-retry-support]').onclick = () => render();
    form.querySelector('[data-connect]').onclick = () => document.querySelector('#wallet-connect')?.click();
    number.addEventListener('input',update);
    slider.addEventListener('input',() => { if (maximum === undefined) return; number.value = decimal(maximum * BigInt(slider.value) / 10000n); update(); });
    form.querySelector('[data-max]').onclick = () => { if (maximum === undefined) return; number.value = decimal(maximum); update(); };
    const toggle = main.querySelector('[data-change-support]');
    if (toggle) toggle.onclick = () => { const panel = form.closest('.panel'); panel.hidden = !panel.hidden; toggle.setAttribute('aria-expanded', String(!panel.hidden)); if (!panel.hidden) number.focus(); };
    if (walletConnected && unit && /^\d+$/.test(currentText)) {
      current = BigInt(currentText); number.value = decimal(current); if (closedStatus) { removeButton.textContent = `Withdraw ${amountText(current)}`; removeButton.className = 'btn btn-primary'; } availableLabel.textContent = 'Reading your balance'; update();
      const actor = account;
      api('support-summary?account=' + encodeURIComponent(actor)).then(summary => {
        if (!form.isConnected || actor !== account) return;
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
      }).catch(() => { if (form.isConnected) { availableLabel.textContent = ''; noteLine.textContent = 'Your balance could not be read.'; form.querySelector('[data-retry-support]').hidden = false; } });
    } else { form.querySelector('[data-connect]').hidden = walletConnected; noteLine.textContent = walletConnected ? 'Your support could not be read. Reload to try again.' : ''; }
    form.addEventListener("submit", async ev => {
      ev.preventDefault(); const version = ++revision; const actor = account; output.textContent = "Checking details…";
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
            if (sourceNow && /^\d+$/.test(String(sourceNow.stakeRaw))) { const row=document.createElement('div'), name=document.createElement('span'), value=document.createElement('b'); name.textContent='Your support for ' + titleFor(sourceId); value.textContent=`${pretty(BigInt(sourceNow.stakeRaw))}, done`; row.append(name,value); box.append(row); }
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
          for (const [label,before,after] of [['Your support for ' + titleFor(sourceId),BigInt(source.stakeRaw),BigInt(source.stakeRaw) - selected],['Your support for this proposal',current,current + selected],...(/^\d+$/.test(form.dataset.total) ? [['All support behind this proposal',BigInt(form.dataset.total),BigInt(form.dataset.total) + selected]] : []),...(summaryObservation ? [['Free to use elsewhere',available,available]] : [])]) { const row = document.createElement('div'), name = document.createElement('span'), value = document.createElement('b'); name.textContent = label; value.textContent = before === after ? `${pretty(before)}, unchanged` : `${pretty(before)} → ${pretty(after)}`; row.append(name,value); box.append(row); }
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
              const row = document.createElement('div'), name = document.createElement('span'), value = document.createElement('b');
              name.textContent = label; value.textContent = `${compact(left)} → ${compact(right)} ${symbol}`; row.append(name, value); box.append(row);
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
  const voteBody = network === 'deployment' && !signingAllowed ? '<p>On-chain wallet actions are unavailable for this deployment.</p>' : execute
    ? `${vote.canExecute && row.executionScript ? `<p>This takes one wallet confirmation. It does not use or move your ${e(symbol)}.</p><form class="form" id="decision-execute-form"><input type="hidden" name="script" value="${e(row.executionScript)}"><button class="btn btn-primary">Carry out decision</button></form>` : '<p>This decision cannot be carried out yet. Its short wait may still be running, or what it runs could not be checked.</p>'}<div id="decision-execute-result" role="status"></div>${walletConnected && ownVote ? `<p class="note">${ownVote}</p>` : ''}`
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
        output.replaceChildren();
        await signStep(container, output, result.tx, label, () => container.querySelector('[data-dispute]').click(),
          quote.approvalReady ? [...(clear ? ['Approve fee'] : []), open] : []);
      } catch (error) { if (container.isConnected) output.textContent = displayError(error); }
    });
    const form = container.querySelector('[data-evidence]'); let revision = 0;
    form?.addEventListener('input', () => {revision++; output.replaceChildren();});
    form?.addEventListener('submit', async event => {
      event.preventDefault(); const version = ++revision; output.textContent = 'Checking details…';
      try {
        const kind = container.dataset.challengeKind, id = container.dataset.challengeId;
        const input = {kind,id,account:actor,reference:form.elements.reference.value};
        const result = await api('preview/evidence',input);
        if (!container.isConnected || actor !== account || version !== revision) return;
        output.replaceChildren(); attachSigning(output,result.tx,'Submit evidence',() => form.requestSubmit());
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
  if (['Absent','Yea','Nay'].includes(old)) rows.push(['Your vote',old === 'Yea' ? 'Yes' : old === 'Nay' ? 'No' : 'Not voted',supports ? 'Yes' : 'No']);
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
function keeperStakeForm(group, active, changing) {
  const { standing, minimumStakeRaw, token } = group;
  const minimum = keeperInput(minimumStakeRaw);
  const threshold = BigInt(minimumStakeRaw);
  const current = BigInt(standing.stakeRaw);
  const fmt = raw => formatExactAmount(String(raw), token).text;
  const options = [[minimum, `${minimum} · minimum`]];
  if (changing) {
    const middle = threshold + ((current - threshold) / (2n * 10n ** 18n)) * 10n ** 18n;
    if (middle > threshold && middle < current) options.push([keeperInput(middle), keeperInput(middle)]);
    options.push(['0', 'Withdraw all']);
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
  const warning = form.querySelector('[data-stake-warning]');
  const paint = () => {
    field.style.width = `${Math.max(1, field.value.length)}ch`;
    const raw = keeperRaw(field.value);
    const change = raw === null ? 0n : raw - current;
    const wantExit = raw === 0n && current > 0n;
    const unlocked = deposited > held ? deposited - held : 0n;
    const withdrawal = change < 0n ? (-change < unlocked ? -change : unlocked) : 0n;
    const increases = change > 0n;
    const valid = raw !== null && change !== 0n && (wantExit || raw >= minimum) &&
      change <= balance && (!increases || standing.eligible && group.hiddenVotes === false);
    const label = wantExit ? withdrawal ? `Withdraw ${fmt(withdrawal)}` : 'Withdraw your stake' :
      change < 0n ? `Lower stake to ${fmt(raw)}` : increases ? `Stake ${fmt(change)}` : current ? 'Review stake change' : 'Stake';
    submit.disabled = !valid;
    submit.textContent = label;
    for (const button of form.querySelectorAll('[data-stake-value]')) button.setAttribute('aria-pressed', String(field.value === button.dataset.stakeValue));
    warning.hidden = !wantExit;
    warning.textContent = `Withdrawing ends new draws${held > 0n ? ' and leaves any open rulings due' : ''}.`;
    const rows = wantExit ? [[group.stakingOpen ? 'Back to your wallet now' : 'Back to your wallet when applied', fmt(withdrawal)], ['Held until cases settle', held ? fmt(held) : null]] :
      [['Your Keeper stake after', raw === null ? null : fmt(raw)], increases ? ['Left in your wallet', fmt(balance - change)] : ['Back to your wallet', fmt(withdrawal)]];
    form.querySelector('[data-stake-ledger]').innerHTML = valid ? keeperFacts(rows) : '';
    const message = !valid ? raw === current ? 'Choose a new stake amount.' : change > balance ? 'Your wallet does not have enough tokens.' :
      increases && group.hiddenVotes !== false ? 'Changing Keeper stake is unavailable.' : increases && !standing.eligible ? 'Get verified before increasing your stake.' : `Enter at least ${fmt(minimum)} or withdraw all.` :
      increases ? 'Approve the exact increase, then stake it.' :
      wantExit && held > 0n ? 'Collect any remaining held stake after settlement.' : '';
    form.querySelector('[data-stake-note]').textContent = [message, valid && !group.stakingOpen ? 'The change waits until the draw ends.' : ''].filter(Boolean).join(' ');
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
  const group = await api(actor ? `keeper?account=${encodeURIComponent(actor)}` : 'keeper');
  const { standing, token, hiddenVotes } = group;
  const assignments = actor ? await api(`keeper-cases?account=${encodeURIComponent(actor)}`).catch(() => null) : null;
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
  const status = needsRuling ? (needsRuling.status === 'unavailable' ? ['Cannot rule here', 'rose'] : ['Ruling needed', 'amber']) : staked ? ['Keeper', 'green'] : wait ? ['Stake waiting'] : ['Not a Keeper yet'];
  const canApply = canSign && group.stakingOpen && BigInt(group.waitingChanges) > 0n;
  const queueButton = canApply ? '<button class="btn btn-primary keeper-step-action" type="button" data-keeper-action="apply-waiting">Make the change now</button><div id="keeper-queue-result" role="status"></div>' : '';
  const waitTitle = wait ? staked ? `Your change to ${fmt(pending)}` : `Your stake of ${fmt(pending)}` : 'Waiting stake changes';
  const waitBanner = wait || canApply ? journeyCallout('amber', `${waitTitle} ${group.stakingOpen ? 'can be made now' : 'is waiting'}`,
    group.stakingOpen ? '' :
    BigInt(pending) > BigInt(standing.stakeRaw) ? 'Keep the tokens and allowance available until the draw ends.' :
    `You can still be drawn with ${fmt(standing.stakeRaw)} until the change is made.`, queueButton) : '';
  const collect = canSign && BigInt(standing.collectRaw) > 0n ? `<button class="btn btn-quiet keeper-step-action" type="button" data-keeper-action="collect">Collect ${e(fmt(standing.collectRaw))}</button><div id="keeper-collect-result" role="status"></div>` : '';
  const changing = staked && location.hash === '#/disputes/change-stake';
  const changeForm = canSign && changing ? keeperStakeForm(group, active, true) : '';
  const changeLink = canSign && staked && !changing ? '<a class="keeper-text-link" href="#/disputes/change-stake">Change your stake</a>' : '';
  const blocked = hiddenVotes !== false ? journeyCallout('rose', 'Keeper stake is unavailable', hiddenVotes === true ? 'Cases here use hidden rulings you cannot cast from this app.' : 'Try again to check whether cases use hidden rulings.') : '';
  const noWallet = !actor ? '<button class="btn btn-primary keeper-step-action" type="button" data-keeper-connect>Connect wallet</button>' : '';
  const stakeForm = !staked && eligible && !wait && hiddenVotes === false && canSign ? keeperStakeForm(group, active, false) : '';
  const deadline = needsRuling && keeperDate(needsRuling.deadline);
  const caseButton = active && ['ruling-needed', 'unavailable', 'appeal', 'ready-to-settle', 'ruled'].includes(active.status) ?
    `<a class="btn btn-primary keeper-step-action" href="${keeperCaseHref(active)}">Open ${e(keeperCaseName(active))}</a>` : '';
  const nextStep = needsRuling
    ? `${needsRuling.status === 'unavailable' ? 'Check' : 'Read the evidence and rule on'} ${keeperCaseName(needsRuling)}`
    : active?.status === 'ready-to-settle' ? `Settle ${keeperCaseName(active)}`
    : active?.status === 'appeal' ? `Follow the appeal window for ${keeperCaseName(active)}`
    : active?.status === 'ruled' ? `Wait for voting to close on ${keeperCaseName(active)}`
    : active ? `Wait for voting to open on ${keeperCaseName(active)}`
    : assignments?.coverage === 'partial' || !assignments ? 'Check your cases for assignments'
    : 'Wait to be drawn for a case';
  const duties = staked ? `<ol class="keeper-steps">${keeperStep(null, 'current', nextStep, '', deadline ? `Voting can close by ${deadline}` : '', caseButton)}</ol>${changeForm}` :
    `<ol class="keeper-steps">
      ${keeperStep(1, eligible ? 'done' : 'current', eligible ? 'You are a verified member' : 'Become a verified member', '', '', actor && !eligible ? `<a class="keeper-text-link" href="#/u/${e(actor)}/attest">Get verified</a>` : noWallet)}
      ${keeperStep(2, eligible ? 'current' : 'ahead', `Stake ${token.symbol}`, '', '', stakeForm)}
      ${keeperStep(3, 'ahead', 'Wait to be drawn for a case', '', '')}
      ${keeperStep(4, 'ahead', 'Read the evidence and rule', '', '')}
    </ol>${stakeForm || wait ? '' : keeperLoss(held)}`;
  return `<aside id="keeper-standing" class="keeper-journey keeper-rail" aria-labelledby="keeper-standing-title">
    <section class="panel"><h2 id="keeper-standing-title">Your Keeper standing</h2>
      <div class="keeper-status">${keeperPill(...status)}<span>Minimum stake ${e(minimum)}</span></div>
      ${standing ? keeperFacts([['Verified member', eligible ? 'Yes' : 'Not yet'], ['Keeper stake', fmt(standing.stakeRaw)], ['Held on cases', fmt(standing.heldRaw)]]) : '<p>Connect a wallet to see your standing.</p>'}
      ${wholeAmount(group.totalStakedRaw) ? keeperFacts([['Staked by Keepers',fmt(group.totalStakedRaw)]]) : ''}
      ${collect}${actor ? `<div class="keeper-standing-links"><a class="keeper-text-link" href="#/disputes/your-cases">View your cases</a>${changeLink}</div>` : ''}
      ${keeperWikiLink()}
    </section>
    <section class="panel" aria-label="Keeper duties">${waitBanner}${blocked}${duties}</section>
  </aside>`;
}
const keeperRuling = (choice, kind) => {
  const subject = kind === 'votes' ? 'decision' : 'proposal';
  return { '2': `The ${subject} stands`, '1': `The ${subject} is cancelled`, '0': 'Refuse to rule' }[choice];
};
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
  const needed = rows.filter(row => row.status === 'ruling-needed');
  const list = rows.map(row => {
    const { result, ruling } = row.keeper;
    const holding = fmt(BigInt(row.keeper.heldPerSeatRaw) * BigInt(row.seats.length));
    const deadline = keeperDate(row.deadline);
    const final = ruling?.tied ? 'The rulings were tied.' : ruling ? `${keeperRuling(ruling.choice, row.kind)}.` : '';
    const own = row.seats.find(seat => seat.voted);
    const [label, tone] = keeperCaseStatuses[row.status] || keeperCaseStatuses.waiting;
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
    const detail = row.status === 'ruling-needed' && deadline ? `Voting can close by ${deadline}` :
      row.status === 'appeal' && deadline ? `Appeal window ends ${deadline}` : label;
    const resultTone = row.status === 'settled' && result ? BigInt(result.returnedRaw) > 0n ? 'green' : 'rose' : tone;
    const link = `<a class="${row.status === 'ruling-needed' ? 'btn btn-primary keeper-step-action' : 'keeper-text-link'}" href="${keeperCaseHref(row)}">${row.status === 'ready-to-settle' ? 'Settle' : 'Open'} ${e(keeperCaseName(row))}</a>`;
    const subject = row.kind === 'votes' ? 'decision' : 'proposal';
    return `<li class="keeper-step t-${resultTone}" data-state="${row.status === 'ruling-needed' ? 'current' : 'ahead'}"><span class="keeper-step-number" aria-hidden="true">${e(row.keeper.coreId)}</span><div><h2>${e(keeperCaseName(row))} · Should ${e(row.title ? `“${row.title}”` : `${subject} #${row.id}`)} stand?</h2>${notes[row.status] ? `<p>${e(notes[row.status])}</p>` : ''}<small>${e(detail)}</small>${link}</div></li>`;
  });
  return `<div class="keeper-journey">${crumbs}<div class="keeper-status">${keeperPill(...(needed.length ? keeperCaseStatuses['ruling-needed'] : ['Your cases', 'neutral']))}</div><header><h1>Your cases</h1></header>
  <div class="keeper-columns"><section class="keeper-roster"><ol class="keeper-steps keeper-inbox">${list.join('')}</ol>${list.length ? '' : '<p>No cases were found on this page.</p>'}${data.coverage === 'partial' ? '<p class="note">Some cases could not be checked. Try again to refresh this page.</p>' : ''}
  ${page > 1 || data.hasNext ? `<nav class="keeper-pages" aria-label="Your cases pages">${page > 1 ? `<a href="#/disputes/your-cases/${page - 1}">Previous</a>` : ''}<span>Page ${page}</span>${data.hasNext ? `<a href="#/disputes/your-cases/${page + 1}">Next</a>` : ''}</nav>` : ''}</section>
  <aside class="keeper-rail"><section><h2>Your Keeper standing</h2>${keeperFacts([['Verified member', standing.eligible ? 'Yes' : 'Not yet'], ['Keeper stake', fmt(standing.stakeRaw)], ['Held on cases', fmt(standing.heldRaw)], ['Cases to rule on this page', needed.length ? String(needed.length) : null]])}</section>${keeperWikiLink('section')}</aside></div></div>`;
}

async function caseView(id, kind = 'proposals', supplied, evidencePage = false) {
  const connected = walletConnected, actor = connected ? account : '0x0000000000000000000000000000000000000001';
  const [d, j] = await Promise.all([api(`${kind}/${id}`), api(`jury/${kind}/${id}?account=${encodeURIComponent(actor)}`)]);
  const { jury, keeper } = j;
  const isDecision = kind === 'votes';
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
  const deadline = keeperDate(j.timing?.timeThreshold);
  const outcome = keeper?.ruling?.tied ? 'The rulings were tied' : keeper?.ruling ? keeperRuling(keeper.ruling.choice, kind) : '';
  const ownChoice = ruled && owned.every(seat => seat.choice === owned[0].choice) ? keeperRuling(owned[0].choice, kind) : null;
  const caseNumber = keeper ? `Case #${keeper.coreId}` : /^\d+$/.test(d.court.coreDispute || '') ? `Case #${d.court.coreDispute}` : 'Disputes case';
  const decisionTitle = isDecision ? (await readAvailable(`decisions/${id}`))?.title : null;
  const label = d.metadata?.title || d.data?.title || d.title || decisionTitle || (!isDecision ? list.find(row => String(row.id) === String(id))?.title : null) || `${isDecision ? 'Decision' : 'Proposal'} #${id}`;
  const heading = `Should ${label === `Proposal #${id}` || label === `Decision #${id}` ? label : `“${label}”`} stand?`;
  const amount = !isDecision && !signaling(d.data) ? formatAmount(d.data?.requestedAmount, d.tokens?.requested).text : null;
  const request = amount && amount !== 'Unavailable' ? `Proposal #${id} asks for ${amount}.` : `Dispute for ${subject} #${id}.`;
  const missed = 'You stop being a Keeper and your available stake returns to your wallet.';
  const resultLost = result && (result.lossSeats ? Number(result.lossSeats) > 0 : result.lostRaw && BigInt(result.lostRaw) > 0n);
  const callout = settled ? journeyCallout(result ? resultLost ? 'rose' : 'green' : 'neutral', result ? `Settled. ${keeperResultText(result, fmt)}` : 'Case settled', result?.removed ? '' : outcome) :
    ready ? journeyCallout('blue', `${outcome ? outcome + '. ' : ''}This case can now be settled`) :
    phase === 'appeal' ? journeyCallout('blue', `Voting closed${outcome ? ': ' + outcome.toLowerCase() : ''}`, 'The side that lost has only the first half of the window to fund an appeal.') :
    unavailable ? journeyCallout('rose', jury.hiddenVotes ? 'Hidden rulings cannot be cast here' : 'Ruling is currently unavailable', pending.length ? `Missing your ruling costs the held stake. ${missed}` : '') :
    voting && ruled ? journeyCallout('green', ownChoice ? `You ruled: ${ownChoice.toLowerCase()}` : 'You ruled', 'Voting can close once all seats have ruled.') :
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
      const title = role === 'the challenger' ? 'Challenge evidence' : role === 'the proposer' ? 'Proposer evidence' : 'Evidence link';
      return [{ href, title, by: sender ? `From ${role || walletShort(sender)}` : '', external: true }];
    });
    const evidence = [{ href: proposalHref, title: `${isDecision ? 'Decision' : 'Proposal'} #${id}: ${label}` }, ...evidenceItems];
    const evidenceRows = evidence.map(({ href, title, by, external }) =>
      `<li><a class="textlink" href="${e(href)}"${external ? ' rel="noopener noreferrer" target="_blank"' : ''}>${e(title)}${external ? ' ↗' : ''}</a>${by ? `<p class="note">${e(by)}</p>` : ''}</li>`).join('');
    return `<section class="case-evidence-page"><a class="textlink" href="${caseHref}">Back to dispute</a><h1>Evidence</h1><p class="note">${e(caseNumber)}</p>${j.evidence?.status === 'unavailable' ? '<p class="note">Evidence links are unavailable. Reload to try again.</p>' : ''}<ul>${evidenceRows}</ul>${keeperWikiLink()}</section>`;
  }
  const facts = voting && (ruled || !canRule) && !jury.hiddenVotes && jury.votesCast != null ?
    keeperFacts([['Rulings cast so far', `${jury.votesCast} of ${jury.totalSeats} seats`]]) : '';
  const options = [['submitter', '2'], ['challenger', '1'], ['refuse', '0']];
  const caseFacts = keeperFacts([['Held for your seat',pending.length ? held : null],['Voting can close by',canRule ? deadline : null]]);
  const ballot = `<form id="ballot-form" class="form" data-keeper-ballot="${e(JSON.stringify({ caseNumber, held, seats: pending.length, totalSeats: jury.totalSeats, deadline, kind, jury }))}"><fieldset class="ballot-choices"><legend class="keeper-screen-reader">Choose your ruling</legend>${options.map(([value, choice], i) => `<label><input type="radio" name="choice" value="${value}" ${i === 0 ? 'required' : ''}><span>${keeperRuling(choice, kind)}</span></label>`).join('')}</fieldset><label>Reason<textarea name="justification" maxlength="500" required></textarea></label>${caseFacts}${facts}<button class="btn btn-primary" type="submit">Cast ruling</button><p class="note">Your ruling and reason are public and final.</p></form><div id="ballot-result" role="status"></div>`;
  const votes = keeper?.tally && !jury.hiddenVotes ? `<ul class="keeper-tally">${options.map(([value, choice]) => `<li>${keeperRuling(choice, kind)} · ${e(keeper.tally[value])}</li>`).join('')}</ul>` : '';
  const resultFacts = result ? keeperFacts([['Held for your seats, released', BigInt(result.returnedRaw) > 0n ? fmt(result.returnedRaw) : null],
    ['Held for your seats, lost', resultLost ? fmt(result.lostRaw) : null], ['Share added to Keeper stake', fmt(result.stakeShareRaw)],
    ['Share paid to wallet', fmt(result.walletShareRaw)], ['Case fee paid to wallet', fmt(result.feeRaw)], ['Your Keeper stake now', currentAmount]]) : '';
  const reasons = (keeper?.reasons || []).map(reason => `<p class="keeper-public-reason">${e(reason)}</p>`).join('');
  const cardTitle = settled ? (owned.length ? 'Your result' : 'Result') : ready ? 'Settle this case' : phase === 'appeal' ? `Rulings · ${jury.totalSeats} seats` : owned.length ? `Your ruling · ${owned.length} ${owned.length === 1 ? 'seat' : 'seats'}` : 'Rulings';
  const actionPanel = canSign && !isDecision ? '<div id="case-actions-panel" hidden><h2 class="keeper-screen-reader">Disputes actions</h2><div id="case-actions"><div id="case-actions-controls"></div><div id="case-actions-result" role="status"></div></div></div>' : '';
  const resultReason = result?.removed ? 'You missed a ruling.' :
    resultLost ? (result.lossSeats === owned.length ? 'You ruled against the final result.' : 'Some of your seats ruled against the final result.') :
    ownChoice || outcome;
  const rulingCard = settled ? `<p>${e(resultReason)}</p>${resultFacts}${actionPanel}` :
    ready ? `<p>Anyone can settle to release all ${e(jury.totalSeats)} seats and distribute rewards.</p>${facts}${actionPanel}` :
    phase === 'appeal' ? `${votes}${reasons}${facts}${actionPanel}` :
    unavailable ? facts :
    canRule ? ballot + actionPanel : `${reasons}${facts}${votes}${actionPanel}`;
  const panelData = { caseNumber, held, seats: jury.totalSeats, outcome };
  const discussion = await linkedDiscussion(isDecision ? 'decision-case' : 'case', id, supplied);
  const caseStatus = disputeStatusLine(phase, settled ? 'Resolved' : d.court.state);
  const side = statusCard(caseStatus + `<span class="note">${e(caseNumber)} · Round ${(BigInt(jury.roundId) + 1n).toString()}</span><a class="textlink" href="${caseHref}/evidence">Evidence</a>`) +
    `<div class="keeper-journey keeper-case" data-keeper-case="${e(JSON.stringify(panelData))}"><section class="keeper-roster keeper-ruling"><h2>${e(cardTitle)}</h2>${canRule ? '' : caseFacts}${rulingCard}${!canRule && !settled && !ready ? callout : ''}</section></div>`;
  return itemView('disputes', {title:heading, body:request, author:d.court.challenger, createdAt:d.challengeOpenedAt && Date.parse(d.challengeOpenedAt)}, discussion, {side});
}

function keeperLedger(output, tx, review, rows, prose) {
  if (tx?._signingContext) {
    tx._signingContext.keeperReview = review;
    tx._signingContext.panelTitle = review.title;
  }
  output.replaceChildren();
  if (rows.some(([, value]) => value != null)) {
    const ledger = document.createElement('div'); ledger.className = 'support-preview';
    for (const [label, value] of rows) {
      if (value == null) continue;
      const row = document.createElement('div'), key = document.createElement('span'), amount = document.createElement('b');
      key.textContent = label; amount.textContent = value; row.append(key, amount); ledger.append(row);
    }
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
          ['Held for your seats', terms.held ? `${terms.held}, stays held` : null], ['Voting can close by', terms.deadline]],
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
        const collect = action === 'collect';
        const label = collect ? `Collect ${fmt(result.collectRaw)}` : 'Make the change now';
        const wallet = BigInt(group.standing.balanceRaw);
        const rows = collect
          ? [['In your wallet', `${fmt(wallet)} → ${fmt(wallet + BigInt(result.collectRaw))}`], ['Available to collect', `${fmt(result.collectRaw)} → ${fmt(0n)}`]]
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
        : await api('preview/stake', { account: actor, target });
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
      const note = increase ? `Amounts are in ${current.token.symbol}. Staked ${current.token.symbol} leaves your wallet until you withdraw it. If a draw is under way, your stake is added when the draw ends.` :
        `Amounts are in ${current.token.symbol}. If a draw is under way, the change waits. Your previous stake stays in place until the change is applied.`;
      keeperLedger(output, result.tx, review, rows, note);
      await signStep(form, output, result.tx, approval ? clear ? `Clear the existing ${current.token.symbol} allowance` : allowLabel : actionLabel,
        () => form.requestSubmit(), approval ? [...(clear ? [allowLabel] : []), actionLabel] : []);
    } catch (err) { if (live()) output.textContent = displayError(err); }
  });
}
async function wireKeeperCase(id, kind = 'proposals', current = () => true) {
  if (!current()) return;
  wireBallot(id);
  if (kind === 'proposals') await wireCaseActions(id);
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
      'settle-rewards':'Settle case', 'deliver-ruling':'Deliver Disputes ruling', 'resolve':'Resolve Agreement challenge' };
    controls.replaceChildren();
    if (!quote.actions.length) return;
    wrapper.hidden = false;
    const heading = wrapper.querySelector('h2');
    if (heading) heading.textContent = quote.actions.length === 1 ? labels[quote.actions[0]] : 'Disputes actions';
    for (const action of quote.actions) {
      const button = document.createElement('button'); button.type = 'button'; button.className = action === 'settle-rewards' ? 'btn btn-primary' : 'btn btn-quiet'; button.textContent = labels[action];
      button.onclick = async () => {
        button.disabled = true; output.textContent = 'Checking the case…';
        try {
          const current = await api(`case-actions/${encodeURIComponent(id)}?account=${encodeURIComponent(actor)}`);
          if (!controls.isConnected || actor !== account || !current.actions.includes(action)) throw Error('The case changed. Refresh and try again.');
          const result = await api('preview/case-action', {id,account:actor,action});
          if (!controls.isConnected || actor !== account) return;
          const settle = action === 'settle-rewards';
          const terms = JSON.parse(wrapper.closest('[data-keeper-case]').dataset.keeperCase);
          if (settle) keeperLedger(output, result.tx, { title: `Settle ${terms.caseNumber}`, heading: terms.outcome ? `${terms.caseNumber} · ${terms.outcome.toLowerCase()}` : terms.caseNumber, confirm: 'Settle case' },
            [['Held for your seats before settling', terms.held], ['Seats settled in this step', terms.seats ? `All ${terms.seats}` : null]],
            'Settling releases what is held for the seats. Anyone can settle. If someone else settles first, you still receive your share.');
          else output.replaceChildren();
          attachSigning(output,result.tx,settle ? `Settle ${terms.caseNumber}` : labels[result.action],() => button.click(), async () => {
            await validateAppealPreview(hash => api(`case-actions/${encodeURIComponent(id)}?account=${encodeURIComponent(actor)}&blockHash=${encodeURIComponent(hash)}`), result, provider);
          });
        } catch (err) { if (output.isConnected) output.textContent = displayError(err); }
        finally { if (button.isConnected) button.disabled = false; }
      };
      controls.append(button);
    }
  } catch (err) { if (controls.isConnected) { wrapper.hidden = false; controls.textContent = displayError(err); } }
}
const identityDrafts = new Map();

async function wireIdentityFlow(address) {
  const mount = document.querySelector('#identity-flow');
  if (!mount || !signingAllowed) return;
  if (!walletConnected) { mount.textContent = 'Connect a wallet to see available identity actions.'; return; }
  const actor = account, draftKey = `${actor.toLowerCase()}:${address.toLowerCase()}`;
  const draft = identityDrafts.get(draftKey) || {statement:'', link:''};
  identityDrafts.set(draftKey, draft);
  const quotePath = `identity-flow?account=${encodeURIComponent(actor)}&member=${encodeURIComponent(address)}`;
  try {
    const quote = await api(quotePath);
    if (!mount.isConnected || actor !== account) return;
    if (!quote || !/^0x[0-9a-f]{40}$/i.test(quote.account || '') || !/^0x[0-9a-f]{40}$/i.test(quote.member || '') || !/^\d+$/.test(String(quote.timestamp ?? ''))) throw Error('Could not check identity details');
    const actions = identityActions(quote), fmt = raw => formatExactAmount(raw, quote.token).text;
    const evidenceNeeded = actions.some(action => action.evidence);
    const feeAction = actions.some(item => ['challenge-application','defend-member'].includes(item.action));
    const shortfall = BigInt(quote.feeCost) > BigInt(quote.feeBalance) ? BigInt(quote.feeCost) - BigInt(quote.feeBalance) : 0n;
    const responseDate = identityDate(quote.memberChallenge?.responseDeadline);
    const memberNotice = quote.memberChallenge ? `<p class="notice">Membership challenge${quote.memberChallenge.status === 1 ? (responseDate ? ` · Response due ${e(responseDate)}` : '') : ' · In Disputes'}</p>` : '';
    const actionButtons = actions.map(item => `<button class="btn btn-primary" type="submit" data-action="${e(item.action)}">${e(item.label)}</button>${item.deadline ? `<p class="note">Respond by ${e(identityDate(item.deadline) || 'the deadline')}.</p>` : ''}`).join('');
    const paymentAction = actions.find(item => item.action === 'apply' || /^(challenge|defend)-/.test(item.action));
    const deposit = paymentAction?.action === 'apply' ? quote.applicationBond : paymentAction?.action.startsWith('challenge-') ? quote.challengeBond : quote.responseBond;
    const due = BigInt(deposit) > BigInt(quote.available) ? BigInt(deposit) - BigInt(quote.available) : 0n;
    const quoteRows = [['Your available deposit', fmt(quote.available)], ...(paymentAction ? [['Required deposit', fmt(deposit)], ['You will pay', fmt(String(due + (feeAction ? shortfall : 0n)))]] : [])].filter(([, value]) => value !== 'Unavailable');
    const rules = fields([['Challenge deposit', fmt(quote.challengeBond)], ['Defense deposit', fmt(quote.responseBond)], ['Challenge period', formatDuration(quote.challengeDuration)], ['Response period', formatDuration(quote.responseDuration)]]);
    mount.innerHTML = `${memberNotice}<div class="rec">${quoteRows.map(([label,value]) => `<div><span>${e(label)}</span><b>${e(value)}</b></div>`).join('')}</div><details><summary>How verification works</summary>${rules}</details>${feeAction ? `<p class="note">Shared Disputes fee pool: ${e(fmt(quote.feeBalance))} of ${e(fmt(quote.feeCost))} needed. Funding is shared and non-refundable.</p>${shortfall ? `<p class="notice">Your payment includes ${e(fmt(String(shortfall)))} for the shared fee.</p>` : ''}` : ''}${actions.length ? `<form class="form" id="identity-action">${evidenceNeeded ? `<label>Statement <textarea name="statement" maxlength="500" rows="3" placeholder="Explain your application or challenge"></textarea></label><label>Evidence link <input name="link" type="url" maxlength="512" placeholder="https://…"></label><p class="note">Provide a statement or link. Save a copy of your evidence. The public record identifies the evidence you provided.</p><span id="identity-evidence-hash" hidden></span>` : ''}<div class="actions">${actionButtons}</div></form>` : '<p class="note">No identity action is available for this wallet right now.</p>'}<div id="identity-result" role="status"></div>`;
    const form = mount.querySelector('form'), output = mount.querySelector('#identity-result');
    if (!form) return quote;
    let revision = 0;
    if (evidenceNeeded) {
      form.elements.statement.value = draft.statement; form.elements.link.value = draft.link;
      const updateEvidence = async () => {
        draft.statement = form.elements.statement.value; draft.link = form.elements.link.value;
        const hash = mount.querySelector('#identity-evidence-hash');
        const version = ++revision; output.replaceChildren();
        if (!draft.statement.trim() && !draft.link.trim()) { hash.textContent = 'Enter a statement or link'; return; }
        const digest = await evidenceDigest(draft.statement.trim(), draft.link.trim());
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
        const statement = draft.statement.trim(), link = draft.link.trim();
        const evidenceError = chosen.evidence && identityEvidenceRefusal(statement, link);
        if (evidenceError) throw Error(evidenceError);
        const q = await api(quotePath);
        if (!identityActions(q).some(item => item.action === chosen.action && item.id === chosen.id)) throw Error('The identity state changed. Refresh the profile before preparing this action.');
        const bond = chosen.action === 'apply' ? BigInt(q.applicationBond) : chosen.action.startsWith('challenge-') ? BigInt(q.challengeBond) : chosen.action.startsWith('defend-') ? BigInt(q.responseBond) : 0n;
        const need = bond > BigInt(q.available) ? bond - BigInt(q.available) : 0n;
        const lock = identityLockAmount(chosen.action, q), lockLabel = lock && identityLockLabel(fmt(lock));
        const input = {account:actor, action:chosen.action};
        let label = chosen.label;
        if (need > 0n) {
          if (BigInt(q.allowance) < need) { input.action = 'approve'; input.amount = BigInt(q.allowance) ? '0' : String(need); input.fundingAmount = String(need); label = input.amount === '0' ? 'Clear the existing identity deposit allowance' : `Approve ${fmt(String(need))}`; }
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
        const result = await api('preview/identity', input);
        if (!mount.isConnected || revision !== version || actor !== account) return;
        const select = record => ({
          eligible: identityActions(record).some(item => item.action === chosen.action && item.id === chosen.id),
          token:record.token, available:record.available, balance:record.balance, allowance:record.allowance,
          ...(chosen.action === 'apply' ? {applicationBond:record.applicationBond, lock:identityLockAmount('apply', record)} : {}),
          ...(chosen.action.startsWith('challenge-') ? {challengeBond:record.challengeBond} : {}),
          ...(chosen.action.startsWith('defend-') ? {responseBond:record.responseBond} : {}),
          ...(feeAction ? {feeCost:record.feeCost,feeBalance:record.feeBalance} : {})
        });
        result.tx._signingContext.observation = {path:quotePath,value:select(q),select};
        // A checked plan names the permission step from its own calls. Elsewhere it is listed as an upcoming step.
        output.replaceChildren();
        if (lock) { const note = document.createElement('p'); note.className = 'note'; note.textContent = identityLockNote; output.append(note); }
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
        }, input.action === chosen.action ? [] : [...(input.action === 'approve' ? [...(input.amount === '0' ? ['Approve deposit'] : []), 'Deposit tokens'] : []), ...(lock && input.action !== 'approve-manager' && result.tx.deployment !== 'test-dao' ? [lockLabel] : []), chosen.label], chosen.action === 'apply' && input.action !== 'apply' ? {kind:'identity.apply',evidenceHash:await evidenceDigest(statement,link)} : undefined);
      } catch (err) {
        if (!mount.isConnected || revision !== version) return;
        output.textContent = err instanceof TypeError || err instanceof ReferenceError ? 'Could not prepare this identity action. Try again.' : displayError(err);
        if (err?.code === 'plan-unavailable' && ev.submitter?.isConnected) {
          const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Retry'; retry.onclick = () => form.requestSubmit(ev.submitter); output.append(' ', retry);
        }
      }
    };
    return quote;
  } catch (err) {
    if (mount.isConnected) {
      mount.replaceChildren(); const result = document.createElement('div'); result.id = 'identity-result'; result.textContent = `Could not load identity actions. ${displayError(err)} `;
      const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Retry'; retry.onclick = () => wireIdentityFlow(address); result.append(retry); mount.append(result);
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
    const type = row.proposalId === '1' ? 'Conviction' : signaling(d?.data) ? 'Signaling proposal' : 'Funding proposal';
    const author = row.proposalId === '1' || !d ? '' : postAuthor(await namedAuthor(d.creator || d.data?.submitter), forumActor(), e, {link:true});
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
  const head = heading(readOnly ? 'Participation' : 'My activity', readOnly ? `Read-only activity for ${subject}` : 'What needs you, what you hold, and everything you are part of.');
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
  const decisionRows = decisionActions.map(row => `<div class="activity-action"><span class="activity-icon decision" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2"></rect><path d="m8 12 3 3 5-6"></path></svg></span><div><b>${row.title ? `Decision #${e(row.id)} · ${e(row.title)}` : `Decision #${e(row.id)}`}</b><p>Your vote is needed</p></div><div class="activity-status"><b>Vote needed</b></div><a class="btn btn-primary" href="#/decisions/${e(row.id)}">Vote</a></div>`).join('');
  const actionRows = actions.map(({row, detail}) => {
    const caseId = detail?.court?.coreDispute;
    const round = /^\d+$/.test(String(row.roundId ?? '')) ? (BigInt(row.roundId) + 1n).toString() : null;
    const title = `Review ${/^\d+$/.test(String(caseId ?? '')) ? `case #${caseId}` : 'case'}${round ? ` · Round ${round}` : ''}`;
    return `<div class="activity-action"><span class="activity-icon case" aria-hidden="true"><svg class="icon"><use href="#i-scale"></use></svg></span><div><b>${e(title)}</b><p>You were drafted as a Keeper</p></div><div class="activity-status"><b>Vote needed</b><p>Cast your vote</p></div><a class="btn btn-primary" href="${e(caseHref(row))}">Review case</a></div>`;
  }).join('');
  const proposed = (Array.isArray(proposalPage?.rows) ? proposalPage.rows : []).filter(row => /^\d+$/.test(String(row.id)));
  const proposalDetails = await Promise.all(proposed.map(row => optional(`proposals/${encodeURIComponent(row.id)}`)));
  const ownProposals = proposed.map((row, i) => ({row, detail: proposalDetails[i]})).filter(({detail}) => detail?.data?.submitter?.toLowerCase() === subject.toLowerCase());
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
  const proposedRows = ownProposals.map(({row, detail}, index) => `<div class="activity-item" data-category="Proposed${supportForId(row.id) ? ' Supporting' : ''}"><a class="activity-tracked" href="#/proposal/${e(row.id)}"><span class="t-blue"><span class="pill">Proposed</span></span><div><b>${e(proposalTitle(row.id,row.title || knownTitle(row.id)))}</b><p>${amount(detail.data.requestedAmount,detail.tokens?.requested) ? `${e(amount(detail.data.requestedAmount,detail.tokens?.requested))} · Common pool` : 'Your proposal'}</p>${supportForId(row.id) ? `<p>${e(amount(supportForId(row.id).stakeRaw,support.token) || '')} of your support</p>${activityProgress(detail)}` : ''}</div><span>${e(detail.data.status || 'Open')}</span><span aria-hidden="true">›</span></a>${canAct && ['Waiting','Disputed'].includes(detail.court?.challengeState) && /^\d+$/.test(String(detail.court.actionId ?? '')) ? `<div class="challenge-actions" data-challenge-kind="proposals" data-challenge-id="${e(row.id)}" data-action-id="${e(detail.court.actionId)}">${detail.court.challengeState === 'Waiting' ? '<button class="btn btn-quiet btn-sm" type="button" data-settle>Settle challenge</button> <button class="btn btn-quiet btn-sm" type="button" data-dispute>Open Dispute</button>' : '<details class="activity-evidence"><summary>Add evidence</summary><form class="form" data-evidence><label>IPFS evidence link<input name="reference" type="url" placeholder="ipfs://…" required></label><button class="btn btn-quiet btn-sm">Add evidence</button></form></details>'}<div role="status" data-challenge-result></div></div>` : ''}</div>`);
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
    return `<div class="activity-item" data-category="Supporting"><a class="activity-tracked" href="#/proposal/${e(item.proposalId)}"><span class="t-blue"><span class="pill">Supporting</span></span><div><b>${e(supportDetails[index]?.data?.reservedAbstain ? 'Abstain' : proposalTitle(item.proposalId,row?.title || knownTitle(item.proposalId)))}</b><p>${value ? `${e(value)} of your support` : 'Your support'}</p>${supportDetails[index]?.data?.reservedAbstain ? `<p>${e(abstainTransferCopy)}</p>` : ''}</div>${progress || '<span></span>'}<span aria-hidden="true">›</span></a></div>`;
  }).filter(Boolean);
  const challengeItems = (Array.isArray(challenges?.rows) ? challenges.rows : []).filter(row => ['proposals','votes'].includes(row.kind) && /^\d+$/.test(String(row.appId)));
  const challengeRows = challengeItems.map(row => `<div class="activity-item" data-category="Challenged"><a class="activity-tracked" href="#/${row.state === 'Disputed' ? (row.kind === 'votes' ? 'decision-case' : 'case') : (row.kind === 'votes' ? 'decisions' : 'proposal')}/${e(row.appId)}"><span class="t-rose"><span class="pill">Challenged</span></span><div><b>${row.kind === 'votes' ? `Decision #${e(row.appId)}` : e(proposalTitle(row.appId,knownTitle(row.appId)))}</b><p>Your challenge</p></div><span>${e(row.state)}</span><span aria-hidden="true">›</span></a>${row.active && canAct ? `<div class="challenge-actions" data-challenge-kind="${e(row.kind)}" data-challenge-id="${e(row.appId)}" data-action-id="${e(row.actionId)}">${row.state === 'Waiting' ? '<button class="btn btn-quiet btn-sm" type="button" data-settle>Settle challenge</button>' : row.state === 'Disputed' ? '<details class="activity-evidence"><summary>Add evidence</summary><form class="form" data-evidence><label>IPFS evidence link<input name="reference" type="url" placeholder="ipfs://…" required></label><button class="btn btn-quiet btn-sm">Add evidence</button></form></details>' : ''}<div role="status" data-challenge-result></div></div>` : ''}</div>`);
  const groups = [proposedRows, challengeRows, supportRows, caseRows];
  const trackedRows = Array.from({length:Math.max(0,...groups.map(group => group.length))}, (_, index) => groups.map(group => group[index] || '').join('')).join('');
  const counts = { All: ownProposals.length + cases.length - actions.length + supportRows.length + challengeItems.length, ...(proposalPage ? { Proposed: ownProposals.length } : {}), ...(challenges ? { Challenged: challengeItems.length } : {}), ...(support ? { Supporting: allocations.length } : {}) };
  const incompleteTracked = !proposalPage || !support || !challenges || !inbox || proposalPage.hasNext || proposalPage.unreadable > 0 || inbox.hasNext || inbox.coverage === 'partial' || inbox.scope === 'configured-records' || challenges.complete === false;
  const tracked = `<section class="activity-section"><div class="activity-heading"><h2>Tracked</h2><span>Proposals, challenges and support</span></div><div class="card"><div class="activity-tabs" role="group" aria-label="Filter tracked activity">${Object.entries(counts).map(([name,count]) => `<button type="button" data-activity-filter="${name}" aria-pressed="${name === 'All'}">${name} <span>${count}</span></button>`).join('')}</div><div class="card-b" id="activity-tracked" data-incomplete="${incompleteTracked ? 'true' : 'false'}">${proposalPage?.unreadable ? '<p class="note">Some proposals could not be read on this DAO and were skipped.</p>' : ''}${trackedRows}<button class="btn btn-quiet" id="activity-more" type="button" data-proposal-more="${proposalPage?.hasNext ? 'true' : 'false'}" data-case-more="${inbox?.hasNext ? 'true' : 'false'}" hidden>Show more</button><div id="activity-empty" ${trackedRows || incompleteTracked ? 'hidden' : ''}></div></div></div></section>`;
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
  const wallet = walletRows.length || stake?.eligible === true ? card('Wallet', `${total ? `<p class="activity-wallet-total">${e(total)}</p>` : ''}${segment}<div class="rec">${walletRows.map(([label,value]) => `<div><span>${e(label)}</span><b>${e(value)}</b></div>`).join('')}</div>${retrieve}${stake?.eligible === true ? '<p class="t-green"><span class="pill">Keeper eligible</span></p>' : ''}<p class="activity-wallet-note">Your wallet confirms every transaction. Check the amounts before signing.</p>`) : '';
  const collateralRows = [];
  for (const row of challengeLocks) { const value = amount(row.collateralRaw,honeyToken); if (value) collateralRows.push([`Challenge on #${row.appId}`,value,'After settlement or ruling']); }
  for (let i=0; i<ownProposals.length; i++) { const raw = proposalDeposits[i]?.lockedRaw; if (validRaw(raw) && BigInt(raw)>0n && (network === 'offline' || String(proposalDeposits[i].block) === String(agreementDeposits?.block))) {const value=amount(raw,honeyToken); if (value) collateralRows.push([`Proposal #${ownProposals[i].row.id} deposit`,value,'Returned if it passes · On close']);} }
  if (stake && validRaw(stake.totalStakeRaw) && BigInt(stake.totalStakeRaw)>0n) {const value=amount(stake.totalStakeRaw,honeyToken), risk=validRaw(stake.totalLockedRaw) && BigInt(stake.totalLockedRaw)>0n ? amount(stake.totalLockedRaw,honeyToken) : null; if(value) collateralRows.push(['Keeper stake',value,risk ? `${risk} held for Disputes` : '']);}
  if (identityBond && validRaw(identityBond.lockedRaw) && BigInt(identityBond.lockedRaw)>0n) {const value=amount(identityBond.lockedRaw,honeyToken); if(value) collateralRows.push(['Identity deposit',value,'']);}
  const collateral = card('Collateral held', collateralRows.length ? `<div class="activity-collateral-list">${collateralRows.map(([label,value,release]) => `<div><span><b>${e(label)}</b>${release ? `<small>${e(release)}</small>` : ''}</span><strong>${e(value)}</strong></div>`).join('')}</div>` : '<p class="note">No attributed collateral.</p>');
  const state = identity ? identityPresentation(identity.identity) : null;
  const fixtureName = social?.fixtureAccounts?.[subject.toLowerCase()];
  const human = fixtureName && social?.humans?.[fixtureName];
  const deposit = deposits ? amount(deposits.available, honeyToken) : human ? amount(human.depositRaw, social.config?.token) : null;
  const identityRows = [...(state && state.state !== 'unavailable' ? [['Status', state.copy]] : human ? [['Status', human.attested ? 'Verified member' : 'Not verified']] : []), ...(deposit !== null ? [[deposits ? 'Available identity deposit' : 'Humanity deposit', deposit]] : [])];
  const identityCard = identityRows.length ? card('Human identity', `<div class="rec">${identityRows.map(([label,value]) => `<div><span>${e(label)}</span><b>${e(value)}</b></div>`).join('')}</div><p><a class="textlink" href="#/u/${e(fixtureName || subject)}">View profile →</a></p>`) : '';
  const retrieveAction = !readOnly && claimableRaw !== null && claimableRaw > 0n ? `<div class="activity-action"><span class="activity-icon deposit" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"></circle><path d="M12 7v9m-3-3 3 3 3-3"></path></svg></span><div><b>Deposit ready to retrieve</b><p>${e(claimable || '')}</p></div><div class="activity-status"><b>Ready now</b></div><button class="btn btn-quiet" type="button" data-retrieve-focus ${canAct ? '' : 'disabled'}>Retrieve</button></div>` : '';
  const actionSection = !readOnly && (decisionPage || (inbox && ['page', 'partial'].includes(inbox.coverage)) || retrieveAction) ? `<section class="activity-section"><div class="activity-heading"><h2>Needs your action</h2><span>${actions.length + decisionActions.length + (retrieveAction ? 1 : 0)} ${actions.length + decisionActions.length + (retrieveAction ? 1 : 0) === 1 ? 'item' : 'items'}</span></div><div class="card"><div class="card-b">${actionRows || decisionRows || retrieveAction ? actionRows + decisionRows + retrieveAction : '<p class="note">Nothing needs you right now.</p>'}${decisionPage?.hasNext ? '<p class="note">Showing recent decisions only.</p>' : ''}</div></div></section>` : '';
  return head + `<div class="d-grid activity-grid"><div class="activity-col"><div class="activity-needs">${actionSection}</div><div class="activity-tracked-area">${tracked}</div></div><div class="activity-col"><div class="activity-wallet">${wallet}</div><div class="activity-collateral">${collateral}</div><div class="activity-identity">${identityCard}</div></div></div>`;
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
    empty.innerHTML = activityFilter === 'All' ? emptyState('No tracked activity yet', 'Proposals, support and challenges you take part in will appear here.', '<a class="btn btn-quiet" href="#/">Explore proposals</a>') : emptyState('No matching activity', 'Choose another activity filter.');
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
const poolLimitStatus = '<span class="feed-phase t-rose">Over pool limit</span>';

function fundingStatus(detail) {
  const p = detail?.data;
  if (!p) return '<span>Support unavailable</span>';
  const [label, state] = proposalStatus(p, detail, p.status);
  if (state !== 'Cancelled' && overPoolLimit(detail)) return poolLimitStatus;
  if (state && state !== 'Active') return `<span class="feed-phase ${statusTone(state)}">${e(label)}</span>`;
  return fundingMeter(detail.display);
}

function proposalStatusCard(d, signal, state, requested, disputeOutcome) {
  const rows = [['Support', formatAmount(d.data.stakedTokens, d.tokens?.support).text]];
  let summary = disputeOutcome || {
    Cancelled: 'Cancelled by the proposer',
    Executed: 'Carried out',
    Challenged: 'Support is paused.',
    Paused: 'Support is paused.',
  }[state];
  if (summary) summary = `<p>${e(summary)}</p>`;
  else if (!signal) {
    rows.unshift(['Requested', requested]);
    if (overPoolLimit(d)) summary = poolLimitStatus;
    else if (state === 'Active') {
      const eta = d.display?.outcome === 'mayPass' && passEstimate(d.display.blocksToPass);
      summary = fundingMeter(d.display, true) + (eta ? `<p class="note">May pass in ${e(eta)}</p>` : '');
    }
  }
  return statusCard(summary || '', journeyRows(rows));
}

function rankSignals(details) {
  const signals = details.filter(d => signaling(d?.data) && !d.data.reservedAbstain && d.data.status === 'Active' && wholeAmount(d.data.stakedTokens))
    .sort((a,b) => BigInt(a.data.stakedTokens) > BigInt(b.data.stakedTokens) ? -1 : BigInt(a.data.stakedTokens) < BigInt(b.data.stakedTokens) ? 1 : 0);
  return new Map(signals.map((d, index) => [String(d.id), `#${index + 1} of ${signals.length}`]));
}
function signalStatus(d, ranks) {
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
const readAvailable = path => api(path).catch(() => null);

async function namedAuthor(author) {
  if (!/^0x[0-9a-f]{40}$/i.test(author) || network === 'offline') return {author};
  const key = author.toLowerCase();
  const result = await readAvailable(`community-profile?address=${encodeURIComponent(author)}`);
  const authorName = result?.profiles?.[key]?.displayName;
  return {author, authorName};
}

async function observedAuthor(post, author) {
  if (!author || post.author?.toLowerCase() === author.toLowerCase()) return post;
  return {...post, ...await namedAuthor(author), walletAddress:null, agent:false, verified:false};
}

async function observeDispute(row, related) {
  if (!['votes','proposals'].includes(row.kind) || !/^\d+$/.test(String(row.id)) || row.state === 'Unknown') return null;
  const isDecision = row.kind === 'votes';
  const href = `#/${isDecision ? 'decision-case' : 'case'}/${row.id}`;
  const detail = related?.detail || await readAvailable(`${row.kind}/${row.id}`);
  const decision = isDecision && !related?.title && !row.title ? await readAvailable(`decisions/${row.id}`) : null;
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
  const body = showType && !post.deleted && !post.moderation?.hidden ? post.body?.trim() : '';
  const excerpt = body?.length > 240 ? body.slice(0, 240).trimEnd() + '…' : body;
  return `<article class="community-post forum-row">
    ${showType || post.pinned ? `<p class="forum-type">${showType ? postTypes[post.type][1] : ''}${post.pinned ? `${showType ? ' · ' : ''}<span>Pinned</span>` : ''}</p>` : ''}
    <h2><a href="${e(post.href)}">${e(post.title)}</a></h2>
    ${excerpt ? `<p class="forum-row-excerpt">${e(excerpt)}</p>` : ''}
    <div class="post-byline">
      <div class="forum-row-author">
        ${postAuthor(post, forumActor(), e)}
        <span class="forum-row-time">${e(relativeTime(post.createdAt,post.when || '',fixtureTime))}</span>
      </div>
      <div class="forum-row-engagement">
        ${forumVote(post, forumActor(), e, weights)}
        <span class="reply-count" aria-label="${e(count)} ${count === 1 ? 'reply' : 'replies'}">${icon('message-square')}${e(count)}</span>
      </div>
    </div>
    ${post.status ? `<div class="forum-row-status">${post.status}</div>` : ''}
  </article>`;
}

function registerPosts(posts) {
  for (const post of posts) recentFeed.set(post.href, post);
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
  await readCasePages();
  const observations = [];
  const rows = [...cases.values()];
  for (let i = 0; i < rows.length; i += 2) {
    observations.push(...(await Promise.all(rows.slice(i, i + 2).map(row => observeDispute(row)))).filter(Boolean));
  }
  const byHref = new Map();
  let weights;
  if (network === 'deployment' && observations.length) {
    for (let page = 1; page <= 100; page++) {
      const result = await readAvailable(`forum?page=${page}&type=dispute&include=body`);
      if (!result?.rows) break;
      weights = result.voteWeights;
      for (const post of result.rows) if (post.link?.type === 'dispute') byHref.set(post.link.href, post);
      if (!result.hasNext) break;
    }
  }
  const posts = await Promise.all(observations.map(async observation => {
    const stored = byHref.get(observation.href);
    if (!stored) return {...observation, ...await namedAuthor(observation.author)};
    return {...await observedAuthor(stored, observation.author), ...observation, author:observation.author || stored.author, createdAt:stored.createdAt || observation.createdAt};
  }));
  posts.sort((a,b) => Number(a.resolved) - Number(b.resolved) || (b.createdAt || 0) - (a.createdAt || 0));
  registerPosts(posts);
  return `<section class="disputes-page"><h1>Disputes</h1>
    <div class="disputes-columns"><section class="social-feed forum-feed" aria-label="Disputes list">
      ${posts.map(post => forumRow(post, weights, {showType:false})).join('') || (partial ? '' : '<p class="feed-empty">No disputes yet</p>')}
      ${partial ? '<p class="note">Some disputes could not be loaded.</p>' : ''}
    </section>${await standing}</div>
  </section>`;
}
async function loadForumFeed(page, sort) {
  const read = readAvailable;
  const [proposalsPage, decisionsPage, casesPage] = await Promise.all([
    read(page === 1 ? 'proposals' : `proposals?page=${page}`),
    read(page === 1 ? 'decisions' : `decisions?page=${page}`),
    read(`cases?include=resolved&page=${page}`),
  ]);
  if (proposalsPage?.rows) list = proposalsPage.rows;
  const observations = new Map();
  const decisions = new Map();
  for (const row of decisionsPage?.rows || []) {
    const href = `#/decisions/${row.id}`;
    decisions.set(href, row);
    observations.set(href, {type:'decisions', title:row.title || `Decision #${row.id}`, author:row.creator, createdAt:postDate(row.data?.startDate), status:decisionStatusLine(row)});
  }
  const proposalDetails = [];
  for (let index = 0; index < (proposalsPage?.rows?.length || 0); index += 2) {
    const pair = proposalsPage.rows.slice(index,index + 2);
    const details = await Promise.all(pair.map(row => read(`proposals/${encodeURIComponent(row.id)}`)));
    pair.forEach((row, offset) => {
      const d = details[offset];
      if (d?.data?.reservedAbstain || String(row.id) === '1') return;
      if (d) proposalDetails.push({...d,id:String(row.id)});
      observations.set(`#/proposal/${row.id}`, {
        type:signaling(d?.data) ? 'signaling' : 'funding', title:d?.metadata?.title || row.title || `Proposal #${row.id}${d ? '' : ': details unavailable'}`,
        author:d?.creator || d?.data?.submitter, createdAt:postDate(d?.metadata?.createdAt), postId:linkedPostId(d?.metadata?.link || row.link), detail:d,
      });
    });
  }
  const ranks = rankSignals(proposalDetails);
  for (const item of observations.values()) {
    if (item.type === 'funding') item.status = fundingStatus(item.detail);
    if (item.type === 'signaling') item.status = signalStatus(item.detail, proposalsPage?.hasNext || page > 1 ? new Map() : ranks);
  }
  for (const row of casesPage?.rows || []) {
    const related = row.kind === 'votes' ? decisions.get(`#/decisions/${row.id}`) : observations.get(`#/proposal/${row.id}`);
    const dispute = await observeDispute(row, related);
    if (dispute) observations.set(dispute.href, dispute);
  }
  const forum = network === 'deployment'
    ? await read(`forum?page=${page}&include=body${sort === 'new' ? '&sort=new' : ''}`)
    : await read('social').then(data => data && ({rows:page === 1 ? data.posts.map(post => offlinePost(post,data)) : [], hasNext:false}));
  const byPostId = new Map([...observations].filter(([,item]) => item.postId).map(([href,item]) => [item.postId,href]));
  const posts = [];
  const matched = new Set();
  for (const post of forum?.rows || []) {
    const href = governanceRoute(post) || byPostId.get(post.id) || forumIdHref(post.id);
    const observed = observations.get(href);
    const type = observed?.type || ({decision:'decisions', dispute:'disputes', proposal:'funding'})[post.link?.type] || 'discussions';
    matched.add(href);
    posts.push({...await observedAuthor(post, observed?.author), href, type, status:observed?.status, createdAt:post.createdAt || observed?.createdAt,
      title:post.protocol && observed && !post.deleted && !post.moderation?.hidden ? observed.title : post.title});
  }
  for (const [href, observation] of observations) {
    if (matched.has(href)) continue;
    const [, kind, id] = href.split('/');
    const discussion = await linkedDiscussion(kind === 'decisions' ? 'decision' : kind, id, null, observation.postId);
    const stored = discussion?.rows?.[0];
    posts.push(stored
      ? {...observation, ...await observedAuthor(stored, observation.author), href, title:stored.protocol && !stored.deleted && !stored.moderation?.hidden ? observation.title : stored.title}
      : {...observation, ...await namedAuthor(observation.author), href, replyCount:0});
  }
  const recency = post => (sort === 'new' ? post.createdAt : post.activityAt || post.replies?.at(-1)?.createdAt || post.createdAt) || 0;
  posts.sort((a,b) => (sort === 'active' ? Number(!!b.pinned) - Number(!!a.pinned) : 0) || recency(b) - recency(a));
  registerPosts(posts);
  return {posts, weights:forum?.voteWeights, hasNext:[forum, proposalsPage, decisionsPage, casesPage].some(result => result?.hasNext),
    unavailable:!forum || !proposalsPage || network === 'deployment' && (!decisionsPage || !casesPage)};
}

function showForumFeed({posts, weights, hasNext, unavailable}, {type, sort, page}) {
  const visible = type === 'all' ? posts : posts.filter(post => post.type === type);
  const empty = `<h1 class="feed-empty">${unavailable ? 'Posts unavailable' : `No ${(postTypes[type]?.[0] || 'proposals').toLowerCase().replace(/^all$/, 'posts')} yet`}</h1>`;
  main.innerHTML = `<section class="social-feed forum-feed" aria-label="Feed">${visible.map(post => forumRow(post, weights)).join('') || empty}</section>
  ${visible.length && unavailable ? '<p class="note">Some posts could not be loaded.</p>' : ''}
  ${page > 1 || hasNext ? `<nav class="feed-pages" aria-label="Feed pages">${page > 1 ? `<a href="${feedHref(type,sort,page - 1)}">Previous</a>` : ''}${hasNext ? `<a href="${feedHref(type,sort,page + 1)}">Next</a>` : ''}</nav>` : ''}`;
  wireForumVotes(main, api);
  void showAuthorIdentities(main, api);
}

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
async function linkedDiscussion(kind, id, supplied, preferred) {
  if (supplied?.rows?.[0]) return supplied;
  if (network === 'offline') return preferred ? readForumPost(preferred).catch(() => null) : null;
  const result = await api(`forum-links?kind=${kind}&id=${encodeURIComponent(id)}`).catch(() => null);
  const candidates = [...new Set([preferred, ...(result?.rows || []).map(row => row.id)])].filter(id => /^[a-f0-9-]{36}$/i.test(id));
  for (const candidate of candidates) {
    const discussion = await readForumPost(candidate);
    if (discussion?.rows?.[0]) return discussion;
  }
  return null;
}
const statusCard = (status, facts = '') => `<section class="panel forum-status-card" aria-label="Status">${status}${facts}</section>`;
async function itemView(type, fallback, discussion, options) {
  const stored = discussion?.rows?.[0];
  const post = stored ? await observedAuthor(stored, fallback.author) : {...fallback, ...await namedAuthor(fallback.author)};
  const opener = stored?.protocol && !stored.deleted && !stored.moderation?.hidden ? {...post,title:fallback.title} : post;
  return {data:discussion, html:forumPostPage({data:discussion, post:opener, type, actor:forumActor(), e, now:fixtureTime, ...options})};
}

function loadingView() {
  const proposal = location.hash.match(/^#\/proposal\/(\d+)$/);
  if (proposal) {
    const seen = lastRead.get(`${network}:${proposal[1]}`);
    main.innerHTML = `${journeyCrumbs}${seen?.head || `<div class="d-head journey-head"><div class="d-title"><div class="line1"><span class="meta">Proposal #${e(proposal[1])}</span></div><h1>${e(titleFor(proposal[1]))}</h1></div></div>`}<div class="d-grid journey-grid"><div class="col">${card('Support', `<div class="cv-display reading"><div class="status-top"><span class="pct" aria-hidden="true">–</span><span class="of" role="status">Reading the latest support for this proposal.</span></div><div class="cv-track"></div><div class="cv-scale"><span>0%</span><span>6%</span></div></div>${journeyStats(seen?.d || null,'reading')}${supportWikiLink()}`)}</div><aside class="rail"><section class="panel support-panel"><h2><span>Your support</span><span class="support-free">${walletConnected ? 'Reading your balance' : ''}</span></h2><button type="button" class="btn btn-primary" disabled>Support</button></section></aside></div>${seen?.post ? `<div class="d-grid journey-grid journey-more"><div class="col">${seen.post}</div></div>` : ''}`;
    return;
  }
  const title = ({'#/disputes':'Disputes','#/wiki':'Wiki','#/activity':'My activity','#/my-support':'My support','#/proposal/new':'New proposal'})[location.hash || '#/'];
  const aside = ['#/', '#/decisions', '#/proposal/new', '#/activity'].includes(location.hash || '#/') || /^#\/(proposal|case|decisions)\/\d+/.test(location.hash);
  const block = '<section class="skeleton" role="status" aria-label="Loading page"><i></i><i></i><i></i></section>';
  main.innerHTML = (title ? '<div class="head"><h1>' + title + '</h1></div>' : '') + (aside ? `<div class="grid loading-grid">${block}<aside class="skeleton" aria-hidden="true"><i></i><i></i></aside></div>` : block);
}

let requestConfirmation;

const requestRoute = ({action, params}) => action === 'proposal.create' ? '#/proposal/new'
  : action === 'decision.vote' ? `#/decisions/${params.voteId}` : `#/proposal/${params.proposalId}`;
const proposalKind = ({amount}) => /[1-9]/.test(amount) ? 'funding' : 'signaling';
const requestNotice = 'Your agent prepared this. Check every detail. Your wallet signs only what you approve.';
let renderedRoute, renderedRequest;

function requestContext(route, payload, request, { requestExpired, requestRefusal, requestWalletMismatch }) {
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
    if (!walletConnected) return connectCopy;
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
    const rows = [['Account', {text:request.account, title:request.account}]];
    if (proposal) rows.push(['Proposal type', proposalKind(params) === 'funding' ? 'Funding' : 'Signaling'], ['Proposal source', params.link]);
    note.innerHTML = `<p class="notice">${e(requestNotice)}</p>${fields(rows)}<button type="button" class="btn btn-quiet" data-edit-request>Edit</button>`;
    note.querySelector('[data-edit-request]').onclick = () => {
      if (!current() || signingPending()) return;
      history.replaceState(null, '', route);
      void render({editedProposal:proposal ? params : undefined});
    };
    target.querySelector('.signing-panel-heading').after(note);
  };
  const show = (output, message, retry) => {
    source = output;
    if (!current() || signingPending()) return;
    const reason = refusal();
    const status = reason || message;
    const connect = status === connectCopy || status === requestRefusal.account;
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
    showActionConfirmation(destination, labels[action], hash, request.chainId, true);
  };

  return { action, params, expectedAccount:request.account, refusal, guard, preview, complete, show };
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
  if (agentRequest) {
    const message = document.createElement('span');
    message.textContent = "You can tell your agent it's done.";
    notice.append(document.createElement('br'), message);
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
    if (request || !walletConnected) void render();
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
      if (moveFocus) transactionPanel.querySelector('[data-confirm-action]').focus();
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
        if (support) {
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

async function render({editedProposal} = {}) {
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
  // Keep any in-flight cancellation available when its proposal page is replaced.
  if (transactionPanel.closest('#cancel-result')) transactionProgress.append(transactionPanel);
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
  loadingView();
  const freshness=document.querySelector('#index-freshness');
  if (freshness) { freshness.hidden=true; void api('index-status').then(({status})=>{if(turn!==generation)return;const text=status?.lagSeconds!==null && status?.lagSeconds!==undefined ? `Updated ${status.lagSeconds} s ago` : status?.errors ? 'Some information may be incomplete.' : '';freshness.textContent=text;freshness.hidden=!text;}).catch(()=>{}); }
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
      catch (error) { main.innerHTML = heading('Request link', error.message); return; }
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
    if (/^#\/forum(?:\?|$|\/page\/)/.test(route)) {
      const options = feedOptions(route), model = await loadForumFeed(options.page, options.sort);
      if (turn === generation) showForumFeed(model, options);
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
        main.innerHTML = forumPostPage({data:discussion, post, type:'discussions', actor:forumActor(), e, now:fixtureTime});
        wireForumPost(main, discussion, api, e, render);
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
        const statusLabel = { none: 'Not verified', pending: 'Pending', 'ready-to-finalize': 'Ready to complete verification', challenged: 'Challenged', verified: 'Verified member', rejected: 'Rejected' }[state];
        const rows = [
          ...(statusLabel && state !== 'unavailable' ? [['Status', e(statusLabel)]] : []),
          ...(date && state === 'pending' ? [['Challenge window', `Closes ${e(date)}`]] : date && ['ready-to-finalize', 'verified'].includes(state) ? [['Challenge window', `Closed ${e(date)}`]] : []),
          ...(state === 'challenged' && identityDate(identity?.responseDeadline) ? [['Response deadline', e(identityDate(identity.responseDeadline))]] : []),
        ];
        const summary = state === 'unavailable' ? '<p>Could not load the verification status. <button class="text-action" type="button" id="identity-retry">Retry</button></p>' : `<div class="rec identity-record">${rows.map(([label,value]) => `<div><span>${label}</span><b>${value}</b></div>`).join('')}</div><p class="social-muted">${e(next)}</p>`;
        main.innerHTML = `<nav class="crumbs">${match[2] ? `<a href="#/u/${e(address)}">Profile</a> › Verification` : 'Profile'}</nav><div class="social-profile identity-profile"><div class="identity-heading">${state === 'unavailable' ? '' : `<span class="t-${tone}"><span class="pill identity-pill">${e(copy)}</span></span>`}<h1>${username({author:address,authorName:title},forumActor(),e)}</h1><p class="social-muted" title="${e(address)}" tabindex="0">Account ${e(shortAccount)} · 1Hive on Gnosis</p></div><div class="actions"><a class="btn btn-quiet" href="#/u/${e(address)}${match[2] ? '' : '/attest'}">${match[2] ? 'View profile' : 'View identity'}</a></div></div><div class="social-grid"><div class="col">${card('Identity verification', summary)}${signingAllowed ? card('Verify your identity', '<p>A Keeper helps resolve Disputes. Apply with a deposit and a statement or link so other members can check that you are a real person. Once verified, you can stake tokens to become a Keeper.</p><div id="identity-flow">Checking available actions…</div>') : ''}</div></div>`;
        main.querySelector('#identity-retry')?.addEventListener('click', render);
        const community = await api(`community-profile?address=${encodeURIComponent(address)}`).catch(() => null);
        if (turn !== generation) return;
        if (community && Array.isArray(community.posts) && Array.isArray(community.links) && community.profiles && community.fixtureAccounts) {
          const displayName = community.profiles[address.toLowerCase()]?.displayName;
          if (displayName) main.querySelector('.identity-heading h1').innerHTML = username({author:address,authorName:displayName},forumActor(),e);
          community.moderator = community.moderator && community.account?.toLowerCase() === account?.toLowerCase();
          community.account = walletConnected && deploymentValidated ? account : null;
          community.currentParticipant = community.account;
          const recent = community.posts.filter(p => !p.deleted && !p.moderation?.hidden && p.author.toLowerCase() === address.toLowerCase()).slice(0,10);
          main.querySelector('.col').insertAdjacentHTML('beforeend', card('Community profile', `<p><a href="#/activity/${e(address)}">View participation</a></p>`) + `<section class="card"><div class="card-h"><h2>Linked agent accounts</h2></div><div class="agents"></div></section>` + card('Recent posts', recent.length ? recent.map(p => `<p><a href="#/forum/post/${e(p.id)}">${e(p.title)}</a>${p.agent ? ' · Agent' : ''}</p>`).join('') : '<p>No posts yet.</p>'));
          linkControls(main, community, api, e, address, () => provider);
        }
        await wireIdentityFlow(address);
        return;
      }
      const data = await api("social");
      if (walletConnected) { data.moderator = data.moderator && data.account?.toLowerCase() === account?.toLowerCase(); data.account = account; data.currentParticipant = data.fixtureAccounts?.[account.toLowerCase()] || account; }
      if (turn === generation) renderSocial(main, data, api, e, card, panel, () => provider);
      return;
    }
    if (route === '#/account/support') {
      const html = await mySupport();
      if (turn === generation) { main.innerHTML = html; void showAuthorIdentities(main, api); }
      return;
    }
    const activityMatch = location.hash.match(/^#\/activity(?:\/(0x[0-9a-fA-F]{40}))?$/);
    if (activityMatch) { const viewedAddress=activityMatch[1] || null; const html = await activity(viewedAddress); if (turn === generation) { main.innerHTML = html; if (!viewedAddress || walletConnected && viewedAddress.toLowerCase() === account.toLowerCase()) { wireRetrieve(); wireActivityChallenges(); } main.querySelector("#activity-connect")?.addEventListener("click", () => walletButton.click()); const more = main.querySelector('#activity-more'); if (!more) return; const hasMorePages = () => activityPageLimit < 100 && (activityFilter === 'All' ? more.dataset.proposalMore === 'true' || more.dataset.caseMore === 'true' : activityFilter === 'Proposed' && more.dataset.proposalMore === 'true'); const updateTracked = () => { const items = [...main.querySelectorAll('.activity-item')], matches = items.filter(row => activityFilter === 'All' || row.dataset.category.split(' ').includes(activityFilter)); items.forEach(row => { row.hidden = !matches.slice(0,activityRowLimit).includes(row); }); more.hidden = matches.length <= activityRowLimit && !hasMorePages(); const empty = main.querySelector('#activity-empty'); empty.innerHTML = activityFilter === 'All' ? emptyState('No tracked activity yet', 'Proposals, support and challenges you take part in will appear here.', '<a class="btn btn-quiet" href="#/">Explore proposals</a>') : emptyState('No matching activity', 'Choose another activity filter.'); empty.hidden = matches.length > 0; main.querySelectorAll('[data-activity-filter]').forEach(item => item.setAttribute('aria-pressed', String(item.dataset.activityFilter === activityFilter))); }; main.querySelectorAll('[data-activity-filter]').forEach(button => button.addEventListener('click', () => { activityFilter = button.dataset.activityFilter; activityRowLimit = 6; updateTracked(); })); more.addEventListener('click', () => { const matches = [...main.querySelectorAll('.activity-item')].filter(row => activityFilter === 'All' || row.dataset.category.split(' ').includes(activityFilter)); if (matches.length > activityRowLimit) {activityRowLimit += 6; updateTracked();} else if (hasMorePages() && activityPageLimit < 100) {activityPageLimit++; activityRowLimit += 6; void render();} }); updateTracked(); } return; }
    if (location.hash.startsWith("#/wiki")) {
      if (network !== 'offline') { await renderCommunityWiki(main, api, e, card, walletConnected && deploymentValidated ? account : null); return; }
      const data = await api("wiki");
      if (walletConnected) { data.account = account; data.currentParticipant = data.fixtureAccounts?.[account.toLowerCase()] || account; }
      if (turn === generation) renderWiki(main, data, api, e, card, panel);
      return;
    }
    if (/^#\/disputes(?:\/change-stake|#keeper-standing)?$/.test(route)) {
      const html = await disputesPage();
      if (turn === generation) {
        main.innerHTML = html;
        wireKeeperPage();
        wireForumVotes(main, api);
        void showAuthorIdentities(main, api);
        if (route.endsWith('#keeper-standing')) document.querySelector('#keeper-standing')?.scrollIntoView({block:'start'});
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
    const view = decision ? await voteDetail(id, discussion, request)
      : match[1] === 'proposal' ? await detail(id, discussion, request)
      : match[1] === 'challenge' ? await challenge(id)
      : await caseView(id, kind, discussion);
    if (turn !== generation) return;
    main.dataset.itemRoute = itemRoute;
    main.innerHTML = typeof view === 'string' ? view : view.html;
    if (view.data || main.querySelector('[data-review-cancel]')) wireForumPost(main, view.data, api, e, render);
    else if (main.querySelector('.forum-item')) void showAuthorIdentities(main, api);
    if (request) wireRequestAction(request);
    else if (decision) wireDecision(id);
    else if (match[1] === 'proposal') {
      wireGovernance(id);
      main.querySelector('[data-retry-proposal]')?.addEventListener('click', render);
    } else if (match[1] === 'challenge') wireChallenge(id);
    else await wireKeeperCase(id, kind, () => turn === generation);
  } catch (err) {
    if (turn === generation) {
      failure(err);
      if (request) showUnavailableRequest(request, displayError(err));
    }
  } finally {
    if (turn === generation && route === location.hash && requestConfirmation?.destination === route) {
      const { notice } = requestConfirmation;
      requestConfirmation = undefined;
      main.prepend(notice);
      notice.focus();
    }
  }
}
async function startApp() {
  try {
    const data = await api('networks');
    if (data.networks?.length !== 1 || data.networks[0].id !== data.selected || !['offline','deployment'].includes(data.selected)) throw Error('Could not verify the configured DAO.');
    network = data.selected;
    publicOrigin = data.publicOrigin;
    walletConnectProjectId = data.walletConnectProjectId;
    fixtureTime = network === 'offline' && Number.isFinite(data.fixtureTime) ? data.fixtureTime : undefined;
    communityWrites = data.communityWrites === true;
    document.querySelector('#deployment-verification').hidden = data.verificationPaused !== true;
    account = disconnectedAccount();
    if (network === 'deployment') {
      try {
        const binding = await api('signing-binding');
        signingAllowed = binding.allowed === true;
        boundChainId = binding.chainId;
      } catch {
        signingAllowed = false;
        if (communityWrites) boundChainId = await walletBinding().then(binding => binding.chainId).catch(() => null);
      }
    }
    appReady = true;
    walletHeader();
    render();
    void restoreSession(network).then(() => { if (walletConnected || sessionAccount) render(); });
  } catch (error) { failure(error); }
}
async function restoreSession(selected) {
  try {
    const data = await api('auth/session');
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
        if (selected === 'deployment') { try { await checkDeployment(chosen, await walletBinding()); deploymentValidated=true; } catch { deploymentValidated=false; } }
      }
    }
  } catch { /* A provider may be unavailable; preserve the server session for a later connection. */ }
  walletHeader();
}
document.addEventListener('pointerdown', event => {
  if (walletMenu.open && !walletMenu.contains(event.target)) walletMenu.open = false;
  if (!document.querySelector('#wallet-control').contains(event.target)) walletConnectError.hidden = true;
});
const updateShell = initShell({e, actor:forumActor, markAuthors:root => showAuthorIdentities(root, api), loadPosts: async () => recentFeed.size ? [...recentFeed.values()] : (await loadForumFeed(1, 'active')).posts});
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
