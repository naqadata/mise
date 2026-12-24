// Synthetic, isolated research proof. Not a production service.
import { timingSafeEqual } from 'node:crypto';
const response = (value, status=200) => new Response(JSON.stringify(value), {status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const now = () => Math.floor(Date.now()/1000);
const validId = x => typeof x === 'string' && uuid.test(x);
const validValue = x => Number.isInteger(x) && x >= 0 && x <= 999;
function machine(req, env) {
 const a=req.headers.get('x-mise-proof-token') || '', b=env.PROOF_TOKEN || '';
 return /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
}
async function body(req) {
 if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')||'')) throw Error();
 const len=req.headers.get('content-length'); if (len && (!/^\d+$/.test(len)||Number(len)>2048)) throw Error();
 if (!req.body) throw Error(); const reader=req.body.getReader(); let size=0, chunks=[];
 for (;;) { const {done,value}=await reader.read(); if(done) break; size+=value.length; if(size>2048){await reader.cancel(); throw Error();} chunks.push(value); }
 return JSON.parse(Buffer.concat(chunks));
}
function keys(v,k){return v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).sort().join(',')===k;}
async function submit(db,args) {
 if(!keys(args,'id,value') || !validId(args.id) || !validValue(args.value)) return {error:'invalid'};
 const t=now();
 await db.prepare('INSERT INTO jobs(id,value,created,deadline) SELECT ?,?,?,? WHERE (SELECT count(*) FROM jobs)<5 ON CONFLICT(id) DO NOTHING').bind(args.id,args.value,t,t+180).run();
 const row=await db.prepare('SELECT value,deadline,result FROM jobs WHERE id=?').bind(args.id).first();
 if(!row) return {error:'capacity'};
 if(row.value!==args.value) return {error:'conflict'};
 if(row.deadline<=t) return {error:'expired'};
 return {id:args.id,state:row.result===null?'pending':'completed'};
}
async function status(db,args) {
 if(!keys(args,'id') || !validId(args.id)) return {error:'invalid'};
 const row=await db.prepare('SELECT deadline,result FROM jobs WHERE id=?').bind(args.id).first();
 if(!row) return {error:'not_found'}; if(row.deadline<=now()) return {error:'expired'};
 return {id:args.id,state:row.result===null?'pending':'completed',...(row.result===null?{}:{result:row.result})};
}
async function mcp(req,env) {
 if(!req.headers.get('oai-authenticated-user-id') || req.headers.get('oai-authenticated-user-email')!==env.OWNER_EMAIL) return response({error:'unauthorized'},403);
 let rpc; try {rpc=await body(req);}catch{return response({error:'invalid'},400);}
 if(!rpc || rpc.jsonrpc!=='2.0' || !['string','number'].includes(typeof rpc.id)) return response({error:'invalid'},400);
 let result;
 if(rpc.method==='server/discover') result={supportedVersions:['2026-07-28'],capabilities:{tools:{}}};
 else if(rpc.method==='tools/list') result={tools:[
  {name:'proof_identity',description:'Return the site-scoped authenticated ID for private security testing; never persist it in research evidence.',inputSchema:{type:'object',additionalProperties:false,properties:{}}},
  {name:'proof_delay',description:'Measure a bounded synthetic tool delay; only use for approved timeout experiments.',inputSchema:{type:'object',additionalProperties:false,properties:{seconds:{type:'integer',enum:[5,15,30,60]}},required:['seconds']}},
  {name:'proof_submit',description:'Submit a synthetic integer and retain the caller-generated UUID for retries. Then call proof_status with that UUID until completed or expired.',inputSchema:{type:'object',additionalProperties:false,properties:{id:{type:'string'},value:{type:'integer',minimum:0,maximum:999}},required:['id','value']}},
  {name:'proof_status',description:'Poll the synthetic proof request by UUID; return its result when ready.',inputSchema:{type:'object',additionalProperties:false,properties:{id:{type:'string'}},required:['id']}}]};
 else if(rpc.method==='tools/call') {
  let value; const {name,arguments:args}=rpc.params || {};
  if(name==='proof_identity' && keys(args,'')) value={siteUserId:req.headers.get('oai-authenticated-user-id')};
  else if(name==='proof_delay' && keys(args,'seconds') && [5,15,30,60].includes(args.seconds)) { const start=Date.now(); await new Promise(resolve=>setTimeout(resolve,args.seconds*1000)); value={elapsedMs:Date.now()-start}; }
  else if(name==='proof_submit') value=await submit(env.DB,args);
  else if(name==='proof_status') value=await status(env.DB,args);
  else value={error:'invalid'};
  result={content:[{type:'text',text:JSON.stringify(value)}],isError:Boolean(value.error)};
 } else return response({jsonrpc:'2.0',id:rpc.id,error:{code:-32601,message:'Method not found'}});
 return response({jsonrpc:'2.0',id:rpc.id,result});
}
export default {async fetch(req,env){
 try {
  if(!env.DB || !env.OWNER_EMAIL || !/^[a-f0-9]{64}$/.test(env.PROOF_TOKEN||'')) return response({error:'unavailable'},503);
  const path=new URL(req.url).pathname;
  if(path==='/mcp' && req.method==='POST') return await mcp(req,env);
  if(!path.startsWith('/proof/') || !machine(req,env)) return response({error:'unauthorized'},403);
  if(path==='/proof/poll' && req.method==='GET') {
   const rows=await env.DB.prepare('SELECT id,value,deadline FROM jobs WHERE deadline>? AND result IS NULL ORDER BY created,id LIMIT 5').bind(now()).all();
   return response({items:rows.results});
  }
  if(path==='/proof/complete' && req.method==='POST') {
   let v;try{v=await body(req);}catch{return response({error:'invalid'},400);}
   if(!keys(v,'id,result')||!validId(v.id)||!validValue(v.result)) return response({error:'invalid'},400);
   const t=now(); await env.DB.prepare('UPDATE jobs SET result=? WHERE id=? AND deadline>? AND result IS NULL').bind(v.result,v.id,t).run();
   const row=await env.DB.prepare('SELECT result,deadline FROM jobs WHERE id=?').bind(v.id).first();
   if(!row) return response({error:'not_found'},404);
   if(row.deadline<=t || row.result!==v.result) return response({error:'conflict'},409);
   return response({state:'completed'});
  }
  if(path==='/proof/cleanup' && req.method==='POST') {
   const r=await env.DB.prepare('DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE deadline<=? ORDER BY deadline LIMIT 5)').bind(now()).run();
   return response({deleted:r.meta?.changes ?? null});
  }
  return response({error:'not_found'},404);
 }catch{return response({error:'unavailable'},503);}
}};
