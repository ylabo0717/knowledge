CREATE TABLE "likes" (
	"note_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "likes_note_id_user_id_pk" PRIMARY KEY("note_id","user_id")
);
