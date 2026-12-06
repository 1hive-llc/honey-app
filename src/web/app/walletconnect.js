const sessionEnded = 'WalletConnect disconnected. Reconnect to continue.';
const requestTimedOut = 'WalletConnect timed out. Check your wallet before reconnecting.';
const confirmationMethods = new Set([
  'eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4',
  'wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_sendCalls',
]);
const batchMethods = ['wallet_getCapabilities', 'wallet_sendCalls', 'wallet_getCallsStatus'];
// Five minutes is the minimum WalletConnect request expiry.
const confirmationSeconds = 300;
const walletOnlyMethods = new Set([
  'eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4', 'wallet_addEthereumChain',
]);

function bounded(operation, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function pairWalletConnect(dialog, config) {
  const qr = dialog.querySelector('img');
  const openWallet = dialog.querySelector('a');
  const status = dialog.querySelector('[role=status]');
  const cancelled = new AbortController();
  const cancel = event => {
    event.preventDefault();
    cancelled.abort();
    dialog.close();
  };
  dialog.addEventListener('cancel', cancel);
  const close = dialog.querySelector('button');
  close.addEventListener('click', cancel);
  qr.hidden = true;
  openWallet.hidden = true;
  status.textContent = 'Starting WalletConnect…';
  dialog.showModal();

  // Pairings expire after five minutes in WalletConnect.
  const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(300_000)]);
  let provider;
  let showUri;
  try {
    const { createWalletConnectProvider, walletConnectQr } = await bounded(() => import('./walletconnect-provider.js'), signal);
    provider = await bounded(() => createWalletConnectProvider(config.projectId, config.origin, config.chainId), signal);
    showUri = async uri => {
      // The link can only launch a WalletConnect v2 pairing.
      if (signal.aborted || typeof uri !== 'string' || !/^wc:[0-9a-f]+@2\?[^\s]+$/i.test(uri)) return;
      try {
        const image = await walletConnectQr(uri);
        if (signal.aborted) return;
        qr.src = image;
        qr.hidden = false;
        openWallet.href = uri;
        openWallet.hidden = false;
        status.textContent = 'Scan with your wallet app';
      } catch {
        if (!signal.aborted) status.textContent = 'Could not show the QR code. Cancel and try again.';
      }
    };
    provider.on('display_uri', showUri);
    await bounded(async () => {
      if (provider.session) await disconnectWalletConnect(provider);
      signal.throwIfAborted();
      await provider.connect();
      // A wallet can approve a pairing after the member closes the dialog.
      if (signal.aborted) await disconnectWalletConnect(provider);
    }, signal);
    if (!provider.session) throw Error(sessionEnded);
    return provider;
  } catch (error) {
    if (cancelled.signal.aborted) return null;
    if (signal.aborted || /expir/i.test(error?.message ?? '')) {
      throw Error('WalletConnect pairing timed out. Try connecting again.');
    }
    throw Error('Could not connect with WalletConnect. Try again.');
  } finally {
    if (showUri) provider.removeListener('display_uri', showUri);
    close.removeEventListener('click', cancel);
    dialog.removeEventListener('cancel', cancel);
    if (dialog.open) dialog.close();
    qr.removeAttribute('src');
    openWallet.removeAttribute('href');
  }
}

export async function disconnectWalletConnect(provider) {
  try {
    await bounded(() => provider.disconnect(), AbortSignal.timeout(10_000));
    return true;
  } catch {
    return false;
  }
}

function approvedMethod(session, chain, method) {
  return Object.entries(session.namespaces).some(([key, namespace]) =>
    (key === chain || (key === 'eip155' && (namespace.accounts ?? []).some(account => account.startsWith(chain + ':')))) &&
    namespace.methods.includes(method));
}

export function walletConnectAdapter(provider, onEnd) {
  const ended = new AbortController();
  const topic = provider.session.topic;
  const expiryEvents = provider.signer?.client;
  const expire = event => { if (event.topic === topic) lost(); };
  const lost = () => {
    if (ended.signal.aborted) return;
    end();
    onEnd(sessionEnded);
  };
  function end(message = sessionEnded) {
    if (ended.signal.aborted) return;
    ended.abort(Object.assign(Error(message), { code: 4900, walletConnectEnded: true }));
    provider.removeListener('disconnect', lost);
    expiryEvents?.off('session_expire', expire);
  }
  provider.on('disconnect', lost);
  expiryEvents?.on('session_expire', expire);

  return {
    on: provider.on.bind(provider),
    removeListener: provider.removeListener.bind(provider),
    async disconnect() {
      end();
      return disconnectWalletConnect(provider);
    },
    async request(args) {
      const session = provider.session;
      if (!session || session.topic !== topic || session.expiry <= Date.now() / 1000) lost();
      ended.signal.throwIfAborted();
      const { method } = args;
      const chain = 'eip155:' + provider.chainId;
      const isBatch = batchMethods.includes(method);
      // The SDK may otherwise route unapproved methods to its HTTP RPC.
      const approved = isBatch ? batchMethods.every(name => approvedMethod(session, chain, name))
        : !walletOnlyMethods.has(method) || approvedMethod(session, chain, method);
      if (!approved) throw Object.assign(Error('Your wallet does not support this WalletConnect action.'), { code: 4200 });
      const confirmation = confirmationMethods.has(method);
      const deadline = AbortSignal.timeout(confirmation ? confirmationSeconds * 1000 : 15_000);
      const request = () => confirmation ? provider.request(args, confirmationSeconds) : provider.request(args);
      try {
        const result = await bounded(request, AbortSignal.any([ended.signal, deadline]));
        return method === 'eth_chainId' ? '0x' + BigInt(result).toString(16) : result;
      } catch (error) {
        ended.signal.throwIfAborted();
        if (error?.code === 4001 || error?.code === 5000) {
          throw Object.assign(Error('Wallet request rejected.'), { code: 4001 });
        }
        if (confirmation && (deadline.aborted || /request expired/i.test(error?.message ?? ''))) {
          end(requestTimedOut);
          onEnd(requestTimedOut);
          throw ended.signal.reason;
        }
        if (!provider.session || error?.code === 4900 || error?.code === 6000 ||
            /session topic|no matching key|internet connection/i.test(error?.message ?? '')) {
          lost();
          throw ended.signal.reason;
        }
        if (deadline.aborted) throw Error('WalletConnect did not respond. Try again.');
        if (method === 'wallet_switchEthereumChain') {
          if (error?.code === 4902) throw error;
          throw Error('WalletConnect could not switch to the configured network. Check your wallet and try again.');
        }
        if ([4200, -32601, 3001, 5101, 5700].includes(error?.code)) {
          throw Object.assign(Error('Your wallet does not support this WalletConnect action.'), { code: 4200 });
        }
        throw Error('WalletConnect could not complete this request. Check your wallet and try again.');
      }
    },
  };
}
