import { timingSafeEqual } from 'node:crypto';
import submissionSchema from '../contracts/submission-v1.schema.json' with { type: 'json' };
import { parseStrictJson, validateEnvelope, canonicalDigest, MAX_JSON_BYTES } from './contract.mjs';

const CAP_COUNT = 500, CAP_BYTES = 32 * 1024 * 1024, CAP_RECORDS = 10000;
const RETENTION = 30 * 86400, STALE = 7 * 86400, PAGE = 10;
const MCP_TRANSPORT_BYTES = 256 * 1024;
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
async function mcp(req, env) {
  if (!owner(req, env)) return json({error:'unauthorized'},403);
  if (!await rate(env.DB, 'owner')) return json({error:'rate limited'},429);
  let rpc; try { rpc = await body(req, MCP_TRANSPORT_BYTES); } catch { return json({error:'invalid request'},400); }
  if (!rpc || rpc.jsonrpc !== '2.0' || !['string','number'].includes(typeof rpc.id)) return json({error:'invalid request'},400);
  let result;
  if (rpc.method === 'server/discover') result = {supportedVersions:['2026-07-28'],capabilities:{tools:{}}};
  else if (rpc.method === 'tools/list') result = {tools:[
    {name:'schema',description:'Return the current Mise recipe submission schema and byte limit. Call before extraction when uncertain.',inputSchema:{type:'object',additionalProperties:false,properties:{}}},
    {name:'preview',description:'Validate and return a recipe snapshot for the user to review. This never queues or saves. Extract only the latest agreed recipe from the current conversation; omit unknown facts. Dry ingredients use grams and liquids use US volume only when the source supports that unit. Never infer density conversions. Ask about material missing facts. Call submit only after the user explicitly approves this exact preview.',inputSchema:{type:'object',additionalProperties:false,properties:{submissionId:{type:'string',format:'uuid'},duplicatePolicy:{enum:['review','allow_identical']},payload:{type:'object'}},required:['submissionId','duplicatePolicy','payload']}},
    {name:'submit',description:'Queue an exact previewed snapshot only after explicit user approval of that snapshot. Pass the same submissionId, duplicatePolicy and payload returned by preview and its digest as expectedDigest. Do not revise content between preview and approval. Default duplicatePolicy to review. Platform confirmation must remain enabled. Returns queued or an existing idempotent receipt.',inputSchema:{type:'object',additionalProperties:false,properties:{submissionId:{type:'string',format:'uuid'},duplicatePolicy:{enum:['review','allow_identical']},payload:{type:'object'},expectedDigest:{type:'string',pattern:'^[0-9a-f]{64}$'}},required:['submissionId','duplicatePolicy','payload','expectedDigest']}},
    {name:'receipt_status',description:'Read the state for a submission previously sent by this owner. Returns queued, imported, review, rejected, or not found without returning recipe content.',inputSchema:{type:'object',additionalProperties:false,properties:{id:{type:'string',format:'uuid'}},required:['id']}}
  ]};
  else if (rpc.method === 'tools/call') {
    const args = rpc.params?.arguments, name = rpc.params?.name; let value;
    try {
      if (name === 'preview') {
        validateEnvelope(args);
        value = {submissionId:args.submissionId,digest:canonicalDigest(args.payload),duplicatePolicy:args.duplicatePolicy,payload:args.payload,approvalRequired:true,queued:false};
      }
      else if (name === 'submit') {
        if (!args || Object.keys(args).sort().join(',') !== 'duplicatePolicy,expectedDigest,payload,submissionId' ||
            typeof args.expectedDigest !== 'string') value = {error:'preview snapshot mismatch'};
        else {
          const {expectedDigest,...envelope}=args;
          try {
            validateEnvelope(envelope);
            if (canonicalDigest(envelope.payload) !== expectedDigest) value={error:'preview snapshot mismatch'};
            else {
              value=await submit(env.DB,envelope);
              if (value.digest && value.digest !== expectedDigest) value={error:'submission digest conflict'};
            }
          } catch { value={error:'invalid submission'}; }
        }
      }
      else if (name === 'receipt_status' && args && Object.keys(args).length === 1 && typeof args.id === 'string' && uuidPattern.test(args.id.toLowerCase())) {
        const row = await env.DB.prepare('SELECT digest,created,terminal_at,outcome FROM submissions WHERE id = ? AND (terminal_at IS NULL OR terminal_at > ?)').bind(args.id.toLowerCase(),now()-RETENTION).first();
        value = row ? {state:row.terminal_at === null ? 'queued' : row.outcome, digest:row.digest, stale:row.terminal_at === null && row.created <= now()-STALE} : {error:'not found'};
      } else if (name === 'schema' && args && Object.keys(args).length === 0) value = {schemaVersion:1, envelope:submissionSchema, maxBytes:MAX_JSON_BYTES};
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
      if (!data || Object.keys(data).sort().join(',') !== 'digest,id,outcome' || typeof data.id !== 'string' || !uuidPattern.test(data.id.toLowerCase()) || typeof data.digest !== 'string' || !digestPattern.test(data.digest) || !['imported','review','rejected'].includes(data.outcome)) return json({error:'invalid request'},400);
      const id = data.id.toLowerCase(), t = now();
      await env.DB.prepare('UPDATE submissions SET envelope=NULL,bytes=0,terminal_at=?,outcome=? WHERE id=? AND digest=? AND terminal_at IS NULL').bind(t,data.outcome,id,data.digest).run();
      const row = await env.DB.prepare('SELECT digest,outcome,terminal_at FROM submissions WHERE id=? AND (terminal_at IS NULL OR terminal_at>?)').bind(id,t-RETENTION).first();
      if (!row) return json({error:'not found'},404);
      if (row.digest !== data.digest || row.outcome !== data.outcome || row.terminal_at === null) return json({error:'conflict'},409);
      return json({state:row.outcome});
    }
    return json({error:'not found'},404);
  } catch { return json({error:'unavailable'},503); }
} };
