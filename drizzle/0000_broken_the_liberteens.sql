CREATE TABLE `shared_cases` (
	`id` text PRIMARY KEY NOT NULL,
	`material` text NOT NULL,
	`effective_status` text NOT NULL,
	`final_temperature_c` real,
	`review_state` text NOT NULL,
	`publication_status` text NOT NULL,
	`curator_id` text NOT NULL,
	`curator_name` text NOT NULL,
	`source_sha256` text NOT NULL,
	`record_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_shared_cases_updated_at` ON `shared_cases` (`updated_at`);--> statement-breakpoint
CREATE INDEX `idx_shared_cases_publication_updated` ON `shared_cases` (`publication_status`,`updated_at`);
--> statement-breakpoint
PRAGMA optimize;
