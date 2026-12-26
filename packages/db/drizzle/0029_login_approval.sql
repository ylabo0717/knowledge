ALTER TYPE "public"."audit_action" ADD VALUE 'user.approved' BEFORE 'note.read_by_admin';--> statement-breakpoint
ALTER TYPE "public"."user_status" ADD VALUE 'pending' BEFORE 'disabled';