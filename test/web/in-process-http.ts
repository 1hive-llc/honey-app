import { EventEmitter } from 'node:events';
import type { IncomingHttpHeaders, OutgoingHttpHeaders, Server } from 'node:http';
import { Readable } from 'node:stream';

export const fixtureOrigin = 'http://127.0.0.1:8471';

export async function inProcessRequest(
  server: Server, url: string, method: string, headers: IncomingHttpHeaders, body?: Buffer,
) {
  const req = Object.assign(Readable.from(body ? [body] : []), {
    url, method, socket: { localPort: Number(new URL(fixtureOrigin).port) },
    headers: { ...headers, host: new URL(fixtureOrigin).host, ...(body && { 'content-length': String(body.length) }) },
  });
  let status = 0;
  let responseBody = Buffer.alloc(0);
  const responseHeaders: OutgoingHttpHeaders = {};
  const res = Object.assign(new EventEmitter(), {
    setHeader(name: string, value: string) {
      responseHeaders[name] = value;
    },
    writeHead(value: number, fields: OutgoingHttpHeaders) {
      status = value;
      Object.assign(responseHeaders, fields);
      return this;
    },
    end(value: string | Buffer) {
      responseBody = Buffer.from(value);
    },
  });
  await Reflect.apply(server.listeners('request')[0]!, server, [req, res]);
  return { status, headers: responseHeaders, body: responseBody };
}
