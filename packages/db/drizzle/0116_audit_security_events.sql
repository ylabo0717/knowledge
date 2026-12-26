ALTER TYPE "public"."audit_action" ADD VALUE 'user.sso_linked';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'user.login_blocked';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'user.login_link_used';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'token.issued';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'token.revoked';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'notes.exported';