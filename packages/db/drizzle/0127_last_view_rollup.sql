CREATE TABLE "last_view_rollup" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "last_view_rollup_single_row" CHECK ("last_view_rollup"."id" = 1)
);
