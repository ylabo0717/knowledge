-- ジョブ処理の仕組み（pg-boss）の表を置くスキーマ。ジョブ処理の利用者は DB にスキーマを作れないので、ここで作っておく（packages/db/src/roles.ts）
CREATE SCHEMA IF NOT EXISTS pgboss;
