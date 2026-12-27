ALTER TABLE "site_settings" ADD COLUMN "show_profile_email" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Drizzle は未適用の移行をまとめて 1 トランザクションで実行する。
-- 過去に確定した履歴があれば、全体設定を一度も保存していない環境も従来どおり公開する。
INSERT INTO site_settings (id, default_editor_mode, updated_at, show_profile_email)
SELECT 1, 'live', now(), true
WHERE EXISTS (
  SELECT 1 FROM drizzle.__drizzle_migrations WHERE xmin <> pg_current_xact_id()::xid
)
ON CONFLICT (id) DO UPDATE SET show_profile_email = true;
