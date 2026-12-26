import { sql } from 'drizzle-orm';
import type { Db } from './index.js';

/** DB の利用者の名前とパスワード */
export interface DbLogin {
  user: string;
  password: string;
}

/** 接続先の URL に書いた利用者。URL の中で %40 の形にした記号を元に戻す */
export function loginOf(databaseUrl: string): DbLogin {
  const { username, password } = new URL(databaseUrl);
  return { user: decodeURIComponent(username), password: decodeURIComponent(password) };
}

/**
 * API とジョブ処理がつなぐ利用者を用意し、それぞれに要る権限だけを渡す。マイグレーションの利用者（スーパーユーザー）で、
 * マイグレーションを当てたあとに毎回呼ぶ。何度呼んでも同じ形になるので、足した表への権限も、変えたパスワードも、
 * 利用者を分ける前の DB も、入れ直した DB も、これでそろう。
 *
 * - どちらも、表の行を読み書きできるだけで、表や利用者を作れない
 * - pg-boss は自分の表を自分で作って更新するので、そのスキーマ（pgboss）だけはジョブ処理のものにする。API は読むだけ
 */
export async function setUpRoles(
  db: Db,
  { api, worker }: { api: DbLogin; worker: DbLogin },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [me] = await tx.execute<{ name: string }>(sql`select current_user as name`);
    if (new Set([me?.name, api.user, worker.user]).size !== 3) {
      throw new Error(
        'マイグレーション・API・ジョブ処理の DB の利用者は、別々の名前にしてください',
      );
    }
    for (const login of [api, worker]) await setUpLogin(tx, login);

    const both = sql`${sql.identifier(api.user)}, ${sql.identifier(worker.user)}`;
    await tx.execute(sql`grant usage on schema public to ${both}`);
    await tx.execute(
      sql`grant select, insert, update, delete on all tables in schema public to ${both}`,
    );
    await tx.execute(sql`grant usage on all sequences in schema public to ${both}`);
    // 監査ログは書き足すだけ。API やジョブ処理が乗っ取られても、記録を直させず、消させない
    await tx.execute(sql`revoke update, delete on audit_logs from ${both}`);
  });

  const apiRole = sql.identifier(api.user);
  const workerRole = sql.identifier(worker.user);
  // バックアップから戻すときは、このスキーマを戻さない（deploy/README.md の「戻す」）
  await db.execute(sql`create schema if not exists pgboss`);
  await givePgBossTo(db, worker.user);
  await db.execute(sql`grant usage on schema pgboss to ${apiRole}`);
  await db.execute(sql`grant select on all tables in schema pgboss to ${apiRole}`);
  // pg-boss の表は、このあとジョブ処理が初めて起動したときや、pg-boss を上げたときにもできる
  await db.execute(
    sql`alter default privileges for role ${workerRole} in schema pgboss grant select on tables to ${apiRole}`,
  );
}

type Executor = Pick<Db, 'execute'>;

/** パスワードは SQL の文に書かない（ログや pg_stat_statements に残る）。do は引数を取れないので、トランザクションの中だけの設定で渡す */
async function setUpLogin(tx: Executor, { user, password }: DbLogin): Promise<void> {
  await tx.execute(
    sql`select set_config('knowledge.user', ${user}, true), set_config('knowledge.password', ${password}, true)`,
  );
  await tx.execute(sql`do $$
    declare
      name text := current_setting('knowledge.user');
    begin
      if not exists (select from pg_roles where rolname = name) then
        execute format('create role %I', name);
      end if;
      execute format('alter role %I login password %L', name, current_setting('knowledge.password'));
    end $$`);
}

/**
 * pg-boss のスキーマと、その中の表・関数・型の持ち主を変える。もう持ち主のものには触れず、ロックも取らない。
 * 初めての更新では、前の版の API とジョブ処理が同じ表を使っている。1 つのトランザクションで表を順にロックすると
 * デッドロックになりうるので、1 つずつ確定させる。途中で落ちても、次に呼べば残りから続く
 */
async function givePgBossTo(db: Executor, owner: string): Promise<void> {
  const commands = await db.execute<{ command: string }>(sql`
    with target as (select 'pgboss'::regnamespace as space, oid as owner, rolname as name from pg_roles where rolname = ${owner})
    select format('alter schema %s owner to %I', space, name) as command
      from target, pg_namespace n where n.oid = space and nspowner <> owner
    union all
    select format('alter table %s owner to %I', c.oid::regclass, name)
      from target, pg_class c where relnamespace = space and relowner <> owner and relkind in ('r', 'p')
    union all
    select format('alter function %s owner to %I', p.oid::regprocedure, name)
      from target, pg_proc p where pronamespace = space and proowner <> owner
    union all
    select format('alter type %s owner to %I', t.oid::regtype, name)
      from target, pg_type t where typnamespace = space and typowner <> owner and typtype = 'e'`);
  for (const { command } of commands) await db.execute(sql.raw(command));
}
