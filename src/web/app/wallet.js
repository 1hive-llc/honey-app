export function validResponseSource(path, network, data) {
  if (!data.mode) return true;
  if (!(network === 'offline' ? data.chainId === 31337 : [100, 10200, 31337].includes(data.chainId))) return false;
  if (path === 'preview/stake-allowance') return ['increase', 'clear'].includes(data.mode);
  return data.mode === (network === 'offline' ? 'fixture' : 'profile');
}

// Wallet operations are browser-only. The server supplies only a local binding and previews.
export const REFUSAL = 'Signing is unavailable for this deployment.';
export const DEPLOYMENT_REFUSAL = 'This wallet could not verify the configured network. Check its network and try again.';
export const STALE_REFUSAL = 'Your wallet or network changed. Review the action again.';
function validBinding(binding) {
  return binding?.allowed === true && [100, 10200, 31337].includes(binding.chainId) && Number.isSafeInteger(binding.checkpoint?.blockNumber) && binding.checkpoint.blockNumber >= 0 && /^0x[0-9a-f]{64}$/i.test(binding.checkpoint?.blockHash || '');
}
export async function checkDeployment(provider, binding) {
  if (!validBinding(binding)) throw Error(REFUSAL);
  if (!provider) throw Error('No injected wallet found. Install or unlock a wallet.');
  const chain = await provider.request({ method: 'eth_chainId' });
  if (BigInt(chain) !== BigInt(binding.chainId)) throw Error(binding.chainId === 100 ? 'Switch your wallet to Gnosis.' : 'Switch your wallet to the configured network.');
  const mismatch = DEPLOYMENT_REFUSAL;
  let block;
  try { block = await provider.request({ method: 'eth_getBlockByNumber', params: ['0x' + binding.checkpoint.blockNumber.toString(16), false] }); } catch (error) { if (error?.walletConnectEnded) throw error; throw Error(mismatch); }
  if (!block?.hash || block.hash.toLowerCase() !== binding.checkpoint.blockHash.toLowerCase()) throw Error(mismatch);
}
export function guardBinding(binding, preview) {
  if (!validBinding(binding) || preview?.chainId !== binding.chainId)
    throw Error(REFUSAL);
  if (!/^0x[0-9a-f]{40}$/i.test(preview.from || '') || !/^0x[0-9a-f]{40}$/i.test(preview.to || '') ||
      !/^0x(?:[0-9a-f]{2})*$/i.test(preview.data || '') || !/^(0|[1-9][0-9]*)$/.test(preview.value || ''))
    throw Error('The transaction details are incomplete. Review the action again.');
}
export async function connect(provider, binding) {
  if (!validBinding(binding)) throw Error(REFUSAL);
  if (!provider) throw Error('No injected wallet found. Install or unlock a wallet.');
  await checkDeployment(provider, binding);
  const accounts = await provider.request({ method: 'eth_requestAccounts' });
  if (!accounts?.length) throw Error('No wallet account connected.');
  return { account: accounts[0], chainId: await provider.request({ method: 'eth_chainId' }) };
}
const GNOSIS_NETWORK = {
  chainId: '0x64',
  chainName: 'Gnosis',
  nativeCurrency: { name: 'xDAI', symbol: 'xDAI', decimals: 18 },
  rpcUrls: ['https://rpc.gnosischain.com'],
  blockExplorerUrls: ['https://gnosisscan.io'],
};

// Optional private dev fork origin (unset on public deployments).
export const HONEY_DEV_ORIGIN = '';
const HONEY_DEV_NETWORK = {
  chainId: '0x7a69',
  chainName: 'Honey Dev',
  nativeCurrency: { name: 'xDAI', symbol: 'xDAI', decimals: 18 },
  rpcUrls: [],
};
// 4902: the wallet does not know the chain. Some wallets nest the provider code under data.originalError.
export const unknownChain = error => error?.code === 4902 || error?.data?.originalError?.code === 4902;

export async function switchNetwork(provider, binding, { addGnosis = false, addHoneyDevOn = null } = {}) {
  if (!validBinding(binding)) throw Error(REFUSAL);
  if (!provider) throw Error('No injected wallet found. Install or unlock a wallet.');
  const chainId = '0x' + binding.chainId.toString(16);
  const request = { method: 'wallet_switchEthereumChain', params: [{ chainId }] };
  try {
    return await provider.request(request);
  } catch (error) {
    const honeyDev = addHoneyDevOn === HONEY_DEV_ORIGIN && binding.chainId === 31337 && unknownChain(error);
    if (!honeyDev && (error?.code !== 4902 || !addGnosis || chainId !== GNOSIS_NETWORK.chainId)) throw error;
    await provider.request({ method: 'wallet_addEthereumChain', params: [honeyDev ? { ...HONEY_DEV_NETWORK, rpcUrls: [...HONEY_DEV_NETWORK.rpcUrls] } : GNOSIS_NETWORK] });
    const chain = await provider.request({ method: 'eth_chainId' });
    if (BigInt(chain) !== BigInt(chainId)) await provider.request(request);
  }
}
export async function signPreview(provider, binding, preview, { status = () => {}, isCurrent = () => true, revalidate, timeout = 120000, interval = 1000 } = {}) {
  guardBinding(binding, preview);
  if (!provider) throw Error('No injected wallet found.');
  const [accounts, chain] = await Promise.all([
    provider.request({ method: 'eth_accounts' }),
    provider.request({ method: 'eth_chainId' }),
  ]);
  if (!accounts?.length) throw Error('Wallet not connected. Connect your wallet first.');
  if (accounts[0].toLowerCase() !== preview.from.toLowerCase()) throw Error('The connected account changed. Review the action again.');
  if (BigInt(chain) !== BigInt(preview.chainId)) throw Error(preview.chainId === 100 ? 'Switch your wallet to Gnosis.' : 'Switch your wallet to the configured network.');
  if (!isCurrent()) throw Error(STALE_REFUSAL);
  if (typeof revalidate !== 'function') throw Error('A fresh transaction policy check is required.');
  const verifyCheckpointBlock = async () => {
    let block;
    try { block = await provider.request({ method: 'eth_getBlockByNumber', params: ['0x' + binding.checkpoint.blockNumber.toString(16), false] }); }
    catch (error) { if (error?.walletConnectEnded) throw error; throw Error(DEPLOYMENT_REFUSAL); }
    if (!block?.hash || block.hash.toLowerCase() !== binding.checkpoint.blockHash.toLowerCase()) throw Error(DEPLOYMENT_REFUSAL);
  };
  await Promise.all([verifyCheckpointBlock(), revalidate()]);
  if (!isCurrent()) throw Error(STALE_REFUSAL);
  const signingChain = await provider.request({method:'eth_chainId'});
  if (BigInt(signingChain) !== BigInt(preview.chainId)) throw Error(preview.chainId === 100 ? 'Switch your wallet to Gnosis.' : 'Switch your wallet to the configured network.');
  if (!isCurrent()) throw Error(STALE_REFUSAL);
  // Preserve the exact address and calldata; JSON-RPC quantities use hexadecimal encoding.
  const tx = { from: preview.from, to: preview.to, data: preview.data, value: '0x' + BigInt(preview.value).toString(16), chainId: '0x' + preview.chainId.toString(16) };
  let hash;
  try { hash = await provider.request({ method: 'eth_sendTransaction', params: [tx] }); }
  catch (err) { if (err?.code === 4001) throw Error('Wallet request rejected.'); throw err; }
  status({ state: 'pending', hash });
  return trackReceipt(provider, hash, preview.from, {status, timeout, interval});
}

export async function trackReceipt(provider, hash, from, {status, timeout = 120000, interval = 1000}) {
  const started = Date.now();
  let submitted;
  while (Date.now() - started < timeout) {
    let receipt;
    try { receipt = await provider.request({ method: 'eth_getTransactionReceipt', params: [hash] }); }
    catch (error) { if (error?.walletConnectEnded) throw error; await new Promise(resolve => setTimeout(resolve, interval)); continue; }
    if (receipt) {
      if (BigInt(receipt.status) === 0n) {
        const error = Error('This transaction failed. Check the current amounts and try again.');
        error.finished = true;
        throw error;
      }
      status({ state: 'confirmed', hash, block: BigInt(receipt.blockNumber).toString() });
      return receipt;
    }
    status({state:'confirming', hash});
    if (!submitted) { try { submitted = await provider.request({ method: 'eth_getTransactionByHash', params: [hash] }); } catch (error) { if (error?.walletConnectEnded) throw error; /* Retry until confirmation or timeout. */ } }
    if (submitted?.nonce != null) {
      let count;
      try { count = await provider.request({ method: 'eth_getTransactionCount', params: [from, 'latest'] }); } catch (error) { if (error?.walletConnectEnded) throw error; /* Retry until confirmation or timeout. */ }
      if (count != null && BigInt(count) > BigInt(submitted.nonce)) {
        // The receipt can appear between the first lookup and the nonce read.
        let mined;
        try { mined = await provider.request({ method: 'eth_getTransactionReceipt', params: [hash] }); } catch (error) { if (error?.walletConnectEnded) throw error; await new Promise(resolve => setTimeout(resolve, interval)); continue; }
        if (mined) continue;
        const error = Error('Transaction was replaced or cancelled. Check your wallet before retrying.');
        error.finished = true;
        throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, interval));
  }
  throw Error('Confirmation timed out. Check your wallet before retrying.');
}

export async function walletBatchMode(provider, from, chainId, { atomicOnly = false } = {}) {
  if (!atomicOnly && chainId !== 100) return false;
  const chain = '0x' + chainId.toString(16);
  try {
    const capabilities = await provider.request({method:'wallet_getCapabilities',params:[from,[chain]]});
    const entry = capabilities?.[chain];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    return entry.atomic?.status === 'supported' ? 'atomic' : atomicOnly ? false : 'sequential';
  } catch { return false; }
}

export async function trackWalletBatch(provider, id, { chainId = 100, atomicRequired = false } = {}) {
  const started = Date.now();
  while (Date.now() - started < 120000) {
    const result = await provider.request({method:'wallet_getCallsStatus',params:[id]});
    if (result.id !== id || BigInt(result.chainId) !== BigInt(chainId)) throw Error('The wallet returned a different transaction group.');
    if (result.status === 200 && atomicRequired && result.atomic !== true) throw Error('The wallet did not confirm that it completed the steps together. Check your wallet activity.');
    if (result.status === 200 && typeof result.atomic === 'boolean' && result.receipts?.length &&
        result.receipts.every(r => r.status === '0x1' && /^0x[0-9a-f]{64}$/i.test(r.transactionHash))) return result.receipts;
    if (result.status !== 100) {
      const error = Error('The wallet could not complete these transactions. Review the remaining steps before trying again.');
      error.finished = [400,500,600].includes(result.status) || (result.status === 200 && Array.isArray(result.receipts) && result.receipts.length > 0 && result.receipts.every(r => ['0x0','0x1'].includes(r.status) && /^0x[0-9a-f]{64}$/i.test(r.transactionHash)));
      error.batchStatus = result.status;
      throw error;
    }
    await new Promise(resolve => setTimeout(resolve,1000));
  }
  throw Error('Confirmation timed out. Check your wallet before retrying.');
}
