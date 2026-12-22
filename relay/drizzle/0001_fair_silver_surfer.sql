CREATE TABLE `preview_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`digest` text NOT NULL,
	`policy` text NOT NULL,
	`expires_at` integer NOT NULL
);
