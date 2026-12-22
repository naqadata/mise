import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.mjs';
import { canonicalDigest } from './contract.mjs';
const fixture = JSON.parse(readFileSync(new URL('../contracts/fixture-envelope-synthetic.json',import.meta.url)));
function database(path = ':memory:', initialize = true) {
 const sql = new DatabaseSync(path); if (initialize) sql.exec(readFileSync(new URL('./drizzle/0000_overrated_ultron.sql',import.meta.url),'utf8'));
 return { sql, prepare(query) { return {bind(...args) { const stmt=sql.prepare(query); return {async run(){return stmt.run(...args)},async first(){return stmt.get(...args) ?? null},async all(){return {results:stmt.all(...args)}}};}};}};
}
const token='a'.repeat(64), headers={'content-type':'application/json','oai-authenticated-user-id':'owner'};
const request = (path, method='GET', payload, extra={}) => new Request(`https://example.test${path}`,{method,headers:extra,body:payload === undefined ? undefined : JSON.stringify(payload)});
async function rpc(env,name,args,auth=headers) {if(name==='submit' && args && !args.expectedDigest) {let digest;try{digest=canonicalDigest(args.payload)}catch{digest='0'.repeat(64)}args={...args,expectedDigest:digest};}let res=await worker.fetch(request('/mcp','POST',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},auth),env);return {status:res.status,body:await res.json()};}
test('auth separation, replay, conflict, poll and idempotent acknowledgement',async()=>{
 const DB=database(), env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 assert.equal((await rpc(env,'submit',fixture,{'content-type':'application/json','x-mise-importer-token':token})).status,403);
 assert.equal((await worker.fetch(request('/api/importer/pending'),env)).status,403);
 let a=await rpc(env,'submit',fixture); let receipt=JSON.parse(a.body.result.content[0].text); assert.equal(receipt.state,'queued');
 let b=await rpc(env,'submit',fixture); assert.equal(JSON.parse(b.body.result.content[0].text).digest,receipt.digest);
 const changed=structuredClone(fixture); changed.duplicatePolicy=fixture.duplicatePolicy==='review'?'allow_identical':'review';
 assert.equal(JSON.parse((await rpc(env,'submit',changed)).body.result.content[0].text).error,'conflict');
 const machine={'x-mise-importer-token':token,'content-type':'application/json'};
 let poll=await worker.fetch(request('/api/importer/pending','GET',undefined,machine),env); assert.equal((await poll.json()).items.length,1);
 let ack={id:receipt.id,digest:'b'.repeat(64),outcome:'imported'};
 assert.equal((await worker.fetch(request('/api/importer/ack','POST',ack,machine),env)).status,409);
 ack.digest=receipt.digest; assert.equal((await worker.fetch(request('/api/importer/ack','POST',ack,machine),env)).status,200);
 assert.equal((await worker.fetch(request('/api/importer/ack','POST',ack,machine),env)).status,200);
 assert.equal(DB.sql.prepare('SELECT envelope FROM submissions').get().envelope,null);
});
test('receipt cap reserves acknowledgement capacity',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token}; let a=await rpc(env,'submit',fixture), receipt=JSON.parse(a.body.result.content[0].text);
 const insert=DB.sql.prepare('INSERT INTO submissions VALUES (?,?,?,?,?,?,?,?)');
 for(let i=0;i<9999;i++) insert.run(`old-${i}`,'d','review',null,0,0,Math.floor(Date.now()/1000),'imported');
 let next=structuredClone(fixture);next.submissionId='123e4567-e89b-42d3-a456-426614174001';
 assert.equal(JSON.parse((await rpc(env,'submit',next)).body.result.content[0].text).error,'capacity');
 let res=await worker.fetch(request('/api/importer/ack','POST',{id:receipt.id,digest:receipt.digest,outcome:'imported'},{'content-type':'application/json','x-mise-importer-token':token}),env);assert.equal(res.status,200);
});
test('invalid and partial credentials and no-store errors',async()=>{
 const env={DB:database(),OWNER_ID:'owner',IMPORTER_TOKEN:token};
 for (const extra of [{},{'x-mise-importer-token':'a'.repeat(63)},{'x-mise-importer-token':'b'.repeat(64)}]) {
   const r=await worker.fetch(request('/api/importer/pending','GET',undefined,extra),env); assert.equal(r.status,403); assert.equal(r.headers.get('cache-control'),'no-store');
 }
 const invalid=structuredClone(fixture);invalid.payload.schemaVersion=42;
 assert.equal(JSON.parse((await rpc(env,'submit',invalid)).body.result.content[0].text).error,'invalid submission');
});
test('rate limiting applies before expensive operations',async()=>{
 const env={DB:database(),OWNER_ID:'owner',IMPORTER_TOKEN:token};
 for(let i=0;i<120;i++) assert.equal((await rpc(env,'schema',{})).status,200);
 assert.equal((await rpc(env,'schema',{})).status,429);
});
test('pending count cap preserves replay and existing acknowledgement',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const receipt=JSON.parse((await rpc(env,'submit',fixture)).body.result.content[0].text);
 const insert=DB.sql.prepare('INSERT INTO submissions VALUES (?,?,?,?,?,?,?,?)');
 for(let i=0;i<499;i++) insert.run(`pending-${i}`,'d','review','{}',2,1,null,null);
 let next=structuredClone(fixture);next.submissionId='123e4567-e89b-42d3-a456-426614174002';
 assert.equal(JSON.parse((await rpc(env,'submit',next)).body.result.content[0].text).error,'capacity');
 assert.equal(JSON.parse((await rpc(env,'submit',fixture)).body.result.content[0].text).state,'queued');
 const res=await worker.fetch(request('/api/importer/ack','POST',{id:receipt.id,digest:receipt.digest,outcome:'review'},{'content-type':'application/json','x-mise-importer-token':token}),env); assert.equal(res.status,200);
});
test('pending byte cap prevents admission',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 DB.sql.prepare('INSERT INTO submissions VALUES (?,?,?,?,?,?,?,?)').run('large','d','review','{}',32*1024*1024,1,null,null);
 assert.equal(JSON.parse((await rpc(env,'submit',fixture)).body.result.content[0].text).error,'capacity');
});

test('queue survives database restart and concurrent replay remains unique',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'mise-relay-')); const path=join(dir,'test.sqlite');
 try {
  let DB=database(path),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
  const responses=await Promise.all(Array.from({length:5},()=>rpc(env,'submit',structuredClone(fixture))));
  for(const r of responses) assert.equal(JSON.parse(r.body.result.content[0].text).state,'queued');
  assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM submissions').get().n,1); DB.sql.close();
  DB=database(path,false); env={...env,DB};
  const poll=await worker.fetch(request('/api/importer/pending','GET',undefined,{'x-mise-importer-token':token}),env); assert.equal((await poll.json()).items.length,1); DB.sql.close();
 } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('MCP transport accepts a near-limit envelope and rejects an oversized envelope',async()=>{
 const env={DB:database(),OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const envelope=structuredClone(fixture);
 envelope.payload.recipe.notes=Array.from({length:25},()=>({kind:'tip',text:'x'.repeat(4000)}));
 const base=Buffer.byteLength(JSON.stringify(envelope));
 envelope.payload.recipe.notes.push({kind:'tip',text:'x'});
 const overhead=Buffer.byteLength(JSON.stringify(envelope))-base-1;
 envelope.payload.recipe.notes.at(-1).text='x'.repeat(100*1024-1-base-overhead);
 assert.equal(Buffer.byteLength(JSON.stringify(envelope)),100*1024-1);
 const wrapped=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'submit',arguments:envelope}});
 assert.ok(Buffer.byteLength(wrapped)>100*1024);
 const accepted=await rpc(env,'submit',envelope);
 assert.equal(JSON.parse(accepted.body.result.content[0].text).state,'queued');
 envelope.submissionId='123e4567-e89b-42d3-a456-426614174003';
 envelope.payload.recipe.notes.at(-1).text+='xx';
 assert.ok(Buffer.byteLength(JSON.stringify(envelope))>100*1024);
 assert.equal(JSON.parse((await rpc(env,'submit',envelope)).body.result.content[0].text).error,'invalid submission');
});

test('concurrent distinct submissions compete for the final pending slot',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const insert=DB.sql.prepare('INSERT INTO submissions VALUES (?,?,?,?,?,?,?,?)');
 for(let i=0;i<499;i++) insert.run(`pending-${i}`,'d','review','{}',2,1,null,null);
 const a=structuredClone(fixture),b=structuredClone(fixture);
 a.submissionId='123e4567-e89b-42d3-a456-426614174004';
 b.submissionId='123e4567-e89b-42d3-a456-426614174005';
 const results=await Promise.all([rpc(env,'submit',a),rpc(env,'submit',b)]);
 const values=results.map(r=>JSON.parse(r.body.result.content[0].text));
 assert.equal(values.filter(v=>v.state==='queued').length,1);
 assert.equal(values.filter(v=>v.error==='capacity').length,1);
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM submissions WHERE terminal_at IS NULL').get().n,500);
});

test('expired receipt is invisible and its ID can be reused',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token}, machine={'content-type':'application/json','x-mise-importer-token':token};
 const receipt=JSON.parse((await rpc(env,'submit',fixture)).body.result.content[0].text);
 assert.equal((await worker.fetch(request('/api/importer/ack','POST',{id:receipt.id,digest:receipt.digest,outcome:'imported'},machine),env)).status,200);
 DB.sql.prepare('UPDATE submissions SET terminal_at=? WHERE id=?').run(Math.floor(Date.now()/1000)-30*86400,receipt.id);
 assert.equal(JSON.parse((await rpc(env,'receipt_status',{id:receipt.id})).body.result.content[0].text).error,'not found');
 const revised=structuredClone(fixture); revised.duplicatePolicy=fixture.duplicatePolicy==='review'?'allow_identical':'review';
 assert.equal(JSON.parse((await rpc(env,'submit',revised)).body.result.content[0].text).state,'queued');
});

test('stale warning and polling order are deterministic',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const receipt=JSON.parse((await rpc(env,'submit',fixture)).body.result.content[0].text);
 const current=Math.floor(Date.now()/1000);
 assert.equal(JSON.parse((await rpc(env,'receipt_status',{id:receipt.id})).body.result.content[0].text).stale,false);
 DB.sql.prepare('UPDATE submissions SET created=? WHERE id=?').run(current-7*86400,receipt.id);
 assert.equal(JSON.parse((await rpc(env,'receipt_status',{id:receipt.id})).body.result.content[0].text).stale,true);
 const insert=DB.sql.prepare('INSERT INTO submissions VALUES (?,?,?,?,?,?,?,?)');
 insert.run('order-b','d','review','{}',2,1,null,null);
 insert.run('order-a','d','review','{}',2,1,null,null);
 const res=await worker.fetch(request('/api/importer/pending','GET',undefined,{'x-mise-importer-token':token}),env);
 assert.deepEqual((await res.json()).items.map(v=>v.id),['order-a','order-b',receipt.id]);
});

test('terminal acknowledgements conflict if outcome or digest changes',async()=>{
 const env={DB:database(),OWNER_ID:'owner',IMPORTER_TOKEN:token}, machine={'content-type':'application/json','x-mise-importer-token':token};
 const receipt=JSON.parse((await rpc(env,'submit',fixture)).body.result.content[0].text);
 const ack={id:receipt.id,digest:receipt.digest,outcome:'imported'};
 assert.equal((await worker.fetch(request('/api/importer/ack','POST',ack,machine),env)).status,200);
 assert.equal((await worker.fetch(request('/api/importer/ack','POST',{...ack,outcome:'review'},machine),env)).status,409);
 assert.equal((await worker.fetch(request('/api/importer/ack','POST',{...ack,digest:'b'.repeat(64)},machine),env)).status,409);
});

test('malformed and oversized MCP and acknowledgement requests are rejected',async()=>{
 const env={DB:database(),OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const machine={'content-type':'application/json','x-mise-importer-token':token};
 for (const [path,auth,raw] of [
  ['/mcp',headers,'{"jsonrpc":"2.0","jsonrpc":"2.0"}'],
  ['/mcp',headers,' '.repeat(256*1024+1)],
  ['/api/importer/ack',machine,'{"id":'],
  ['/api/importer/ack',machine,' '.repeat(4097)],
 ]) {
  const res=await worker.fetch(new Request(`https://example.test${path}`,{method:'POST',headers:auth,body:raw}),env);
  assert.equal(res.status,400); assert.equal(res.headers.get('cache-control'),'no-store');
 }
 assert.equal(env.DB.sql.prepare('SELECT count(*) AS n FROM submissions').get().n,0);
});

test('bounded offset allows progressing past unacknowledgeable oldest items',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const insert=DB.sql.prepare('INSERT INTO submissions VALUES (?,?,?,?,?,?,?,?)');
 for(let i=0;i<12;i++) insert.run(`pending-${String(i).padStart(2,'0')}`,'d','review','{}',2,1,null,null);
 const auth={'x-mise-importer-token':token};
 const response=await worker.fetch(request('/api/importer/pending?offset=10','GET',undefined,auth),env);
 assert.deepEqual((await response.json()).items.map(v=>v.id),['pending-10','pending-11']);
 for(const query of ['offset=501','offset=-1','offset=1&offset=2','unexpected=1']) {
  assert.equal((await worker.fetch(request('/api/importer/pending?'+query,'GET',undefined,auth),env)).status,400);
 }
});

test('MCP preview is read-only and submit requires the exact approved digest',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const list=await worker.fetch(request('/mcp','POST',{jsonrpc:'2.0',id:1,method:'tools/list'},headers),env);
 const tools=(await list.json()).result.tools;
 assert.deepEqual(tools.map(t=>t.name),['schema','preview','submit','receipt_status']);
 assert.match(tools.find(t=>t.name==='preview').description,/never queues or saves/i);
 const envelope=structuredClone(fixture);
 const preview=await rpc(env,'preview',envelope);
 const snapshot=JSON.parse(preview.body.result.content[0].text);
 assert.equal(snapshot.queued,false); assert.equal(snapshot.approvalRequired,true);
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM submissions').get().n,0);
 const changed=structuredClone(envelope); changed.payload.recipe.title+=' changed';
 const mismatch=await rpc(env,'submit',{...changed,expectedDigest:snapshot.digest});
 assert.equal(JSON.parse(mismatch.body.result.content[0].text).error,'preview snapshot mismatch');
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM submissions').get().n,0);
 const accepted=await rpc(env,'submit',{...envelope,expectedDigest:snapshot.digest});
 assert.equal(JSON.parse(accepted.body.result.content[0].text).state,'queued');
 const retry=await rpc(env,'submit',{...envelope,expectedDigest:snapshot.digest});
 assert.equal(JSON.parse(retry.body.result.content[0].text).digest,snapshot.digest);
});
