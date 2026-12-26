ALTER TABLE "outbox_events" ADD COLUMN "order_key" text;--> statement-breakpoint
-- いままでのイベントの順序の鍵を、中核の orderKeyOf と同じ形で payload から作る
UPDATE "outbox_events" SET "order_key" = CASE "type"
  WHEN 'comment.posted' THEN 'comment:' || ("payload"->>'commentId')
  WHEN 'note.liked' THEN 'like:' || ("payload"->>'noteId') || ':' || ("payload"->>'userId')
  WHEN 'attachment.pdf_read' THEN 'attachment:' || ("payload"->>'attachmentId')
  ELSE 'note:' || ("payload"->>'noteId')
END;--> statement-breakpoint
ALTER TABLE "outbox_events" ALTER COLUMN "order_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "quarantined_at" timestamp with time zone;