import { type SQL, sql } from 'drizzle-orm';
import type { Db } from './index.js';

/** DB の利用者の名前とパスワード */
export interface DbLogin {
  user: string;
  password: string;
}

/** 書き足すだけで、直すことも消すこともできない表。API やジョブ処理が乗っ取られても、記録を消させない */
const APPEND_ONLY = ['audit_logs'];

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

    const apiRole = sql.identifier(api.user);
    const workerRole = sql.identifier(worker.user);
    const both = sql`${apiRole}, ${workerRole}`;
    await tx.execute(sql`grant usage on schema public to ${both}`);
    await tx.execute(
      sql`grant select, insert, update, delete on all tables in schema public to ${both}`,
    );
    await tx.execute(sql`grant usage on all sequences in schema public to ${both}`);
    for (const table of APPEND_ONLY) {
      await tx.execute(sql`revoke update, delete on ${sql.identifier(table)} from ${both}`);
    }

    await giveSchema(tx, 'pgboss', worker.user);
    await tx.execute(sql`grant usage on schema pgboss to ${apiRole}`);
    await tx.execute(sql`grant select on all tables in schema pgboss to ${apiRole}`);
    // pg-boss の表は、このあとジョブ処理が初めて起動したときや、pg-boss を上げたときにもできる
    await tx.execute(
      sql`alter default privileges for role ${workerRole} in schema pgboss grant select on tables to ${apiRole}`,
    );
  });
}

type Executor = Pick<Db, 'execute'>;

/** 引数を渡して、SQL を組み立てる文（do）を動かす。do は引数を取れないので、トランザクションの中だけの設定で渡す */
async function runBlock(tx: Executor, args: Record<string, string>, body: SQL): Promise<void> {
  for (const [name, value] of Object.entries(args)) {
    await tx.execute(sql`select set_config(${`knowledge.${name}`}, ${value}, true)`);
  }
  await tx.execute(body);
}

/** パスワードは SQL の文に書かない（ログや pg_stat_statements に残る） */
const setUpLogin = (tx: Executor, { user, password }: DbLogin) =>
  runBlock(
    tx,
    { user, password },
    sql`do $$
      declare
        name text := current_setting('knowledge.user');
      begin
        if not exists (select from pg_roles where rolname = name) then
          execute format('create role %I', name);
        end if;
        execute format('alter role %I login password %L', name, current_setting('knowledge.password'));
      end $$`,
  );

/** スキーマと、その中のものの持ち主を変える。もう持ち主のものには触れず、ロックも取らない */
const giveSchema = (tx: Executor, schema: string, owner: string) =>
  runBlock(
    tx,
    { schema, owner },
    sql`do $$
      declare
        space regnamespace := current_setting('knowledge.schema')::regnamespace;
        owner regrole := quote_ident(current_setting('knowledge.owner'))::regrole;
        command text;
      begin
        for command in
          select format('alter schema %s owner to %s', space, owner)
            from pg_namespace where oid = space and nspowner <> owner
          union all
          -- 表の列に付く連番は、表と一緒に変わる
          select format('alter table %s owner to %s', c.oid::regclass, owner)
            from pg_class c
            where relnamespace = space and relowner <> owner and relkind in ('r', 'p', 'v', 'm', 'S')
              and not exists (select from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype in ('a', 'i') and c.relkind = 'S')
          union all
          select format('alter routine %s owner to %s', oid::regprocedure, owner)
            from pg_proc where pronamespace = space and proowner <> owner
          union all
          select format('alter type %s owner to %s', oid::regtype, owner)
            from pg_type where typnamespace = space and typowner <> owner and typtype in ('e', 'd')
        loop
          execute command;
        end loop;
      end $$`,
  );
