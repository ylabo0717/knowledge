-- 探しものの数は、もとの記録から数える。行を消しておくと、次の集計（usage.rollup）が記録を始めた日から作り直す
DELETE FROM "user_active_days";--> statement-breakpoint
ALTER TABLE "user_active_days" ADD COLUMN "quests" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "user_active_days" ADD COLUMN "found" integer NOT NULL;