CREATE TABLE `canvas` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`relative_path` text NOT NULL,
	`title` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`content_hash` text NOT NULL,
	`item_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `agent_workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `canvas_workspace_path_unique_idx` ON `canvas` (`workspace_id`,`relative_path`);--> statement-breakpoint
CREATE INDEX `canvas_workspace_updated_idx` ON `canvas` (`workspace_id`,`updated_at`);