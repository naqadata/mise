CREATE TABLE `rate_limits` (
	`scope` text PRIMARY KEY NOT NULL,
	`window` integer NOT NULL,
	`count` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`digest` text NOT NULL,
	`policy` text NOT NULL,
	`envelope` text,
	`bytes` integer NOT NULL,
	`created` integer NOT NULL,
	`terminal_at` integer,
	`outcome` text,
	CONSTRAINT "submission_state" CHECK(("submissions"."terminal_at" IS NULL AND "submissions"."envelope" IS NOT NULL AND "submissions"."outcome" IS NULL) OR ("submissions"."terminal_at" IS NOT NULL AND "submissions"."envelope" IS NULL AND "submissions"."outcome" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `submissions_pending` ON `submissions` (`terminal_at`,`created`,`id`);