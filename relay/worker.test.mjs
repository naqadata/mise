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
 const sql = new DatabaseSync(path); if (initialize) for (const file of ['0000_overrated_ultron.sql','0001_fair_silver_surfer.sql','0002_lovely_masked_marvel.sql']) sql.exec(readFileSync(new URL(`./drizzle/${file}`,import.meta.url),'utf8'));
 return { sql, prepare(query) { return {bind(...args) { const stmt=sql.prepare(query); return {async run(){return stmt.run(...args)},async first(){return stmt.get(...args) ?? null},async all(){return {results:stmt.all(...args)}}};}};}};
}
const token='a'.repeat(64), headers={'content-type':'application/json','oai-authenticated-user-id':'owner'};
const request = (path, method='GET', payload, extra={}) => new Request(`https://example.test${path}`,{method,headers:extra,body:payload === undefined ? undefined : JSON.stringify(payload)});
async function rpc(env,name,args,auth=headers) {if(name==='submit' && args && !args.previewToken && auth['oai-authenticated-user-id']) {const preview=await rpc(env,'preview',{submissionId:args.submissionId,duplicatePolicy:args.duplicatePolicy,payload:args.payload},auth);const snapshot=JSON.parse(preview.body.result.content[0].text);args={...args,previewToken:snapshot.previewToken};}let res=await worker.fetch(request('/mcp','POST',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},auth),env);return {status:res.status,body:await res.json()};}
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
 assert.equal(JSON.parse((await rpc(env,'preview',invalid)).body.result.content[0].text).error,'unavailable');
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
  const snapshot=JSON.parse((await rpc(env,'preview',structuredClone(fixture))).body.result.content[0].text);
  const args={...structuredClone(fixture),previewToken:snapshot.previewToken};
  const responses=await Promise.all(Array.from({length:5},()=>rpc(env,'submit',structuredClone(args))));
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
 const snapshot=JSON.parse((await rpc(env,'preview',envelope)).body.result.content[0].text);
 const accepted=await rpc(env,'submit',{...envelope,previewToken:snapshot.previewToken});
 assert.equal(JSON.parse(accepted.body.result.content[0].text).state,'queued');
 envelope.submissionId='123e4567-e89b-42d3-a456-426614174003';
 envelope.payload.recipe.notes.at(-1).text+='xx';
 assert.ok(Buffer.byteLength(JSON.stringify(envelope))>100*1024);
 assert.equal(JSON.parse((await rpc(env,'preview',envelope)).body.result.content[0].text).error,'unavailable');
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
 assert.deepEqual(tools.map(t=>t.name),['schema','preview','submit','receipt_status','worker_request','request_status']);
 assert.match(tools.find(t=>t.name==='preview').description,/does not queue or save recipe content/i);
 const envelope=structuredClone(fixture);
 const preview=await rpc(env,'preview',envelope);
 const snapshot=JSON.parse(preview.body.result.content[0].text);
 assert.equal(snapshot.queued,false); assert.equal(snapshot.approvalRequired,true);
 assert.match(snapshot.previewToken,/^[a-f0-9]{64}$/); assert.ok(snapshot.previewExpiresAt>Date.now()/1000);
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM submissions').get().n,0);
 const changed=structuredClone(envelope); changed.payload.recipe.title+=' changed';
 const mismatch=await rpc(env,'submit',{...changed,previewToken:snapshot.previewToken});
 assert.equal(JSON.parse(mismatch.body.result.content[0].text).error,'preview token invalid or expired');
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM submissions').get().n,0);
 const accepted=await rpc(env,'submit',{...envelope,previewToken:snapshot.previewToken});
 assert.equal(JSON.parse(accepted.body.result.content[0].text).state,'queued');
 const retry=await rpc(env,'submit',{...envelope,previewToken:snapshot.previewToken});
 assert.equal(JSON.parse(retry.body.result.content[0].text).digest,snapshot.digest);
});

test('submit requires a server preview token bound to ID, policy and payload',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const envelope=structuredClone(fixture),digest=canonicalDigest(envelope.payload);
 const bypass=await rpc(env,'submit',{...envelope,expectedDigest:digest});
 assert.equal(JSON.parse(bypass.body.result.content[0].text).error,'preview token required');
 const first=JSON.parse((await rpc(env,'preview',envelope)).body.result.content[0].text);
 const changedPolicy={...envelope,duplicatePolicy:envelope.duplicatePolicy==='review'?'allow_identical':'review'};
 assert.equal(JSON.parse((await rpc(env,'submit',{...changedPolicy,previewToken:first.previewToken})).body.result.content[0].text).error,'preview token invalid or expired');
 const changedPayload=structuredClone(envelope); changedPayload.payload.recipe.title+=' changed';
 assert.equal(JSON.parse((await rpc(env,'submit',{...changedPayload,previewToken:first.previewToken})).body.result.content[0].text).error,'preview token invalid or expired');
 const changedId={...envelope,submissionId:'123e4567-e89b-42d3-a456-426614174099'};
 assert.equal(JSON.parse((await rpc(env,'submit',{...changedId,previewToken:first.previewToken})).body.result.content[0].text).error,'preview token invalid or expired');
 DB.sql.prepare('UPDATE preview_tokens SET expires_at=? WHERE id=?').run(Math.floor(Date.now()/1000)-1,envelope.submissionId);
 assert.equal(JSON.parse((await rpc(env,'submit',{...envelope,previewToken:first.previewToken})).body.result.content[0].text).error,'preview token invalid or expired');
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM submissions').get().n,0);
});

test('cancel leaves queue untouched and uncertain retries remain idempotent',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token},envelope=structuredClone(fixture);
 const cancelled=JSON.parse((await rpc(env,'preview',envelope)).body.result.content[0].text);
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM submissions').get().n,0);
 // Cancellation is a client decision: no submit call is made, so the preview token expires unused.
 DB.sql.prepare('UPDATE preview_tokens SET expires_at=? WHERE id=?').run(Math.floor(Date.now()/1000)-1,envelope.submissionId);
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM submissions').get().n,0);
 const expired=await rpc(env,'submit',{...envelope,previewToken:cancelled.previewToken});
 assert.equal(JSON.parse(expired.body.result.content[0].text).error,'preview token invalid or expired');
 const fresh=JSON.parse((await rpc(env,'preview',envelope)).body.result.content[0].text);
 const first=JSON.parse((await rpc(env,'submit',{...envelope,previewToken:fresh.previewToken})).body.result.content[0].text);
 DB.sql.prepare('UPDATE preview_tokens SET expires_at=? WHERE id=?').run(Math.floor(Date.now()/1000)-1,envelope.submissionId);
 const retry=JSON.parse((await rpc(env,'submit',{...envelope,previewToken:fresh.previewToken})).body.result.content[0].text);
 assert.equal(first.state,'queued'); assert.deepEqual(retry,first);
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM submissions').get().n,1);
});

test('short-lived worker request is owner-only, idempotent, and completed through the machine route',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const id='123e4567-e89b-42d3-a456-426614174110';
 const args={id,operation:'relay.health',arguments:{component:'worker'}};
 const denied=await rpc(env,'worker_request',args,{'content-type':'application/json'});
 assert.equal(denied.status,403);
 const unlisted=JSON.parse((await rpc(env,'worker_request',{id,operation:'recipe.get',arguments:{recipeId:'synthetic-only'}})).body.result.content[0].text);
 assert.equal(unlisted.error,'invalid request');
 const first=JSON.parse((await rpc(env,'worker_request',args)).body.result.content[0].text);
 assert.equal(first.state,'pending');
 const original=DB.sql.prepare('SELECT fingerprint,expires_at FROM relay_requests WHERE id=?').get(id);
 const retry=JSON.parse((await rpc(env,'worker_request',args)).body.result.content[0].text);
 assert.equal(retry.expiresAt,first.expiresAt);
 assert.equal(DB.sql.prepare('SELECT expires_at FROM relay_requests WHERE id=?').get(id).expires_at,original.expires_at);
 const conflict=JSON.parse((await rpc(env,'worker_request',{...args,arguments:{component:'relay'}})).body.result.content[0].text);
 assert.equal(conflict.error,'conflict');
 const machine={'content-type':'application/json','x-mise-importer-token':token};
 assert.equal((await worker.fetch(request('/api/worker/pending','GET',undefined,{}),env)).status,403);
 assert.equal((await worker.fetch(request('/api/worker/pending','GET',undefined,{'x-mise-importer-token':'b'.repeat(64)}),env)).status,403);
 assert.equal((await worker.fetch(request('/api/worker/pending?offset=1','GET',undefined,machine),env)).status,400);
 const poll=await worker.fetch(request('/api/worker/pending','GET',undefined,machine),env);
 const item=(await poll.json()).items[0];
 assert.equal(item.id,id); assert.equal(item.fingerprint,original.fingerprint);
 const result={ok:true,result:{component:'worker',status:'available'}};
 const complete={id,fingerprint:item.fingerprint,result};
 assert.equal((await worker.fetch(request('/api/worker/complete','POST',complete,machine),env)).status,200);
 assert.equal((await worker.fetch(request('/api/worker/complete','POST',complete,machine),env)).status,200);
 assert.equal((await worker.fetch(request('/api/worker/complete','POST',{...complete,result:{ok:true,result:{component:'worker',status:'changed'}}},machine),env)).status,409);
 assert.deepEqual(JSON.parse((await rpc(env,'request_status',{id})).body.result.content[0].text),{state:'completed',result});
});

test('expired worker result is hidden, physically removed, and rejects late completion',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const id='123e4567-e89b-42d3-a456-426614174111';
 const args={id,operation:'relay.health',arguments:{component:'relay'}};
 const requestValue=JSON.parse((await rpc(env,'worker_request',args)).body.result.content[0].text);
 const row=DB.sql.prepare('SELECT fingerprint FROM relay_requests WHERE id=?').get(id);
 DB.sql.prepare('UPDATE relay_requests SET expires_at=? WHERE id=?').run(Math.floor(Date.now()/1000)-1,id);
 assert.deepEqual(JSON.parse((await rpc(env,'request_status',{id})).body.result.content[0].text),{state:'expired'});
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM relay_requests WHERE id=?').get(id).n,0);
 const machine={'content-type':'application/json','x-mise-importer-token':token};
 const late=await worker.fetch(request('/api/worker/complete','POST',{id,fingerprint:row.fingerprint,result:{ok:true,result:{component:'relay',status:'available'}}},machine),env);
 assert.equal(late.status,404);
 const poll=await worker.fetch(request('/api/worker/pending','GET',undefined,machine),env);
 assert.deepEqual((await poll.json()).items,[]);
 assert.ok(requestValue.expiresAt>0);
});

test('concurrent request admission respects the cap and only one completion wins',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const now=Math.floor(Date.now()/1000);
 const insert=DB.sql.prepare('INSERT INTO relay_requests VALUES (?,?,?,?,?,?,NULL)');
 for(let i=0;i<29;i++) insert.run(`pending-${i}`,'relay.health','{"component":"worker"}','a'.repeat(64),now,now+180);
 const machine={'content-type':'application/json','x-mise-importer-token':token};
 const requests=['123e4567-e89b-42d3-a456-426614174112','123e4567-e89b-42d3-a456-426614174113'].map((id,index)=>
  rpc(env,'worker_request',{id,operation:'relay.health',arguments:{component:index?'relay':'worker'}}));
 const admitted=(await Promise.all(requests)).map(r=>JSON.parse(r.body.result.content[0].text));
 assert.equal(admitted.filter(value=>value.state==='pending').length,1);
 assert.equal(admitted.filter(value=>value.error==='capacity').length,1);
 const row=DB.sql.prepare('SELECT id,fingerprint FROM relay_requests WHERE id IN (?,?) AND result_json IS NULL')
  .get('123e4567-e89b-42d3-a456-426614174112','123e4567-e89b-42d3-a456-426614174113');
 const completions=await Promise.all(Array.from({length:10},(_,index)=>worker.fetch(
  request('/api/worker/complete','POST',{id:row.id,fingerprint:row.fingerprint,result:{winner:index}},machine),env)));
 assert.equal(completions.filter(response=>response.status===200).length,1);
 assert.equal(completions.filter(response=>response.status===409).length,9);
});

test('worker burst fits one bounded poll and expiry restores admission capacity',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const machine={'content-type':'application/json','x-mise-importer-token':token};
 const ids=Array.from({length:30},(_,index)=>`123e4567-e89b-42d3-a456-${String(426614174200+index)}`);
 for(const [index,id] of ids.entries()) {
  const value=JSON.parse((await rpc(env,'worker_request',{id,operation:'relay.health',arguments:{component:index%2?'relay':'worker'}})).body.result.content[0].text);
  assert.equal(value.state,'pending');
 }
 const over=JSON.parse((await rpc(env,'worker_request',{id:'123e4567-e89b-42d3-a456-426614174299',operation:'relay.health',arguments:{component:'worker'}})).body.result.content[0].text);
 assert.equal(over.error,'capacity');
 const poll=await worker.fetch(request('/api/worker/pending','GET',undefined,machine),env);
 const items=(await poll.json()).items;
 assert.equal(items.length,30);
 DB.sql.prepare('UPDATE relay_requests SET expires_at=? WHERE id=?').run(Math.floor(Date.now()/1000)-1,ids[0]);
 const recovered=JSON.parse((await rpc(env,'worker_request',{id:'123e4567-e89b-42d3-a456-426614174299',operation:'relay.health',arguments:{component:'worker'}})).body.result.content[0].text);
 assert.equal(recovered.state,'pending');
 const afterExpiry=await worker.fetch(request('/api/worker/pending','GET',undefined,machine),env);
 assert.equal((await afterExpiry.json()).items.length,30);
});

test('recipe retrieval operations remain disabled until explicitly enabled',async()=>{
 const disabled={DB:database(),OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const enabled={DB:database(),OWNER_ID:'owner',IMPORTER_TOKEN:token,RECIPE_RETRIEVAL_ENABLED:'true'};
 const search={id:'123e4567-e89b-42d3-a456-426614174300',operation:'recipe.search',arguments:{query:'tomato dip'}};
 assert.equal(JSON.parse((await rpc(disabled,'worker_request',search)).body.result.content[0].text).error,'invalid request');
 const disabledTools=(await worker.fetch(request('/mcp','POST',{jsonrpc:'2.0',id:1,method:'tools/list',params:{}},headers),disabled)).json();
 assert.deepEqual((await disabledTools).result.tools.find(tool=>tool.name==='worker_request').inputSchema.properties.operation.enum,['relay.health']);
 assert.equal(JSON.parse((await rpc(enabled,'worker_request',search)).body.result.content[0].text).state,'pending');
 const enabledResponse=await worker.fetch(request('/mcp','POST',{jsonrpc:'2.0',id:1,method:'tools/list',params:{}},headers),enabled);
 const enabledTools=await enabledResponse.json();
 assert.deepEqual(enabledTools.result.tools.find(tool=>tool.name==='worker_request').inputSchema.properties.operation.enum,
  ['relay.health','recipe.search','recipe.get']);
 const generic={...search,arguments:{query:'tomato dip',limit:100}};
 assert.equal(JSON.parse((await rpc(enabled,'worker_request',generic)).body.result.content[0].text).error,'invalid request');
 for(const query of ['!!!','x'.repeat(201),Array.from({length:21},(_,index)=>`term${index}`).join(' ')]) {
  assert.equal(JSON.parse((await rpc(enabled,'worker_request',{...search,arguments:{query}})).body.result.content[0].text).error,'invalid request');
 }
});

test('scheduled TTL cleanup deletes completed recipe results while queues are idle',async()=>{
 const DB=database(),env={DB,OWNER_ID:'owner',IMPORTER_TOKEN:token};
 const start=Math.floor(Date.now()/1000),insert=DB.sql.prepare('INSERT INTO relay_requests VALUES (?,?,?,?,?,?,?)');
 for(let index=0;index<101;index++) {
  const id=`expired-${index}`;
  const result=JSON.stringify({ok:true,result:{id:'synthetic-id',revision:1,recipe:{title:'Synthetic recipe'}}});
  insert.run(id,'recipe.get','{"recipeId":"123e4567-e89b-42d3-a456-426614174300"}','a'.repeat(64),start,start+180,result);
 }
 const previousNow=Date.now;
 Date.now=()=>((start+181)*1000);
 try {
  await worker.scheduled({scheduledTime:(start+181)*1000},env);
  assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM relay_requests WHERE expires_at<=?').get(start+181).n,1);
  await worker.scheduled({scheduledTime:(start+182)*1000},env);
 } finally { Date.now=previousNow; }
 assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM relay_requests').get().n,0);
});
