import { describe, expect, it } from 'vitest';
import { webServer } from '../../src/web/server.js';
import { profile } from './fixture.js';
import { inProcessRequest } from './in-process-http.js';

function header(headers: Record<string, unknown>, name: string): string {
  const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? String(headers[key]) : '';
}

describe('favicon routes', () => {
  it('serves favicon.svg and favicon.ico with strict CSP preserved on /', async () => {
    const server = webServer(profile, async () => { throw Error('unexpected rpc'); }, 'fixture');
    const svg = await inProcessRequest(server, '/favicon.svg', 'GET', {});
    expect(svg.status).toBe(200);
    expect(header(svg.headers, 'content-type')).toContain('image/svg+xml');
    expect(svg.body.toString('utf8')).toContain('<svg');
    expect(header(svg.headers, 'cache-control')).toContain('public');

    const ico = await inProcessRequest(server, '/favicon.ico', 'GET', {});
    expect(ico.status).toBe(200);
    expect(header(ico.headers, 'content-type')).toBe('image/x-icon');
    expect(ico.body.length).toBeGreaterThan(22);
    expect(ico.body.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0]))).toBe(true);

    const html = await inProcessRequest(server, '/', 'GET', {});
    expect(html.status).toBe(200);
    expect(header(html.headers, 'content-security-policy')).toContain("default-src 'none'");
    expect(html.body.toString('utf8')).toContain('href="/favicon.svg"');
    expect(html.body.toString('utf8')).toContain('href="/favicon.ico"');
  });
});
