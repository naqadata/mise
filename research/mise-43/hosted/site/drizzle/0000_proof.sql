CREATE TABLE jobs (id TEXT PRIMARY KEY NOT NULL, value INTEGER NOT NULL, created INTEGER NOT NULL, deadline INTEGER NOT NULL, result INTEGER);
--> statement-breakpoint
CREATE INDEX jobs_deadline ON jobs(deadline);
