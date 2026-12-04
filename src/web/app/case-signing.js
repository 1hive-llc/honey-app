// Recheck the case at the wallet's current tip immediately before signing.
export async function validateAppealPreview(readQuote, preview, provider) {
  let block;
  try { block = await provider.request({method:'eth_getBlockByNumber', params:['latest', false]}); } catch { throw Error('The wallet cannot check this case. Check your network and try again.'); }
  if (!block?.hash || !/^0x[0-9a-fA-F]{64}$/.test(block.hash)) throw Error('The wallet cannot check this case. Check your network and try again.');
  const latest = await readQuote(block.hash);
  if (latest.blockHash.toLowerCase() !== block.hash.toLowerCase() || !latest.actions.includes(preview.action) || latest.id !== preview.id || latest.coreId !== preview.coreId || latest.localId !== preview.localId) {
    throw Error('The case changed. Check the available actions again.');
  }
}
