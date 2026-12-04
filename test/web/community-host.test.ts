import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { scratchRoot } from './scratch.js';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { webServer, listen } from '../../src/web/server.js';
import { profile } from './fixture.js';
it('accepts only the configured public HTTPS host and origin behind a loopback proxy', async () => {
  const dir=mkdtempSync(join(scratchRoot(),'honey-host-')), old=process.env.HONEY_APP_PUBLIC_ORIGIN;
  process.env.HONEY_APP_PUBLIC_ORIGIN='https://proxy.example.test';
  const server=webServer(profile,async()=>({}),'fixture',20000,undefined,{dataDir:dir,fixtureWrites:true});
  try {
    const base=await listen(server,0);
    const request=(host:string,origin:string) => new Promise<{status:number,body:string}>((resolve,reject) => {
      const body=JSON.stringify({address:'0x0000000000000000000000000000000000000001'});
      const req=httpRequest(base+'/api/auth/challenge',{method:'POST',headers:{host,origin,'x-honey-read':'1','x-forwarded-for':'192.0.2.1','content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>resolve({status:res.statusCode!,body:text}));}); req.on('error',reject); req.end(body);
    });
    expect((await request('proxy.example.test','https://evil.example')).status).toBe(403);
    expect((await request('evil.example','https://proxy.example.test')).status).toBe(403);
    const good=await request('proxy.example.test','https://proxy.example.test'); expect(good.status).toBe(200);
    expect((JSON.parse(good.body) as {message:string}).message).toContain('URI: https://proxy.example.test');
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));if(old===undefined) delete process.env.HONEY_APP_PUBLIC_ORIGIN; else process.env.HONEY_APP_PUBLIC_ORIGIN=old;rmSync(dir,{recursive:true,force:true});}
});
