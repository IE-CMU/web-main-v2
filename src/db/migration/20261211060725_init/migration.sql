CREATE TABLE `announcement` (
	`id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`title_th` text NOT NULL,
	`title_en` text,
	`body_th` text NOT NULL,
	`body_en` text,
	`summary_th` text NOT NULL,
	`summary_en` text,
	`cover_hash` text,
	`published_at` text NOT NULL,
	`expires_at` text,
	`pinned` integer NOT NULL,
	`display_order` integer,
	`legacy_wp_id` integer,
	`erp_modified` text NOT NULL,
	`synced_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `announcement_attachment` (
	`announcement_id` text NOT NULL,
	`position` integer NOT NULL,
	`file_hash` text NOT NULL,
	`filename` text NOT NULL,
	`label_th` text,
	`label_en` text,
	CONSTRAINT `announcement_attachment_pk` PRIMARY KEY(`announcement_id`, `position`)
);
--> statement-breakpoint
CREATE TABLE `announcement_type` (
	`key` text PRIMARY KEY,
	`name_th` text NOT NULL,
	`name_en` text
);
--> statement-breakpoint
CREATE TABLE `announcement_type_link` (
	`announcement_id` text NOT NULL,
	`type_key` text NOT NULL,
	CONSTRAINT `announcement_type_link_pk` PRIMARY KEY(`announcement_id`, `type_key`)
);
--> statement-breakpoint
CREATE TABLE `course` (
	`id` text PRIMARY KEY,
	`prefix_th` text,
	`prefix_en` text,
	`title_th` text,
	`title_en` text,
	`description_th` text,
	`description_en` text,
	`credits` real,
	`credit_text` text,
	`lecture_hours` real,
	`lab_hours` real,
	`self_study_hours` real,
	`prerequisite_th` text,
	`prerequisite_en` text,
	`ge_kind` text,
	`ge_group` integer,
	`closed` integer NOT NULL,
	`closed_effective` text,
	`replaced_by` text,
	`source_year` integer NOT NULL,
	`source_term` integer NOT NULL,
	`mis_hash` text NOT NULL,
	`missing_since` text,
	`synced_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `facebook_post` (
	`id` text PRIMARY KEY,
	`page_key` text NOT NULL,
	`created_time` text NOT NULL,
	`message` text,
	`permalink_url` text NOT NULL,
	`status_type` text,
	`root_id` text NOT NULL,
	`image_key` text,
	`image_hash` text,
	`canonical_id` text NOT NULL,
	`fetched_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `file` (
	`hash` text PRIMARY KEY,
	`kind` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`width` integer,
	`height` integer,
	`phash` text,
	`data` blob NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `file_source` (
	`kind` text NOT NULL,
	`source_key` text NOT NULL,
	`hash` text NOT NULL,
	`source_url` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `file_source_pk` PRIMARY KEY(`kind`, `source_key`)
);
--> statement-breakpoint
CREATE TABLE `job_lock` (
	`job` text PRIMARY KEY,
	`holder` text NOT NULL,
	`run_id` integer,
	`locked_until` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `legacy_redirect` (
	`from_path` text PRIMARY KEY,
	`to_path` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `person` (
	`code` text PRIMARY KEY,
	`type` text NOT NULL,
	`rank` text,
	`has_doctorate` integer NOT NULL,
	`post_nominal` text,
	`honorific_th` text,
	`honorific_en` text,
	`first_name_th` text NOT NULL,
	`first_name_en` text,
	`last_name_th` text NOT NULL,
	`last_name_en` text,
	`full_name_th` text NOT NULL,
	`full_name_en` text,
	`emails` text NOT NULL,
	`phones` text NOT NULL,
	`education` text NOT NULL,
	`links` text NOT NULL,
	`photo_hash` text,
	`cv_hash` text,
	`display_order` integer NOT NULL,
	`erp_modified` text NOT NULL,
	`synced_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `person_position` (
	`person_code` text NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	`title_th` text,
	`title_en` text,
	`display_order` integer NOT NULL,
	CONSTRAINT `person_position_pk` PRIMARY KEY(`person_code`, `kind`, `key`)
);
--> statement-breakpoint
CREATE TABLE `person_publication` (
	`person_code` text NOT NULL,
	`publication_id` text NOT NULL,
	`display_order` integer NOT NULL,
	CONSTRAINT `person_publication_pk` PRIMARY KEY(`person_code`, `publication_id`)
);
--> statement-breakpoint
CREATE TABLE `person_research_area` (
	`person_code` text NOT NULL,
	`research_area_key` text NOT NULL,
	CONSTRAINT `person_research_area_pk` PRIMARY KEY(`person_code`, `research_area_key`)
);
--> statement-breakpoint
CREATE TABLE `publication` (
	`id` text PRIMARY KEY,
	`source` text NOT NULL,
	`type` text,
	`title` text NOT NULL,
	`authors` text,
	`venue` text,
	`year` integer,
	`date` text,
	`doi` text,
	`url` text,
	`scopus_eid` text,
	`cited_by` integer,
	`extra` text
);
--> statement-breakpoint
CREATE TABLE `research_area` (
	`key` text PRIMARY KEY,
	`name_th` text NOT NULL,
	`name_en` text
);
--> statement-breakpoint
CREATE TABLE `scopus_author` (
	`person_code` text PRIMARY KEY,
	`scopus_id` text NOT NULL,
	`orcid` text,
	`fetched_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `scopus_metrics` (
	`person_code` text PRIMARY KEY,
	`from_year` integer NOT NULL,
	`to_year` integer NOT NULL,
	`scholarly_output` integer NOT NULL,
	`citations` integer NOT NULL,
	`h_index` integer NOT NULL,
	`fwci` real,
	`citations_per_pub` real
);
--> statement-breakpoint
CREATE TABLE `sync_payload` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`job` text NOT NULL,
	`run_id` integer NOT NULL,
	`fetched_at` text NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sync_run` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`job` text NOT NULL,
	`trigger` text NOT NULL,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`duration_ms` integer,
	`stats` text,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `announcement_kind_published_idx` ON `announcement` (`kind`,`published_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `announcement_wp_idx` ON `announcement` (`legacy_wp_id`);--> statement-breakpoint
CREATE INDEX `atl_type_idx` ON `announcement_type_link` (`type_key`);--> statement-breakpoint
CREATE INDEX `fb_page_created_idx` ON `facebook_post` (`page_key`,`created_time`);--> statement-breakpoint
CREATE INDEX `fb_canonical_idx` ON `facebook_post` (`canonical_id`);--> statement-breakpoint
CREATE INDEX `file_source_hash_idx` ON `file_source` (`hash`);--> statement-breakpoint
CREATE INDEX `person_type_order_idx` ON `person` (`type`,`display_order`);--> statement-breakpoint
CREATE INDEX `person_position_key_idx` ON `person_position` (`kind`,`key`);--> statement-breakpoint
CREATE INDEX `pp_publication_idx` ON `person_publication` (`publication_id`);--> statement-breakpoint
CREATE INDEX `pra_area_idx` ON `person_research_area` (`research_area_key`);--> statement-breakpoint
CREATE INDEX `publication_year_idx` ON `publication` (`year`);--> statement-breakpoint
CREATE INDEX `sync_payload_job_idx` ON `sync_payload` (`job`,`id`);--> statement-breakpoint
CREATE INDEX `sync_run_job_started_idx` ON `sync_run` (`job`,`started_at`);