import { sql } from 'drizzle-orm';
import { sqliteTable, text, integer, index, check } from 'drizzle-orm/sqlite-core';
export const submissions = sqliteTable('submissions', {
  id: text().primaryKey(), digest: text().notNull(), policy: text().notNull(), envelope: text(),
  bytes: integer().notNull(), created: integer().notNull(), terminal_at: integer(), outcome: text(),
}, t => [index('submissions_pending').on(t.terminal_at,t.created,t.id), check('submission_state',sql`(${t.terminal_at} IS NULL AND ${t.envelope} IS NOT NULL AND ${t.outcome} IS NULL) OR (${t.terminal_at} IS NOT NULL AND ${t.envelope} IS NULL AND ${t.outcome} IS NOT NULL)`)]);
export const rateLimits = sqliteTable('rate_limits', {scope:text().primaryKey(),window:integer().notNull(),count:integer().notNull()});
export const previewTokens = sqliteTable('preview_tokens', {
  id:text().primaryKey(), token_hash:text().notNull(), digest:text().notNull(), policy:text().notNull(), expires_at:integer().notNull(),
});
export const relayRequests = sqliteTable('relay_requests', {
  id:text().primaryKey(), operation:text().notNull(), arguments_json:text().notNull(), fingerprint:text().notNull(),
  created:integer().notNull(), expires_at:integer().notNull(), result_json:text(),
}, t => [
  index('relay_requests_expiry').on(t.expires_at,t.created,t.id),
  check('relay_request_result',sql`(${t.result_json} IS NULL) OR (length(CAST(${t.result_json} AS BLOB)) <= 65536)`),
]);
