import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { scratchRoot } from './scratch.js';
import { syntheticDeployment, checkpoint } from './approved-fixture.js';
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { webServer } from "../../src/web/server.js";
import { query } from "../../src/web/queries.js";
import { actor, core, fixture, profile } from "./fixture.js";

const origin = "http://127.0.0.1:8471";
async function request(
  server: ReturnType<typeof webServer>,
  url: string,
  options: { body?: unknown; network?: string; method?: string } = {},
) {
  const body = options.body === undefined ? "" : JSON.stringify(options.body);
  const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
    url,
    method: options.method ?? (body ? "POST" : "GET"),
    socket: { localPort: 8471 },
    headers: {
      host: "127.0.0.1:8471",
      "x-honey-read": "1",
      ...(options.network ? { "x-honey-network": options.network } : {}),
      ...(body
        ? {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
            origin,
          }
        : {}),
    },
  });
  let status = 0,
    raw = "";
  const res = Object.assign(new EventEmitter(), {
    writeHead(s: number) {
      status = s;
      return this;
    },
    end(data: Buffer | string) {
      raw = String(data);
    },
  });
  await Reflect.apply(server.listeners("request")[0]!, server, [req, res]);
  return { status, raw, json: () => JSON.parse(raw) };
}
const p: typeof profile = { ...profile, stake: { core, courtId: "1" } };
const deps = () => fixture({ challenge: true, stakePhase: 0 });
describe("1Hive app fixture boundary", () => {
  it("returns the observed block time only when it was read", async () => {
    const f = deps();
    const result = await query(p, { op: "jury", input: { kind: "proposals", id: "21", account: actor } }, { ...f, juryClock: async () => 100n });
    expect(result).toMatchObject({ observedTimestamp: "100" });
  });
  it("resolves fixture metadata and falls back when token reads fail", async () => {
    const f = deps();
    const result = await query(p, { op: 'detail', kind: 'proposals', id: '20' }, f);
    expect(result).toMatchObject({ data: { requestedAmount: '100000000000000000000', stakedTokens: '25000000000000000000' }, tokens: { requested: { symbol: 'HNY', decimals: 18 }, support: { symbol: 'HNY', decimals: 18 } } });
    const client = { ...f.client, readContract: async <T>(req: Parameters<typeof f.client.readContract>[0]): Promise<T> => {
      if (req.functionName === 'symbol') throw new Error('metadata unavailable');
      return f.client.readContract<T>(req);
    } };
    const unknown = await query(p, { op: 'detail', kind: 'proposals', id: '20' }, { ...f, client });
    expect(unknown).toMatchObject({ tokens: { requested: null, support: null } });
  });
  it("reads Decision voting token metadata and reports unavailable metadata honestly", async () => {
    const f = deps();
    const result = await query(p, {op:'detail',kind:'votes',id:'0'}, f);
    expect(result).toMatchObject({tokens:{voting:{symbol:'HNY',decimals:18}}});
    const client = {...f.client, readContract: async <T>(req: Parameters<typeof f.client.readContract>[0]): Promise<T> => {
      if (req.functionName === 'token') throw Error('Unavailable');
      return f.client.readContract<T>(req);
    }};
    const unavailable = await query(p, {op:'detail',kind:'votes',id:'0'}, {...f,client});
    expect(unavailable).toMatchObject({tokens:{voting:null}});
  });
  it("serves only its fixture source regardless of a browser-supplied network", async () => {
    const f = deps(),
      server = webServer(p, (q) => query(p, q, f), "fixture", 20000);
    expect((await request(server, "/")).raw).toContain("1Hive · Honey");
    expect((await request(server, "/api/networks")).json()).toMatchObject({
      selected: "offline",
      networks: [
        { id: "offline", enabled: true },
      ],
    });
    for (const network of ["deployment", "https://example.com"]) {
      expect((await request(server, "/api/proposals", { network })).json().mode).toBe("fixture");
    }
    for (const network of ["offline", "deployment", "remote"]) expect((await request(server, "/api/signing-binding", { network })).json()).toEqual({ error: { code: "writes-disabled", message: "Writes require an explicitly configured and verified deployment." } });
    expect((await request(server, "/api/submit", { body: {} })).status).toBe(
      404,
    );
  });
  it("selects server-side deployment reads without trusting browser network headers", async () => {
    const run = async () => ({ rows: ['bound'] });
    const app = webServer(p, async () => ({}), "fixture", 20000, { profile: p, run });
    expect((await request(app, "/api/proposals", { network: "offline" })).json().rows).toEqual(['bound']);
    const refused = await request(app, "/api/signing-binding");
    expect(refused.status).toBe(403);
    expect(refused.json().error.message).toContain("verified deployment");
  });

  it("exposes the verified checkpoint without returning the configured RPC URL", async () => {
    const binding = syntheticDeployment();
    const dataDir = mkdtempSync(join(scratchRoot(), 'signing-binding-'));
    try {
      const app = webServer(p, binding.run, "profile", 20000, binding, { dataDir });
      expect((await request(app, "/api/signing-binding")).json()).toEqual({
        allowed: true, chainId: 100, checkpoint: { blockNumber: 42, blockHash: checkpoint.blockHash },
      });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
  it("connects list, detail, challenge simulation and the separate existing case without changing fixture state", async () => {
    const f = deps(),
      server = webServer(p, (q) => query(p, q, f), "fixture", 20000);
    const list = (await request(server, "/api/proposals")).json();
    expect(list.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "20", state: "Active" }),
        expect.objectContaining({ id: "21", state: "Disputed" }),
      ]),
    );
    const detail = (await request(server, "/api/proposals/20")).json();
    expect(detail.court).toMatchObject({
      actionId: "120",
      challengeState: "Unchallenged",
    });
    const quote = (
      await request(server, `/api/challenge/proposals/20?account=${actor}`)
    ).json();
    expect(quote).toMatchObject({
      eligible: true,
      totalDebitRaw: "6000000000000000000",
    });
    const preview = (
      await request(server, "/api/preview/challenge", {
        body: {
          kind: "proposals",
          id: "20",
          account: actor,
          blockHash: quote.blockHash,
          offerHny: "1",
          context: "Public fixture rationale",
        },
      })
    ).json();
    expect(preview).toMatchObject({
      submitted: false,
      actionId: "120",
      settlementOfferRaw: "1000000000000000000",
    });
    expect(
      (await request(server, "/api/proposals/20")).json().court.challengeState,
    ).toBe("Unchallenged");
    const linked = (await request(server, "/api/proposals/21")).json();
    expect(linked.court).toMatchObject({
      challengeState: "Disputed",
      coreDispute: "0",
      period: "vote",
    });
    const jury = (
      await request(server, `/api/jury/proposals/21?account=${actor}`)
    ).json();
    expect(jury.observedTimestamp).toBeNull();
    expect(jury.jury).toMatchObject({
      roundId: "0",
      canPreview: true,
      seats: [
        { voteId: "0", voted: false },
        { voteId: "2", voted: true },
      ],
    });
    const ballot = (
      await request(server, "/api/preview/jury", {
        body: {
          kind: "proposals",
          id: "21",
          account: actor,
          roundId: "0",
          voteIds: ["0"],
          choice: "challenger",
          justification: "Fixture reasoning",
        },
      })
    ).json();
    expect(ballot).toMatchObject({ simulation: "success", roundId: "0" });
  });
});
