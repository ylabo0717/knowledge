CREATE TABLE "task_marks" (
	"user_id" uuid NOT NULL,
	"note_id" uuid NOT NULL,
	"keys" text[] NOT NULL,
	CONSTRAINT "task_marks_user_id_note_id_pk" PRIMARY KEY("user_id","note_id")
);
--> statement-breakpoint
CREATE INDEX "task_marks_note" ON "task_marks" USING btree ("note_id");