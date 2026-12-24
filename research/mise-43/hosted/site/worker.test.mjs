import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import worker from './worker.mjs';
const token='a'.repeat(64);
function setup(){
 const sql=new DatabaseSync(':memory:');sql.exec(readFileSync(new URL('./drizzle/0000_proof.sql',import.meta.url),'utf8'));
 return {sql,env:{OWNER_EMAIL:'owner@example.invalid',PROOF_TOKEN:token,DB:{prepare(q){return {bind(...a){const s=sql.prepare(q);return {async run(){const r=s.run(...a);return {meta:{changes:Number(r.changes)}}},async first(){return s.get(...a)??null},async all(){return {results:s.all(...a)}}};}};}}}};
}
const req=(path,method='GET',payload,headers={})=>new Request('https://proof.invalid'+path,{method,headers,body:payload===undefined?undefined:JSON.stringify(payload)});
async function rpc(env,name,args,headers={'content-type':'application/json','oai-authenticated-user-id':'synthetic-owner','oai-authenticated-user-email':'owner@example.invalid'}){
 const r=await worker.fetch(req('/mcp','POST',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},headers),env);
 const data=await r.json(); return {status:r.status,value:data.result?JSON.parse(data.result.content[0].text):data};
}
test('admission, correlation, replay, capacity and owner separation',async()=>{
 const {sql,env}=setup(), id=randomUUID();
 assert.equal((await rpc(env,'proof_submit',{id,value:2}, {'content-type':'application/json','x-mise-proof-token':token})).status,403);
 assert.deepEqual((await rpc(env,'proof_submit',{id,value:2})).value,{id,state:'pending'});
 assert.equal((await rpc(env,'proof_submit',{id,value:3})).value.error,'conflict');
 for(let i=0;i<4;i++) assert.equal((await rpc(env,'proof_submit',{id:randomUUID(),value:i})).value.state,'pending');
 assert.equal((await rpc(env,'proof_submit',{id:randomUUID(),value:1})).value.error,'capacity');
 assert.equal((await rpc(env,'proof_submit',{id,value:2})).value.state,'pending');
 assert.equal((await worker.fetch(req('/proof/poll'),env)).status,403);
 assert.equal((await worker.fetch(req('/proof/poll','GET',undefined,{'oai-authenticated-user-id':'synthetic-owner','oai-authenticated-user-email':'owner@example.invalid'}),env)).status,403);
 const headers={'content-type':'application/json','x-mise-proof-token':token};
 const complete=(result)=>worker.fetch(req('/proof/complete','POST',{id,result},headers),env);
 assert.equal((await complete(4)).status,200);assert.equal((await complete(4)).status,200);assert.equal((await complete(5)).status,409);
 assert.deepEqual((await rpc(env,'proof_status',{id})).value,{id,state:'completed',result:4});
 sql.prepare('UPDATE jobs SET deadline=0 WHERE id=?').run(id);
 assert.equal((await rpc(env,'proof_status',{id})).value.error,'expired');assert.equal((await complete(4)).status,409);
 assert.equal((await worker.fetch(req('/proof/cleanup','POST',{},headers),env)).status,200);
 assert.equal(sql.prepare('SELECT count(*) n FROM jobs WHERE id=?').get(id).n,0);sql.close();
});
test('concurrent synthetic admission and completion use one bounded record',async()=>{
 const {sql,env}=setup();
 const ids=Array.from({length:20},()=>randomUUID());
 const submissions=await Promise.all(ids.map(id=>rpc(env,'proof_submit',{id,value:1})));
 assert.equal(submissions.filter(x=>x.value.state==='pending').length,5);
 assert.equal(submissions.filter(x=>x.value.error==='capacity').length,15);
 assert.equal(sql.prepare('SELECT count(*) n FROM jobs').get().n,5);
 const id=submissions.find(x=>x.value.state==='pending').value.id;
 const headers={'content-type':'application/json','x-mise-proof-token':token};
 const replies=await Promise.all(Array.from({length:10},(_,i)=>worker.fetch(req('/proof/complete','POST',{id,result:i},headers),env)));
 assert.equal(replies.filter(r=>r.status===200).length,1);
 assert.equal(replies.filter(r=>r.status===409).length,9);
 sql.close();
});
test('identity tool requires configured verified email and ID',async()=>{
 const {sql,env}=setup();
 assert.equal((await rpc(env,'proof_identity',{})).value.siteUserId,'synthetic-owner');
 assert.equal((await rpc(env,'proof_identity',{}, {'content-type':'application/json','oai-authenticated-user-id':'synthetic-owner'})).status,403);
 assert.equal((await rpc(env,'proof_identity',{}, {'content-type':'application/json','oai-authenticated-user-email':'owner@example.invalid'})).status,403);
 sql.close();
});
