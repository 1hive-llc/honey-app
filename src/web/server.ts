import { createLogHistory, maxRequestLogCalls, type HistoryFilter } from './log-history.js';
import type { RpcMetrics } from './rpc-metrics.js';
import { scopedRpcClient } from './rpc-request-cache.js';
import { observeForumThreads } from './forum-threads.js';
import { proxyClient, PublicRequests } from './public-requests.js';
import { VotePolicy } from '@1hive/honey-sdk/web/vote-policy';
import { indexStatus } from '@1hive/honey-sdk/web/subgraph';
import { buildIntent, intentRefusal, validateIntent } from '@1hive/honey-sdk/intents';
import { verifyDeployment } from '@1hive/honey-sdk/deployments';
import { checkReader } from '@1hive/honey-sdk/check-reader';
import { checkWebIntent, checkWebPreview, checkWebReceipt, proposalConfig, proposalCreationPreview, type DeploymentBinding } from '@1hive/honey-sdk/web/shared-policy';
import { intentFor } from './preview-intent.js';
import { createServer, request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { checkFundingPlan } from '@1hive/honey-sdk/web/funding-plan';
import { erc20Abi } from '@1hive/honey-sdk/abis/erc20';
import { createPublicClient, custom, decodeEventLog, getAddress, parseAbi, stringToHex, type Address } from 'viem';
import { join } from 'node:path';
import { Sessions, AuthRateLimit } from './sessions.js';
import { ContentStore, StoreCapacity, dataDirectory } from './content-store.js';
import { AgentLinks, LinkError, linkScopes } from './agent-links.js';
import { FixtureStandingSource, ChainStandingSource, StandingUnavailable, fixtureAccounts, type StandingSource } from './standing.js';
import { ContentWrites, WriteRateLimit, type Writer } from './content-writes.js';
import { pageSize, indexedStates, QueryFailure, validAddress, validId, type Area, type IndexedState, type Kind, type Profile } from './profile.js';
import { detectLikelySecret } from '@1hive/honey-sdk/onehive/policy';
import { publicEvidenceReference } from '@1hive/honey-sdk/web/public-reference';
import type { Query } from './queries.js';
import { buildJoin, buildStandingChallenge, createWikiFixture, participants, type TopicId } from './wiki-fixture.js';
import { buildAttest, buildLinkAgent, buildChallengeLink, createSocialFixture } from './social-fixture.js';
import { FORUM_TEXT_LIMIT } from './limits.js';
import { walletConnectAssets, walletConnectCsp, walletConnectPath } from './walletconnect-assets.js';

// A JSON string can use six bytes per UTF-16 code unit, plus the other fields.
const forumBodyBytes = 6 * FORUM_TEXT_LIMIT + 16 * 1024;
// Fork: agent drafts and proposal publication stay off; other human community writes only touch the private store.
const forkBlockedWrites = new Set(['/api/write/draft', '/api/write/publish-draft', '/api/write/proposal-post']);
// Optional private dev origin (unset on public deployments).
const honeyDevOrigin = process.env.HONEY_DEV_PUBLIC_ORIGIN || '';
const identityFinalizeAbi = parseAbi([
  'function latestApplicationOf(address) view returns (uint256)',
  'function isVerified(address) view returns (bool)',
  'function applications(uint256) view returns (address account, address applicant, bytes32 evidenceHash, uint64 submittedAt, uint64 challengeDeadline, uint8 status, address challenger, address defender, uint64 responseDeadline, bytes32 challengeEvidenceHash, bytes32 responseEvidenceHash, uint256 disputeId)',
  'event ApplicationFinalized(uint256 indexed applicationId, address indexed account)',
  'event ApplicationRejected(uint256 indexed applicationId, address indexed account)',
]);

function validSimSocket(permitDir: string): string | undefined {
  const sock = join(permitDir, 'sim.sock');
  try {
    const st = lstatSync(sock);
    if (!st.isSymbolicLink() && st.isSocket() && (st.mode & 0o077) === 0) return sock;
  } catch { /* missing or invalid private sim socket fails closed */ }
  return undefined;
}

function postUnixRpc(socketPath: string, body: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      socketPath, path: '/', method: 'POST', timeout: 15000,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, res => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`sim socket HTTP ${res.statusCode}`)); }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('data', (c: Buffer) => { bytes += c.length; if (bytes > 2_000_000) req.destroy(new Error('sim response too large')); else chunks.push(c); });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (parsed?.error) reject(new Error(String(parsed.error.message ?? parsed.error.code ?? 'sim error')));
          else resolve(parsed?.result);
        } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('sim socket timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

function simClientFor(client: DeploymentBinding['client'], permitDir: string): DeploymentBinding['client'] {
  return createPublicClient({
    transport: custom({
      async request({ method, params }) {
        if (method === 'eth_simulateV1') {
          const sock = validSimSocket(permitDir);
          if (!sock) throw new HttpError('simulation');
          return postUnixRpc(sock, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }));
        }
        return client.request({ method, params } as never);
      },
    }),
  });
}

async function checkForkIdentityFinalize(binding: DeploymentBinding, session: Address, id: string, permitDir: string) {
  const { client, deployment } = binding;
  const registry = deployment.contracts.IdentityRegistry?.address;
  if (deployment.label !== 'test-dao-fork' || deployment.chainId !== 31337 || !registry) throw new HttpError('wallet-actions-disabled');
  if (!validSimSocket(permitDir)) throw new HttpError('simulation');
  const intent = { kind: 'identity.finalize' as const, id };
  validateIntent(intent);
  const built = buildIntent(intent, { identityManager: registry });
  const reader = checkReader(simClientFor(client, permitDir), deployment);
  const block = await client.getBlock({ blockTag: 'latest' });
  if (!block.hash || block.number === null) throw new HttpError('unavailable');
  if (await verifyDeployment(deployment, registry, block.number, reader) !== 'IdentityRegistry') throw new HttpError('simulation');
  const code = await reader.getCode(registry, block.number);
  if (!code || code === '0x') throw new HttpError('simulation');
  await reader.checkIdentityBindings(block.number);
  const appId = BigInt(id);
  if (appId <= 0n) throw new HttpError('identity-not-ready');
  const [latestId, app, isVerified] = await Promise.all([
    client.readContract({ address: registry, abi: identityFinalizeAbi, functionName: 'latestApplicationOf', args: [session], blockNumber: block.number }),
    client.readContract({ address: registry, abi: identityFinalizeAbi, functionName: 'applications', args: [appId], blockNumber: block.number }),
    client.readContract({ address: registry, abi: identityFinalizeAbi, functionName: 'isVerified', args: [session], blockNumber: block.number }),
  ]);
  if (latestId !== appId || app[0].toLowerCase() !== session.toLowerCase() || Number(app[5]) !== 1 || block.timestamp < app[4] || isVerified) {
    throw new HttpError('identity-not-ready');
  }
  const sim = await reader.simulate({ from: session, to: registry, data: built.data, value: 0n }, block.number, built.intent);
  if (!sim || sim.success !== true || typeof sim.gas !== 'bigint' || sim.gas <= 0n || sim.gas > 3_000_000n ||
      sim.effects?.before !== 1n || sim.effects?.after !== 3n) throw new HttpError('simulation');
  const finalHash = await reader.getBlockHash(block.number);
  if (!finalHash || finalHash.toLowerCase() !== block.hash.toLowerCase()) throw new HttpError('simulation');
  return {
    deployment: deployment.label, from: session, to: registry, data: built.data, value: '0' as const,
    intent, contract: 'IdentityRegistry', method: built.method,
    simulation: { blockNumber: block.number.toString(), blockHash: block.hash, gas: sim.gas.toString(), status: 'success' as const },
  };
}

async function checkForkIdentityFinalizeReceipt(binding: DeploymentBinding, session: Address, intent: { kind: 'identity.finalize'; id: string }, hash: `0x${string}`) {
  const result = await checkWebReceipt(binding, session, intent, hash, undefined, false);
  if (result.status !== 'success') throw new HttpError('simulation');
  const registry = binding.deployment.contracts.IdentityRegistry?.address;
  if (!registry) throw new HttpError('simulation');
  const receipt = await binding.client.getTransactionReceipt({ hash });
  const appId = BigInt(intent.id);
  if (receipt.status !== 'success' || receipt.blockNumber !== BigInt(result.blockNumber)) throw new HttpError('simulation');
  let finalized = false;
  let rejected = false;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== registry.toLowerCase() || !log.topics.length) continue;
    try {
      const event = decodeEventLog({ abi: identityFinalizeAbi, data: log.data, topics: [...log.topics] as [`0x${string}`, ...`0x${string}`[]] });
      if (event.eventName === 'ApplicationFinalized' && event.args.applicationId === appId && event.args.account.toLowerCase() === session.toLowerCase()) finalized = true;
      if (event.eventName === 'ApplicationRejected' && event.args.applicationId === appId) rejected = true;
    } catch { /* ignore unrelated logs */ }
  }
  if (!finalized || rejected) throw new HttpError('simulation');
  const [app, isVerified] = await Promise.all([
    binding.client.readContract({ address: registry, abi: identityFinalizeAbi, functionName: 'applications', args: [appId], blockNumber: receipt.blockNumber }),
    binding.client.readContract({ address: registry, abi: identityFinalizeAbi, functionName: 'isVerified', args: [session], blockNumber: receipt.blockNumber }),
  ]);
  if (app[0].toLowerCase() !== session.toLowerCase() || Number(app[5]) !== 3 || !isVerified) throw new HttpError('simulation');
  return result;
}

function validPermitDir(dir: string | undefined): string | undefined {
  if (!dir) return undefined;
  try {
    const st = lstatSync(dir);
    if (!st.isSymbolicLink() && st.isDirectory() && (st.mode & 0o777) === 0o700) return dir;
  } catch { /* missing or unreadable permit dir keeps capability off */ }
  return undefined;
}

// signal: on a signing-check result the SDK's `calls` is collateral-sequence metadata (check-transaction.js:102-123: the
// remaining steps, head === this checked transaction, tail === the funded action), not a wallet batch authorization. Returns the
// permit input for exactly the current checked transaction; `calls` is dropped only when that structure is confirmed. Anything
// else keeps `calls`, so the unchanged writer refuses it. Later steps get no permit here: each needs its own signing-check.
export function currentStepPermitInput(checked: { from: string; to: string; data: string; value: '0'; intent?: unknown; fundingIntent?: unknown; calls?: unknown }, chainId: number) {
  const tx = { chainId, from: checked.from, to: checked.to, data: checked.data, value: checked.value };
  const { calls } = checked;
  if (calls === undefined) return { tx };
  const kind = (i: unknown) => (i && typeof i === 'object' && typeof (i as { kind?: unknown }).kind === 'string' ? (i as { kind: string }).kind : undefined);
  const steps = Array.isArray(calls) && calls.length > 0 && calls.every(c => c && typeof c === 'object' && kind(c.intent) && typeof c.to === 'string' && typeof c.data === 'string')
    ? calls as { intent: unknown; to: string; data: string }[] : undefined;
  const funded = kind(checked.fundingIntent ?? checked.intent);
  const head = steps?.[0];
  const sequenceHead = steps !== undefined && head !== undefined && funded !== undefined
    && checked.value === '0'
    && typeof checked.to === 'string' && typeof checked.data === 'string'
    && head.to.toLowerCase() === checked.to.toLowerCase() && head.data.toLowerCase() === checked.data.toLowerCase()
    && kind(head.intent) === kind(checked.intent)
    && (checked.fundingIntent !== undefined) === (steps.length > 1)
    && steps.findIndex(c => kind(c.intent) === funded) === steps.length - 1;
  return sequenceHead ? { tx } : { tx, calls };
}

function writeFinalizePermit(permitDir: string, binding: DeploymentBinding, checked: Awaited<ReturnType<typeof checkForkIdentityFinalize>>) {
  const dir = validPermitDir(permitDir);
  const checkpoint = binding.deployment.checkpoint;
  if (!dir || !checkpoint) throw new HttpError('wallet-actions-disabled');
  const pinBlock = String(checkpoint.blockNumber);
  const pinHash = checkpoint.blockHash.toLowerCase();
  const account = checked.from.toLowerCase();
  const registry = checked.to.toLowerCase();
  const calldata = checked.data.toLowerCase();
  const key = createHash('sha256')
    .update(`v1|identity.finalize|test-dao-fork|31337|${pinBlock}|${pinHash}|${account}|${registry}|${calldata}`)
    .digest('hex');
  const issuedAtMs = Date.now();
  const payload = JSON.stringify({
    v: 1, scope: 'identity.finalize', profile: 'test-dao-fork', chainId: 31337,
    checkpoint: { blockNumber: Number(checkpoint.blockNumber), blockHash: pinHash },
    account, applicationId: checked.intent.id, registry, calldata,
    issuedAtMs, expiresAtMs: issuedAtMs + 60_000,
  });
  const tmp = join(dir, `.tmp-${randomUUID()}`);
  const target = join(dir, `permit-${key}.json`);
  try {
    writeFileSync(tmp, payload, { mode: 0o600, flag: 'wx' });
    renameSync(tmp, target);
  } catch {
    try { unlinkSync(tmp); } catch { /* ignore cleanup error */ }
    throw new HttpError('unavailable');
  }
}
const longForumWrites = new Set(['/api/write/post', '/api/write/reply', '/api/write/edit-post', '/api/write/draft', '/api/write/proposal-post']);

const appFiles = new Map(['/favicon.svg', '/favicon.ico', '/limits.json', '/forum-shell.js', '/forum-shell.css', '/theme.js', '/empty-state.js', '/index.html', '/app.js', '/governance-amount.js', '/app.css', '/detail.css', '/dispute.css', '/case-brief.js', '/surface.css', '/wiki.css', '/wiki.js', '/social.css', '/social-prototype.css', '/social.js', '/community-forum.js', '/community-wiki.js', '/wiki-render.js', '/display-error.js', '/safe-markdown.js', '/identity.js', '/case-signing.js', '/signing-ledger.js', '/confirmation.js', '/session-controls.js', '/wallet.js', '/walletconnect.js', '/fonts/inter-latin-wght-normal.woff2', '/fonts/jetbrains-mono-latin-wght-normal.woff2'].map(path =>
  [path, readFileSync(new URL('./app' + path, import.meta.url))]));
appFiles.set('/amount.js', readFileSync(new URL(import.meta.resolve('@1hive/honey-sdk/format-amount'))));
const llmsTemplate = readFileSync(new URL('./llms.txt', import.meta.url), 'utf8');
const appMedia: Record<string, string> = { '/favicon.svg': 'image/svg+xml', '/favicon.ico': 'image/x-icon', '/limits.json': 'application/json', '/forum-shell.js': 'text/javascript', '/forum-shell.css': 'text/css', '/theme.js': 'text/javascript', '/empty-state.js': 'text/javascript', '/index.html': 'text/html', '/app.js': 'text/javascript', '/governance-amount.js': 'text/javascript', '/amount.js': 'text/javascript', '/app.css': 'text/css', '/detail.css': 'text/css', '/dispute.css': 'text/css', '/case-brief.js': 'text/javascript', '/surface.css': 'text/css', '/wiki.css': 'text/css', '/wiki.js': 'text/javascript', '/social.css': 'text/css', '/social-prototype.css': 'text/css', '/social.js': 'text/javascript', '/community-forum.js': 'text/javascript', '/community-wiki.js': 'text/javascript', '/wiki-render.js': 'text/javascript', '/display-error.js': 'text/javascript', '/safe-markdown.js': 'text/javascript', '/identity.js': 'text/javascript', '/case-signing.js': 'text/javascript', '/signing-ledger.js': 'text/javascript', '/confirmation.js': 'text/javascript', '/session-controls.js': 'text/javascript', '/wallet.js': 'text/javascript', '/walletconnect.js': 'text/javascript', '/fonts/inter-latin-wght-normal.woff2': 'font/woff2', '/fonts/jetbrains-mono-latin-wght-normal.woff2': 'font/woff2' };
// Serve the browser-safe Keccak modules used to validate EIP-55 request accounts.
const hashModule = new URL(import.meta.resolve('@noble/hashes/sha3'));
const hashLicense = readFileSync(new URL('../LICENSE', hashModule), 'utf8');
for (const file of ['sha3.js', '_u64.js', 'utils.js', 'crypto.js']) {
  const source = readFileSync(new URL('./' + file, hashModule), 'utf8');
  const path = '/request-hash/' + file;
  appFiles.set(path, Buffer.from('/*!\n' + hashLicense + '*/\n' + source.replace("'@noble/hashes/crypto'", "'./crypto.js'")));
  appMedia[path] = 'text/javascript';
}
const requestLinkModule = readFileSync(new URL('./app/request-link.js', import.meta.url), 'utf8');
appFiles.set('/request-link.js', Buffer.from(requestLinkModule.replace("'@noble/hashes/sha3'", "'./request-hash/sha3.js'")));
appMedia['/request-link.js'] = 'text/javascript';
const appEtags = new Map([...appFiles].map(([assetPath, content]) => [
  assetPath,
  `"${createHash('sha256').update(content).digest('hex').slice(0, 16)}"`,
]));
const apiHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};
const errors = {
  'auth-required': [401, 'Connect your wallet to continue.'],
  'auth-failed': [401, 'Could not finish connecting. Try again.'],
  'invalid': [400, 'Invalid request. Check the fields and try again.'],
  'forbidden': [403, 'This request is outside the configured Honey origin or unavailable here.'],
  'proposal-not-found': [404, 'Proposal not found.'],
  'decision-not-found': [404, 'Decision not found.'],
  'post-not-found': [404, 'Post not found.'],
  'missing': [404, 'Unknown route.'],
  'method': [405, 'Unsupported method.'],
  'large': [413, 'Request exceeds the allowed size.'],
  'wallet-actions-disabled': [403, 'On-chain wallet actions are unavailable for this deployment.'],
  'writes-disabled': [403, 'Writes require an explicitly configured and verified deployment.'],
  'verification-paused': [503, 'Requests are paused until the configured deployment verifies.'],
  'binding-unavailable': [503, 'DAO verification is unavailable. Try again shortly.'],
  'rate-limited': [429, 'Too many requests. Try again shortly.'],
  'store-capacity': [507, 'Community storage is full. Contact the operator.'],
  'busy': [429, 'Too many requests are running. Try again shortly.'],
  'unavailable': [502, 'Could not load this information. Try again.'],
  'wrong-chain': [502, 'The app reached a different network. Check your network and try again.'],
  'support-balance': [422, 'Your wallet holds less than the support amount. Enter a smaller amount.'],
  'simulation': [422, 'This action could not go through. Review the action details, then reload the page to check the current state.'],
  'cancellation-not-ready': [422, 'This proposal could not be cancelled. Check that it is still open and you are using the wallet that submitted it.'],
  'execution-not-ready': [422, 'This proposal cannot be executed on the selected local network.'],
  'case-action-not-ready': [422, 'This Disputes action is not available for the current case.'],
  'appeal-not-ready': [422, 'A current, linked appeal window could not be verified.'],
  'escalation-not-ready': [422, 'This escalation is not available. Check the current challenge, response deadline, submitter address and funding.'],
  'escalation-stale': [409, 'The fee approval has changed. Check the current fee before continuing.'],
  'evidence-not-ready': [422, 'Only a party to an open Dispute can add evidence. Check your account and the case.'],
  'challenge-not-ready': [422, 'This challenge is unavailable. Check your eligibility, balance and allowance.'],
  'challenge-stale': [409, 'The required approval has changed. Check the current collateral and fee before continuing.'],
  'decision-cannot-vote': [422, 'This account cannot vote on this decision.'],
  'decision-cannot-enact': [422, 'This decision cannot be enacted yet.'],
  'decision-not-ready': [422, 'This Decision ballot is not available. Check the local profile, current vote state and voter eligibility.'],
  'jury-not-ready': [422, 'No eligible Keeper action for this request. Reload the case and check the wallet, round and voting period.'],
  'stake-not-configured': [404, 'This profile has no reviewed Honey staking Disputes system configured.'],
  'identity-not-ready': [422, 'Identity action is unavailable. Check the deposit, deadline and account, then try again.'],
  'stake-ineligible': [422, 'This wallet is not eligible to stake as a Keeper. Check its identity verification.'],
  'stake-hidden-votes': [422, 'Keeper staking is off. Cases here use hidden rulings, which this app cannot cast, so a drawn Keeper could not rule and would lose the amount held for the seat.'],
  'stake-juror-cap': [422, 'That stake exceeds the maximum allowed per Keeper in this court. Enter a smaller amount.'],
  'stake-total-cap': [422, 'That stake exceeds the court’s remaining total stake capacity. Enter a smaller amount.'],
  'stake-paused': [422, 'Keeper staking is currently paused by the court. Try again later.'],
  'stake-court-limit': [422, 'This wallet is already staked in the maximum number of courts.'],
  'stake-not-ready': [422, 'Check the minimum stake, your available balance and your token allowance, then try again.'],
  'timeout': [504, 'The request timed out. Try again.']
} as const;
type ErrorCode = keyof typeof errors;
class HttpError extends Error { constructor(readonly code: ErrorCode) { super(code); } }
function send(res: ServerResponse, status: number, data: unknown, headers?: OutgoingHttpHeaders) {
  if (!res.destroyed && !res.writableEnded) res.writeHead(status, { ...apiHeaders, 'Content-Type': 'application/json; charset=utf-8', ...headers }).end(JSON.stringify(data));
}

export type Runner = (q: Query, signal: AbortSignal) => Promise<unknown>;
export function workerRunner(p: Profile, metrics?: RpcMetrics): Runner {
  const history = createLogHistory(p, metrics?.count);
  return (q, signal) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const historyLifetime = new AbortController();
    const scan = history({ remaining: maxRequestLogCalls, signal: historyLifetime.signal });
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
      workerData: { profile: p, query: q }, env: p.env, execArgv: [], stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 128 }
    });
    let reply: { ok: boolean; data?: unknown; code?: ErrorCode } | undefined;
    function stop() { historyLifetime.abort(); void worker.terminate(); }
    signal.addEventListener('abort', stop, { once: true });
    worker.on('message', result => {
      if (result.scan) {
        const { id, filter } = result.scan as { id: number; filter: HistoryFilter };
        void scan(filter).then(
          data => { if (worker.threadId !== -1) worker.postMessage({ id, data }); },
          error => { if (worker.threadId !== -1) worker.postMessage({ id, code: error instanceof QueryFailure ? error.code : 'unavailable' }); },
        );
      } else if (result.rpcMethod) metrics?.count(result.rpcMethod);
      else { reply = result; stop(); }
    });
    worker.once('error', () => { reply = undefined; });
    // Hold the concurrency slot until the worker and its outstanding reads have stopped.
    worker.once('exit', () => {
      historyLifetime.abort();
      signal.removeEventListener('abort', stop);
      if (signal.aborted) reject(new HttpError('timeout'));
      else if (reply?.ok) resolve(reply.data);
      else reject(new HttpError(reply?.code && Object.hasOwn(errors, reply.code) ? reply.code : 'unavailable'));
    });
  });
}

function isModerator(account: string | undefined): boolean {
  return !!account && (process.env.HONEY_APP_MODERATORS || '').split(',')
    .some(value => value.trim().toLowerCase() === account.toLowerCase());
}

const address = z.string().refine(validAddress).transform(s => s as `0x${string}`);
const hnyAmount = z.string().refine(s => {
  const match = /^(0|[1-9]\d{0,58})(?:\.(\d{1,18}))?$/.exec(s);
  return match !== null && BigInt(match[1] + (match[2] || '').padEnd(18, '0')) < 2n ** 256n;
});
const zeroBeneficiary = '0x0000000000000000000000000000000000000000';
// A 2048-character base64url request can carry up to 1536 bytes of JSON.
const simulation = z.strictObject({ from: address, beneficiary: z.union([address,z.literal(zeroBeneficiary)]), title: z.string().trim().min(1).max(160),
  link: z.string().trim().min(1).max(1536), amount: hnyAmount, stable: z.boolean() }).refine(v => v.beneficiary !== zeroBeneficiary || (!v.stable && /^0(?:\.0+)?$/.test(v.amount)));
const stake = z.strictObject({ account: address, target: hnyAmount, blockHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional() });

const allowanceSnapshot = { account: address, blockHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional() };
const allowance = z.discriminatedUnion('mode', [
  z.strictObject({ ...allowanceSnapshot, mode: z.literal('increase'), target: hnyAmount }),
  z.strictObject({ ...allowanceSnapshot, mode: z.literal('clear'), target: hnyAmount.optional() })
]);
const id = z.string().refine(validId);
const identityHash = z.string().regex(/^0x[a-fA-F0-9]{64}$/).transform(s => s as `0x${string}`);
const rawAmount = z.string().regex(/^(0|[1-9]\d{0,77})$/).refine(s => BigInt(s) > 0n && BigInt(s) < 2n ** 256n);
const identityAction = z.union([
  z.strictObject({...allowanceSnapshot, action:z.literal('apply'), evidenceHash:identityHash}),
  z.strictObject({...allowanceSnapshot, action:z.literal('approve-and-apply'), amount:rawAmount, evidenceHash:identityHash}),
  z.strictObject({...allowanceSnapshot, action:z.literal('deposit-and-apply'), evidenceHash:identityHash}),
  z.strictObject({...allowanceSnapshot, action:z.literal('approve-registry'), amount:z.union([z.literal('0'),rawAmount]), evidenceHash:identityHash}),
  z.strictObject({...allowanceSnapshot, action:z.literal('approve'), amount:z.union([z.literal('0'),rawAmount]), fundingAmount:rawAmount.optional()}),
  ...(['deposit', 'fund-fee', 'approve-manager'] as const).map(action => z.strictObject({...allowanceSnapshot, action:z.literal(action), amount:rawAmount})),
  ...(['finalize', 'resolve-application', 'resolve-member', 'default-application', 'default-member'] as const).map(action => z.strictObject({...allowanceSnapshot, action:z.literal(action), id})),
  ...(['challenge-application', 'defend-application', 'defend-member'] as const).map(action => z.strictObject({...allowanceSnapshot, action:z.literal(action), id, evidenceHash:identityHash})),
  z.strictObject({...allowanceSnapshot, action:z.literal('challenge-member'), member:address, evidenceHash:identityHash})
]);
const kind = z.enum(['proposals', 'votes']);
const escalation = z.strictObject({ ...allowanceSnapshot, kind, id });
const evidence = z.strictObject({ ...allowanceSnapshot, kind, id, reference: z.string().refine(publicEvidenceReference) });
const conviction = z.strictObject({ id, account: address, amount: hnyAmount });
const settlePreview = z.strictObject({account:address,actionId:id});
const retrieve = z.strictObject({ account:address, amount:hnyAmount });
const convictionExecute = z.strictObject({id, account:address});
const decisionExecute = z.strictObject({ id, account:address, executionScript:z.string().regex(/^0x(?:[a-fA-F0-9]{2}){1,1500}$/) });
const decision = z.strictObject({ id, account: address, supports: z.boolean(), principal: address.optional() });
const keeperAction = z.strictObject({ ...allowanceSnapshot, blockHash: allowanceSnapshot.blockHash.transform(hash => hash as `0x${string}` | undefined), action: z.enum(['collect', 'apply-waiting', 'reopen-staking']) });
const caseAction = z.strictObject({id, account:address, blockHash:z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional(), action:z.enum(['open-appeal','close-appeal','settle-rewards','deliver-ruling','resolve','pass-phase','draw','start-voting'])});
const challengeApproval = z.strictObject({ ...allowanceSnapshot, kind, id, offerHny: hnyAmount, context: z.string().trim().min(1).max(500).refine(s => Buffer.byteLength(s, 'utf8') <= 1024 && detectLikelySecret(s).length === 0) });
const challenge = z.strictObject({ ...allowanceSnapshot, kind, id, offerHny: hnyAmount,
  context: z.string().trim().min(1).max(500).refine(s => Buffer.byteLength(s, 'utf8') <= 1024 && detectLikelySecret(s).length === 0)
});
const ballot = z.strictObject({ kind: z.enum(['proposals', 'votes']), id, account: address, roundId: id,
  voteIds: z.array(id).min(1).max(16).refine(ids => new Set(ids).size === ids.length),
  choice: z.enum(['refuse', 'challenger', 'submitter']), justification: z.string().max(500) });
async function readBody(req: IncomingMessage, maxBytes=4096): Promise<unknown> {
  if (req.headers['content-type'] !== 'application/json' || req.headers['transfer-encoding']) throw new HttpError('invalid');
  const size = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(size) || size < 1) throw new HttpError('invalid');
  if (size > maxBytes) throw new HttpError('large');
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new HttpError('large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw new HttpError('invalid'); }
}
async function preview(req: IncomingMessage, path: string): Promise<Query> {
  const body = await readBody(req);
  try {
    if (path === '/api/preview/conviction-execute') return { op: 'conviction-execute-preview', input: convictionExecute.parse(body) };
    if (path === '/api/preview/case-action') return { op: 'case-action-preview', input: caseAction.parse(body) };
    if (path === '/api/preview/identity') return { op: 'identity-flow', input: identityAction.parse(body) };
    if (path === '/api/preview/escalation') return { op: 'escalation-preview', input: escalation.parse(body) };
    if (path === '/api/preview/evidence') return { op: 'evidence-preview', input: evidence.parse(body) };
    if (path === '/api/preview/challenge-approval') return { op: 'challenge-approval', input: challengeApproval.parse(body) };
    if (path === '/api/preview/challenge') return { op: 'challenge-preview', input: challenge.parse(body) };
    if (path === '/api/preview/escalation-approval') return {op:'escalation-approval',input:escalation.parse(body)};
    if (path === '/api/preview/settle') return {op:'settle-preview',input:settlePreview.parse(body)};
    if (path === '/api/preview/retrieve') return {op:'retrieve-preview',input:retrieve.parse(body)};
    if (path === '/api/preview/conviction-stake' || path === '/api/preview/conviction-withdraw') return { op: 'conviction-preview', input: { ...conviction.parse(body), ...(path.endsWith('-withdraw') ? {direction:'withdraw' as const} : {}) } };
    if (path === '/api/preview/decision-execute') return { op: 'decision-execute-preview', input: decisionExecute.parse(body) };
    if (path === '/api/preview/decision-vote') return { op: 'decision-preview', input: decision.parse(body) };
    if (path === '/api/preview/stake-allowance') return { op: 'stake-allowance', input: allowance.parse(body) };
    if (path === '/api/preview/stake') return { op: 'stake-preview', input: stake.parse(body) };
    if (path === '/api/preview/keeper-action') { const input = keeperAction.parse(body); return input.action === 'collect' ? { op: 'keeper-collect-preview', input } : input.action === 'reopen-staking' ? { op: 'keeper-reopen-preview', input } : { op: 'keeper-queue-preview', input }; }
    return path === '/api/preview/jury' ? { op: 'jury-preview', input: ballot.parse(body) } : { op: 'preview', input: simulation.parse(body) };
  }
  catch { throw new HttpError('invalid'); }
}

// enroll: the private fork may sign only the member's own enrollment sequence (v0.3.0 single-tx approveAndCall /
// depositAndApply or legacy approve exact shortfall or clear, deposit exact shortfall, approve the registry for exact bond,
// apply). Everything else identity-related keeps its existing route and refusals.
type EnrollStep = { action: 'approve' | 'deposit' | 'approve-manager' | 'apply' | 'approve-and-apply' | 'deposit-and-apply' | 'approve-registry'; amount?: string; fundingAmount?: string };
function identityEnrollStep(intent: unknown, funding: unknown, batch: boolean): EnrollStep | undefined {
  const i = (intent && typeof intent === 'object' ? intent : {}) as { kind?: unknown; amount?: unknown; funding?: unknown };
  if (!(i.kind === 'identity.deposit' || i.kind === 'identity.approveManager' || i.kind === 'identity.apply' || i.kind === 'identity.approveAndApply' || i.kind === 'identity.depositAndApply' || (i.kind === 'token.approve' && (i.funding === 'identity.deposit' || i.funding === 'identity.depositAndApply')))) return undefined;
  if (batch) throw new HttpError('wallet-actions-disabled');
  if (i.kind === 'token.approve') {
    const f = (funding && typeof funding === 'object' ? funding : {}) as { kind?: unknown; amount?: unknown };
    if (i.funding === 'identity.depositAndApply') {
      if (f.kind !== 'identity.depositAndApply' || Object.keys(f).length !== 2) throw new HttpError('wallet-actions-disabled');
      return { action: 'approve-registry', amount: String(i.amount) };
    }
    if (f.kind !== 'identity.deposit' || Object.keys(f).length !== 2) throw new HttpError('wallet-actions-disabled');
    return { action: 'approve', amount: String(i.amount), fundingAmount: String(f.amount) };
  }
  if (funding !== undefined) throw new HttpError('wallet-actions-disabled');
  if (i.kind === 'identity.approveAndApply') return { action: 'approve-and-apply', amount: String(i.amount) };
  if (i.kind === 'identity.depositAndApply') return { action: 'deposit-and-apply' };
  return i.kind === 'identity.apply' ? { action: 'apply' } : { action: i.kind === 'identity.deposit' ? 'deposit' : 'approve-manager', amount: String(i.amount) };
}
function identityEnrollPreview(input: { action?: unknown; amount?: unknown; fundingAmount?: unknown }): EnrollStep | undefined {
  if (input.action !== 'approve' && input.action !== 'deposit' && input.action !== 'approve-manager' && input.action !== 'apply' && input.action !== 'approve-and-apply' && input.action !== 'deposit-and-apply' && input.action !== 'approve-registry') return undefined;
  if (input.action === 'approve' && input.fundingAmount === undefined) throw new HttpError('wallet-actions-disabled');
  if ((input.action === 'approve-and-apply' || input.action === 'approve-registry') && input.amount === undefined) throw new HttpError('wallet-actions-disabled');
  return { action: input.action, ...(input.amount !== undefined && { amount: String(input.amount) }), ...(input.fundingAmount !== undefined && { fundingAmount: String(input.fundingAmount) }) };
}
// A fresh SDK identity-flow quote for the session account (never a client value). Fresh members only; a missing or foreign
// bond-manager surface (quote managerAllowance null) fails closed.
async function checkEnrollQuote(run: (q: Query, signal: AbortSignal) => Promise<unknown>, account: string, step: EnrollStep) {
  const quote = await run({ op: 'identity-flow', input: { account: getAddress(account) } } as Query, AbortSignal.timeout(15000)) as Record<string, unknown>;
  const n = (v: unknown) => typeof v === 'string' && /^\d{1,78}$/.test(v) ? BigInt(v) : undefined;
  const bond = n(quote.applicationBond), available = n(quote.available), balance = n(quote.balance), allowance = n(quote.allowance), manager = n(quote.managerAllowance);
  if (typeof quote.account !== 'string' || quote.account.toLowerCase() !== account.toLowerCase() || quote.verified !== false || quote.application !== null ||
    bond === undefined || bond <= 0n || available === undefined || balance === undefined || allowance === undefined || manager === undefined) throw new HttpError('identity-not-ready');
  const shortfall = bond > available ? bond - available : 0n;
  const amount = step.amount === undefined ? undefined : BigInt(step.amount);
  const singleTx = quote.singleTxApplySupported === true, approveAndCall = quote.approveAndCallSupported === true, regAllowance = n(quote.registryAllowance);
  // A partial nonzero allowance must be cleared to 0 first (no direct partial -> full change; clearing only removes permission).
  // Only a zero allowance may be raised, only to the exact shortfall, and only when the member's balance can fund that deposit now.
  const ok = step.action === 'approve-and-apply' ? singleTx && approveAndCall && available === 0n && regAllowance === 0n && balance >= bond && amount === bond
    : step.action === 'deposit-and-apply' ? singleTx && available === 0n && regAllowance !== undefined && regAllowance >= bond && balance >= bond && amount === undefined
    : step.action === 'approve-registry' ? singleTx && available === 0n && regAllowance !== undefined && regAllowance < bond && (regAllowance === 0n ? !approveAndCall && amount === bond && balance >= bond : amount === 0n)
    : step.action === 'approve' ? shortfall > 0n && allowance < shortfall && step.fundingAmount !== undefined && BigInt(step.fundingAmount) === shortfall &&
      (allowance === 0n ? amount === shortfall && balance >= shortfall : amount === 0n)
    : step.action === 'deposit' ? shortfall > 0n && balance >= shortfall && allowance >= shortfall && amount === shortfall
    : step.action === 'approve-manager' ? shortfall === 0n && manager < bond && amount === bond
    : shortfall === 0n && manager >= bond && amount === undefined;
  if (!ok) throw new HttpError('identity-not-ready');
}

// Private previews act only as the authenticated private member: the request's single sender field (account or from)
// must be that member. Beneficiary, member, principal or other targets never stand in; a missing or ambiguous sender fails closed.
function privatePreviewActor(input: unknown, member: string): `0x${string}` {
  const i = (input && typeof input === 'object' ? input : {}) as { account?: unknown; from?: unknown };
  const senders = [i.account, i.from].filter(v => v !== undefined);
  if (senders.length !== 1 || typeof senders[0] !== 'string' || senders[0].toLowerCase() !== member.toLowerCase()) throw new HttpError('forbidden');
  return member as `0x${string}`;
}
// Detect phase-2 and malformed passPhase requests, including nested shapes. Only the exact private single-writer form may proceed.
function reopenCapability(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 8) return false;
  const o = value as Record<string, unknown>;
  if (o.kind === 'court.passPhase' && o.phase !== '0' && o.phase !== '1') return true;
  return Object.values(o).some(v => reopenCapability(v, depth + 1));
}
// keeper-open-api: the only reopen body a signing path may ever accept. Exact own keys; string phase '2'; no fundingIntent,
// walletBatch, application, batch or extra intent fields. signing-receipt additionally requires its (already validated) hash.
function exactReopenSigning(body: Record<string, unknown>, receipt: boolean): boolean {
  if (Object.keys(body).sort().join(',') !== (receipt ? 'from,hash,intent' : 'from,intent')) return false;
  if (typeof body.from !== 'string' || (receipt && typeof body.hash !== 'string')) return false;
  const intent = body.intent;
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) return false;
  const i = intent as Record<string, unknown>;
  return Object.keys(i).sort().join(',') === 'kind,phase' && i.kind === 'court.passPhase' && i.phase === '2';
}
// Fresh reopen-staking quote through the normal query runner. Any failure or
// any result other than the reviewed 2 -> 0 court step for this account refuses the signing-check.
async function checkReopenQuote(run: (q: Query, signal: AbortSignal) => Promise<unknown>, account: string, expectedChainId: number) {
  let quote: Record<string, any>;
  try { quote = await run({ op: 'keeper-reopen-preview', input: { account: getAddress(account), action: 'reopen-staking' } } as Query, AbortSignal.timeout(15000)) as Record<string, any>; }
  catch { throw new HttpError('wallet-actions-disabled'); }
  if (!quote || quote.submitted !== false || quote.intent?.kind !== 'court.passPhase' || quote.intent?.phase !== '2' || quote.phase?.from !== '2' || quote.phase?.to !== '0' ||
      typeof quote.tx?.from !== 'string' || quote.tx.from.toLowerCase() !== account.toLowerCase() || quote.tx?.chainId !== expectedChainId) throw new HttpError('wallet-actions-disabled');
}

function readRoute(url: URL, p: Profile): Query {
  const caseActions = /^\/api\/case-actions\/([^/]+)$/.exec(url.pathname);
  if (caseActions) {
    const account = url.searchParams.get('account');
    const hash = url.searchParams.get('blockHash');
    if ([...url.searchParams.keys()].some(k => !['account','blockHash'].includes(k)) || url.searchParams.getAll('account').length !== 1 || url.searchParams.getAll('blockHash').length > 1 || !validId(caseActions[1]!) || !account || !validAddress(account) || (hash !== null && !/^0x[0-9a-fA-F]{64}$/.test(hash))) throw new HttpError('invalid');
    return {op:'case-actions',input:{id:caseActions[1]!,account,...(hash ? {atBlockHash:hash as `0x${string}`} : {})}};
  }
  if (url.pathname === '/api/identity-flow') {
    if ([...url.searchParams.keys()].some(k => !['account', 'member'].includes(k)) || url.searchParams.getAll('account').length !== 1 || url.searchParams.getAll('member').length > 1) throw new HttpError('invalid');
    const account = address.parse(url.searchParams.get('account'));
    const member = url.searchParams.has('member') ? address.parse(url.searchParams.get('member')) : undefined;
    return { op: 'identity-flow', input: { account, ...(member ? { member } : {}) } };
  }
  if (url.pathname === '/api/identity-bond' || url.pathname === '/api/own-challenges' || url.pathname === '/api/agreement-deposits') {
    const account = url.searchParams.get('account');
    if ([...url.searchParams.keys()].length !== 1 || !account || !validAddress(account)) throw new HttpError('invalid');
    return { op: url.pathname === '/api/identity-bond' ? 'identity-bond' : url.pathname === '/api/own-challenges' ? 'own-challenges' : 'agreement-deposits', account };
  }
  const decisionAccount = /^\/api\/decision-account\/([^/]+)$/.exec(url.pathname);
  if (decisionAccount) {
    const account = url.searchParams.get('account');
    if ([...url.searchParams.keys()].length !== 1 || !account || !validAddress(account) || !validId(decisionAccount[1]!)) throw new HttpError('invalid');
    return { op: 'decision-account', id: decisionAccount[1]!, account };
  }
  const actionDeposit = /^\/api\/action-deposit\/(proposals|votes)\/([^/]+)$/.exec(url.pathname);
  if (actionDeposit) {
    const account = url.searchParams.get('account');
    if ([...url.searchParams.keys()].length !== 1 || !account || !validAddress(account) || !validId(actionDeposit[2]!)) throw new HttpError('invalid');
    return { op:'action-deposit', kind:actionDeposit[1] as 'proposals' | 'votes', id:actionDeposit[2]!, account };
  }
  if (url.pathname === '/api/identity') {
    const account = url.searchParams.get('account');
    if ([...url.searchParams.keys()].length !== 1 || !account || !validAddress(account)) throw new HttpError('invalid');
    return { op: 'identity', account };
  }
  if (url.pathname === '/api/wallet-balance' || url.pathname === '/api/support-summary') {
    const account = url.searchParams.get('account');
    if ([...url.searchParams.keys()].length !== 1 || !account || !validAddress(account)) throw new HttpError('invalid');
    return { op: url.pathname === '/api/support-summary' ? 'support-summary' : 'wallet-balance', account };
  }
  if (url.pathname === '/api/keeper' || url.pathname === '/api/keeper-cases') {
    const cases = url.pathname === '/api/keeper-cases';
    const keys = [...url.searchParams.keys()], account = url.searchParams.get('account');
    const page = url.searchParams.get('page') ?? '1';
    if (new Set(keys).size !== keys.length || keys.some(k => k !== 'account' && !(cases && k === 'page')) ||
        !/^[1-9]\d{0,3}$/.test(page) || (cases && !account) || (account !== null && !validAddress(account))) throw new HttpError('invalid');
    return cases ? { op: 'keeper-cases', account: account as `0x${string}`, page: Number(page) } :
      { op: 'keeper', ...(account ? { account: account as `0x${string}` } : {}) };
  }
  if (url.pathname === '/api/stake') {
    const account = url.searchParams.get('account');
    if ([...url.searchParams.keys()].length !== 1 || !account || !validAddress(account)) throw new HttpError('invalid');
    return { op: 'stake', input: { account } };
  }
  if (url.pathname === '/api/account-proposals') {
    const keys=[...url.searchParams.keys()], account=url.searchParams.get('account'), page=url.searchParams.get('page') ?? '1';
    if (new Set(keys).size !== keys.length || keys.some(k => k !== 'account' && k !== 'page') || !account || !validAddress(account) || !/^[1-9]\d{0,4}$/.test(page)) throw new HttpError('invalid');
    return {op:'account-proposals',account,page:Number(page)};
  }
  if (url.pathname === '/api/jury-inbox') {
    const keys = [...url.searchParams.keys()];
    const account = url.searchParams.get('account');
    const page = url.searchParams.get('page') ?? '1';
    if (new Set(keys).size !== keys.length || keys.some(k => k !== 'account' && k !== 'page') ||
        !account || !validAddress(account) || !/^[1-9]\d{0,4}$/.test(page)) throw new HttpError('invalid');
    return { op: 'jury-inbox', account, page: Number(page) };
  }
  const decisionRead = /^\/api\/decisions(?:\/([^/]+))?$/.exec(url.pathname);
  if (decisionRead) {
    const keys = [...url.searchParams.keys()], account = url.searchParams.get('account'), page = url.searchParams.get('page') ?? '1';
    if (new Set(keys).size !== keys.length || keys.some(k => k !== 'account' && k !== 'page') || (account !== null && !validAddress(account)) || !/^[1-9]\d{0,4}$/.test(page)) throw new HttpError('invalid');
    if (decisionRead[1]) {
      if (!validId(decisionRead[1]) || url.searchParams.has('page')) throw new HttpError('invalid');
      return { op: 'decision', id: decisionRead[1], ...(account ? { account } : {}) };
    }
    return { op: 'decisions', page: Number(page), ...(account ? { account } : {}) };
  }
  const list = /^\/api\/(proposals|votes|cases)$/.exec(url.pathname);
  if (list) {
    const page = url.searchParams.get('page') ?? '1';
    const state = url.searchParams.get('state');
    const include = url.searchParams.get('include');
    const keys = [...url.searchParams.keys()];
    if (!/^[1-9]\d{0,4}$/.test(page) || new Set(keys).size !== keys.length || keys.some(k => k !== 'page' && k !== 'state' && k !== 'include') ||
        (include !== null && (list[1] !== 'cases' || include !== 'resolved')) ||
        (state !== null && (list[1] === 'cases' || p.source !== 'gardens' || !indexedStates.includes(state as IndexedState)))) throw new HttpError('invalid');
    return { op: 'list', area: list[1] as Area, page: Number(page), ...(state ? { state: state as IndexedState } : {}), ...(include ? { includeResolved: true } : {}) };
  }
  const jury = /^\/api\/jury\/(proposals|votes)\/([^/]+)$/.exec(url.pathname);
  if (jury) {
    const account = url.searchParams.get('account');
    if ([...url.searchParams.keys()].length !== 1 || !validId(jury[2]!) || !account || !validAddress(account)) throw new HttpError('invalid');
    return { op: 'jury', input: { kind: jury[1] as Kind, id: jury[2]!, account } };
  }
  const quote = /^\/api\/(challenge|evidence|escalation)\/(proposals|votes)\/([^/]+)$/.exec(url.pathname);
  if (quote) {
    const account = url.searchParams.get('account');
    if ([...url.searchParams.keys()].length !== 1 || !validId(quote[3]!) || !account || !validAddress(account)) throw new HttpError('invalid');
    return { op: quote[1] === 'evidence' ? 'evidence' : quote[1] === 'escalation' ? 'escalation' : 'challenge', input: { kind: quote[2] as Kind, id: quote[3]!, account } };
  }
  const appeal = /^\/api\/appeal\/(proposals|votes)\/([^/]+)$/.exec(url.pathname);
  if (appeal) {
    if (url.search || !validId(appeal[2]!)) throw new HttpError('invalid');
    return { op: 'appeal', kind: appeal[1] as Kind, id: appeal[2]! };
  }
  const settlement = /^\/api\/settlement\/(proposals|votes)\/([^/]+)$/.exec(url.pathname);
  if (settlement) {
    if (url.search || !validId(settlement[2]!)) throw new HttpError('invalid');
    return { op: 'settlement', kind: settlement[1] as Kind, id: settlement[2]! };
  }
  const detail = /^\/api\/(proposals|votes)\/([^/]+)$/.exec(url.pathname);
  if (detail) {
    const keys = [...url.searchParams.keys()];
    const account = url.searchParams.get('account');
    if (!validId(detail[2]!) || keys.length > 1 || keys.some(k => k !== 'account') || (account !== null && (detail[1] !== 'proposals' || !validAddress(account)))) throw new HttpError('invalid');
    return { op: 'detail', kind: detail[1] as Kind, id: detail[2]!, ...(account ? { account } : {}) };
  }
  throw new HttpError('missing');
}

export type AppRoute = (context: { req: IncomingMessage; url: URL; origin: string }) => Promise<{ status: number; data: unknown }>;
export type AppDeployment = {
  profile: Profile;
  run: Runner;
  verifiedBinding?: DeploymentBinding;
  verify?: () => Promise<DeploymentBinding>;
  reverify?: boolean;
  metrics?: RpcMetrics;
  available?: () => boolean;
  routes?: ReadonlyMap<string, AppRoute>;
};

type AppOptions = {
  dataDir?: string;
  standing?: StandingSource;
  accounts?: Readonly<Record<string, keyof typeof participants>>;
  fixtureWrites?: boolean;
  /** Private governance mode, off unless the trusted runtime integration supplies the exact isolated test-dao-fork pins. */
  privateMode?: { sourceCheckpoint: { blockNumber: bigint; blockHash: string }; forkCheckpoint: { blockNumber: bigint; blockHash: string };
    /** Trusted runtime pin of the jury-draw randomness source. Absent: jury draw steps stay refused. Never taken from a request. */
    drawRng?: { address: `0x${string}`; codeHash: `0x${string}` } };
  fixtureTime?: number;
  standingCacheTtlMs?: number;
  indexStatusCacheTtlMs?: number;
  checkCacheTtlMs?: number;
};

// Production writes depend on a verified deployment supplied by the server entry point.
export function webServer(p: Profile, run: Runner, mode: 'profile' | 'fixture' = 'fixture',
  deadline = 20000, isolated?: AppDeployment, options?: AppOptions) {
  let activeBinding = isolated?.verifiedBinding;
  if (activeBinding && activeBinding.deployment.chainId !== isolated?.profile.chainId) throw Error('Deployment profile chain mismatch.');
  const walletConnectProjectId = process.env.HONEY_WALLETCONNECT_PROJECT_ID?.trim();
  const walletConnect = walletConnectProjectId ? walletConnectAssets() : undefined;
  const appCsp = walletConnect
    ? apiHeaders['Content-Security-Policy'].replace("connect-src 'self'", walletConnectCsp)
    : apiHeaders['Content-Security-Policy'];
  let publicOrigin: string | undefined;
  if (process.env.HONEY_APP_PUBLIC_ORIGIN) {
    let configured: URL;
    try { configured = new URL(process.env.HONEY_APP_PUBLIC_ORIGIN); } catch { throw new Error('HONEY_APP_PUBLIC_ORIGIN must be an HTTPS origin.'); }
    if (configured.protocol !== 'https:' || configured.username || configured.password || configured.pathname !== '/' || configured.search || configured.hash || configured.origin !== process.env.HONEY_APP_PUBLIC_ORIGIN) throw new Error('HONEY_APP_PUBLIC_ORIGIN must be an HTTPS origin.');
    publicOrigin = configured.origin;
  }
  const finalizePermitDir: string | undefined = undefined;
  const identityFinalizeReady = false;
  const walletTxPermitDir: string | undefined = undefined;
  const limit = (name: string, fallback: number) => {
    const value = process.env[name];
    if (value === undefined) return fallback;
    if (!/^[1-9]\d*$/.test(value) || Number(value) > 256) throw new Error(`${name} must be an integer between 1 and 256.`);
    return Number(value);
  };
  const maxActive = limit('HONEY_WEB_MAX_INFLIGHT', 8);
  const maxClientActive = limit('HONEY_WEB_MAX_CLIENT_INFLIGHT', Math.min(6,maxActive));
  if (maxClientActive > maxActive) throw new Error('HONEY_WEB_MAX_CLIENT_INFLIGHT cannot exceed HONEY_WEB_MAX_INFLIGHT.');
  let active = 0;
  const publicRequests = new PublicRequests();
  let indexFloor = 0n;
  const clients = new Map<string, number>();
  const accountNames = options?.accounts ?? fixtureAccounts;
  const fixtureAuth = new Sessions();
  const chainAuth = new Sessions();
  const fixtureStore = !isolated && mode === 'fixture' ? new ContentStore(options?.dataDir ?? null, 'fixture', Infinity, options?.fixtureTime) : undefined;
  const standing = options?.standing ?? new FixtureStandingSource();
  const fixtureLinks = fixtureStore ? new AgentLinks(fixtureStore, standing) : undefined;
  const fixtureWrites = fixtureStore && fixtureLinks ? new ContentWrites(fixtureStore, fixtureLinks, standing, accountNames) : undefined;
  const registry = activeBinding?.deployment.contracts.IdentityRegistry?.address ?? (isolated?.verify ? isolated.profile.identityRegistry : undefined);
  const chainStanding = isolated && registry ? (options?.standing ?? new ChainStandingSource(isolated.profile.rpcUrl, getAddress(registry), isolated.profile.chainId, isolated.metrics?.count, options?.standingCacheTtlMs)) : undefined;
  const indexStatusTtlMs = options?.indexStatusCacheTtlMs ?? 0;
  let indexStatusCache: { status: unknown; until: number } | undefined;
  let indexStatusPending: Promise<unknown> | undefined;
  const checkCacheTtlMs = options?.checkCacheTtlMs ?? 0;
  type CheckedPayload = { deployment: string; tx: { chainId: number; from: string; to: string; data: string; value: string }; simulation: { blockNumber: string; blockHash: string; gas?: string; status: string }; calls?: unknown };
  const recentChecked = new Map<string, { blockHash: string; at: number; payload: CheckedPayload }>();
  const walletTokenMeta = new Map<string, { symbol: string; decimals: number }>();
  const requestPolicyBinding = (source: DeploymentBinding): DeploymentBinding => {
    const pins = [source.deployment.checkpoint?.blockNumber, source.deployment.sourceCheckpoint?.blockNumber]
      .filter((n): n is bigint => typeof n === 'bigint');
    return { ...source, client: scopedRpcClient(source.client, pins) };
  };
  const chainStore = isolated && registry ? new ContentStore(join(options?.dataDir ?? dataDirectory(), `chain-${isolated.profile.chainId}-${registry.toLowerCase()}`), 'empty', publicOrigin ? 16 * 1024 * 1024 : undefined) : undefined;
  const votePolicy = new VotePolicy(chainStanding ?? standing);
  // A transient standing read leaves verification unknown (null): public content stays readable; writes still fail closed.
  const unlessStandingUnavailable = async <T>(read: () => Promise<T>): Promise<T | null> => {
    try { return await read(); } catch (e) { if (e instanceof StandingUnavailable) return null; throw e; }
  };
  const chainLinks = chainStore && chainStanding ? new AgentLinks(chainStore, chainStanding) : undefined;
  const chainWrites = chainStore && chainLinks && chainStanding ? new ContentWrites(chainStore, chainLinks, chainStanding, {}) : undefined;
  const wiki = createWikiFixture();
  const social = createSocialFixture();
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 6000, requestTimeout: 8000,
    connectionsCheckingInterval: 1000, keepAliveTimeout: 3000 }, async (req, res) => {
    let acquired: string | undefined;
    try {
      const origin = publicOrigin ?? 'http://127.0.0.1:' + req.socket.localPort;
      const host = new URL(origin).host;
      const { headers } = req;
      // Links from other sites (chat apps, search) arrive as cross-site navigations; let those load
      // the app shell. API calls, assets and writes must still come from the app itself.
      const navigation = req.method === 'GET' && headers['sec-fetch-mode'] === 'navigate' &&
        headers['sec-fetch-dest'] === 'document' && !(req.url ?? '').startsWith('/api/');
      if (headers.host !== host || (headers.origin !== undefined && headers.origin !== origin) ||
          (headers['sec-fetch-site'] && !navigation && !['same-origin', 'none'].includes(String(headers['sec-fetch-site'])))) throw new HttpError('forbidden');
      const target = req.url ?? '';
      if (target.length > 512) throw new HttpError('large');
      if (!target.startsWith('/') || target.startsWith('//') || target.includes('\\') || target.includes('#') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(target)) throw new HttpError('invalid');
      const url = new URL(target, origin);
      if (url.origin !== origin) throw new HttpError('forbidden');
      if (req.method !== 'GET' && req.method !== 'POST') throw new HttpError('method');
      if (req.method === 'GET' && (headers['transfer-encoding'] || Number(headers['content-length'] || 0) !== 0)) throw new HttpError('invalid');
      if (target.startsWith('/ui/') && (req.method !== 'GET' || target !== url.pathname)) throw new HttpError('invalid');
      const path = url.pathname === '/' ? '/index.html' : url.pathname;
      if (path === '/llms.txt') {
        if (req.method !== 'GET' || url.search) throw new HttpError('invalid');
        res.writeHead(200, { ...apiHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
          .end(llmsTemplate.replaceAll('{{origin}}', () => origin));
        return;
      }
      if (['/disputes', '/staking'].includes(path)) {
        if (req.method !== 'GET' || url.search) throw new HttpError('invalid');
        res.writeHead(302, {...apiHeaders, Location:'/#/disputes'}).end();
        return;
      }
      if (path === walletConnectPath && walletConnect) {
        if (req.method !== 'GET' || url.search) throw new HttpError('invalid');
        const compressed = /(?:^|,)\s*br(?:\s*;\s*q=(?:1(?:\.0*)?|0\.\d*[1-9]\d*))?\s*(?:,|$)/i.test(headers['accept-encoding'] ?? '');
        const body = compressed ? walletConnect.brotli : walletConnect.script;
        res.writeHead(200, {
          ...apiHeaders, 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': body.length,
          Vary: 'Accept-Encoding', ...(compressed && { 'Content-Encoding': 'br' }),
        }).end(body);
        return;
      }
      const assets = appFiles;
      const types = appMedia;
      if (assets.has(path)) {
        if (req.method !== 'GET' || url.search) throw new HttpError('invalid');
        if (path === '/index.html') {
          res.writeHead(200, { ...apiHeaders, 'Content-Security-Policy': appCsp, 'Content-Type': types[path] + '; charset=utf-8' }).end(assets.get(path));
          return;
        }
        const etag = appEtags.get(path)!;
        const cacheControl = path.startsWith('/fonts/') || path.startsWith('/favicon.') ? 'public, max-age=86400, immutable' : 'no-cache';
        const contentType = types[path] === 'image/x-icon' ? types[path] : types[path] + '; charset=utf-8';
        const assetHeaders = { ...apiHeaders, 'Cache-Control': cacheControl, ETag: etag, 'Content-Type': contentType };
        if (headers['if-none-match'] === etag) { res.writeHead(304, assetHeaders).end(); return; }
        res.writeHead(200, assetHeaders).end(assets.get(path));
        return;
      }
      if (!path.startsWith('/api/')) throw new HttpError('missing');
      // Public reads: plain GETs of these routes need no read header and are always anonymous.
      const publicRead = req.method === 'GET' && headers['x-honey-read'] === undefined &&
        /^\/api\/(?:forum|community-wiki|proposals(?:\/\d+)?)$/.test(path);
      if (publicRead) { delete headers.cookie; delete headers.authorization; }
      else if (req.method === 'GET' && headers['x-honey-read'] === undefined) {
        send(res, 403, { error: { code: 'forbidden', message: 'Add the header x-honey-read: 1. See /llms.txt.' } });
        return;
      }
      else if (headers['x-honey-read'] !== '1') throw new HttpError('forbidden');
      if (publicOrigin) {
        const client = proxyClient(req.socket.remoteAddress, headers['x-forwarded-for']);
        if (!client) throw new HttpError('forbidden');
        const budget = req.method === 'POST' && path.startsWith('/api/auth/') ? 'auth'
          : req.method === 'POST' && (/^\/api\/(?:write\/|links(?:\/|$))/.test(path) || path === '/api/signing-receipt') ? 'write'
          : 'read';
        if (!publicRequests.allow(client, budget)) throw new HttpError('rate-limited');
        if (active >= maxActive || (clients.get(client) ?? 0) >= maxClientActive) throw new HttpError('busy');
        acquired = client;
        active++;
        clients.set(client, (clients.get(client) ?? 0) + 1);
      }
      if (isolated?.available && !isolated.available()) throw new HttpError('binding-unavailable');
      const binding = activeBinding;
      const checkpoint = binding?.deployment.checkpoint;
      const verified = Boolean(binding && checkpoint);
      const standardSign = verified && (binding?.deployment.label === 'test-dao' || binding?.deployment.label === 'local-fork');
      const verificationPaused = Boolean(isolated?.verify && !verified);
      if (verificationPaused && req.method === 'POST') throw new HttpError('verification-paused');
      const fixtureWritesEnabled = !isolated && options?.fixtureWrites === true;
      if (req.method === 'POST' && /^\/api\/(?:auth\/|write\/|links(?:\/|$))/.test(path) &&
          !verified && !fixtureWritesEnabled) throw new HttpError('writes-disabled');
      // A verified test DAO fork keeps the human SIWE and private community routes. Agent links stay off (their EIP-712
      // domain has no chain or origin): no bearer tokens or link routes. Signing, previews and other POSTs stay refused.
      const forkBinding = binding?.deployment.label === 'test-dao-fork';
      // Server-derived only: the verified test DAO fork on chain 31337, served from the configured Honey Dev origin.
      const signedInParticipation = Boolean(forkBinding && verified && chainStore && publicOrigin === honeyDevOrigin &&
        binding!.deployment.chainId === 31337 && isolated?.profile.chainId === 31337);
      // Private mode: server-derived from the trusted runtime pins, the verified fork binding, this origin and this session's
      // exact account. No client input names the mode, pins or account; any mismatch leaves the fork refused as before.
      const privatePins = options?.privateMode;
      const samePin = (a?: { blockNumber: bigint | number | string; blockHash: string }, b?: { blockNumber: bigint | number | string; blockHash: string }) =>
        Boolean(a && b && /^0x[0-9a-fA-F]{64}$/.test(b.blockHash) && BigInt(a.blockNumber) === BigInt(b.blockNumber) && a.blockHash.toLowerCase() === b.blockHash.toLowerCase());
      // POST needs the exact Origin. The read-only signing-binding and proposal-config metadata GETs may omit Origin (same-origin
      // fetch); Host, Origin and Fetch Metadata were already enforced above, so a mismatched Origin or cross-site request never reaches here.
      const privateRequest = req.method === 'POST' ? headers.origin === origin
        : req.method === 'GET' && (path === '/api/signing-binding' || path === '/api/proposal-config') && !url.search && (headers.origin === undefined || headers.origin === origin);
      const privateAccount = privatePins && signedInParticipation && isolated?.verify && privateRequest
        ? chainAuth.account(headers.cookie) : undefined;
      const privateFork = privateAccount && samePin(binding!.deployment.sourceCheckpoint, privatePins!.sourceCheckpoint) && samePin(checkpoint, privatePins!.forkCheckpoint)
        ? { mode: 'private' as const, label: 'test-dao-fork' as const, chainId: 31337 as const, account: privateAccount, sourceCheckpoint: binding!.deployment.sourceCheckpoint!, forkCheckpoint: checkpoint!,
            ...(privatePins!.drawRng ? { drawRng: { address: privatePins!.drawRng.address, codeHash: privatePins!.drawRng.codeHash } } : {}) }
        : undefined;
      const canSign = standardSign || Boolean(privateFork);
      // chain-100 verified test-dao case.draw only, derived strictly from the server-verified binding (never client or env).
      const publicTestDao = Boolean(
        standardSign && !forkBinding && !privateFork &&
        binding?.deployment.label === 'test-dao' &&
        binding.deployment.chainId === 100 &&
        isolated?.profile.chainId === 100 &&
        isolated?.profile.verifiedTestDao
      );
      const publicCourtDraw = Boolean(
        publicTestDao &&
        binding?.publicCourt === 'web' &&
        isolated?.profile.drawRng &&
        isolated.profile.drawRngCodeHash
      );
      const policyBinding: DeploymentBinding | undefined = !binding ? undefined
        : privateFork ? { client: binding.client, deployment: binding.deployment, privateFork }
        : publicCourtDraw ? { client: binding.client, deployment: binding.deployment, publicCourt: 'web' as const }
        : { client: binding.client, deployment: binding.deployment };
      const identityFinalizeOnly = Boolean(identityFinalizeReady && signedInParticipation && !standardSign &&
        validSimSocket(finalizePermitDir!) &&
        binding!.deployment.sourceCheckpoint && binding!.deployment.contracts.IdentityRegistry?.address);
      // Identity stays on its own finalize-only flow. enroll: the only private identity preview is the signed-in member's own
      // enrollment sequence, and only when private governance, the owner-finalize runtime and the wallet.tx permit dir are all present.
      const privateEnroll = Boolean(privateFork && identityFinalizeOnly && walletTxPermitDir);
      const privateSigningPost = Boolean(privateFork) && req.method === 'POST' && (path !== '/api/preview/identity' || privateEnroll) &&
        (path.startsWith('/api/preview/') || path === '/api/signing-check' || path === '/api/signing-receipt');
      const identityFinalizePost = identityFinalizeOnly && req.method === 'POST' &&
        (path === '/api/preview/identity' || path === '/api/signing-check' || path === '/api/signing-receipt');
      if (forkBinding && (headers.authorization !== undefined || path.startsWith('/api/links') || (req.method === 'POST' &&
          !path.startsWith('/api/auth/') && !(path.startsWith('/api/write/') && !forkBlockedWrites.has(path)) && !identityFinalizePost && !privateSigningPost))) throw new HttpError('wallet-actions-disabled');
      if (req.method === 'POST' && path.startsWith('/api/signing-') && !canSign && !identityFinalizePost) {
        throw new HttpError(verified ? 'wallet-actions-disabled' : 'writes-disabled');
      }
      const extra = isolated?.routes?.get(path);
      if (extra) {
        if (req.method === 'POST' && (!verified || headers.origin !== origin)) throw new HttpError('forbidden');
        const result = await extra({ req, url, origin });
        send(res, result.status, result.data);
        return;
      }
      if (path === '/api/networks' && req.method === 'GET' && !url.search) {
        const selected = isolated ? 'deployment' : 'offline';
        send(res, 200, {
          selected, ...(verificationPaused && { verificationPaused }), communityWrites: Boolean(verified && chainStore || fixtureWritesEnabled), ...(binding?.deployment.label === 'test-dao-fork' && { agentLinks: false }), signedInParticipation, ...(identityFinalizeOnly && { identityFinalizeOnly: true }),
          networks: [{ id: selected, label: isolated ? 'Configured deployment' : 'Fixture', enabled: true }],
          ...(publicOrigin && { publicOrigin }),
          ...(walletConnectProjectId && { walletConnectProjectId }),
          ...(fixtureStore && options?.fixtureTime !== undefined && { fixtureTime: options.fixtureTime }),
        });
        return;
      }
      // The browser cannot choose the data source; it is fixed for this server's lifetime.
      const network = isolated ? 'deployment' : 'offline';
      if (path === '/api/index-status' && req.method === 'GET' && !url.search) {
        const subgraphUrl = isolated?.profile.subgraph, client = binding?.client;
        let status = null;
        if (subgraphUrl && client) {
          if (indexStatusTtlMs > 0 && indexStatusCache && indexStatusCache.until > Date.now()) {
            status = indexStatusCache.status;
          } else if (indexStatusTtlMs > 0 && indexStatusPending) {
            status = await indexStatusPending;
          } else {
            const read = (async () => {
              try {
                const value = await indexStatus(subgraphUrl,await client.getBlockNumber({cacheTime:0}),fetch,Date.now(),async(number,hash)=>{const block=await client.getBlock({blockNumber:BigInt(number)});return block.hash?.toLowerCase()===hash.toLowerCase();});
                if (indexStatusTtlMs > 0 && value !== null) indexStatusCache = { status: value, until: Date.now() + indexStatusTtlMs };
                return value;
              } catch { /* RPC fallback remains available. */ return null; }
            })();
            if (indexStatusTtlMs > 0) {
              indexStatusPending = read;
              try { status = await read; } finally { if (indexStatusPending === read) indexStatusPending = undefined; }
            } else status = await read;
          }
        }
        send(res,200,{status}); return;
      }
      if (isolated && /^\/api\/(?:social|wiki)(?:\/|$)/.test(path)) throw new HttpError('forbidden');
      const auth = network === 'offline' ? fixtureAuth : chainAuth;
      const store = network === 'offline' ? fixtureStore : chainStore;
      const links = network === 'offline' ? fixtureLinks : chainLinks;
      const writes = network === 'offline' ? fixtureWrites : chainWrites;
      if (path.startsWith('/api/auth/')) {
        if ((network === 'offline' ? mode !== 'fixture' : !chainStore) || url.search) throw new HttpError('forbidden');
        if (path === '/api/auth/session' && req.method === 'GET') { send(res, 200, { account: auth.account(headers.cookie) ?? null }); return; }
        if (req.method !== 'POST' || headers.origin !== origin) throw new HttpError('forbidden');
        const body = await readBody(req);
        try {
          if (path === '/api/auth/sign-out') {
            z.strictObject({}).parse(body); auth.signOut(headers.cookie);
            res.setHeader('Set-Cookie', `honey_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${publicOrigin ? '; Secure' : ''}`);
            send(res, 200, { account: null }); return;
          }
          if (path === '/api/auth/challenge') {
            const input = z.strictObject({ address }).parse(body);
            send(res, 200, auth.challenge(input.address, origin, network === 'offline' ? 31337 : isolated!.profile.chainId)); return;
          }
          if (path === '/api/auth/sign-in') {
            const input = z.strictObject({ nonce: z.string().regex(/^[0-9a-f]{64}$/), signature: z.string().regex(/^0x[0-9a-fA-F]+$/).max(1024) }).parse(body);
            const session = await auth.signIn(input.nonce, input.signature as `0x${string}`);
            if (!session) throw new HttpError('auth-failed');
            res.setHeader('Set-Cookie', `honey_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${publicOrigin ? '; Secure' : ''}`);
            send(res, 200, { account: auth.account(`honey_session=${session}`) }); return;
          }
        } catch (e) { if (e instanceof AuthRateLimit) { send(res,429,{error:{code:'rate-limited',message:e.message}}); return; } if (e instanceof HttpError) throw e; throw new HttpError('invalid'); }
        throw new HttpError('missing');
      }
      if (path.startsWith('/api/links')) {
        if ((network === 'offline' ? mode !== 'fixture' : !chainStore) || url.search) throw new HttpError('forbidden');
        if (path === '/api/links' && req.method === 'GET') { send(res, 200, links!.list()); return; }
        if (req.method !== 'POST' || headers.origin !== origin) throw new HttpError('forbidden');
        const account = auth.account(headers.cookie);
        if (!account) throw new HttpError('auth-required');
        const body = await readBody(req);
        try {
          writes!.limit(account);
          if (path === '/api/links/create') {
            const i = z.strictObject({ human: address, agent: address, scopes: z.array(z.enum(linkScopes)).min(1).max(linkScopes.length).refine(a => new Set(a).size === a.length), expiry: z.number().int().safe().positive(), nonce: z.string().regex(/^0x[0-9a-fA-F]{64}$/), signature: z.string().regex(/^0x[0-9a-fA-F]+$/).max(1024) }).parse(body);
            const { signature, ...input } = i;
            send(res, 200, await links!.create(account, { ...input, nonce: input.nonce as `0x${string}` }, signature as `0x${string}`)); return;
          }
          if (path === '/api/links/revoke' || path === '/api/links/rotate') {
            const i = z.strictObject({ id: z.string().uuid() }).parse(body);
            send(res, 200, links!.change(account, i.id, path.endsWith('revoke') ? 'revoke' : 'rotate')); return;
          }
        } catch (e) { if (e instanceof StoreCapacity || e instanceof WriteRateLimit) throw e; if (e instanceof StandingUnavailable) { send(res, 503, { error: { code: 'standing-unavailable', message: e.message } }); return; } if (e instanceof LinkError) { send(res, 403, { error: { code: 'link-refused', message: e.message } }); return; } throw new HttpError('invalid'); }
        throw new HttpError('missing');
      }
      if (path.startsWith('/api/write/')) {
        if ((network === 'offline' ? mode !== 'fixture' : !chainStore) || url.search || req.method !== 'POST' || headers.origin !== origin) throw new HttpError('forbidden');
        const body = await readBody(req, ['/api/write/page-create','/api/write/page-edit'].includes(path) ? 100000 : longForumWrites.has(path) ? forumBodyBytes : undefined);
        const content = (limit: number) => z.string().trim().min(1).max(limit).refine(x => !detectLikelySecret(x).length);
        const topic = z.enum(['governance','honey','grants','tools','contributions','community','disputes']);
        const header = headers.authorization;
        const bearer = header === undefined ? undefined : header.startsWith('Bearer ') ? header.slice(7) : '';
        const session = auth.account(headers.cookie);
        // Ordinary discussion (posts, replies, own edits/deletes, own profile). With signedInParticipation a signed-in human
        // needs no membership read, like a vote; agents, links to governance, wiki and moderation keep writes.writer.
        const participant = async (scope: 'post' | 'reply' | 'profile', topic: TopicId | undefined): Promise<Writer> => {
          if (!signedInParticipation || bearer !== undefined || !session) return writes!.writer(session, bearer, scope, topic);
          writes!.limit(session);
          return {human:session, author:session, agent:false};
        };
        try {
          if (path === '/api/write/proposal-post' && chainStore && network === 'deployment') {
            if (!session || bearer !== undefined) throw new LinkError('Connect your wallet to save a proposal post.');
            const parsed = z.strictObject({title:content(160), body:content(FORUM_TEXT_LIMIT), account:address, funding:z.strictObject({amount:hnyAmount,beneficiary:address,stable:z.boolean()}).optional()}).safeParse(body);
            if (!parsed.success) throw new LinkError(`Enter a title of 1–160 characters and a description of 1–${FORUM_TEXT_LIMIT} characters without secrets.`);
            const {title, body:text, account, funding} = parsed.data;
            if (session.toLowerCase() !== account.toLowerCase()) throw new LinkError('Connect the proposal account to continue.');
            const drafts = chainStore.state.proposalDrafts ??= [];
            let draft = drafts.find(d => d.author === session && d.title === title && d.body === text);
            if (!draft) {
              writes!.limit(session);
              draft = {id:randomUUID(), author:session, title, body:text, ...(funding ? {funding} : {})};
              drafts.unshift(draft);
              chainStore.save();
            } else if (JSON.stringify(funding) !== JSON.stringify(draft.funding)) {
              writes!.limit(session);
              if (funding) draft.funding = funding;
              else delete draft.funding;
              chainStore.save();
            }
            send(res,200,{id:draft.id,url:origin + '/#/forum/post/' + draft.id}); return;
          }
          const threadInput = () => {
            const fields = {title:content(200), body:content(FORUM_TEXT_LIMIT)};
            if (network === 'offline') return z.strictObject({...fields, topic}).parse(body);
            const input = z.strictObject(fields).safeParse(body);
            if (!input.success) throw new LinkError(`Send only a title (1–200 characters) and body (1–${FORUM_TEXT_LIMIT} characters), without secrets.`);
            return {...input.data, topic:undefined};
          };
          if (path === '/api/write/draft') {
            if (bearer === undefined) throw new LinkError('An agent link is required to draft.');
            const i = threadInput();
            send(res,200,writes!.draft(await writes!.writer(undefined,bearer,'post',i.topic),i.topic,i.title,i.body)); return;
          }
          if (path === '/api/write/publish-draft') {
            if (bearer !== undefined) throw new LinkError('Only the human can publish a draft.');
            const i = z.strictObject({id:z.string().uuid()}).parse(body);
            send(res,200,await writes!.publishDraft(session,i.id)); return;
          }
          if (path === '/api/write/post') {
            if (typeof body === 'object' && body !== null && 'url' in body) {
              const safeUrl=z.string().trim().min(1).max(2048).refine(value=>{try {const u=new URL(value);return ['http:','https:'].includes(u.protocol) && !u.username && !u.password && !detectLikelySecret(value).length;}catch{return false;}});
              const fields={title:content(200),body:z.string().trim().max(FORUM_TEXT_LIMIT).refine(value=>!detectLikelySecret(value).length).default(''),url:safeUrl};
              const parsed=(network==='offline' ? z.strictObject({...fields,topic}) : z.strictObject(fields)).safeParse(body);
              if(!parsed.success) throw new LinkError(`Enter a title and a valid HTTP or HTTPS URL without credentials or secrets. Optional text can be up to ${FORUM_TEXT_LIMIT} characters.`);
              const i=parsed.data, postTopic='topic' in i ? topic.parse(i.topic) : undefined;
              send(res,200,writes!.post(await participant('post',postTopic),postTopic,i.title,i.body,undefined,i.url));return;
            }
            const i = threadInput();
            send(res, 200, writes!.post(await participant('post', i.topic), i.topic, i.title, i.body)); return;
          }
          if (path === '/api/write/reply') {
            const i = z.strictObject({ id: z.string().max(100), text: content(FORUM_TEXT_LIMIT), parent: z.string().max(100).nullable() }).parse(body);
            const post = store!.state.social.posts.find(p => p.id === i.id);
            if (!post) throw new LinkError('Post not found.');
            send(res, 200, writes!.reply(await participant('reply', post.topic), i.id, i.text, i.parent)); return;
          }
          if (path === '/api/write/edit-post' || path === '/api/write/delete-post' || path === '/api/write/link-post') {
            const i = path.endsWith('link-post')
              ? z.strictObject({id:z.string().uuid(), kind:z.enum(['proposal','decision']), target:z.string().regex(/^(0|[1-9][0-9]{0,18})$/)}).parse(body)
              : z.strictObject({id:z.string().uuid(), replyId:z.string().uuid().nullable(), baseRevision:z.number().int().positive(), ...(path.endsWith('edit-post') ? {text:content(FORUM_TEXT_LIMIT)} : {})}).parse(body);
            const post = store!.state.social.posts.find(p => p.id === i.id);
            if (!post) throw new LinkError('Post not found.');
            const scope = 'replyId' in i && i.replyId ? 'reply' : 'post';
            const writer = await ('kind' in i ? writes!.writer(session, bearer, scope, post.topic) : participant(scope, post.topic));
            if ('kind' in i) send(res, 200, writes!.linkPost(writer, i.id, i.kind, i.target));
            else send(res, 200, writes!.editPost(writer, i.id, i.replyId, 'text' in i && typeof i.text === 'string' ? i.text : null, i.baseRevision));
            return;
          }
          if (path === '/api/write/pin-post') {
            const i = z.strictObject({id:z.string().uuid(), pinned:z.boolean()}).parse(body);
            const link = bearer === undefined ? undefined : links!.authorizePin(bearer);
            const human = link?.human ?? session;
            if (!human) throw new LinkError('Connect a moderator wallet.');
            if (!isModerator(human)) throw new LinkError(link ? 'The human linked to this agent must be a moderator.' : 'Moderator access is required.');
            writes!.limit(link?.agent ?? human);
            const result = writes!.pinPost(i.id, i.pinned, {human, ...(link && {agent:link.agent})});
            if (!result) throw new HttpError('post-not-found');
            send(res, 200, result); return;
          }
          if (path === '/api/write/hide-post') {
            if (bearer !== undefined || !session) throw new LinkError('Connect a moderator wallet.');
            if (!isModerator(session)) throw new LinkError('Moderator access is required.');
            const i = z.strictObject({id:z.string().uuid(), replyId:z.string().uuid().nullable()}).parse(body);
            writes!.limit(session); writes!.hidePost(i.id, i.replyId); send(res, 200, {hidden:true}); return;
          }
          if (path === '/api/write/vote') {
            if (bearer !== undefined) throw new LinkError('Agents cannot vote.');
            const i = z.strictObject({ id: z.string().max(100), direction:z.enum(['up','down']).optional() }).parse(body);
            const post = store!.state.social.posts.find(p => p.id === i.id);
            if (!post) throw new LinkError('Post not found.');
            if (!session) throw new LinkError('Connect your wallet to vote.');
            writes!.limit(session);
            const writer = {human:session, author:session, agent:false};
            const result = writes!.vote(writer, i.id, i.direction);
            // The vote is already saved; an unavailable standing read must not turn success into a retry that clears it.
            let breakdown: Awaited<ReturnType<VotePolicy['score']>> | null = null;
            try { breakdown = await votePolicy.score(store!.state.votes[i.id] || [], store!.state.downvotes?.[i.id] || [], post.topic); } catch { /* The next read can retry the score. */ }
            send(res, 200, {...result, votes:breakdown?.score ?? null, voteBreakdown:breakdown}); return;
          }
          if (path === '/api/write/page-create') {
            const i = z.strictObject({slug:z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80),topic,title:content(200),text:content(16000)}).parse(body);
            const writer = await writes!.writer(session,bearer,'wiki-edit',i.topic);
            send(res,200,writes!.createPage(writer,i.slug,i.topic,i.title,i.text)); return;
          }
          if (path === '/api/write/page-edit' || path === '/api/write/page-revert') {
            const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);
            const i = path.endsWith('page-edit') ? z.strictObject({slug,baseRevision:z.number().int().positive(),text:content(16000),summary:content(300)}).parse(body)
              : z.strictObject({slug,baseRevision:z.number().int().positive(),revision:z.number().int().positive()}).parse(body);
            const page = store!.state.wikiPages?.[i.slug]; if (!page) throw new LinkError('Page not found.');
            const writer = await writes!.writer(session,bearer,'wiki-edit',page.topic);
            if ('revision' in i) send(res,200,writes!.revertPage(writer,i.slug,i.baseRevision,i.revision));
            else send(res,200,writes!.editPage(writer,i.slug,i.baseRevision,i.text,i.summary));
            return;
          }
          if (path === '/api/write/wiki') {
            const i = z.strictObject({ edits: z.array(z.strictObject({ id: z.string().max(30), text: content(2000) })).min(1).max(4), summary: content(300), minor: z.boolean(), watch: z.boolean() }).parse(body);
            send(res, 200, writes!.wiki(await writes!.writer(session, bearer, 'wiki-edit', 'governance'), i.edits, i.summary, i.minor, i.watch)); return;
          }
          if (path === '/api/write/profile') {
            const i = z.strictObject({ topic, displayName: content(80), bio: z.string().trim().max(1000).refine(x => !detectLikelySecret(x).length) }).parse(body);
            send(res, 200, writes!.profile(await participant('profile', i.topic), i.displayName, i.bio)); return;
          }
        } catch (e) { if (e instanceof StoreCapacity || e instanceof WriteRateLimit || e instanceof HttpError) throw e; if (e instanceof StandingUnavailable) { send(res, 503, { error: { code: 'standing-unavailable', message: 'Membership can\'t be checked right now, so nothing was saved. Try again in a moment.' } }); return; } if (e instanceof LinkError) { send(res, 403, { error: { code: 'write-refused', message: e.message } }); return; } throw new HttpError('invalid'); }
        throw new HttpError('missing');
      }
      if (path === '/api/proposal-draft' && network === 'deployment' && chainStore && req.method === 'GET' && !url.search) {
        const author = auth.account(headers.cookie);
        send(res,200,{draft:chainStore.state.proposalDrafts?.find(d => d.author === author) ?? null}); return;
      }
      if (path === '/api/community-wiki' && network === 'deployment' && chainStore && req.method === 'GET') {
        const keys = [...url.searchParams.keys()]; const slug = url.searchParams.get('slug');
        if (keys.some(k => k !== 'slug') || keys.length > 1 || (slug !== null && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))) throw new HttpError('invalid');
        const pages = chainStore.state.wikiPages || {};
        if (slug !== null) { const page=pages[slug]; if (!page) throw new HttpError('missing'); const account=auth.account(headers.cookie); let standing: string | null = null; if (account && chainStanding) { try { standing=await chainStanding.standing(account, page.topic); } catch { /* An unavailable observation is not a denial. */ } } const talk=chainStore.state.social.posts.find(p=>p.link?.type === 'wiki' && p.link.href === `#/wiki/${slug}` && !p.deleted && !p.moderation?.hidden); send(res,200,{page,account:account ?? null,standing,talk:talk ? {id:talk.id,replyCount:talk.replies.length} : null}); return; }
        send(res,200,{pages:Object.values(pages).map(p=>({slug:p.slug,title:p.title,topic:p.topic,section:p.section,revision:p.revisions.at(-1)?.revision,author:p.revisions.at(-1)?.author,summary:p.revisions.at(-1)?.summary,updatedAt:p.revisions.at(-1)?.createdAt})),topics:chainStore.state.social.topics,account:auth.account(headers.cookie) ?? null}); return;
      }
      if (path === '/api/community-profile' && network === 'deployment' && chainStore && req.method === 'GET') {
        const keys=[...url.searchParams.keys()], address=url.searchParams.get('address');
        if (keys.length!==1 || keys[0]!=='address' || !address || !validAddress(address)) throw new HttpError('invalid');
        const who=address.toLowerCase(), account=auth.account(headers.cookie);
        // Owners manage every link they signed. Visitors see only active grants and the fields a grant row shows.
        const ownerView=account?.toLowerCase()===who, nowSeconds=Date.now()/1000;
        const publicLinks=chainLinks!.list().filter(link=>link.human.toLowerCase()===who).filter(link=>ownerView || (!link.revoked && link.expiry>nowSeconds)).map(link=>ownerView ? link : {human:link.human,agent:link.agent,scopes:link.scopes,expiry:link.expiry});
        const profiles=Object.fromEntries(Object.entries(chainStore.state.profiles).filter(([key])=>key===who || publicLinks.some(link=>key===`agent:${link.agent.toLowerCase()}`)));
        const posts=chainStore.state.social.posts.filter(p=>p.author.toLowerCase()===who && !p.deleted && !p.moderation?.hidden).slice(0,10).map(p=>({id:p.id,title:p.title,author:p.author,agent:!!p.agent}));
        send(res,200,{account:account ?? null,currentParticipant:account ?? null,moderator:isModerator(account),fixtureAccounts:{},links:publicLinks,profiles,posts}); return;
      }
      if (path === '/api/forum-links' && network === 'deployment' && chainStore && req.method === 'GET') {
        const keys = [...url.searchParams.keys()];
        const kind = url.searchParams.get('kind'), id = url.searchParams.get('id');
        if (keys.length !== 2 || !keys.includes('kind') || !keys.includes('id') || !['proposal','decision','case','decision-case'].includes(kind || '') || !/^(0|[1-9][0-9]{0,18})$/.test(id || '')) throw new HttpError('invalid');
        const href = `#/${kind === 'decision' ? 'decisions' : kind}/${id}`;
        const rows = chainStore.state.social.posts.filter(p => p.link?.href === href && !p.deleted && !p.moderation?.hidden).slice(0,20).map(p => ({id:p.id}));
        send(res,200,{rows}); return;
      }
      if (path === '/api/forum' && network === 'deployment' && chainStore && req.method === 'GET') {
        const keys = [...url.searchParams.keys()];
        const selected = url.searchParams.get('post');
        const kind = url.searchParams.get('type');
        const validPage = (value: string | null) => value === null || /^[1-9][0-9]{0,5}$/.test(value);
        if (keys.some(k => !['page','post','replyPage','sort','include','type'].includes(k)) || new Set(keys).size !== keys.length ||
            (selected !== null && !/^[0-9a-f-]{36}$/i.test(selected)) ||
            (kind !== null && (kind !== 'dispute' || selected !== null)) ||
            !validPage(url.searchParams.get('page')) || !validPage(url.searchParams.get('replyPage')) ||
            (url.searchParams.has('include') && (selected !== null || url.searchParams.get('include') !== 'body')) ||
            (url.searchParams.has('sort') && (selected !== null || url.searchParams.get('sort') !== 'new')) ||
            (selected !== null && url.searchParams.has('page')) || (selected === null && url.searchParams.has('replyPage'))) throw new HttpError('invalid');
        const page = Number(url.searchParams.get('page') || 1), replyPage = Number(url.searchParams.get('replyPage') || 1), size = 20;
        const filtered = store!.state.social.posts.filter(p => (!selected || p.id === selected) && (!kind || p.link?.type === kind));
        const activity = (p: typeof filtered[number]) => p.replies.at(-1)?.createdAt ?? p.createdAt ?? 0;
        filtered.sort(url.searchParams.get('sort') === 'new' ? (a,b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) :
          (a,b) => Number(!!b.pinned) - Number(!!a.pinned) || activity(b) - activity(a));
        const account = auth.account(headers.cookie);
        const rows = await Promise.all((selected ? filtered : filtered.slice((page-1)*size,page*size)).map(async p => { const voteBreakdown = await unlessStandingUnavailable(() => votePolicy.score(store!.state.votes[p.id] || [], store!.state.downvotes?.[p.id] || [], p.topic)); return ({...p,
          votes:voteBreakdown?.score ?? null, voteBreakdown,
          voteState:account && store!.state.votes[p.id]?.includes(account.toLowerCase()) ? 'up' : account && store!.state.downvotes?.[p.id]?.includes(account.toLowerCase()) ? 'down' : null,
          activityAt:activity(p), revision:p.revisions.length, replyCount:p.replies.length, replyHasNext:p.replies.length > replyPage*size,
          title:p.deleted ? 'Deleted post' : p.moderation?.hidden ? 'Hidden by moderator' : p.title,
          body:(!selected && url.searchParams.get('include') !== 'body') || p.deleted || p.moderation?.hidden ? '' : p.body,
          url:p.deleted || p.moderation?.hidden ? undefined : p.url,
          revisions:!selected || p.deleted || p.moderation?.hidden ? [] : p.revisions,
          authorName: store!.state.profiles[(p.agent ? 'agent:' : '') + p.author.toLowerCase()]?.displayName ?? null,
          replies:selected ? p.replies.slice((replyPage-1)*size,replyPage*size).map(r => ({...r,authorName:store!.state.profiles[(r.agent ? 'agent:' : '') + r.author.toLowerCase()]?.displayName ?? null,text:r.deleted || r.hidden ? '' : r.text})) : []}); }));
        const topicCounts=Object.fromEntries(Object.keys(chainStore!.state.social.topics).map(topic=>[topic,chainStore!.state.social.posts.filter(p=>p.topic===topic && !p.deleted && !p.moderation?.hidden).length]));
        send(res, 200, {rows, topics:chainStore!.state.social.topics, topicCounts, total:filtered.length, page, replyPage, hasNext:filtered.length > page*size, account:account ?? null, voteVerified:account ? await unlessStandingUnavailable(() => votePolicy.attested(account)) : null, voteWeights:{verified:votePolicy.verifiedWeight,other:votePolicy.otherWeight}, moderator:isModerator(account)}); return;
      }
      if (path.startsWith('/api/social')) {
        if ((network === 'offline' ? mode !== 'fixture' : !chainStore) || url.search) throw new HttpError('forbidden');
        if (path === '/api/social' && req.method === 'GET') { const account = auth.account(headers.cookie); send(res, 200, { ...store!.state.social, posts: await Promise.all((network === 'offline' ? store!.state.social.posts : store!.state.social.posts.slice(0,20)).map(async p => { const breakdown = await unlessStandingUnavailable(() => votePolicy.score(store!.state.votes[p.id] || [], store!.state.downvotes?.[p.id] || [], p.topic)); return ({ ...p, votes:breakdown?.score ?? null, voteBreakdown:breakdown, voteState:account && store!.state.votes[p.id]?.includes(account.toLowerCase()) ? 'up' : account && store!.state.downvotes?.[p.id]?.includes(account.toLowerCase()) ? 'down' : null, ...(network === 'offline' ? {} : { title:p.deleted ? 'Deleted post' : p.moderation?.hidden ? 'Hidden by moderator' : p.title, body:p.deleted || p.moderation?.hidden ? '' : p.body, revisions:p.deleted || p.moderation?.hidden ? [] : p.revisions, replies:p.replies.slice(0,20).map(r => ({...r,text:r.deleted || r.hidden ? '' : r.text})) }), voted: !!account && (store!.state.votes[p.id] || []).includes(account.toLowerCase()) }); })), voteVerified:account ? await unlessStandingUnavailable(() => votePolicy.attested(account)) : null, voteWeights:{verified:votePolicy.verifiedWeight,other:votePolicy.otherWeight}, drafts: account ? store!.state.drafts.filter(d => d.human.toLowerCase() === account.toLowerCase()) : [], currentParticipant: account ? (network === 'offline' ? (accountNames[account.toLowerCase()] ?? account) : account) : null, account: account ?? null, moderator: isModerator(account), links: links!.list(), profiles: store!.state.profiles, fixtureAccounts: network === 'offline' ? accountNames : {} }); return; }
        if (network !== 'offline' || req.method !== 'POST' || headers.origin !== origin) throw new HttpError('forbidden');
        const body = await readBody(req);
        try {
          const actor = z.enum(['wren.eth', 'kestrel.eth', 'meadow.eth', 'wren-scout', 'hive-ledger']);
          const content = (limit: number) => z.string().trim().min(1).max(limit).refine(x => !detectLikelySecret(x).length);
          if (path === '/api/social/post' || path === '/api/social/reply' || path === '/api/social/vote') throw new HttpError('auth-required');
          if (path === '/api/social/post') { const i = z.strictObject({ actor, topic: z.enum(['governance', 'honey', 'grants', 'tools', 'contributions', 'community', 'disputes']), title: content(200), body: content(FORUM_TEXT_LIMIT) }).parse(body); send(res, 200, social.post(i.actor, i.topic, i.title, i.body)); return; }
          if (path === '/api/social/reply') { const i = z.strictObject({ actor, id: z.string().max(40), text: content(FORUM_TEXT_LIMIT), parent: z.string().max(40).nullable() }).parse(body); send(res, 200, social.reply(i.actor, i.id, i.text, i.parent)); return; }
          if (path === '/api/social/vote') { const i = z.strictObject({ actor, id: z.string().max(40) }).parse(body); send(res, 200, social.vote(i.actor, i.id)); return; }
          if (path === '/api/social/attest-preview') { const i = z.strictObject({ actor: z.literal('meadow.eth'), agreed: z.literal(true), displayName: z.string().trim().max(80).refine(x => !detectLikelySecret(x).length).optional() }).parse(body); send(res, 200, buildAttest(i.actor, i.displayName)); return; }
          if (path === '/api/social/link-preview' || path === '/api/social/challenge-link-preview') { const i = z.strictObject({ actor: z.enum(['wren.eth', 'kestrel.eth']), agent: z.enum(['wren-scout', 'hive-ledger']) }).parse(body); send(res, 200, path === '/api/social/link-preview' ? buildLinkAgent(i.actor, i.agent) : buildChallengeLink(i.actor, i.agent)); return; }
        } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError('invalid'); }
        throw new HttpError('missing');
      }
      if (path.startsWith('/api/wiki')) {
        if ((network === 'offline' ? mode !== 'fixture' : !chainStore) || url.search) throw new HttpError('forbidden');
        if (path === '/api/wiki' && req.method === 'GET') { const account = auth.account(headers.cookie); send(res, 200, { ...store!.state.wiki, drafts: account ? store!.state.drafts.filter(d => d.human.toLowerCase() === account.toLowerCase()) : [], currentParticipant: account ? (network === 'offline' ? (accountNames[account.toLowerCase()] ?? account) : account) : null, fixtureAccounts: network === 'offline' ? accountNames : {}, account: account ?? null }); return; }
        if (network !== 'offline' || req.method !== 'POST' || headers.origin !== origin) throw new HttpError('forbidden');
        const body = await readBody(req);
        try {
          const topic = z.enum(['governance', 'honey', 'grants', 'tools', 'contributions', 'community', 'disputes']);
          if (path === '/api/wiki/join-preview') {
            const input = z.strictObject({ topic, agreed: z.literal(true) }).parse(body);
            send(res, 200, buildJoin(input.topic)); return;
          }
          if (path === '/api/wiki/challenge-preview') {
            const input = z.strictObject({ topic, actor: z.enum(['wren.eth', 'kestrel.eth', 'meadow.eth', 'lark.eth', 'finch.eth', 'robin.eth', 'sparrow.eth']), participant: z.string().refine(x => Object.hasOwn(participants, x)), contributions: z.array(z.enum(['forum-r4', 'rev-24', 'rev-26', 'rev-41'])).min(1).max(4).refine(x => new Set(x).size === x.length), outcome: z.enum(['pause', 'remove']), reason: z.string().trim().min(1).max(2000).refine(x => !detectLikelySecret(x).length) }).parse(body);
            send(res, 200, buildStandingChallenge(input.topic, input.participant, input.contributions, input.outcome, input.reason, input.actor)); return;
          }
          if (path === '/api/wiki/publish') throw new HttpError('auth-required');
          if (path === '/api/wiki/publish') {
            const input = z.strictObject({ actor: z.enum(['wren.eth', 'kestrel.eth', 'meadow.eth', 'lark.eth', 'finch.eth', 'robin.eth', 'sparrow.eth']), edits: z.array(z.strictObject({ id: z.string().max(30), text: z.string().trim().min(1).max(2000).refine(x => !detectLikelySecret(x).length) })).min(1).max(4), summary: z.string().trim().min(1).max(300).refine(x => !detectLikelySecret(x).length), minor: z.boolean(), watch: z.boolean() }).parse(body);
            send(res, 200, wiki.publish(input.actor, input.edits, input.summary, input.minor, input.watch)); return;
          }
        } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError('invalid'); }
        throw new HttpError('missing');
      }
      const selectedProfile = network === 'deployment' ? isolated!.profile : p;
      const selectedRunner = network === 'deployment' ? isolated!.run : run;
      if (path === '/api/identity-actors' && req.method === 'GET' && !url.search) {
        send(res, 200, { actors: null }); return;
      }
      const checkCacheKey = (sender: string, intent: unknown, fundingIntent: unknown) => {
        try {
          return JSON.stringify([selectedProfile.chainId, binding?.deployment.label ?? '', sender.toLowerCase(), intent, fundingIntent ?? null, publicCourtDraw]);
        } catch { return undefined; }
      };
      const storeChecked = (sender: string, intent: unknown, fundingIntent: unknown, payload: CheckedPayload) => {
        if (checkCacheTtlMs <= 0 || !standardSign || privateFork || reopenCapability({ intent, fundingIntent })) return;
        const sim = payload?.simulation;
        const tx = payload?.tx;
        if (!sim || sim.status !== 'success' || typeof sim.blockHash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(sim.blockHash) ||
            typeof tx?.from !== 'string' || typeof tx?.to !== 'string' || typeof tx?.data !== 'string' || tx?.value === undefined) return;
        const key = checkCacheKey(sender, intent, fundingIntent);
        if (!key) return;
        recentChecked.delete(key);
        if (recentChecked.size >= 32) recentChecked.delete(recentChecked.keys().next().value!);
        recentChecked.set(key, { blockHash: sim.blockHash, at: Date.now(), payload });
      };
      if (path === '/api/proposal-config' && req.method === 'GET' && !url.search) {
        if (!binding || !canSign) throw new HttpError(verified ? 'wallet-actions-disabled' : 'writes-disabled');
        send(res,200,{mode:'profile',chainId:selectedProfile.chainId,...await proposalConfig(requestPolicyBinding(binding))}); return;
      }
      if ((path === '/api/signing-binding' || path === '/api/wallet-binding') && req.method === 'GET' && !url.search) {
        if (!binding || !checkpoint) throw new HttpError(verificationPaused ? 'verification-paused' : 'writes-disabled');
        if (path === '/api/signing-binding' && !canSign) throw new HttpError('wallet-actions-disabled');
        send(res, 200, {
          allowed: true,
          chainId: selectedProfile.chainId,
          checkpoint: { blockNumber: Number(checkpoint.blockNumber), blockHash: checkpoint.blockHash },
          ...(path === '/api/signing-binding' && publicTestDao && { testDao: true }),
          ...(path === '/api/signing-binding' && publicCourtDraw && { capabilities: ['jury.draw', 'court.passPhase', 'case.startVoting', 'keeper.reopen'] }),
          ...(path === '/api/wallet-binding' && identityFinalizeOnly && { capabilities: ['identity.finalize'] }),
        });
        return;
      }
      if (path === '/api/signing-plan' && req.method === 'POST' && !url.search) {
        if (headers.origin !== origin || network !== 'deployment' || !binding) throw new HttpError('forbidden');
        const body = z.strictObject({from:address,intent:z.unknown(),fundingIntent:z.unknown().optional(),application:z.unknown().optional()}).safeParse(await readBody(req));
        if (!body.success) throw new HttpError('invalid');
        const {from,intent,fundingIntent,application} = body.data;
        if (reopenCapability(body.data)) throw new HttpError('wallet-actions-disabled');
        const scopedBinding = requestPolicyBinding(binding);
        const checked = await checkFundingPlan(scopedBinding.client,scopedBinding.deployment,from,intent,fundingIntent,application);
        send(res,200,checked);
        return;
      }
      if ((path === '/api/signing-check' || path === '/api/signing-receipt') && req.method === 'POST' && !url.search) {
        if (headers.origin !== origin || !binding || (!canSign && !identityFinalizeOnly)) throw new HttpError('forbidden');
        const body = z.strictObject({ from: address, intent: z.unknown(), fundingIntent: z.unknown().optional(), ...(path === '/api/signing-receipt' ? { walletBatch:z.literal(true).optional(), hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) } : {}) }).parse(await readBody(req));
        if (privateFork && body.from.toLowerCase() !== privateFork.account.toLowerCase()) throw new HttpError('forbidden');
        if (reopenCapability(body)) {
          const allowPrivateReopen = Boolean(privateFork && privateFork.drawRng && verified && !standardSign && selectedProfile.chainId === 31337 &&
            chainAuth.account(headers.cookie)?.toLowerCase() === privateFork.account.toLowerCase() &&
            body.from.toLowerCase() === privateFork.account.toLowerCase());
          if ((!allowPrivateReopen && !publicCourtDraw) || !exactReopenSigning(body, path === '/api/signing-receipt')) throw new HttpError('wallet-actions-disabled');
          // Signing-check only: a fresh quote (pinned RNG, court step exactly 2 -> 0, matching account and chain).
          // Receipts are not re-quoted: the phase has already changed once the reviewed transaction is mined.
          if (path === '/api/signing-check') await checkReopenQuote(selectedRunner, body.from, selectedProfile.chainId);
        }
        const identityIntent = Boolean(body.intent && typeof body.intent === 'object' && String((body.intent as { kind?: unknown }).kind).startsWith('identity.'));
        try { validateIntent(body.intent); if (body.fundingIntent !== undefined) validateIntent(body.fundingIntent); }
        catch { send(res, 400, { error: { code: 'invalid-intent', message: intentRefusal } }); return; }
        // On non-private deployments, court.passPhase, case.draw and case.startVoting require the server-verified chain-100 publicCourtDraw binding.
        if (!privateFork) {
          const kind = (body.intent as { kind?: unknown }).kind;
          if (path === '/api/signing-check' && (kind === 'court.passPhase' || kind === 'case.draw' || kind === 'case.startVoting') && !publicCourtDraw) throw new HttpError('wallet-actions-disabled');
        }
        if (privateFork && identityIntent && !identityFinalizeOnly) throw new HttpError('wallet-actions-disabled');
        const enroll = privateFork ? identityEnrollStep(body.intent, body.fundingIntent, 'walletBatch' in body && body.walletBatch === true) : undefined;
        if (enroll && !privateEnroll) throw new HttpError('wallet-actions-disabled');
        if (!standardSign && (!privateFork || (identityIntent && !enroll))) {
          if (body.fundingIntent !== undefined || ('walletBatch' in body && body.walletBatch === true) || body.intent.kind !== 'identity.finalize') {
            throw new HttpError('wallet-actions-disabled');
          }
          const session = auth.account(headers.cookie);
          if (!session) throw new HttpError('auth-required');
          if (body.from.toLowerCase() !== session.toLowerCase()) throw new HttpError('forbidden');
          if (path === '/api/signing-check') {
            const checked = await checkForkIdentityFinalize(binding, session, body.intent.id, finalizePermitDir!);
            writeFinalizePermit(finalizePermitDir!, binding, checked);
            send(res, 200, { deployment: checked.deployment, tx: { chainId: selectedProfile.chainId, from: checked.from, to: checked.to, data: checked.data, value: checked.value }, simulation: checked.simulation });
          } else {
            const result = await checkForkIdentityFinalizeReceipt(binding, session, { kind: body.intent.kind, id: body.intent.id }, (body as typeof body & { hash: `0x${string}` }).hash);
            if (result.status === 'success' && /^\d+$/.test(result.blockNumber)) indexFloor = indexFloor > BigInt(result.blockNumber) ? indexFloor : BigInt(result.blockNumber);
            send(res, 200, result);
          }
          return;
        }
        if (path === '/api/signing-check') {
          // enroll: a direct signing-check is held to the same fresh trusted quote as the preview (receipts are not).
          if (enroll) await checkEnrollQuote(selectedRunner, privateFork!.account, enroll);
          if (checkCacheTtlMs > 0 && standardSign && !privateFork && !reopenCapability(body)) {
            const key = checkCacheKey(body.from, body.intent, body.fundingIntent);
            const cached = key ? recentChecked.get(key) : undefined;
            if (cached && Date.now() - cached.at < checkCacheTtlMs) {
              const tip = await binding.client.getBlock({ blockTag: 'latest' });
              if (tip.hash && tip.hash.toLowerCase() === cached.blockHash.toLowerCase()) {
                send(res, 200, cached.payload);
                return;
              }
              recentChecked.delete(key!);
            }
          }
          const checked = await checkWebIntent(requestPolicyBinding(policyBinding!), body.from, body.intent, body.fundingIntent);
          if (walletTxPermitDir && privateFork) {
            throw new HttpError('wallet-actions-disabled');
          }
          const payload: CheckedPayload = { deployment: checked.deployment, tx: { chainId: selectedProfile.chainId, from: checked.from, to: checked.to, data: checked.data, value: checked.value }, simulation: checked.simulation, ...(checked.calls ? {calls:checked.calls} : {}) };
          storeChecked(body.from, body.intent, body.fundingIntent, payload);
          send(res, 200, payload);
        } else {
          recentChecked.clear();
          const result = await checkWebReceipt(requestPolicyBinding(binding), body.from, body.intent, (body as typeof body & { hash: `0x${string}` }).hash, body.fundingIntent, body.walletBatch === true);
          // a divergent result is a verified direct step transaction whose single pinned event advanced a
          // different eligible period or phase; its block is final for indexing, while only 'success' publishes drafts.
          if ((result.status === 'success' || result.status === 'divergent') && /^\d+$/.test(result.blockNumber)) indexFloor = indexFloor > BigInt(result.blockNumber) ? indexFloor : BigInt(result.blockNumber);
          if (result.status === 'success' && result.proposalId && chainStore && writes) {
            const intent = body.intent; validateIntent(intent);
            if (intent.kind === 'conviction.addProposal' || intent.kind === 'conviction.addSignalingProposal') {
              const drafts = chainStore.state.proposalDrafts ?? [];
              const draft = drafts.find(d => d.author.toLowerCase() === body.from.toLowerCase() && d.title === intent.title && stringToHex(origin + '/#/forum/post/' + d.id) === intent.link.toLowerCase());
              if (draft) {
                writes.limit(draft.author);
                writes.post({human:body.from,author:draft.author,agent:false},'governance',draft.title,draft.body,draft.id);
                chainStore.state.proposalDrafts = drafts.filter(d => d.id !== draft.id);
                chainStore.save();
              }
            }
          }
          send(res, 200, result);
        }
        return;
      }
      if (path === '/api/preview/conviction-cancel' && req.method === 'POST' && !url.search) {
        if (headers.origin !== origin) throw new HttpError('forbidden');
        if (!binding || !canSign) throw new HttpError(verified ? 'wallet-actions-disabled' : 'writes-disabled');
        const input = z.strictObject({id, account:address}).safeParse(await readBody(req));
        if (!input.success) throw new HttpError('invalid');
        const {id:proposalId} = input.data;
        const account = privateFork ? privatePreviewActor(input.data, privateFork.account) : input.data.account;
        if (BigInt(proposalId) === 1n) throw new HttpError('cancellation-not-ready');
        const intent = {kind:'conviction.cancel', proposalId};
        const checked = await checkWebIntent(requestPolicyBinding(policyBinding!), account, intent).catch(() => {
          throw new HttpError('cancellation-not-ready');
        });
        const {from, to, data, value, deployment, contract, simulation} = checked;
        storeChecked(account, intent, undefined, { deployment, tx: { chainId: binding.deployment.chainId, from, to, data, value }, simulation });
        send(res, 200, {tx:{from, to, data, value, deployment, contract, intent, simulation, chainId:binding.deployment.chainId}});
        return;
      }
      if (path === '/api/preview/proposal-create' && req.method === 'POST' && !url.search) {
        if (headers.origin !== origin) throw new HttpError('forbidden');
        if (!binding || !canSign) throw new HttpError(verified ? 'wallet-actions-disabled' : 'writes-disabled');
        const input = simulation.safeParse(await readBody(req));
        if (!input.success) { send(res, 400, {error:{code:'invalid',message:'Enter a title (1–160 characters), an off-chain link, a nonnegative amount with at most 18 decimals, and valid wallet addresses.'}}); return; }
        try { const link = new URL(input.data.link); if (!['https:', 'http:', 'ipfs:'].includes(link.protocol)) throw new Error(); }
        catch { send(res, 400, {error:{code:'invalid',message:'Enter a valid HTTP, HTTPS or IPFS off-chain link.'}}); return; }
        if (privateFork) privatePreviewActor(input.data, privateFork.account);
        const result = await proposalCreationPreview(requestPolicyBinding(policyBinding!), input.data).catch((error: unknown) => {
          // SDK errors can carry RPC URLs, request bodies and user text. Only log known diagnostics.
          const diagnostic = error instanceof Error && /^Agreement collateral simulation failed at [A-Za-z.]+\.$/.test(error.message)
            ? error.message : error instanceof Error && /^[A-Za-z]+Error$/.test(error.name) ? error.name : 'Deployment or chain read failed';
          console.error('Proposal creation preview failed:', diagnostic);
          throw error;
        });
        if ('tx' in result && result.tx) {
          const tx = result.tx as { chainId: number; from: string; to: string; data: string; value: string; deployment: string; intent: unknown; fundingIntent?: unknown; simulation: CheckedPayload['simulation']; calls?: unknown };
          storeChecked(tx.from, tx.intent, tx.fundingIntent, { deployment: tx.deployment, tx: { chainId: tx.chainId, from: tx.from, to: tx.to, data: tx.data, value: tx.value }, simulation: tx.simulation, ...(tx.calls ? { calls: tx.calls } : {}) });
        }
        send(res, 200, {mode:'profile',chainId:selectedProfile.chainId,...result}); return;
      }
      if (path === '/api/context' && req.method === 'GET' && !url.search) {
        send(res, 200, { mode: network === 'deployment' ? 'profile' : mode, chainId: selectedProfile.chainId, source: selectedProfile.source, dao: selectedProfile.dao, adapter: selectedProfile.adapter ?? null, pageSize, previewOnly: true, localSimulation: selectedProfile.jurySimulation });
        return;
      }
      const clientHeader = headers['x-honey-client'];
      const client = `${req.socket.remoteAddress ?? 'unknown'}:${typeof clientHeader === 'string' && /^[0-9a-f]{32}$/.test(clientHeader) ? clientHeader : 'default'}`;
      let q: Query;
      if (req.method === 'POST') {
        if (headers.origin !== origin) throw new HttpError('forbidden');
        if (!['/api/preview/decision-execute', '/api/preview/conviction-execute', '/api/preview/case-action', '/api/preview/identity', '/api/preview/proposal', '/api/preview/jury', '/api/preview/stake', '/api/preview/keeper-action', '/api/preview/stake-allowance', '/api/preview/decision-vote', '/api/preview/conviction-stake', '/api/preview/conviction-withdraw', '/api/preview/retrieve', '/api/preview/settle', '/api/preview/challenge-approval', '/api/preview/challenge', '/api/preview/evidence', '/api/preview/escalation', '/api/preview/escalation-approval'].includes(path) || url.search) throw new HttpError('missing');
        if (isolated && !canSign && !(identityFinalizeOnly && path === '/api/preview/identity')) throw new HttpError(verified ? 'wallet-actions-disabled' : 'writes-disabled');
        q = await preview(req, path);
        if (privateFork) privatePreviewActor('input' in q ? q.input : undefined, privateFork.account);
        if (q.op === 'case-action-preview' && !privateFork) {
          if ((q.input.action === 'pass-phase' || q.input.action === 'draw' || q.input.action === 'start-voting') && !publicCourtDraw) throw new HttpError('case-action-not-ready');
        }
        if (q.op === 'keeper-reopen-preview') {
          const allowPrivateReopen = Boolean(privateFork?.drawRng && selectedProfile.chainId === 31337 && verified && q.input.account.toLowerCase() === privateFork.account.toLowerCase());
          if (!allowPrivateReopen && !publicCourtDraw) throw new HttpError('wallet-actions-disabled');
        }
        const enrollPreview = privateEnroll && path === '/api/preview/identity' && q.op === 'identity-flow' ? identityEnrollPreview(q.input) : undefined;
        if (enrollPreview) await checkEnrollQuote(selectedRunner, privateFork!.account, enrollPreview);
        else if (identityFinalizeOnly && path === '/api/preview/identity') {
          if (q.op !== 'identity-flow' || q.input.action !== 'finalize' || !q.input.id) throw new HttpError('wallet-actions-disabled');
          const session = auth.account(headers.cookie);
          if (!session) throw new HttpError('auth-required');
          if (q.input.account.toLowerCase() !== session.toLowerCase()) throw new HttpError('forbidden');
          const checked = await checkForkIdentityFinalize(binding!, session, q.input.id, finalizePermitDir!);
          send(res, 200, {
            mode: 'profile', chainId: selectedProfile.chainId, deployment: checked.deployment, simulation: 'success', submitted: false,
            tx: {
              chainId: selectedProfile.chainId, from: checked.from, to: checked.to, data: checked.data, value: checked.value,
              intent: checked.intent, deployment: checked.deployment, contract: checked.contract, method: checked.method,
              simulation: checked.simulation, display: { action: 'identity finalize', amounts: [] },
            },
          });
          return;
        }
      } else { q = readRoute(url, selectedProfile); if(indexFloor>0n) q={...q,indexFloor:String(indexFloor)};
        // Optional reopen-staking discovery on verified public court bindings or validated private fork sessions.
        if (q.op === 'keeper' && q.account && publicCourtDraw) {
          q = { ...q, reopen: true };
        } else if (q.op === 'keeper' && q.account && privatePins?.drawRng && signedInParticipation && isolated?.verify && verified && selectedProfile.chainId === 31337 &&
            samePin(binding!.deployment.sourceCheckpoint, privatePins.sourceCheckpoint) && samePin(checkpoint, privatePins.forkCheckpoint)) {
          const session = chainAuth.account(headers.cookie);
          if (session && q.account.toLowerCase() === session.toLowerCase()) q = { ...q, reopen: true };
        } }
      if (!acquired) {
        if (active >= maxActive || (clients.get(client) ?? 0) >= maxClientActive) throw new HttpError('busy');
        acquired = client;
        active++;
        clients.set(client, (clients.get(client) ?? 0) + 1);
      }
      const controller = new AbortController();
      const stop = () => controller.abort(new HttpError('timeout'));
      const timer = setTimeout(stop, deadline);
      res.once('close', stop);
      try {
        if (res.destroyed) throw new HttpError('timeout');
        let data;
        if (binding?.deployment.contracts.Honey && q.op === 'wallet-balance') {
          const address = binding.deployment.contracts.Honey!.address;
          const rpc = binding.client;
          const metaKey = `${selectedProfile.chainId}:${address.toLowerCase()}`;
          const cachedMeta = walletTokenMeta.get(metaKey);
          const blockNumber = await rpc.getBlockNumber({cacheTime:0});
          const [balance, symbol, decimals] = cachedMeta
            ? [await rpc.readContract({address,abi:erc20Abi,functionName:'balanceOf',args:[q.account],blockNumber}), cachedMeta.symbol, cachedMeta.decimals]
            : await Promise.all([
                rpc.readContract({address,abi:erc20Abi,functionName:'balanceOf',args:[q.account],blockNumber}),
                rpc.readContract({address,abi:erc20Abi,functionName:'symbol',blockNumber}),
                rpc.readContract({address,abi:erc20Abi,functionName:'decimals',blockNumber})
              ]);
          if (!/^[a-zA-Z0-9._-]{1,16}$/.test(symbol) || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new QueryFailure('unavailable');
          if (!cachedMeta) walletTokenMeta.set(metaKey, { symbol, decimals });
          data = {balanceRaw:String(balance),token:{address,symbol,decimals},block:String(blockNumber)};
        } else data = await selectedRunner(q, controller.signal);
        if (network === 'deployment' && data && typeof data === 'object' && 'tx' in data && (data as { tx?: unknown }).tx) {
          if (!binding || !canSign) throw new QueryFailure('simulation');
          const sender = privateFork ? privatePreviewActor('input' in q ? q.input : undefined, privateFork.account)
            : 'input' in q && 'account' in q.input ? q.input.account
            : 'input' in q && 'from' in q.input ? q.input.from : undefined;
          if (!sender) throw new QueryFailure('simulation');
          try {
            const { intent, fundingIntent } = intentFor(q, data);
            data = await checkWebPreview(requestPolicyBinding(policyBinding!), sender, intent, data as Parameters<typeof checkWebPreview>[3], fundingIntent);
            const checkedTx = (data as { tx?: { chainId: number; from: string; to: string; data: string; value: string; deployment: string; intent: unknown; fundingIntent?: unknown; simulation: CheckedPayload['simulation']; calls?: unknown } }).tx;
            if (checkedTx) storeChecked(checkedTx.from, checkedTx.intent, checkedTx.fundingIntent, { deployment: checkedTx.deployment, tx: { chainId: checkedTx.chainId, from: checkedTx.from, to: checkedTx.to, data: checkedTx.data, value: checkedTx.value }, simulation: checkedTx.simulation, ...(checkedTx.calls ? { calls: checkedTx.calls } : {}) });
          } catch { throw new QueryFailure('simulation'); }
        }
        if (verified && chainStore) {
          try { observeForumThreads(chainStore, q, data); }
          catch (error) { if (!(error instanceof StoreCapacity)) throw error; }
        }
        send(res, 200, { mode: network === 'deployment' ? 'profile' : mode, chainId: selectedProfile.chainId, ...data as object });
      } finally {
        clearTimeout(timer);
        res.off('close', stop);
      }
    } catch (e) {
      const code = e instanceof StoreCapacity ? 'store-capacity' : e instanceof WriteRateLimit ? 'rate-limited' : e instanceof HttpError || e instanceof QueryFailure ? e.code : 'unavailable';
      const headers: OutgoingHttpHeaders = {};
      if (req.complete === false && req.method === 'POST') headers.Connection = 'close';
      if (code === 'rate-limited') headers['Retry-After'] = '60';
      if (code === 'busy') headers['Retry-After'] = '1';
      const [status, message] = errors[code];
      send(res, status, { error: { code, message } }, headers);
    } finally {
      if (acquired) {
        active--;
        const remaining = (clients.get(acquired) ?? 1) - 1;
        if (remaining) clients.set(acquired, remaining);
        else clients.delete(acquired);
      }
    }
  });
  const verify = isolated?.verify;
  if (verify && (!activeBinding || isolated.reverify)) {
    let retry: ReturnType<typeof setTimeout> | undefined;
    const initialDelay = 60_000;
    let delay = initialDelay;
    let stopped = false;
    let paused = false;
    const attempt = async () => {
      try {
        const binding = await verify();
        if (stopped) return;
        if (binding.deployment.chainId !== isolated.profile.chainId) throw Error();
        if (!activeBinding) console.log('Honey deployment verified.');
        activeBinding = binding;
        paused = false;
        delay = initialDelay;
        if (isolated.reverify) retry = setTimeout(() => void attempt(), delay).unref();
      } catch {
        if (stopped) return;
        activeBinding = undefined;
        if (!paused) console.log('Honey deployment verification paused.');
        paused = true;
        retry = setTimeout(() => void attempt(), delay).unref();
        delay = Math.min(delay * 2, 300_000);
      }
    };
    server.once('listening', () => { void attempt(); });
    server.once('close', () => { stopped = true; clearTimeout(retry); });
  }
  isolated?.metrics?.reportWith(server);
  server.maxConnections = 64;
  server.maxRequestsPerSocket = 50;
  server.setTimeout(25000, socket => socket.destroy());
  server.on('clientError', (_err, socket) => socket.destroy());
  return server;
}

export async function listen(server: ReturnType<typeof webServer>, port: number) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error();
  return 'http://127.0.0.1:' + addr.port;
}
