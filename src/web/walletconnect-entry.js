import { EthereumProvider } from '@walletconnect/ethereum-provider';
import QRCode from 'qrcode';

export function createWalletConnectProvider(projectId, origin, chainId) {
  return EthereumProvider.init({
    projectId,
    // The current SDK negotiates optional namespaces. The app verifies the
    // approved chain, account and deployment checkpoint before authorizing writes.
    optionalChains: [...new Set([chainId ?? 100, 100])],
    optionalMethods: [
      'eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4',
      'wallet_switchEthereumChain', 'wallet_addEthereumChain',
      'wallet_getCapabilities', 'wallet_sendCalls', 'wallet_getCallsStatus',
    ],
    optionalEvents: ['chainChanged', 'accountsChanged'],
    metadata: { name: 'Honey', description: 'Honey', url: origin, icons: [] },
    showQrModal: false,
    telemetryEnabled: false,
  });
}

export function walletConnectQr(uri) {
  return QRCode.toDataURL(uri, { width: 256, margin: 4 });
}
