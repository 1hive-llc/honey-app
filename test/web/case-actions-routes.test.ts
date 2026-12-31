import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { webServer } from '../../src/web/server.js';
import { QueryFailure } from '../../src/web/profile.js';
import { actor, profile } from './fixture.js';

const origin = 'http://127.0.0.1:8471';
async function request(server:ReturnType<typeof webServer>, url:string, input?:unknown, extra:Record<string,string> = {}) {
  const body = input === undefined ? '' : JSON.stringify(input);
  const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {url,method:body?'POST':'GET',socket:{localPort:8471},
    headers:{host:'127.0.0.1:8471','x-honey-read':'1',...(body?{origin,'content-type':'application/json','content-length':String(Buffer.byteLength(body))}:{}),...extra}});
  let status=0, raw='';
  const res = Object.assign(new EventEmitter(),{writeHead(code:number){status=code;return this;},end(data:Buffer|string){raw=String(data);}});
  await Reflect.apply(server.listeners('request')[0]!,server,[req,res]);
  return {status,json:()=>JSON.parse(raw)};
}

describe('Disputes action route boundary', () => {
  it('gives the member a recovery step when the action would fail', async () => {
    const server = webServer(profile, async () => { throw new QueryFailure('simulation'); }, 'fixture');
    const response = await request(server, '/api/preview/case-action', {id:'21',account:actor,action:'open-appeal',blockHash:'0x'+'a5'.repeat(32)});
    expect(response.status).toBe(422);
    expect(response.json().error.message).toBe('This action could not go through. Review the action details, then reload the page to check the current state.');
  });
  it('accepts only a case ID, account and a declared action with a block hash', async () => {
    const seen:unknown[] = [];
    const server=webServer(profile,async q=>{seen.push(q);return {accepted:true};},'fixture');
    const body={id:'21',account:actor,action:'open-appeal',blockHash:'0x'+'a5'.repeat(32)};
    expect((await request(server,`/api/case-actions/21?account=${actor}`)).status).toBe(200);
    expect((await request(server,'/api/preview/case-action',body)).status).toBe(200);
    expect(seen).toMatchObject([{op:'case-actions',input:{id:'21',account:actor}},{op:'case-action-preview',input:body}]);
    for (const bad of [{...body,action:'anything'}, {...body,to:actor}, {...body,blockHash:'0x00'}]) {
      const response=await request(server,'/api/preview/case-action',bad);
      expect(response.status).toBe(400);
      expect(response.json().error.message).toBe('Invalid request. Check the fields and try again.');
    }
    expect((await request(server,'/api/preview/case-action',body,{origin:'https://example.test'})).status).toBe(403);
    expect(seen).toHaveLength(2);
  });
});
