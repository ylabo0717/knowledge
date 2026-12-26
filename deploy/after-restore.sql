-- バックアップから戻した DB を、使い始めても安全な状態にする。restore.sh が、戻した DB につないで、入れ替える前に実行する。
--
-- バックアップの中身は、そのあとの失効・無効化・公開範囲の変更を知らない。そのまま使い始めると、止めた人やトークンがまた使え、
-- 見せるのをやめたノートがまた見える。そこで、戻す前の DB（restore.previous に渡した名前）が読めれば、狭くした分だけを写す。
-- 広げた分は写さない。読めなければ（別のサーバーに戻すときなど）、分からないものは止める側に倒す。
--
-- 最後に、したことと件数を 1 行ずつ返す。

-- 後片付けの知らせで、件数を埋もれさせない
set client_min_messages = warning;

create temp table restored (step serial, what text not null, count bigint not null);

-- どの場合も、バックアップのときのログインとトークンは使わせない。盗まれて失効させたものが混じっているかもしれない
do $$
declare
  n bigint;
begin
  delete from sessions;
  get diagnostics n = row_count;
  delete from login_codes;
  delete from login_links;
  insert into restored (what, count) values ('終わらせたログイン', n);

  delete from upload_secrets;
  update api_tokens set revoked_at = now() where revoked_at is null;
  get diagnostics n = row_count;
  insert into restored (what, count) values ('失効させた API トークン', n);

  -- バックアップのあとに送り終えているので、もう一度送らない。画面の一覧には残る。
  -- バックアップを取った瞬間にまだ配っていなかった出来事（ふつうは 1 秒分）は、検索の索引などにも要るので残す。その分は、また届くことがある
  update notifications set outcome = 'dropped', finished_at = now() where outcome is null;
  get diagnostics n = row_count;
  insert into restored (what, count) values ('送らないことにした通知のメール', n);
end $$;

-- 戻す前の DB を、previous スキーマとして読めるようにする。同じ人が 1 人もいなければ、別のサーバーの空の DB などなので使わない
do $$
declare
  previous text := nullif(current_setting('restore.previous', true), '');
  known boolean := false;
  n bigint;
begin
  if previous is not null then
    create extension if not exists postgres_fdw;
    execute format('create server previous foreign data wrapper postgres_fdw options (dbname %L, port %L, fetch_size ''10000'')',
      previous, current_setting('port'));
    execute format('create user mapping for current_user server previous options (user %L)', current_user);
    create schema previous;
    import foreign schema public limit to (
      users, user_identities, notes, note_readers, note_co_editors, books, setting_groups, webhooks, audit_logs
    ) from server previous into previous;
    select exists (select from users join previous.users p using (id)) into known;
  end if;

  if not known then
    delete from webhooks;
    get diagnostics n = row_count;
    insert into restored (what, count) values ('消した Webhook', n);
    raise warning '戻す前の DB がないので、バックアップのあとに無効にした人や、狭くした公開範囲は反映していません。README.md の「戻す」で確かめてください';
    return;
  end if;

  -- バックアップのあとに作られて無効になった人も、そのままだと新しい人としてログインできてしまうので、無効のまま足す
  insert into users (id, handle, display_name, email, status, role, disabled_at, created_at)
  select id, handle, display_name, email, status, 'member', disabled_at, created_at
  from previous.users p
  where p.status = 'disabled'
  on conflict do nothing;
  insert into user_identities (id, user_id, provider, subject)
  select i.id, i.user_id, i.provider, i.subject
  from previous.user_identities i
  join previous.users p on p.id = i.user_id and p.status = 'disabled'
  join users u on u.id = i.user_id
  on conflict do nothing;
  update users u set status = 'disabled', disabled_at = p.disabled_at
  from previous.users p
  where p.id = u.id and p.status = 'disabled' and u.status <> 'disabled';
  select count(*) into n from users u join previous.users p using (id) where p.status = 'disabled';
  insert into restored (what, count) values ('無効のままにした人', n);

  update users u set role = 'member'
  from previous.users p
  where p.id = u.id and p.role = 'member' and u.role = 'admin';
  get diagnostics n = row_count;
  insert into restored (what, count) values ('管理者から外したままにした人', n);

  -- 読める人を外したノート。戻す前の DB をノートごとに読みに行くと遅いので、まとめて比べる
  create temp table lost_readers on commit drop as
  select note_id
  from (
    (select note_id, user_id from note_readers union select note_id, user_id from note_co_editors)
    except
    (select note_id, user_id from previous.note_readers union select note_id, user_id from previous.note_co_editors)
  ) lost;

  -- 列挙型は public・restricted・private の順なので、大きいほど狭い。
  -- 消したノートを取り戻すために戻すこともあるので、消さずに、持ち主だけが読めるようにする
  create temp table narrowed on commit drop as
  select n.id
  from notes n
  left join previous.notes p on p.id = n.id
  where n.visibility <> 'private'
    and n.deleted_at is null
    and (
      p.id is null
      or p.deleted_at is not null
      or p.visibility > n.visibility
      or (
        n.visibility = 'restricted' and p.visibility = 'restricted'
        and n.id in (select note_id from lost_readers)
      )
    );
  update notes set visibility = 'private' where id in (select id from narrowed);
  get diagnostics n = row_count;
  delete from note_readers where note_id in (select id from narrowed);
  delete from note_co_editors where note_id in (select id from narrowed);
  update search_documents set visibility = 'private', reader_ids = '{}' where note_id in (select id from narrowed);
  insert into note_changes (note_id, kind) select id, 'visibility' from narrowed;
  insert into restored (what, count) values ('非公開にしたノート', n);

  delete from note_co_editors c
  where not exists (
    select from previous.note_co_editors p where p.note_id = c.note_id and p.user_id = c.user_id
  );
  get diagnostics n = row_count;
  insert into restored (what, count) values ('外したままにした共同編集者', n);

  update books b set visibility = 'private'
  where b.visibility <> 'private'
    and not exists (select from previous.books p where p.id = b.id and p.visibility <= b.visibility);
  get diagnostics n = row_count;
  insert into restored (what, count) values ('非公開にした本', n);

  -- 外へ送る先（メール・SSO・意味検索・Webhook）は、戻す前のものにそろえる。変更の連番は戻るので、どこまで知らせたかは忘れる
  delete from setting_groups;
  insert into setting_groups (name, value, updated_at) select name, value, updated_at from previous.setting_groups;
  delete from webhooks;
  insert into webhooks (id, url, secret, created_by, created_at)
  select w.id, w.url, w.secret, w.created_by, w.created_at
  from previous.webhooks w join users u on u.id = w.created_by;
  get diagnostics n = row_count;
  insert into restored (what, count) values ('戻す前と同じにした Webhook', n);

  insert into audit_logs (id, actor_id, action, target_id, detail, created_at)
  select id, actor_id, action, target_id, detail, created_at from previous.audit_logs
  -- 記録は増える一方なので、続きだけを読む。同時に書かれていた分が抜けないよう、1 日重ねる
  where created_at >= coalesce((select max(created_at) - interval '1 day' from audit_logs), '-infinity')
  on conflict do nothing;
  get diagnostics n = row_count;
  insert into restored (what, count) values ('引き継いだ監査ログ', n);
end $$;

drop schema if exists previous cascade;
drop extension if exists postgres_fdw cascade;

select what, count from restored order by step;
