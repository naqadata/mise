import { sql } from 'drizzle-orm';
import { sqliteTable, text, integer, index, check } from 'drizzle-orm/sqlite-core';
export const submissions = sqliteTable('submissions', {
  id: text().primaryKey(), digest: text().notNull(), policy: text().notNull(), envelope: text(),
  bytes: integer().notNull(), created: integer().notNull(), terminal_at: integer(), outcome: text(), failure_code: text(),
}, t => [index('submissions_pending').on(t.terminal_at,t.created,t.id), check('submission_state',sql`(${t.terminal_at} IS NULL AND ${t.envelope} IS NOT NULL AND ${t.outcome} IS NULL) OR (${t.terminal_at} IS NOT NULL AND ${t.envelope} IS NULL AND ${t.outcome} IS NOT NULL)`)]);
export const rateLimits = sqliteTable('rate_limits', {scope:text().primaryKey(),window:integer().notNull(),count:integer().notNull()});
export const previewTokens = sqliteTable('preview_tokens', {
  id:text().primaryKey(), token_hash:text().notNull(), digest:text().notNull(), policy:text().notNull(), expires_at:integer().notNull(),
});
