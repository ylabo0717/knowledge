CREATE TABLE "user_active_days" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"reads" integer NOT NULL,
	"published" integer NOT NULL,
	CONSTRAINT "user_active_days_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE INDEX "user_active_days_day" ON "user_active_days" USING btree ("day","user_id");