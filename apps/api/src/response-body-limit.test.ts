import {expect,it} from 'vitest';
process.env.DATABASE_URL??='postgresql://fixture:fixture@127.0.0.1:5432/fixture';
process.env.ACCESS_SECRET??='a'.repeat(64);
process.env.REFRESH_TOKEN_PEPPER??='b'.repeat(64);
process.env.PROVIDER_MASTER_KEY??='c'.repeat(64);
process.env.PUBLIC_BASE_URL??='http://localhost:3001';

it('accepts Responses context up to the aligned 128MiB limit and returns accurate 413 one byte beyond it',async()=>{
  const app=await(await import('./server.js')).createServer();
  try {
    const medium=await app.inject({method:'POST',url:'/v1/responses',payload:{model:'fixture',input:'x'.repeat(11*1024*1024)}});
    expect(medium.statusCode).toBe(401);
    const limit=128*1024*1024,overhead=Buffer.byteLength(JSON.stringify({model:'fixture',input:''}));
    const exact=await app.inject({method:'POST',url:'/v1/responses',payload:{model:'fixture',input:'x'.repeat(limit-overhead)}});
    expect(exact.statusCode).toBe(401);
    const over=await app.inject({method:'POST',url:'/v1/responses',payload:{model:'fixture',input:'x'.repeat(limit-overhead+1)}});
    expect(over.statusCode).toBe(413);expect(over.json().error.code).toBe('PAYLOAD_TOO_LARGE');
  } finally {await app.close();}
},90000);
