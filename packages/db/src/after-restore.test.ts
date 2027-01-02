import { readFileSync } from 'node:fs';
import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import type postgres from 'postgres';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from './schema.js';
import { createTestDatabase, type TestDatabase } from './testing.js';

/**
 * バックアップから戻した DB を安全な状態にする deploy/after-restore.sql を、本物の DB で確かめる。
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ動く
 */
const baseUrl = process.env.TEST_DATABASE_URL;
const script = readFileSync(new URL('../../../deploy/after-restore.sql', import.meta.url), 'utf8');

/** テストの中で人・ノート・本を指す ID。末尾の数字だけを変える */
const uuid = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
/** DB が返すのと同じ書き方の日時 */
const LONG_AGO = '1970-01-01 00:00:00+00';
const [ALICE, BOB, CAROL, DAVE] = [uuid(1), uuid(2), uuid(3), uuid(4)];

/** バックアップのときの中身のまま使い始めてよいテーブル。資格情報・読める人・外への送信先を持つものは、ここに足さずに SQL で扱う */
const LEFT_AS_BACKED_UP = `
attachments attachment_previews attachment_variants note_attachments note_attachment_writers revision_attachments
author_follows tag_follows follow_news_positions note_mutes bookmarks task_marks likes comments comment_likes note_suggestions
note_links note_relations note_mentions note_revisions note_tags tags book_headings book_notes feed_items
last_view_rollup note_daily_stats note_reads note_views usage_events user_active_days
search_attachments search_attachment_chunks search_attachment_embeddings
search_embedding_chunks search_embedding_generations search_embedding_pending
last_backup link_cards login_attempts manual_pages note_link_cards outbox_events storage_cleanups
peer_review_manuscripts peer_review_attachments`
  .trim()
  .split(/\s+/);

it('どのテーブルも、戻したあとに直すか、そのまま使うかを決めてある', () => {
  const tables = Object.values(schema).flatMap((v) => (is(v, PgTable) ? [getTableName(v)] : []));
  const handled = [...script.matchAll(/(?:delete from|update|insert into) (\w+)/g)].map(
    ([, name = '']) => name,
  );
  const undecided = tables.filter((name) => !handled.includes(name));
  expect(undecided.toSorted()).toEqual(LEFT_AS_BACKED_UP.toSorted());
});

describe.skipIf(!baseUrl)('deploy/after-restore.sql', () => {
  /** バックアップから戻した DB と、戻す前の DB */
  let restored: TestDatabase;
  let previous: TestDatabase;

  beforeEach(async () => {
    [restored, previous] = await Promise.all([
      createTestDatabase(baseUrl ?? ''),
      createTestDatabase(baseUrl ?? ''),
    ]);
  });

  afterEach(async () => {
    await restored?.drop();
    await previous?.drop();
  });

  const addUser = (sql: postgres.Sql, id: string, handle: string, state: object = {}) =>
    sql`insert into users ${sql({ id, handle, display_name: handle, email: `${handle}@example.com`, ...state })}`;

  const addIdentity = (sql: postgres.Sql, id: string, user: string, subject: string) =>
    sql`insert into user_identities (id, user_id, provider, subject) values (${id}, ${user}, 'https://sso.example.com', ${subject})`;

  const addNote = (
    sql: postgres.Sql,
    id: string,
    state: { visibility: string; deleted_at?: string; owner_id?: string },
  ) =>
    sql`insert into notes ${sql({ id, owner_id: ALICE, created_by_type: 'human', last_edited_by_type: 'human', ...state })}`;

  const addPerson = (
    sql: postgres.Sql,
    table: 'note_readers' | 'note_co_editors',
    note: string,
    user: string,
  ) => sql`insert into ${sql(table)} (note_id, user_id) values (${note}, ${user})`;

  /** restore.sh と同じく 1 つのトランザクションで実行し、したことと件数を返す。now を渡すと、SQL の now() がその日時を返す */
  const run = async (from: TestDatabase | null, now?: string) => {
    const name = from === null ? '' : new URL(from.url).pathname.slice(1);
    const results = await restored.sql.begin(async (tx) => {
      await tx`select set_config('restore.previous', ${name}, false)`;
      if (now !== undefined) {
        await tx.unsafe(`create schema clock;
          create function clock.now() returns timestamptz language sql as $$ select '${now}'::timestamptz $$;
          set local search_path = clock, pg_catalog, public`);
      }
      return tx.unsafe(script).simple();
    });
    const last = [...results].at(-1) as unknown as { what: string; count: string }[];
    return Object.fromEntries(last.map(({ what, count }) => [what, Number(count)]));
  };

  const visibilities = async () =>
    (await restored.sql<{ visibility: string }[]>`select visibility from notes order by id`).map(
      ({ visibility }) => visibility,
    );

  it('戻す前の DB がなくても、前のログインとトークンを使えなくし、外への送信と通知のメールを止める', async () => {
    const { sql } = restored;
    await addUser(sql, ALICE, 'alice', { role: 'admin' });
    await sql`insert into sessions (id, user_id, token_hash, expires_at) values (${uuid(10)}, ${ALICE}, 'h', 'infinity')`;
    await sql`insert into login_codes (email, challenge_hash, code_hash, expires_at) values ('alice@example.com', 'c', 'h', 'infinity')`;
    await sql`insert into login_links (email, token_hash, expires_at) values ('alice@example.com', 'h', 'infinity')`;
    await sql`insert into api_tokens (id, user_id, name, token_hash, scopes) values (${uuid(11)}, ${ALICE}, 't', 'h', '{notes:read}')`;
    await sql`insert into api_tokens (id, user_id, name, token_hash, scopes, revoked_at) values (${uuid(12)}, ${ALICE}, 't', 'i', '{notes:read}', '2026-01-01T00:00:00Z')`;
    await sql`insert into operation_requests (id, user_id, token_id, operation, input, expires_at) values (${uuid(15)}, ${ALICE}, ${uuid(11)}, 'me.tokens.create', '{}', 'infinity')`;
    await sql`insert into note_reviews (id, note_id, requester_id, secret_hash, agent, focus, base_version, body, expires_at) values (${uuid(16)}, ${uuid(20)}, ${ALICE}, 'h', 'codex', '{}', 0, '本文', 'infinity')`;
    await sql`insert into upload_secrets (secret_hash, token_id, expires_at) values ('h', ${uuid(11)}, 'infinity')`;
    await sql`insert into webhooks (id, url, secret, created_by) values (${uuid(13)}, 'https://hooks.example.com', 's', ${ALICE})`;
    await sql`insert into notifications (id, key, recipient_id, kind, note_id, actor_id) values (${uuid(14)}, 'k', ${ALICE}, 'like', ${uuid(20)}, ${BOB})`;

    // 送れずに、ジョブ処理が送り直すのを待っていた人
    await sql`insert into weekly_mails (recipient_id, week, outcome, recorded_at) values (${ALICE}, date_trunc('week', now() at time zone 'Asia/Tokyo')::date - 7, 'failed', now())`;

    expect(await run(null)).toEqual({
      終わらせたログイン: 1,
      '失効させた API トークン': 1,
      送らないことにした通知のメール: 1,
      取り消した原稿の確認の依頼: 0,
      '消した Webhook': 1,
      非公開にしたメールアドレスの設定: 0,
      読みに行くのを止めた外のサイトのリンクの設定: 1,
    });
    for (const table of [
      'sessions',
      'login_codes',
      'login_links',
      'note_reviews',
      'operation_requests',
      'upload_secrets',
      'webhooks',
    ]) {
      expect(await sql`select from ${sql(table)}`, table).toHaveLength(0);
    }
    expect(await sql`select from api_tokens where revoked_at is null`).toHaveLength(0);
    // 先に失効していたトークンの日時は、調べるときに要るので変えない
    expect(
      await sql`select from api_tokens where revoked_at = '2026-01-01T00:00:00Z'`,
    ).toHaveLength(1);
    expect(await sql`select from notifications where outcome is null`).toHaveLength(0);
    expect(await sql`select role from users`).toEqual([{ role: 'admin' }]);
    // もう送ったかもしれない今週の週次のお知らせを、送らない
    expect(await sql`select outcome from weekly_mails`).toEqual([{ outcome: 'skipped' }]);
  });

  it('人に確認を頼んだ原稿は、どれも見せるのをやめる。前に取り消したものと、確認した日時は変えない', async () => {
    const { sql } = restored;
    await addUser(sql, ALICE, 'alice');
    await addUser(sql, BOB, 'bob');
    await sql`insert into peer_review_manuscripts (id, note_id, version, title, body, html) values (${uuid(30)}, ${uuid(20)}, 1, '題', '本文', '')`;
    await addUser(sql, CAROL, 'carol');
    await addUser(sql, uuid(34), 'dave');
    const rows = [
      { id: uuid(31), reviewer_id: BOB, confirmed_at: null, canceled_at: null },
      { id: uuid(32), reviewer_id: CAROL, confirmed_at: LONG_AGO, canceled_at: null },
      { id: uuid(33), reviewer_id: uuid(34), confirmed_at: LONG_AGO, canceled_at: LONG_AGO },
    ].map((row) => ({ ...row, manuscript_id: uuid(30), owner_id: ALICE }));
    await sql`insert into peer_reviews ${sql(rows)}`;

    expect(await run(null, '2027-01-02T00:00:00Z')).toMatchObject({
      取り消した原稿の確認の依頼: 2,
    });
    expect(await sql`select confirmed_at, canceled_at from peer_reviews order by id`).toEqual([
      { confirmed_at: null, canceled_at: '2027-01-02 00:00:00+00' },
      { confirmed_at: LONG_AGO, canceled_at: '2027-01-02 00:00:00+00' },
      { confirmed_at: LONG_AGO, canceled_at: LONG_AGO },
    ]);
  });

  it.each([
    [null, '2026-12-28'],
    ['Asia/Tokyo', '2026-12-28'],
    ['America/New_York', '2026-12-21'],
  ])(
    '戻す前の DB がないとき、週次のお知らせを止める週は全体設定のタイムゾーンで決める（%s）',
    async (timeZone, week) => {
      const { sql } = restored;
      await addUser(sql, ALICE, 'alice');
      if (timeZone !== null) {
        await sql`insert into site_settings (default_editor_mode, updated_at, time_zone) values ('live', now(), ${timeZone})`;
      }
      // 日本では月曜の 1 時、ニューヨークではまだ日曜
      await run(null, '2027-01-03T16:00:00Z');
      expect(await sql`select week::text, outcome from weekly_mails`).toEqual([
        { week, outcome: 'skipped' },
      ]);
    },
  );

  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [false, false, false],
    [true, null, false],
  ] as const)(
    'メールアドレスは両方で公開していた場合だけ公開する（バックアップ %s、復元前 %s）',
    async (backup, shared, expected) => {
      await addUser(restored.sql, ALICE, 'alice');
      await restored.sql`insert into site_settings (default_editor_mode, updated_at, show_profile_email) values ('live', now(), ${backup})`;
      if (shared !== null) {
        await addUser(previous.sql, ALICE, 'alice');
        await previous.sql`insert into site_settings (default_editor_mode, updated_at, show_profile_email) values ('live', now(), ${shared})`;
      }
      const summary = await run(shared === null ? null : previous);
      if (backup && !expected) expect(summary.非公開にしたメールアドレスの設定).toBe(1);
      expect(await restored.sql`select show_profile_email from site_settings`).toEqual([
        { show_profile_email: expected },
      ]);
    },
  );

  it.each([
    { reason: '全体設定が未保存', user: ALICE, settings: 'missing' },
    { reason: '公開設定の列がない旧版', user: ALICE, settings: 'legacy' },
    { reason: '同じユーザー名でも利用者の ID が異なる別サイト', user: BOB, settings: 'public' },
  ])('復元前の DB が「$reason」なら、メールアドレスを公開しない', async ({ user, settings }) => {
    await addUser(restored.sql, ALICE, 'alice');
    await restored.sql`insert into site_settings (default_editor_mode, updated_at, show_profile_email) values ('live', now(), true)`;
    await addUser(previous.sql, user, 'alice');
    if (settings === 'legacy') {
      await previous.sql`alter table site_settings drop column show_profile_email`;
      await previous.sql`insert into site_settings (default_editor_mode, updated_at) values ('live', now())`;
    } else if (settings === 'public') {
      await previous.sql`insert into site_settings (default_editor_mode, updated_at, show_profile_email) values ('live', now(), true)`;
    }
    expect(await run(previous)).toHaveProperty('非公開にしたメールアドレスの設定', 1);
    expect(await restored.sql`select show_profile_email from site_settings`).toEqual([
      { show_profile_email: false },
    ]);
  });

  it.each([
    { previously: '止めた', shown: false, expected: false },
    { previously: '読む', shown: true, expected: true },
    { previously: '一度も変えていない', shown: 'missing', expected: true },
    { previously: '列がない旧版', shown: 'legacy', expected: true },
    { previously: '比べられない', shown: null, expected: false },
  ])(
    '外のサイトのリンク先を読む設定は、復元前が「$previously」なら $expected',
    async ({ shown, expected }) => {
      await addUser(restored.sql, ALICE, 'alice');
      if (shown !== null) await addUser(previous.sql, ALICE, 'alice');
      if (shown === 'legacy') {
        await previous.sql`alter table site_settings drop column link_cards`;
        await previous.sql`insert into site_settings (default_editor_mode, updated_at) values ('live', now())`;
      } else if (typeof shown === 'boolean') {
        await previous.sql`insert into site_settings (default_editor_mode, updated_at, link_cards) values ('live', now(), ${shown})`;
      }
      const summary = await run(shown === null ? null : previous);
      expect(summary.読みに行くのを止めた外のサイトのリンクの設定).toBe(expected ? undefined : 1);
      // 行がなければ初期値の「読む」で動く
      const [settings] = await restored.sql`select link_cards from site_settings`;
      expect(settings?.link_cards ?? true).toBe(expected);
    },
  );

  it.each([
    { previously: '別のサイトを除いていた', hosts: '["b.example"]', expected: ['b.example'] },
    { previously: '除くのをやめていた', hosts: '[]', expected: [] },
    { previously: '一度も変えていない', hosts: 'missing', expected: [] },
    { previously: '列がない旧版', hosts: 'legacy', expected: ['a.example'] },
  ])(
    'カードにしないサイトは、復元前が「$previously」なら $expected',
    async ({ hosts, expected }) => {
      for (const { sql } of [restored, previous]) await addUser(sql, ALICE, 'alice');
      await restored.sql`insert into site_settings (default_editor_mode, updated_at, link_card_excluded_hosts) values ('live', now(), '["a.example"]')`;
      if (hosts === 'legacy') {
        await previous.sql`alter table site_settings drop column link_card_excluded_hosts`;
        await previous.sql`insert into site_settings (default_editor_mode, updated_at) values ('live', now())`;
      } else if (hosts !== 'missing') {
        await previous.sql`insert into site_settings (default_editor_mode, updated_at, link_card_excluded_hosts) values ('live', now(), ${hosts})`;
      }
      const summary = await run(previous);
      expect(summary.戻す前と同じにしたカードにしないサイトの設定).toBe(
        hosts === 'legacy' ? undefined : 1,
      );
      expect(
        await restored.sql`select link_card_excluded_hosts as hosts from site_settings`,
      ).toEqual([{ hosts: expected }]);
    },
  );

  it('バックアップに全体設定の行がなくても、復元前に除いていたサイトを引き継ぐ', async () => {
    for (const { sql } of [restored, previous]) await addUser(sql, ALICE, 'alice');
    await previous.sql`insert into site_settings (default_editor_mode, updated_at, link_card_excluded_hosts) values ('source', now(), '["b.example"]')`;
    await run(previous);
    expect(
      await restored.sql`select default_editor_mode, link_card_excluded_hosts from site_settings`,
    ).toEqual([{ default_editor_mode: 'live', link_card_excluded_hosts: ['b.example'] }]);
  });

  it('バックアップのあとに止めた人と、管理者から外した人を、そのままにする', async () => {
    for (const { sql } of [restored, previous]) {
      await addUser(sql, ALICE, 'alice', { role: 'admin' });
    }
    await addUser(restored.sql, BOB, 'bob', { role: 'admin' });
    await addUser(previous.sql, BOB, 'bob', { role: 'member' });
    await addUser(restored.sql, CAROL, 'carol');
    await addUser(previous.sql, CAROL, 'carol', { status: 'disabled', disabled_at: LONG_AGO });
    // バックアップのあとに初めてログインして、無効になった人
    await addUser(previous.sql, DAVE, 'dave', { status: 'disabled', disabled_at: LONG_AGO });
    await addIdentity(previous.sql, uuid(15), DAVE, 'dave');

    expect(await run(previous)).toMatchObject({
      無効のままにした人: 2,
      管理者から外したままにした人: 1,
    });
    expect(
      await restored.sql`select handle, role, status, disabled_at from users order by handle`,
    ).toEqual([
      { handle: 'alice', role: 'admin', status: 'active', disabled_at: null },
      { handle: 'bob', role: 'member', status: 'active', disabled_at: null },
      { handle: 'carol', role: 'member', status: 'disabled', disabled_at: LONG_AGO },
      { handle: 'dave', role: 'member', status: 'disabled', disabled_at: LONG_AGO },
    ]);
    expect(await restored.sql`select subject from user_identities`).toEqual([{ subject: 'dave' }]);
  });

  it('バックアップのあとに外した SSO の紐付けは戻さない。戻す前の DB にいない人のものは変えない', async () => {
    for (const { sql } of [restored, previous]) {
      await addUser(sql, ALICE, 'alice');
      await addIdentity(sql, uuid(16), ALICE, 'kept');
    }
    await addIdentity(restored.sql, uuid(17), ALICE, 'removed');
    await addUser(restored.sql, BOB, 'bob');
    await addIdentity(restored.sql, uuid(18), BOB, 'bob');
    // 前の復元で別の ID になった人。アドレスで見つける
    await addUser(restored.sql, CAROL, 'carol');
    await addUser(previous.sql, uuid(6), 'carol');
    await addIdentity(restored.sql, uuid(19), CAROL, 'carol-removed');
    await addIdentity(restored.sql, uuid(20), CAROL, 'carol-kept');
    await addIdentity(previous.sql, uuid(21), uuid(6), 'carol-kept');
    // 外された SSO のアカウントが、そのあと別の人としてログインした
    await addIdentity(restored.sql, uuid(22), ALICE, 'moved');
    await addUser(previous.sql, DAVE, 'dave');
    await addIdentity(previous.sql, uuid(23), DAVE, 'moved');

    expect(await run(previous)).toMatchObject({ '外したままにした SSO の紐付け': 3 });
    const left = await restored.sql`select subject from user_identities order by subject`;
    expect(left).toEqual([{ subject: 'bob' }, { subject: 'carol-kept' }, { subject: 'kept' }]);
  });

  it('無効にした人が前の復元で別の ID になっていても、ログインに使うアドレスか SSO の人で見つけて無効にする', async () => {
    await addUser(restored.sql, ALICE, 'alice');
    await addUser(previous.sql, ALICE, 'alice');
    // 同じアドレス
    await addUser(restored.sql, BOB, 'bob');
    await addUser(previous.sql, uuid(5), 'bob', { status: 'disabled' });
    // アドレスは変わったが、SSO では同じ人
    await addUser(restored.sql, CAROL, 'carol');
    await addIdentity(restored.sql, uuid(16), CAROL, 'carol');
    await addUser(previous.sql, uuid(6), 'carol2', { status: 'disabled' });
    await addIdentity(previous.sql, uuid(17), uuid(6), 'carol');

    // 管理者だったが、別の ID で入り直してからは一般の人
    await addUser(restored.sql, DAVE, 'dave', { role: 'admin' });
    await addUser(previous.sql, uuid(7), 'dave');

    expect(await run(previous)).toMatchObject({
      無効のままにした人: 3,
      管理者から外したままにした人: 1,
    });
    expect(
      await restored.sql`select handle, role from users where status = 'active' order by handle`,
    ).toEqual([
      { handle: 'alice', role: 'member' },
      { handle: 'dave', role: 'member' },
    ]);
  });

  it('バックアップのあとに読める人を減らしたノートと本は非公開にし、減らしていないものは変えない', async () => {
    /** バックアップのとき → 戻す前。null は完全に消したあと */
    const cases = [
      ['public', 'public', 'public'],
      ['public', 'restricted', 'private'],
      ['public', 'private', 'private'],
      ['public', null, 'private'],
      ['public', 'trash', 'private'],
      ['restricted', 'public', 'restricted'],
      ['private', 'public', 'private'],
      ['restricted', 'restricted', 'restricted'],
      ['restricted', 'restricted', 'private'],
      ['restricted', 'transferred', 'restricted'],
    ] as const;
    for (const { sql } of [restored, previous]) {
      await addUser(sql, ALICE, 'alice');
      await addUser(sql, BOB, 'bob');
      await addUser(sql, CAROL, 'carol');
    }
    for (const [i, [then, before]] of cases.entries()) {
      const id = uuid(100 + i);
      await addNote(restored.sql, id, { visibility: then });
      if (before === 'trash') {
        await addNote(previous.sql, id, { visibility: 'public', deleted_at: LONG_AGO });
      } else if (before === 'transferred') {
        await addNote(previous.sql, id, { visibility: 'restricted', owner_id: BOB });
      } else if (before !== null) await addNote(previous.sql, id, { visibility: before });
    }
    // バックアップのときゴミ箱にあって、あとで戻してから非公開にしたノート
    await addNote(restored.sql, uuid(150), { visibility: 'public', deleted_at: LONG_AGO });
    await addNote(previous.sql, uuid(150), { visibility: 'private' });
    // 10 件目は、読める人だった人に引き継いだ。引き継ぐと、読める人からは外れる
    await addPerson(restored.sql, 'note_readers', uuid(109), BOB);
    // 8 件目は読める人を共同編集者に変えて 1 人足し、9 件目は読める人を入れ替えた
    await addPerson(restored.sql, 'note_readers', uuid(107), BOB);
    await addPerson(previous.sql, 'note_co_editors', uuid(107), BOB);
    await addPerson(previous.sql, 'note_readers', uuid(107), CAROL);
    await addPerson(restored.sql, 'note_readers', uuid(108), BOB);
    await addPerson(restored.sql, 'note_co_editors', uuid(108), CAROL);
    await addPerson(previous.sql, 'note_readers', uuid(108), CAROL);
    // 公開のままのノートから外した共同編集者
    await addPerson(restored.sql, 'note_co_editors', uuid(100), BOB);
    await restored.sql`
      insert into search_documents (note_id, owner_id, visibility, reader_ids, title, body, headings, tag_keys, revision, updated_at, attachment_ids, error_codes)
      select id, owner_id, visibility, array[${BOB}::uuid], '', '', '[]', '{}', 1, now(), '{}', '{}' from notes where id in (${uuid(100)}, ${uuid(108)})`;
    for (const [i, now] of (['public', 'private'] as const).entries()) {
      const book = { id: uuid(200 + i), owner_id: ALICE, title: 't', description: '' };
      await restored.sql`insert into books ${restored.sql({ ...book, visibility: 'public' })}`;
      await previous.sql`insert into books ${previous.sql({ ...book, visibility: now })}`;
    }

    expect(await run(previous)).toMatchObject({
      非公開にしたノート: 6,
      外したままにした共同編集者: 1,
      非公開にした本: 1,
    });
    expect(await visibilities()).toEqual([...cases.map(([, , after]) => after), 'private']);
    expect(await restored.sql`select note_id, user_id from note_readers order by note_id`).toEqual([
      { note_id: uuid(107), user_id: BOB },
      { note_id: uuid(109), user_id: BOB },
    ]);
    expect(await restored.sql`select from note_co_editors`).toHaveLength(0);
    expect(
      await restored.sql`select visibility, reader_ids from search_documents order by note_id`,
    ).toEqual([
      { visibility: 'public', reader_ids: [] },
      { visibility: 'private', reader_ids: [] },
    ]);
    expect(await restored.sql`select visibility from books order by id`).toEqual([
      { visibility: 'public' },
      { visibility: 'private' },
    ]);
  });

  it('戻す前の DB が新しい版の形でも、知らない値を狭いほうに倒して戻せる', async () => {
    const { sql } = previous;
    await sql`alter type visibility add value 'secret'`;
    await sql`alter type audit_action add value 'future.action'`;
    await sql`alter table users add column future text`;
    for (const each of [restored.sql, sql]) await addUser(each, ALICE, 'alice');
    await addNote(restored.sql, uuid(100), { visibility: 'restricted' });
    await addNote(sql, uuid(100), { visibility: 'secret' });
    await sql`insert into audit_logs (id, action) values (${uuid(30)}, 'future.action'), (${uuid(31)}, 'webhook.deleted')`;

    expect(await run(previous)).toMatchObject({ 非公開にしたノート: 1, 引き継いだ監査ログ: 1 });
    expect(await visibilities()).toEqual(['private']);
  });

  it('もう送った週次のお知らせを、もう一度送らない', async () => {
    const send = (sql: postgres.Sql, week: string, outcome: string) =>
      sql`insert into weekly_mails values (${ALICE}, ${week}, ${outcome}, now())`;
    for (const { sql } of [restored, previous]) await addUser(sql, ALICE, 'alice');
    await send(restored.sql, '2026-12-07', 'sent');
    await send(previous.sql, '2026-12-14', 'sent');
    await run(previous);
    expect(await restored.sql`select week::text, outcome from weekly_mails`).toEqual([
      { week: '2026-12-14', outcome: 'skipped' },
    ]);
  });

  it('外へ送る先を戻す前のものにそろえ、監査ログの続きを引き継ぐ', async () => {
    for (const { sql } of [restored, previous]) {
      await addUser(sql, ALICE, 'alice');
      await sql`insert into audit_logs (id, action, created_at) values (${uuid(30)}, 'settings.changed', now())`;
    }
    const hook = (sql: postgres.Sql, id: string, url: string) =>
      sql`insert into webhooks (id, url, secret, previous_secrets, created_by, delivered_seq) values (${id}, ${url}, 's', '[{"secret":"p"}]', ${ALICE}, 9)`;
    await hook(restored.sql, uuid(40), 'https://removed.example.com');
    await hook(previous.sql, uuid(41), 'https://added.example.com');
    // バックアップのあとに初めてログインした人が登録したもの
    await addUser(previous.sql, BOB, 'bob');
    await previous.sql`insert into webhooks (id, url, secret, created_by) values (${uuid(42)}, 'https://bob.example.com', 's', ${BOB})`;
    await restored.sql`insert into setting_groups values ('mail', '{"host":"old"}', now()), ('sso', '{}', now())`;
    await previous.sql`insert into setting_groups values ('mail', '{"host":"new"}', now())`;
    await previous.sql`insert into audit_logs (id, action, created_at) values (${uuid(31)}, 'webhook.deleted', now())`;

    expect(await run(previous)).toMatchObject({
      '戻す前と同じにした Webhook': 1,
      '登録した人がバックアップにいないので消した Webhook': 1,
      引き継いだ監査ログ: 1,
    });
    expect(
      await restored.sql`select url, secret, previous_secrets, delivered_seq from webhooks`,
    ).toEqual([
      {
        url: 'https://added.example.com',
        secret: 's',
        previous_secrets: [{ secret: 'p' }],
        delivered_seq: null,
      },
    ]);
    expect(await restored.sql`select name, value from setting_groups`).toEqual([
      { name: 'mail', value: { host: 'new' } },
    ]);
    // 戻す前の DB へのつなぎを残さない
    expect(await restored.sql`select from pg_extension where extname = 'dblink'`).toHaveLength(0);
  });

  it('同じ人のいない DB（別のサーバーで初めて起動した空の DB など）とは比べない', async () => {
    await addUser(restored.sql, ALICE, 'alice');
    await addNote(restored.sql, uuid(100), { visibility: 'public' });
    expect(await run(previous)).toHaveProperty('消した Webhook', 0);
    expect(await visibilities()).toEqual(['public']);
  });
});
