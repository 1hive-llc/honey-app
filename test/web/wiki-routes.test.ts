import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { webServer } from "../../src/web/server.js";

import { profile } from "./fixture.js";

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
describe('wiki fixture routes', () => {
  const server = () => webServer(profile, async () => ({}), 'fixture', 20000, undefined, { fixtureWrites: true });
  it('reads configured wiki data and prepares non-submittable previews', async () => {
    const s = server();
    const read = (await request(s, '/api/wiki')).json();
    expect(read.topics.governance.depositRaw).toBe('25000000000000000000');
    expect(read.page.sections).toHaveLength(4);
    const join = await request(s, '/api/wiki/join-preview', { body: { topic: 'governance', agreed: true } });
    expect(join.json()).toMatchObject({ fixtureOnly: true, submitted: false, simulation: { status: 'not-run' }, policy: { checks: [{ status: 'fail' }] } });
    const challenge = await request(s, '/api/wiki/challenge-preview', { body: { topic: 'governance', actor: 'wren.eth', participant: 'lark.eth', contributions: ['rev-24'], outcome: 'remove', reason: 'Repeated removals' } });
    expect(challenge.json().decoded.args).not.toHaveProperty('rules');
    expect(challenge.json().decoded.args).toMatchObject({ collateralRaw: '25000000000000000000', disputesFeeRaw: '15000000000000000000', token: {symbol: 'HNY', decimals: 18}, responseDays: 3, outcome: 'remove' });
    expect((await request(s, '/api/wiki/challenge-preview', { body: { topic: 'governance', actor: 'finch.eth', participant: 'lark.eth', contributions: ['rev-24'], outcome: 'pause', reason: 'Reason' } })).status).toBe(400);
    expect((await request(s, '/api/wiki/join-preview', { body: { topic: 'governance', agreed: false } })).status).toBe(400);
    expect((await request(s, '/api/wiki/challenge-preview', { body: { topic: 'governance', actor: 'wren.eth', participant: 'lark.eth', contributions: [], outcome: 'pause', reason: 'Reason' } })).status).toBe(400);
    expect((await request(s, '/api/wiki', { network: 'deployment' })).status).toBe(200);
  });
  it('refuses the old unauthenticated publication route', async () => {
    const s = server();
    const result = await request(s, '/api/wiki/publish', { body: { actor: 'wren.eth', edits: [{ id: 'limits', text: 'Updated limit.' }], summary: 'Clarify', minor: true, watch: false } });
    expect(result.status).toBe(401);
    expect(result.json().error.message).toBe('Connect your wallet to continue.');
    expect((await request(s, '/api/submit', { body: {} })).status).toBe(404);
  });
});
