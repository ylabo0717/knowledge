-- 当てた日時（when）を直したので、もう当てた DB にもう一度当たることがある。そのとき落ちないようにする
ALTER TYPE "public"."audit_action" ADD VALUE IF NOT EXISTS 'settings.semantic_search_changed' BEFORE 'webhook.created';