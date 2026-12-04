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
describe('social fixture routes', () => {
  const server = () => webServer(profile, async () => ({}), 'fixture', 20000, undefined, { fixtureWrites: true });
  it('gates publication, votes, and validates fixture previews', async () => {
    const s = server();
    expect((await request(s, '/api/social')).json().posts.find((p: {id: string}) => p.id === 'pollinator').topic).toBe('grants');
    expect((await request(s, '/api/social/post', { body: { actor: 'meadow.eth', topic: 'grants', title: 'Hello', body: 'Text' } })).status).toBe(401);
    expect((await request(s, '/api/social/reply', { body: { actor: 'kestrel.eth', id: 'pollinator', text: 'Text', parent: null } })).status).toBe(401);
    expect((await request(s, '/api/social/reply', { body: { actor: 'wren-scout', id: 'pollinator', text: 'Text', parent: null } })).status).toBe(401);
    expect((await request(s, '/api/social/vote', { body: { actor: 'wren-scout', id: 'pollinator' } })).status).toBe(401);
    expect((await request(s, '/api/social/vote', { body: { actor: 'meadow.eth', id: 'pollinator' } })).status).toBe(401);
    const attest = await request(s, '/api/social/attest-preview', { body: { actor: 'meadow.eth', agreed: true, displayName: 'meadow.eth' } });
    expect(attest.json().decoded.args.displayName).toBe('meadow.eth');
    for (const [path, body] of [['attest-preview', {actor:'meadow.eth', agreed:true}], ['link-preview', {actor:'wren.eth', agent:'wren-scout'}], ['challenge-link-preview', {actor:'kestrel.eth', agent:'wren-scout'}]] as const) {
      const result = await request(s, '/api/social/' + path, { body });
      expect(result.status).toBe(200);
      expect(result.json()).toMatchObject({fixtureOnly:true, submitted:false, policy:{checks:[{status:'fail'}]}});
    }
    expect((await request(s, '/api/social', { network: 'deployment' })).json().fixtureAccounts).toBeDefined();
  });
});
