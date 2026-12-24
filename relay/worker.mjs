import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import canonicalize from 'canonicalize';
import submissionSchema from '../contracts/submission-v1.schema.json' with { type: 'json' };
import { parseStrictJson, validateEnvelope, canonicalDigest, MAX_JSON_BYTES } from './contract.mjs';

const CAP_COUNT = 500, CAP_BYTES = 32 * 1024 * 1024, CAP_RECORDS = 10000;
const RETENTION = 30 * 86400, STALE = 7 * 86400, PAGE = 10;
const MCP_TRANSPORT_BYTES = 256 * 1024;
const PREVIEW_VALIDITY = 10 * 60;
const RELAY_REQUEST_TTL = 180, RELAY_REQUEST_CAP = 30, RELAY_REQUEST_PAGE = 30;
const RELAY_ARGUMENT_BYTES = 16 * 1024, RELAY_RESULT_BYTES = 64 * 1024;
const RELAY_OPERATIONS = new Set(['relay.health','recipe.search','recipe.get']);
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const now = () => Math.floor(Date.now() / 1000);
const digestPattern = /^[0-9a-f]{64}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function body(req, limit = MAX_JSON_BYTES) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type') || '')) throw new Error('bad content type');
  const length = req.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) throw new Error('body too large');
  if (!req.body) throw new Error('missing body');
  const reader = req.body.getReader(); let chunks = [], total = 0;
  for (;;) { const { value, done } = await reader.read(); if (done) break; total += value.length; if (total > limit) { await reader.cancel(); throw new Error('body too large'); } chunks.push(value); }
  const bytes = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return parseStrictJson(Buffer.from(bytes), limit);
}
function owner(req, env) { const id = req.headers.get('oai-authenticated-user-id'); return Boolean(env.OWNER_ID && id && id === env.OWNER_ID); }
function machine(req, env) {
  const supplied = req.headers.get('x-mise-importer-token') || '';
  const expected = env.IMPORTER_TOKEN || '';
  if (!/^[a-f0-9]{64}$/.test(expected) || !/^[a-f0-9]{64}$/.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(supplied));
}
async function rate(db, scope) {
  const window = Math.floor(now() / 60);
  const row = await db.prepare(`INSERT INTO rate_limits(scope,window,count) VALUES(?,?,1) ON CONFLICT(scope) DO UPDATE SET window=excluded.window, count=CASE WHEN rate_limits.window=excluded.window THEN rate_limits.count+1 ELSE 1 END WHERE rate_limits.window<>excluded.window OR rate_limits.count<120 RETURNING count`).bind(scope,window).first();
  return Boolean(row);
}
async function cleanup(db, t) { await db.prepare('DELETE FROM submissions WHERE id IN (SELECT id FROM submissions WHERE terminal_at IS NOT NULL AND terminal_at <= ? ORDER BY terminal_at LIMIT 100)').bind(t - RETENTION).run(); }
async function cleanupRelayRequests(db, t) {
  await db.prepare('DELETE FROM relay_requests WHERE id IN (SELECT id FROM relay_requests WHERE expires_at <= ? ORDER BY expires_at,created,id LIMIT 100)').bind(t).run();
}
function recipeRetrievalEnabled(env) { return env.RECIPE_RETRIEVAL_ENABLED === 'true'; }
function relayRequestInput(args, env) {
  if (!args || Object.keys(args).sort().join(',') !== 'arguments,id,operation' ||
      typeof args.id !== 'string' || !uuidPattern.test(args.id.toLowerCase()) ||
      typeof args.operation !== 'string' || !RELAY_OPERATIONS.has(args.operation) ||
      !args.arguments || typeof args.arguments !== 'object' || Array.isArray(args.arguments)) return null;
  if (args.operation === 'relay.health' && (Object.keys(args.arguments).sort().join(',')!=='component' ||
      !['relay','worker'].includes(args.arguments.component))) return null;
  if (args.operation !== 'relay.health' && !recipeRetrievalEnabled(env)) return null;
  if (args.operation === 'recipe.search') {
    if (Object.keys(args.arguments).sort().join(',') !== 'query' || typeof args.arguments.query !== 'string' ||
        !args.arguments.query.trim() || args.arguments.query.length > 200) return null;
    const terms=args.arguments.query.match(/[\p{L}\p{N}_]+/gu) || [];
    if (!terms.length || terms.length > 20) return null;
  }
  if (args.operation === 'recipe.get' && (Object.keys(args.arguments).sort().join(',') !== 'recipeId' ||
      typeof args.arguments.recipeId !== 'string' || args.arguments.recipeId !== args.arguments.recipeId.toLowerCase() ||
      !uuidPattern.test(args.arguments.recipeId))) return null;
  let argumentsJson, requestJson;
  try {
    argumentsJson = canonicalize(args.arguments);
    requestJson = canonicalize({operation:args.operation,arguments:args.arguments});
  } catch { return null; }
  if (typeof argumentsJson !== 'string' || Buffer.byteLength(argumentsJson) > RELAY_ARGUMENT_BYTES) return null;
  return {id:args.id.toLowerCase(),operation:args.operation,argumentsJson,
    fingerprint:createHash('sha256').update(requestJson).digest('hex')};
}
async function submitRelayRequest(db, args, env) {
  const input=relayRequestInput(args,env);
  if (!input) return {error:'invalid request'};
  const t=now();
  await cleanupRelayRequests(db,t);
  await db.prepare(`INSERT INTO relay_requests(id,operation,arguments_json,fingerprint,created,expires_at,result_json)
    SELECT ?,?,?,?,?,?,NULL WHERE (SELECT count(*) FROM relay_requests WHERE expires_at>?) < ?
    ON CONFLICT(id) DO NOTHING`).bind(input.id,input.operation,input.argumentsJson,input.fingerprint,t,t+RELAY_REQUEST_TTL,t,RELAY_REQUEST_CAP).run();
  const row=await db.prepare('SELECT operation,fingerprint,created,expires_at,result_json FROM relay_requests WHERE id=?').bind(input.id).first();
  if (!row) return {error:'capacity',status:503};
  if (row.expires_at <= t) return {error:'expired',status:409};
  if (row.operation!==input.operation || row.fingerprint!==input.fingerprint) return {error:'conflict',status:409};
  return {id:input.id,state:row.result_json===null?'pending':'completed',expiresAt:row.expires_at};
}
async function relayRequestStatus(db, id) {
  if (typeof id!=='string' || !uuidPattern.test(id.toLowerCase())) return {error:'invalid request'};
  const identity=id.toLowerCase(),t=now();
  const row=await db.prepare('SELECT expires_at,result_json FROM relay_requests WHERE id=?').bind(identity).first();
  if (!row) { await cleanupRelayRequests(db,t); return {error:'not found'}; }
  if (row.expires_at<=t) {
    await db.prepare('DELETE FROM relay_requests WHERE id=? AND expires_at<=?').bind(identity,t).run();
    await cleanupRelayRequests(db,t);
    return {state:'expired'};
  }
  await cleanupRelayRequests(db,t);
  return row.result_json===null ? {state:'pending',expiresAt:row.expires_at} :
    {state:'completed',result:parseStrictJson(row.result_json,RELAY_RESULT_BYTES)};
}
async function completeRelayRequest(db, data) {
  if (!data || Object.keys(data).sort().join(',')!=='fingerprint,id,result' ||
      typeof data.id!=='string' || !uuidPattern.test(data.id.toLowerCase()) ||
      typeof data.fingerprint!=='string' || !digestPattern.test(data.fingerprint) ||
      !data.result || typeof data.result!=='object' || Array.isArray(data.result)) return json({error:'invalid request'},400);
  let resultJson;
  try { resultJson=canonicalize(data.result); } catch { return json({error:'invalid request'},400); }
  if (typeof resultJson!=='string' || Buffer.byteLength(resultJson)>RELAY_RESULT_BYTES) return json({error:'invalid request'},413);
  const id=data.id.toLowerCase(),t=now();
  await db.prepare('UPDATE relay_requests SET result_json=? WHERE id=? AND fingerprint=? AND expires_at>? AND result_json IS NULL')
    .bind(resultJson,id,data.fingerprint,t).run();
  const row=await db.prepare('SELECT fingerprint,expires_at,result_json FROM relay_requests WHERE id=?').bind(id).first();
  if (!row) return json({error:'not found'},404);
  if (row.expires_at<=t) {
    await db.prepare('DELETE FROM relay_requests WHERE id=? AND expires_at<=?').bind(id,t).run();
    return json({error:'expired'},409);
  }
  if (row.fingerprint!==data.fingerprint) return json({error:'conflict'},409);
  if (row.result_json!==resultJson) return json({error:'conflict'},409);
  return json({state:'completed'});
}
function workerRequestTool(env) {
  const recipeOperations = recipeRetrievalEnabled(env);
  const operationSchemas = [
    {type:'object',description:'Transport health check only.',properties:{component:{enum:['relay','worker']}},required:['component'],additionalProperties:false},
    ...(recipeOperations ? [
      {type:'object',description:'Search local recipes. Returns at most ten minimal summaries; when multiple matches exist, choose a returned stable ID before calling recipe.get. Refine the query when hasMore is true.',properties:{query:{type:'string',minLength:1,maxLength:200}},required:['query'],additionalProperties:false},
      {type:'object',description:'Retrieve the canonical local recipe payload and current revision by a stable ID returned from recipe.search.',properties:{recipeId:{type:'string',format:'uuid'}},required:['recipeId'],additionalProperties:false}
    ] : [])
  ];
  return {name:'worker_request',description:'Submit a short-lived request to one explicitly allowlisted home-worker operation. Requests expire after 180 seconds; poll request_status using the returned correlation ID. Recipe search and retrieval are available only after the hosted acceptance gates are verified and explicitly enabled.',inputSchema:{type:'object',additionalProperties:false,properties:{id:{type:'string',format:'uuid'},operation:{enum:recipeOperations?['relay.health','recipe.search','recipe.get']:['relay.health']},arguments:{oneOf:operationSchemas}},required:['id','operation','arguments']}};
}
async function submit(db, envelope) {
  let digest;
  try { validateEnvelope(envelope); digest = canonicalDigest(envelope.payload); } catch { return {error:'invalid submission'}; }
  envelope.submissionId = envelope.submissionId.toLowerCase();
  const id = envelope.submissionId, policy = envelope.duplicatePolicy;
  const serialized = JSON.stringify(envelope), bytes = Buffer.byteLength(serialized), t = now();
  await cleanup(db, t);
  await db.prepare('DELETE FROM submissions WHERE id=? AND terminal_at IS NOT NULL AND terminal_at<=?').bind(id,t-RETENTION).run();
  await db.prepare(`INSERT INTO submissions (id,digest,policy,envelope,bytes,created)
    SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM submissions) < ?
    AND (SELECT count(*) FROM submissions WHERE terminal_at IS NULL) < ?
    AND COALESCE((SELECT sum(bytes) FROM submissions WHERE terminal_at IS NULL),0) + ? <= ?
    ON CONFLICT(id) DO NOTHING`).bind(id,digest,policy,serialized,bytes,t,CAP_RECORDS,CAP_COUNT,bytes,CAP_BYTES).run();
  const row = await db.prepare('SELECT digest,policy,terminal_at,outcome FROM submissions WHERE id = ?').bind(id).first();
  if (!row) return { error: 'capacity', status: 503 };
  if (row.digest !== digest || row.policy !== policy) return { error: 'conflict', status: 409 };
  return { id, digest, state: row.terminal_at === null ? 'queued' : row.outcome };
}
function tokenHash(value) { return createHash('sha256').update(value).digest('hex'); }
async function preview(db, envelope) {
  validateEnvelope(envelope);
  const id = envelope.submissionId.toLowerCase(), digest = canonicalDigest(envelope.payload), policy = envelope.duplicatePolicy;
  const previewToken = randomBytes(32).toString('hex'), expiresAt = now() + PREVIEW_VALIDITY;
  await db.prepare('DELETE FROM preview_tokens WHERE expires_at < ?').bind(now()).run();
  await db.prepare('INSERT INTO preview_tokens (id,token_hash,digest,policy,expires_at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash,digest=excluded.digest,policy=excluded.policy,expires_at=excluded.expires_at')
    .bind(id,tokenHash(previewToken),digest,policy,expiresAt).run();
  return {submissionId:id,digest,duplicatePolicy:policy,payload:envelope.payload,previewToken,previewExpiresAt:expiresAt,approvalRequired:true,queued:false};
}
async function submitPreview(db, args) {
  if (!args || Object.keys(args).sort().join(',') !== 'duplicatePolicy,payload,previewToken,submissionId' || typeof args.previewToken !== 'string' || !/^[a-f0-9]{64}$/.test(args.previewToken)) return {error:'preview token required'};
  const {previewToken,...envelope}=args;
  try { validateEnvelope(envelope); } catch { return {error:'invalid submission'}; }
  envelope.submissionId=envelope.submissionId.toLowerCase();
  const digest=canonicalDigest(envelope.payload), id=envelope.submissionId, policy=envelope.duplicatePolicy;
  const existing=await db.prepare('SELECT digest,policy,terminal_at,outcome FROM submissions WHERE id=? AND (terminal_at IS NULL OR terminal_at>?)').bind(id,now()-RETENTION).first();
  if (existing) return existing.digest===digest && existing.policy===policy ? {id,digest,state:existing.terminal_at===null?'queued':existing.outcome} : {error:'conflict',status:409};
  const row=await db.prepare('SELECT token_hash,digest,policy,expires_at FROM preview_tokens WHERE id=?').bind(id).first();
  if (!row || row.expires_at < now() || row.digest!==digest || row.policy!==policy || !timingSafeEqual(Buffer.from(row.token_hash),Buffer.from(tokenHash(previewToken)))) return {error:'preview token invalid or expired'};
  const result=await submit(db,envelope);
  if (result.state==='queued') await db.prepare('DELETE FROM preview_tokens WHERE id=? AND token_hash=?').bind(id,row.token_hash).run();
  return result;
}
async function mcp(req, env) {
  if (!owner(req, env)) return json({error:'unauthorized'},403);
  if (!await rate(env.DB, 'owner')) return json({error:'rate limited'},429);
  let rpc; try { rpc = await body(req, MCP_TRANSPORT_BYTES); } catch { return json({error:'invalid request'},400); }
  if (!rpc || rpc.jsonrpc !== '2.0' || !['string','number'].includes(typeof rpc.id)) return json({error:'invalid request'},400);
  let result;
  if (rpc.method === 'server/discover') result = {supportedVersions:['2026-07-28'],capabilities:{tools:{}}};
  else if (rpc.method === 'tools/list') result = {tools:[
    {name:'schema',description:'Return the current Mise recipe submission schema and byte limit. Call before extraction when uncertain.',inputSchema:{type:'object',additionalProperties:false,properties:{}}},
    {name:'preview',description:'Validate and return a recipe snapshot and short-lived preview token bound to its submission ID, duplicate policy and digest. This does not queue or save recipe content; it stores only bounded-lived token metadata. Extract only the latest agreed recipe from the current conversation; omit unknown facts. Dry ingredients use grams and liquids use US volume only when the source supports that unit. Never infer density conversions. Ask about material missing facts. Preview does not check the home cookbook; the home importer performs authoritative duplicate detection. Call submit only after the user explicitly approves this exact preview. The token proves a server preview occurred, not human approval.',inputSchema:{type:'object',additionalProperties:false,properties:{submissionId:{type:'string',format:'uuid'},duplicatePolicy:{enum:['review','allow_identical']},payload:{type:'object'}},required:['submissionId','duplicatePolicy','payload']}},
    {name:'submit',description:'Queue an exact previewed snapshot only after explicit user approval of that snapshot. Pass the same submissionId, duplicatePolicy, payload and previewToken returned by preview. Do not revise content between preview and approval. Default duplicatePolicy to review. Platform confirmation must remain enabled. The token does not prove human approval. Matching retries for an already accepted submission return the existing idempotent receipt.',inputSchema:{type:'object',additionalProperties:false,properties:{submissionId:{type:'string',format:'uuid'},duplicatePolicy:{enum:['review','allow_identical']},payload:{type:'object'},previewToken:{type:'string',pattern:'^[a-f0-9]{64}$'}},required:['submissionId','duplicatePolicy','payload','previewToken']}},
    {name:'receipt_status',description:'Read the state for a submission previously sent by this owner. Returns queued, imported, review, rejected, or not found without returning recipe content.',inputSchema:{type:'object',additionalProperties:false,properties:{id:{type:'string',format:'uuid'}},required:['id']}},
    workerRequestTool(env),
    {name:'request_status',description:'Check a worker request by its original correlation ID. Returns pending, completed with its bounded result, expired, or not found.',inputSchema:{type:'object',additionalProperties:false,properties:{id:{type:'string',format:'uuid'}},required:['id']}}
  ]};
  else if (rpc.method === 'tools/call') {
    const args = rpc.params?.arguments, name = rpc.params?.name; let value;
    try {
      if (name === 'preview') {
        value=await preview(env.DB,args);
      }
      else if (name === 'submit') {
        value=await submitPreview(env.DB,args);
      }
      else if (name === 'receipt_status' && args && Object.keys(args).length === 1 && typeof args.id === 'string' && uuidPattern.test(args.id.toLowerCase())) {
        const row = await env.DB.prepare('SELECT digest,created,terminal_at,outcome FROM submissions WHERE id = ? AND (terminal_at IS NULL OR terminal_at > ?)').bind(args.id.toLowerCase(),now()-RETENTION).first();
        value = row ? {state:row.terminal_at === null ? 'queued' : row.outcome, digest:row.digest, stale:row.terminal_at === null && row.created <= now()-STALE} : {error:'not found'};
      } else if (name === 'worker_request') value = await submitRelayRequest(env.DB,args,env);
      else if (name === 'request_status' && args && Object.keys(args).length === 1) value = await relayRequestStatus(env.DB,args.id);
      else if (name === 'schema' && args && Object.keys(args).length === 0) value = {schemaVersion:1, envelope:submissionSchema, maxBytes:MAX_JSON_BYTES};
      else value = {error:'invalid operation'};
    } catch { value = {error:'unavailable'}; }
    result = {content:[{type:'text',text:JSON.stringify(value)}],isError:Boolean(value.error)};
  } else return json({jsonrpc:'2.0',id:rpc.id,error:{code:-32601,message:'Method not found'}});
  return json({jsonrpc:'2.0',id:rpc.id,result});
}
export default { async fetch(req,env) {
  try {
    const url = new URL(req.url);
    if (!env.DB || !env.OWNER_ID || !/^[a-f0-9]{64}$/.test(env.IMPORTER_TOKEN || '')) return json({error:'unavailable'},503);
    if (url.pathname === '/mcp' && req.method === 'POST') return await mcp(req,env);
    if (!url.pathname.startsWith('/api/importer/') && !url.pathname.startsWith('/api/worker/')) return json({error:'not found'},404);
    if (!machine(req,env)) return json({error:'unauthorized'},403);
    if (!await rate(env.DB, 'machine')) return json({error:'rate limited'},429);
    if (url.pathname.startsWith('/api/worker/') && [...url.searchParams.keys()].length) return json({error:'invalid request'},400);
    if (url.pathname === '/api/importer/pending' && req.method === 'GET') {
      const offsets = url.searchParams.getAll('offset');
      if ([...url.searchParams.keys()].some(key => key !== 'offset') || offsets.length > 1 ||
          (offsets.length && !/^(?:0|[1-9][0-9]{0,2})$/.test(offsets[0])) || Number(offsets[0] || 0) > CAP_COUNT) return json({error:'invalid request'},400);
      const offset = Number(offsets[0] || 0);
      const {results} = await env.DB.prepare('SELECT id,digest,policy,envelope,created FROM submissions WHERE terminal_at IS NULL ORDER BY created,id LIMIT ? OFFSET ?').bind(PAGE,offset).all();
      return json({items:results.map(r=>({id:r.id,digest:r.digest,duplicatePolicy:r.policy,envelope:JSON.parse(r.envelope),created:r.created}))});
    }
    if (url.pathname === '/api/importer/ack' && req.method === 'POST') {
      let data; try { data = await body(req,4096); } catch { return json({error:'invalid request'},400); }
      if (!data || Object.keys(data).sort().join(',') !== 'digest,id,outcome' || typeof data.id !== 'string' || !uuidPattern.test(data.id.toLowerCase()) || typeof data.digest !== 'string' || !digestPattern.test(data.digest) || !['imported','review','rejected'].includes(data.outcome)) return json({error:'invalid request'},400);
      const id = data.id.toLowerCase(), t = now();
      await env.DB.prepare('UPDATE submissions SET envelope=NULL,bytes=0,terminal_at=?,outcome=? WHERE id=? AND digest=? AND terminal_at IS NULL').bind(t,data.outcome,id,data.digest).run();
      const row = await env.DB.prepare('SELECT digest,outcome,terminal_at FROM submissions WHERE id=? AND (terminal_at IS NULL OR terminal_at>?)').bind(id,t-RETENTION).first();
      if (!row) return json({error:'not found'},404);
      if (row.digest !== data.digest || row.outcome !== data.outcome || row.terminal_at === null) return json({error:'conflict'},409);
      return json({state:row.outcome});
    }
    if (url.pathname === '/api/worker/pending' && req.method === 'GET') {
      await cleanupRelayRequests(env.DB,now());
      const {results}=await env.DB.prepare('SELECT id,operation,arguments_json,fingerprint,created,expires_at FROM relay_requests WHERE result_json IS NULL AND expires_at>? ORDER BY created,id LIMIT ?')
        .bind(now(),RELAY_REQUEST_PAGE).all();
      return json({items:results.map(row=>({id:row.id,operation:row.operation,arguments:parseStrictJson(row.arguments_json,RELAY_ARGUMENT_BYTES),fingerprint:row.fingerprint,created:row.created,expiresAt:row.expires_at}))});
    }
    if (url.pathname === '/api/worker/complete' && req.method === 'POST') {
      let data; try { data=await body(req,RELAY_RESULT_BYTES+4096); } catch { return json({error:'invalid request'},400); }
      return await completeRelayRequest(env.DB,data);
    }
    return json({error:'not found'},404);
  } catch { return json({error:'unavailable'},503); }
}, async scheduled(_controller,env) {
  if (!env.DB) throw new Error('D1 binding unavailable');
  await cleanupRelayRequests(env.DB,now());
} };
