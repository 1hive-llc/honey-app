import { buildSync } from 'esbuild';
import { brotliCompressSync, constants } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('./walletconnect-entry.js', import.meta.url));
const providerLicense = new URL('../LICENSE.md', import.meta.resolve('@walletconnect/ethereum-provider'));
const qrLicense = new URL('../license', import.meta.resolve('qrcode'));

export const walletConnectPath = '/walletconnect-provider.js';
export const walletConnectCsp = "connect-src 'self' wss://relay.walletconnect.org https://rpc.walletconnect.org; frame-src https://verify.walletconnect.org";

let assets: { script: Buffer; brotli: Buffer } | undefined;

export function walletConnectAssets() {
  if (assets) return assets;
  const output = buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
    legalComments: 'eof',
    banner: { js: [providerLicense, qrLicense].map(url => '/*!\n' + readFileSync(url, 'utf8') + '\n*/').join('\n') },
    // The SDK imports AppKit only when showQrModal is enabled.
    external: ['@reown/appkit'],
    write: false,
  }).outputFiles[0]!;
  const script = Buffer.from(output.contents);
  assets = {
    script,
    brotli: brotliCompressSync(script, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }),
  };
  return assets;
}
