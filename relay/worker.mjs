import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import canonicalize from 'canonicalize';
import submissionSchema from '../contracts/submission-v1.schema.json' with { type: 'json' };
import submissionV2Schema from '../contracts/submission-v2.schema.json' with { type: 'json' };
import { parseStrictJson, validateEnvelope, submissionDigest, MAX_JSON_BYTES } from './contract.mjs';

const CAP_COUNT = 500, CAP_BYTES = 32 * 1024 * 1024, CAP_RECORDS = 10000;
const RETENTION = 30 * 86400, STALE = 7 * 86400, PAGE = 10;
const MCP_TRANSPORT_BYTES = 256 * 1024;
const PREVIEW_VALIDITY = 10 * 60;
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
async function submit(db, envelope, env) {
  let digest;
  try { validateEnvelope(envelope); digest = submissionDigest(envelope); } catch { return {error:'invalid submission'}; }
  envelope.submissionId = envelope.submissionId.toLowerCase();
  const id = envelope.submissionId, policy = envelope.duplicatePolicy;
  const existing = await db.prepare('SELECT digest,policy,terminal_at,outcome FROM submissions WHERE id=? AND (terminal_at IS NULL OR terminal_at>?)').bind(id,now()-RETENTION).first();
  if (existing) return existing.digest===digest && existing.policy===policy ? {id,digest,state:existing.terminal_at===null?'queued':existing.outcome} : {error:'conflict',status:409};
  if (envelope.operation === 'update' && !updatesEnabled(env)) return {error:'recipe updates are disabled'};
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
function updatesEnabled(env) { return env?.RECIPE_UPDATES_ENABLED === true || env?.RECIPE_UPDATES_ENABLED === 'true'; }
function envelopeFromToolArgs(args, includeToken = false) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('invalid tool arguments');
  const keys = Object.keys(args).sort().join(',');
  const createKeys = includeToken ? 'duplicatePolicy,payload,previewToken,submissionId' : 'duplicatePolicy,payload,submissionId';
  const updateKeys = includeToken
    ? 'changedFields,duplicatePolicy,expectedRevision,operation,payload,previewToken,recipeId,submissionId'
    : 'changedFields,duplicatePolicy,expectedRevision,operation,payload,recipeId,submissionId';
  if (keys === createKeys) return {submissionId:args.submissionId,duplicatePolicy:args.duplicatePolicy,payload:args.payload,...(includeToken?{previewToken:args.previewToken}:{})};
  if (keys === updateKeys && args.operation === 'update') return {
    submissionId:args.submissionId,duplicatePolicy:args.duplicatePolicy,operation:'update',recipeId:args.recipeId,
    expectedRevision:args.expectedRevision,changedFields:args.changedFields,payload:args.payload,
    ...(includeToken?{previewToken:args.previewToken}:{})
  };
  throw new Error('invalid tool arguments');
}
function tokenHash(value) { return createHash('sha256').update(value).digest('hex'); }
async function preview(db, args, env) {
  const supplied = envelopeFromToolArgs(args);
  const envelope = supplied;
  validateEnvelope(envelope);
  if (envelope.operation === 'update' && !updatesEnabled(env)) return {error:'recipe updates are disabled'};
  const id = envelope.submissionId.toLowerCase(), digest = submissionDigest(envelope), policy = envelope.duplicatePolicy;
  const previewToken = randomBytes(32).toString('hex'), expiresAt = now() + PREVIEW_VALIDITY;
  await db.prepare('DELETE FROM preview_tokens WHERE expires_at < ?').bind(now()).run();
  await db.prepare('INSERT INTO preview_tokens (id,token_hash,digest,policy,expires_at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash,digest=excluded.digest,policy=excluded.policy,expires_at=excluded.expires_at')
    .bind(id,tokenHash(previewToken),digest,policy,expiresAt).run();
  return {submissionId:id,digest,duplicatePolicy:policy,...(envelope.operation==='update'?{operation:'update',recipeId:envelope.recipeId,expectedRevision:envelope.expectedRevision,changedFields:envelope.changedFields}:{}),payload:envelope.payload,previewToken,previewExpiresAt:expiresAt,approvalRequired:true,queued:false};
}
async function submitPreview(db, args, env) {
  if (!args || typeof args.previewToken !== 'string' || !/^[a-f0-9]{64}$/.test(args.previewToken)) return {error:'preview token required'};
  const previewToken=args.previewToken;
  let envelope;
  try { envelope = envelopeFromToolArgs(args,true); delete envelope.previewToken; } catch { return {error:'invalid submission'}; }
  try { validateEnvelope(envelope); } catch { return {error:'invalid submission'}; }
  envelope.submissionId=envelope.submissionId.toLowerCase();
  const digest=submissionDigest(envelope), id=envelope.submissionId, policy=envelope.duplicatePolicy;
  const existing=await db.prepare('SELECT digest,policy,terminal_at,outcome FROM submissions WHERE id=? AND (terminal_at IS NULL OR terminal_at>?)').bind(id,now()-RETENTION).first();
  if (existing) return existing.digest===digest && existing.policy===policy ? {id,digest,state:existing.terminal_at===null?'queued':existing.outcome} : {error:'conflict',status:409};
  if (envelope.operation === 'update' && !updatesEnabled(env)) return {error:'recipe updates are disabled'};
  const row=await db.prepare('SELECT token_hash,digest,policy,expires_at FROM preview_tokens WHERE id=?').bind(id).first();
  if (!row || row.expires_at < now() || row.digest!==digest || row.policy!==policy || !timingSafeEqual(Buffer.from(row.token_hash),Buffer.from(tokenHash(previewToken)))) return {error:'preview token invalid or expired'};
  const result=await submit(db,envelope,env);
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
    {name:'schema',description:'Return supported recipe and submission schema versions, create and update envelopes, whether confirmed recipe updates are enabled, and the byte limit. Call before extraction when uncertain.',inputSchema:{type:'object',additionalProperties:false,properties:{}}},
    {name:'preview',description:'Validate a new recipe or a proposed update and return the exact request snapshot and short-lived token. Preview never queues or changes recipes. For creates, extract only the latest agreed recipe from the current conversation and omit unknown facts. Dry ingredients use grams and liquids use US volume only when the source supports that unit; never infer density conversions. Ask about materially missing facts. Default duplicatePolicy to review. Platform confirmation must remain enabled; call submit only after the owner explicitly approves this exact preview. For updates, use only a current user-shared handoff; set operation to update and include its stable recipe ID, expected revision and schema version. changedFields must name only fields the owner explicitly asked to change; omission preserves saved fields and naming a field absent from the candidate explicitly clears it. No remote retrieval is performed. Preview does not read the cookbook; the outbound importer applies the expected-revision check.',inputSchema:{type:'object',additionalProperties:false,properties:{submissionId:{type:'string',format:'uuid'},duplicatePolicy:{enum:['review','allow_identical']},payload:{type:'object'},operation:{enum:['update']},recipeId:{type:'string',format:'uuid'},expectedRevision:{type:'integer',minimum:1},changedFields:{type:'array',items:{type:'string'}}},required:['submissionId','duplicatePolicy','payload']}},
    {name:'submit',description:'Queue an exact previewed create or update only after explicit owner approval of that exact snapshot. For creates, preserve source ingredient measurements where possible; dry ingredients use grams and liquids use US volume only when the source supports that unit. Never infer density conversions or invent materially missing facts. Default duplicatePolicy to review. Platform confirmation must remain enabled. Pass exactly the same operation, stable ID, expected revision, changed fields, payload, submission ID and duplicate policy returned by preview, plus its previewToken; never revise content between preview and approval. The token proves a server preview occurred, not human approval. Updates are owner-authenticated and applied by the outbound importer only when the shared revision still matches. A stale update is rejected and requires a fresh share; it is never rebased automatically. Matching retries are idempotent.',inputSchema:{type:'object',additionalProperties:false,properties:{submissionId:{type:'string',format:'uuid'},duplicatePolicy:{enum:['review','allow_identical']},payload:{type:'object'},previewToken:{type:'string',pattern:'^[a-f0-9]{64}$'},operation:{enum:['update']},recipeId:{type:'string',format:'uuid'},expectedRevision:{type:'integer',minimum:1},changedFields:{type:'array',items:{type:'string'}}},required:['submissionId','duplicatePolicy','payload','previewToken']}},
    {name:'receipt_status',description:'Read the state for a submission previously sent by this owner. Returns queued, imported, review, rejected, or not found without returning recipe content.',inputSchema:{type:'object',additionalProperties:false,properties:{id:{type:'string',format:'uuid'}},required:['id']}},
  ]};
  else if (rpc.method === 'tools/call') {
    const args = rpc.params?.arguments, name = rpc.params?.name; let value;
    try {
      if (name === 'preview') {
        value=await preview(env.DB,args,env);
      }
      else if (name === 'submit') {
        value=await submitPreview(env.DB,args,env);
      }
      else if (name === 'receipt_status' && args && Object.keys(args).length === 1 && typeof args.id === 'string' && uuidPattern.test(args.id.toLowerCase())) {
        const row = await env.DB.prepare('SELECT digest,created,terminal_at,outcome,failure_code FROM submissions WHERE id = ? AND (terminal_at IS NULL OR terminal_at > ?)').bind(args.id.toLowerCase(),now()-RETENTION).first();
        value = row ? {state:row.terminal_at === null ? 'queued' : row.outcome, digest:row.digest, stale:row.terminal_at === null && row.created <= now()-STALE,...(row.failure_code?{failureCode:row.failure_code}:{})} : {error:'not found'};
      }
      else if (name === 'schema' && args && Object.keys(args).length === 0) value = {schemaVersion:3, supportedVersions:[1,2,3], submissionVersions:[1,2], envelope:submissionSchema, updateEnvelope:submissionV2Schema, recipeUpdatesEnabled:updatesEnabled(env), maxBytes:MAX_JSON_BYTES};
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
    if (!url.pathname.startsWith('/api/importer/')) return json({error:'not found'},404);
    if (!machine(req,env)) return json({error:'unauthorized'},403);
    if (!await rate(env.DB, 'machine')) return json({error:'rate limited'},429);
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
      const keys=data && Object.keys(data).sort().join(',');
      if (!data || !['digest,id,outcome','digest,failureCode,id,outcome'].includes(keys) || typeof data.id !== 'string' || !uuidPattern.test(data.id.toLowerCase()) || typeof data.digest !== 'string' || !digestPattern.test(data.digest) || !['imported','review','rejected'].includes(data.outcome) || (data.failureCode!==undefined && (!['invalid_submission','updates_disabled','recipe_not_found','stale_revision','schema_version_conflict','invalid_update'].includes(data.failureCode) || data.outcome!=='rejected'))) return json({error:'invalid request'},400);
      const id = data.id.toLowerCase(), t = now();
      const failureCode=data.failureCode??null;
      await env.DB.prepare('UPDATE submissions SET envelope=NULL,bytes=0,terminal_at=?,outcome=?,failure_code=? WHERE id=? AND digest=? AND terminal_at IS NULL').bind(t,data.outcome,failureCode,id,data.digest).run();
      const row = await env.DB.prepare('SELECT digest,outcome,terminal_at,failure_code FROM submissions WHERE id=? AND (terminal_at IS NULL OR terminal_at>?)').bind(id,t-RETENTION).first();
      if (!row) return json({error:'not found'},404);
      if (row.digest !== data.digest || row.outcome !== data.outcome || row.terminal_at === null || row.failure_code !== failureCode) return json({error:'conflict'},409);
      return json({state:row.outcome});
    }
    return json({error:'not found'},404);
  } catch { return json({error:'unavailable'},503); }
} };
