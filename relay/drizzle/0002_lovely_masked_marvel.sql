CREATE TABLE `relay_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`operation` text NOT NULL,
	`arguments_json` text NOT NULL,
	`fingerprint` text NOT NULL,
	`created` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`result_json` text,
	CONSTRAINT "relay_request_result" CHECK(("relay_requests"."result_json" IS NULL) OR (length(CAST("relay_requests"."result_json" AS BLOB)) <= 65536))
);
--> statement-breakpoint
CREATE INDEX `relay_requests_expiry` ON `relay_requests` (`expires_at`,`created`,`id`);