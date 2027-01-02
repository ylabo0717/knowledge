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
  delete from operation_requests;
  -- レビューの依頼も、その依頼だけに使える秘密の値を持つ。案になったものは note_suggestions に残る
  delete from note_reviews;
  update api_tokens set revoked_at = now() where revoked_at is null;
  get diagnostics n = row_count;
  insert into restored (what, count) values ('失効させた API トークン', n);

  -- バックアップのあとに送り終えているので、もう一度送らない。画面の一覧には残る。
  -- バックアップを取った瞬間にまだ配っていなかった出来事（ふつうは 1 秒分）は、検索の索引などにも要るので残す。その分は、また届くことがある
  update notifications set outcome = 'dropped', finished_at = now() where outcome is null;
  get diagnostics n = row_count;
  insert into restored (what, count) values ('送らないことにした通知のメール', n);

  -- 人に確認を頼んだ、公開前の原稿は、バックアップのあとに見せるのをやめたかもしれないので、どれも見せない。返ってきた案は残り、書き手は同じ人にまた頼める
  update peer_reviews set canceled_at = now() where canceled_at is null;
  get diagnostics n = row_count;
  insert into restored (what, count) values ('取り消した原稿の確認の依頼', n);
end $$;

-- 戻す前の DB を写して比べる。同じ人が 1 人もいなければ、別のサーバーの空の DB などなので使わない。
-- 前の版に戻したあとなど、戻す前の DB が別の版の形のこともあるので、要る列だけを読み、知らない値は狭いほうに倒す
do $$
declare
  previous text := nullif(current_setting('restore.previous', true), '');
  source text;
  known boolean := false;
  shared_email boolean := false;
  read_links boolean := false;
  excluded_hosts jsonb;
  n bigint;
  missed text;
begin
  if previous is not null then
    create extension if not exists dblink;
    source := format('dbname=%L port=%s user=%L', previous, current_setting('port'), current_user);
    create temp table previous_users on commit drop as
    select * from dblink(source, 'select id, handle, display_name, email, status::text, role::text, disabled_at, created_at from users')
      as p (id uuid, handle text, display_name text, email text, status text, role text, disabled_at timestamptz, created_at timestamptz);
    select exists (select from users join previous_users p using (id)) into known;
  end if;

  -- バックアップ後に非公開にしたアドレスを再公開しない。設定がないときも非公開にする。
  if known then
    select shared into shared_email from dblink(source,
      'select to_jsonb(s)->>''show_profile_email'' from site_settings s where id = 1')
      as p (shared boolean);
  end if;
  if shared_email is not true then
    update site_settings set show_profile_email = false, updated_at = now() where show_profile_email;
    get diagnostics n = row_count;
    insert into restored (what, count) values ('非公開にしたメールアドレスの設定', n);
  end if;

  -- バックアップのあとに外のサイトのリンク先を読むのを止めていたら、戻しても読みに行かない。比べられないときも止める。
  -- 一度も変えていない（行か列がない）なら、初期値の「読む」だった
  if known then
    select coalesce(bool_and(shown), true) into read_links from dblink(source,
      'select (to_jsonb(s)->>''link_cards'')::boolean from site_settings s where id = 1')
      as p (shown boolean);
  end if;
  if not read_links then
    insert into site_settings (default_editor_mode, link_cards, updated_at) values ('live', false, now())
    on conflict (id) do update set link_cards = false, updated_at = now() where site_settings.link_cards;
    get diagnostics n = row_count;
    insert into restored (what, count) values ('読みに行くのを止めた外のサイトのリンクの設定', n);
  end if;

  -- 除いたサイトを、戻したあとに読みに行かない。一度も変えていない（行がない）なら空で、列のない旧版なら分からないので、バックアップのままにする
  if known then
    select hosts into excluded_hosts from dblink(source,
      'select coalesce((select coalesce(to_jsonb(s)->''link_card_excluded_hosts'', ''null'') from site_settings s where id = 1), ''[]'')')
      as p (hosts jsonb);
    if excluded_hosts <> 'null' and excluded_hosts <> coalesce((select link_card_excluded_hosts from site_settings where id = 1), '[]') then
      insert into site_settings (default_editor_mode, link_card_excluded_hosts, updated_at) values ('live', excluded_hosts, now())
      on conflict (id) do update set link_card_excluded_hosts = excluded.link_card_excluded_hosts, updated_at = now();
      insert into restored (what, count) values ('戻す前と同じにしたカードにしないサイトの設定', 1);
    end if;
  end if;

  if not known then
    delete from webhooks;
    get diagnostics n = row_count;
    insert into restored (what, count) values ('消した Webhook', n);
    -- 今週の週次のお知らせは、もう送ったかどうかが分からないので送らない
    insert into weekly_mails (recipient_id, week, outcome, recorded_at)
    select id, date_trunc('week', now() at time zone coalesce((select time_zone from site_settings), 'Asia/Tokyo'))::date - 7, 'skipped', now() from users
    on conflict (recipient_id) do update
      set week = excluded.week, outcome = excluded.outcome, recorded_at = excluded.recorded_at
      where weekly_mails.week < excluded.week or weekly_mails.outcome = 'failed';
    raise warning '戻す前の DB と比べていないので、バックアップのあとに無効にした人や、狭くした公開範囲、失効で外した SSO の連携は反映していません。README.md の「戻す」で確かめてください';
    return;
  end if;

  create temp table previous_identities on commit drop as
  select * from dblink(source, 'select id, user_id, provider, subject from user_identities')
    as p (id uuid, user_id uuid, provider text, subject text);

  -- バックアップのあとに作られて無効になった人も、そのままだと新しい人としてログインできてしまうので、無効のまま足す
  insert into users (id, handle, display_name, email, status, role, disabled_at, created_at)
  select id, handle, display_name, email, 'disabled', 'member', disabled_at, created_at
  from previous_users where status = 'disabled'
  on conflict do nothing;
  insert into user_identities (id, user_id, provider, subject)
  select i.id, i.user_id, i.provider, i.subject
  from previous_identities i
  join previous_users p on p.id = i.user_id and p.status = 'disabled'
  join users u on u.id = i.user_id
  on conflict do nothing;
  -- 前にも戻したことがあると、同じ人が別の ID になっていることがあるので、ログインに使うアドレスと SSO の人でも結び付ける
  create temp table same_people on commit drop as
  select u.id, p.id as previous_id, p.status, p.role, p.disabled_at
  from previous_users p
  join users u on u.id = p.id or u.email = p.email
  union
  select i.user_id, p.id, p.status, p.role, p.disabled_at
  from previous_users p
  join previous_identities pi on pi.user_id = p.id
  join user_identities i using (provider, subject);
  update users u set status = 'disabled', disabled_at = s.disabled_at
  from same_people s where s.id = u.id and s.status = 'disabled' and u.status <> 'disabled';
  select count(distinct id) into n from same_people where status = 'disabled';
  insert into restored (what, count) values ('無効のままにした人', n);
  select string_agg(email, ', ' order by email) into missed
  from previous_users where status = 'disabled' and id not in (select previous_id from same_people);
  if missed is not null then
    raise warning '同じユーザー名の人がいて、無効のまま引き継げませんでした。ログインしてきたら管理画面で無効にしてください: %', missed;
  end if;

  -- 「ログインとトークンを失効」で外した SSO の紐付けを戻さない。バックアップのあとに外すのは、この操作だけ。
  -- 外されたあとに別の人として入っていることもあるので、同じ人かは same_people（SSO でも結び付ける）ではなく、ID かアドレスで決める
  delete from user_identities i
  using users u
  where u.id = i.user_id
    and i.provider <> 'email'
    and exists (select from previous_users p where p.id = u.id or p.email = u.email)
    and not exists (
      select from previous_identities pi
      join previous_users p on p.id = pi.user_id and (p.id = u.id or p.email = u.email)
      where pi.provider = i.provider and pi.subject = i.subject
    );
  get diagnostics n = row_count;
  insert into restored (what, count) values ('外したままにした SSO の紐付け', n);

  -- 戻す前の DB で管理者だと分からない人は外す。有効な管理者が 1 人もいなくなっても、ADMIN_EMAILS の人がログインすると管理者になる
  update users u set role = 'member'
  where role = 'admin' and not exists (select from same_people s where s.id = u.id and s.role = 'admin');
  get diagnostics n = row_count;
  insert into restored (what, count) values ('管理者から外したままにした人', n);

  -- 列挙型は public・restricted・private の順なので、narrowness が大きいほど狭い。知らない値は null
  create temp table previous_notes on commit drop as
  select id, owner_id, array_position(enum_range(null::visibility)::text[], visibility) as narrowness, deleted
  from dblink(source, 'select id, owner_id, visibility::text, deleted_at is not null from notes')
    as p (id uuid, owner_id uuid, visibility text, deleted boolean);
  -- 引き継いで持ち主になった人は、読める人と共同編集者から外れている。戻すと持ち主も戻るので、外したものとみなさない
  create temp table previous_co_editors on commit drop as
  select * from dblink(source, 'select note_id, user_id from note_co_editors') as p (note_id uuid, user_id uuid)
  union
  select id, owner_id from previous_notes;
  -- 読める人を外したノート
  create temp table lost_readers on commit drop as
  (select note_id, user_id from note_readers union select note_id, user_id from note_co_editors)
  except
  (
    select * from dblink(source, 'select note_id, user_id from note_readers') as p (note_id uuid, user_id uuid)
    union
    select note_id, user_id from previous_co_editors
  );

  -- 消したノートを取り戻すために戻すこともあるので、消さずに、持ち主だけが読めるようにする。
  -- バックアップのときゴミ箱にあったノートも、ゴミ箱から戻すと元の公開範囲で見えるので、同じように狭める
  create temp table narrowed on commit drop as
  select n.id
  from notes n
  left join previous_notes p on p.id = n.id
  where n.visibility <> 'private'
    and (
      p.narrowness is null
      or p.narrowness > array_position(enum_range(null::visibility), n.visibility)
      or (p.deleted and n.deleted_at is null)
      or (
        n.visibility = 'restricted'
        and p.narrowness = array_position(enum_range(null::visibility), 'restricted')
        and n.id in (select note_id from lost_readers)
      )
    );
  update notes set visibility = 'private' where id in (select id from narrowed);
  get diagnostics n = row_count;
  delete from note_readers where note_id in (select id from narrowed);
  delete from note_co_editors where note_id in (select id from narrowed);
  update search_documents set visibility = 'private', reader_ids = '{}' where note_id in (select id from narrowed);
  insert into note_changes (note_id, kind)
  select id, 'visibility' from narrowed join notes using (id) where deleted_at is null;
  insert into restored (what, count) values ('非公開にしたノート', n);

  create temp table removed_co_editors on commit drop as
  select note_id, user_id from note_co_editors except select note_id, user_id from previous_co_editors;
  delete from note_co_editors where (note_id, user_id) in (select note_id, user_id from removed_co_editors);
  get diagnostics n = row_count;
  -- 検索で見つかる人は、読める人と共同編集者を合わせた写しなので、一緒に外す
  update search_documents d
  set reader_ids = array(
    select unnest(d.reader_ids)
    except (
      select user_id from removed_co_editors where note_id = d.note_id
      except select user_id from note_readers where note_id = d.note_id
    )
  )
  where note_id in (select note_id from removed_co_editors);
  insert into restored (what, count) values ('外したままにした共同編集者', n);

  update books set visibility = 'private'
  where visibility <> 'private'
    and id not in (
      select id from dblink(source, $q$select id from books where visibility::text = 'public'$q$) as p (id uuid)
    );
  get diagnostics n = row_count;
  insert into restored (what, count) values ('非公開にした本', n);

  -- 外へ送る先（メール・SSO・意味検索・Webhook）は、戻す前のものにそろえる。変更の連番は戻るので、どこまで知らせたかは忘れる
  delete from setting_groups;
  insert into setting_groups (name, value, updated_at)
  select * from dblink(source, 'select name, value, updated_at from setting_groups')
    as p (name text, value jsonb, updated_at timestamptz);
  delete from webhooks;
  create temp table previous_webhooks on commit drop as
  select * from dblink(source, 'select id, url, secret, previous_secrets, created_by, created_at from webhooks')
    as p (id uuid, url text, secret text, previous_secrets jsonb, created_by uuid, created_at timestamptz);
  insert into webhooks (id, url, secret, previous_secrets, created_by, created_at)
  select w.id, w.url, w.secret, w.previous_secrets, w.created_by, w.created_at
  from previous_webhooks w join users u on u.id = w.created_by;
  get diagnostics n = row_count;
  insert into restored (what, count) values ('戻す前と同じにした Webhook', n);
  select count(*) - n into n from previous_webhooks;
  insert into restored (what, count) values ('登録した人がバックアップにいないので消した Webhook', n);

  -- 今週の週次のお知らせを、もう一度送らない
  insert into weekly_mails (recipient_id, week, outcome, recorded_at)
  select recipient_id, week, 'skipped', recorded_at
  from dblink(source, $q$select recipient_id, week, recorded_at from weekly_mails where outcome::text <> 'failed'$q$)
    as p (recipient_id uuid, week date, recorded_at timestamptz)
  on conflict (recipient_id) do update
    set week = excluded.week, outcome = excluded.outcome, recorded_at = excluded.recorded_at
    where weekly_mails.week < excluded.week or weekly_mails.outcome = 'failed';

  -- 記録は増える一方なので、続きだけを読む。同時に書かれていた分が抜けないよう、1 日重ねる
  insert into audit_logs (id, actor_id, action, target_id, detail, created_at)
  select id, actor_id, action::audit_action, target_id, detail, created_at
  from dblink(source, format(
    'select id, actor_id, action::text, target_id, detail, created_at from audit_logs where created_at >= %L',
    coalesce((select max(created_at) - interval '1 day' from audit_logs), '-infinity')
  )) as p (id uuid, actor_id uuid, action text, target_id uuid, detail text, created_at timestamptz)
  where action = any (enum_range(null::audit_action)::text[])
  on conflict do nothing;
  get diagnostics n = row_count;
  insert into restored (what, count) values ('引き継いだ監査ログ', n);
end $$;

drop extension if exists dblink;

select what, count from restored order by step;
