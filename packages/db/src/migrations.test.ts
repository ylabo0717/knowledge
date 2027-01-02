import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateToLatest } from './index.js';
import * as schema from './schema.js';
import { createEmptyTestDatabase, createTestDatabase, type TestDatabase } from './testing.js';

/**
 * マイグレーションを空の DB に当て、スキーマどおりの DB ができることを確かめる。
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ動く。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

// 当てる側（drizzle-orm）は、最後に当てたものより when が新しいものだけを当て、古いものは何も言わずに飛ばす。
// main を取り込んで番号を振り直すときは、消して db:generate で作り直す（番号だけを書き換えると、when が古いまま残る）
it('マイグレーションの作った日時（when）は番号の順に新しくなり、途中まで当てた DB でも飛ばされない', () => {
  const { entries } = JSON.parse(
    readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
  ) as { entries: { tag: string; when: number }[] };
  const skipped = entries.filter(({ when }, i) =>
    entries.slice(0, i).some((earlier) => earlier.when >= when),
  );
  expect(skipped.map(({ tag }) => tag)).toEqual([]);
});

describe.skipIf(!baseUrl)('マイグレーション', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  // オンプレの PostgreSQL と Amazon RDS の両方で使える拡張に限る。足すときは RDS で使えることを確かめる
  it('入れる拡張は pg_bigm と pgvector だけ', async () => {
    const rows = await testDb.sql<{ extname: string }[]>`select extname from pg_extension`;
    expect(rows.map((r) => r.extname).sort()).toEqual(['pg_bigm', 'plpgsql', 'vector']);
  });

  it('新規環境ではメールアドレスを公開しない', async () => {
    expect(await testDb.sql`select id from site_settings where show_profile_email`).toHaveLength(0);
  });

  it('スキーマに定義したテーブルがすべてできる', async () => {
    const expected = Object.values(schema)
      .flatMap((v) => (is(v, PgTable) ? [getTableConfig(v).name] : []))
      .sort();
    const rows = await testDb.sql<{ tablename: string }[]>`
      select tablename from pg_tables where schemaname = 'public'`;
    expect(rows.map((r) => r.tablename).sort()).toEqual(expected);
  });
});

/** マイグレーションのフォルダーを写し、番号 last までだけを当てるフォルダーを作る（データの移行を確かめるため） */
function migrationsUpTo(last: number): { folder: string; remove(): void } {
  const folder = mkdtempSync(join(tmpdir(), 'knowledge-migrations-'));
  cpSync(new URL('../drizzle', import.meta.url).pathname, folder, { recursive: true });
  const journalPath = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= last);
  writeFileSync(journalPath, JSON.stringify(journal));
  return { folder, remove: () => rmSync(folder, { recursive: true, force: true }) };
}

describe.skipIf(!baseUrl)('マイグレーション 0032（ほかの人に見せた版）のデータの移行', () => {
  it('公開ノートの公開中の版だけを見せた版にし、文字数は中核の countChars と同じく JS の空白（NBSP・BOM・全角の空白など）を除いて数える', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0031 = migrationsUpTo(31);
    try {
      await migrate(db, { migrationsFolder: upTo0031.folder });
      const [user] = await sql<{ id: string }[]>`
        insert into users (id, email, handle, display_name)
        values (gen_random_uuid(), 'a@example.com', 'a', 'a') returning id`;
      const note = async (
        visibility: 'public' | 'private',
        bodies: string[],
        published: number | null,
      ) => {
        const [n] = await sql<{ id: string }[]>`
          insert into notes (id, owner_id, created_by_type, last_edited_by_type, visibility)
          values (gen_random_uuid(), ${user?.id ?? ''}, 'human', 'human', ${visibility}) returning id`;
        const ids: string[] = [];
        for (const [i, body] of bodies.entries()) {
          const [r] = await sql<{ id: string }[]>`
            insert into note_revisions (id, note_id, number, title, body, author_id, author_type,
              started_at, ended_at, chars_added, chars_removed, trigger)
            values (gen_random_uuid(), ${n?.id ?? ''}, ${i + 1}, '題', ${body}, ${user?.id ?? ''}, 'human',
              '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0, 0, 'idle') returning id`;
          ids.push(r?.id ?? '');
        }
        await sql`
          update notes set current_revision_id = ${ids.at(-1) ?? null},
            published_revision_id = ${published === null ? null : (ids[published - 1] ?? null)}
          where id = ${n?.id ?? ''}`;
        return n?.id ?? '';
      };
      // Web から貼り付けると入りやすい NBSP・BOM のほか、細い空白・全角の空白・タブ・改行を混ぜる
      const body = '公開中の\u3000版\u00a0二\u202f行目\ufeff\tです\n終';
      const pub = await note('public', ['作業途中の版', body], 2);
      const priv = await note('private', ['非公開で公開した版'], 1);
      const unpublished = await note('public', ['まだ公開していない版'], null);

      await migrateToLatest(db);

      const rows = await sql<
        { note_id: string; number: number; added: number | null; removed: number | null }[]
      >`
        select note_id, number, shared_chars_added as added, shared_chars_removed as removed
        from note_revisions order by note_id, number`;
      const of = (id: string) =>
        rows
          .filter((r) => r.note_id === id)
          .map(({ number, added, removed }) => ({ number, added, removed }));
      // 中核の countChars は [...text.replace(/\s/g, '')].length。この本文では「公開中の版二行目です終」の 11 文字
      expect([...body.replace(/\s/g, '')].length).toBe(11);
      expect(of(pub)).toEqual([
        { number: 1, added: null, removed: null },
        { number: 2, added: 11, removed: 0 },
      ]);
      expect(of(priv)).toEqual([{ number: 1, added: null, removed: null }]);
      expect(of(unpublished)).toEqual([{ number: 1, added: null, removed: null }]);
    } finally {
      upTo0031.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)(
  'マイグレーション 0033（リンクの行をリンク元とリンク先の組にする）のデータの移行',
  () => {
    it('見つからなかったリンクの行を消し、同じリンク元から別の題で同じノートへ向かう行を 1 つにする。ほかの行のリンク先は残す', async () => {
      const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
      const upTo0032 = migrationsUpTo(32);
      try {
        await migrate(db, { migrationsFolder: upTo0032.folder });
        const [user] = await sql<{ id: string }[]>`
        insert into users (id, email, handle, display_name)
        values (gen_random_uuid(), 'a@example.com', 'a', 'a') returning id`;
        const note = async () => {
          const [n] = await sql<{ id: string }[]>`
          insert into notes (id, owner_id, created_by_type, last_edited_by_type, visibility)
          values (gen_random_uuid(), ${user?.id ?? ''}, 'human', 'human', 'public') returning id`;
          return n?.id ?? '';
        };
        const [source, other, target, second] = [
          await note(),
          await note(),
          await note(),
          await note(),
        ];
        for (const [from, to, title] of [
          [source, target, '設計'],
          [source, target, '設計の別名'],
          [source, null, '未作成'],
          [source, second, '運用'],
          [other, target, '設計'],
        ] as const) {
          await sql`insert into note_links (source_note_id, target_note_id, title) values (${from}, ${to}, ${title})`;
        }

        await migrateToLatest(db);

        const rows = await sql<{ source_note_id: string; target_note_id: string }[]>`
        select source_note_id, target_note_id from note_links`;
        const pair = (from: string, to: string) => ({ source_note_id: from, target_note_id: to });
        expect(rows).toHaveLength(3);
        expect(rows).toEqual(
          expect.arrayContaining([pair(source, target), pair(source, second), pair(other, target)]),
        );
      } finally {
        upTo0032.remove();
        await drop();
      }
    });
  },
);

describe.skipIf(!baseUrl)('マイグレーション 0034（索引に見出しを写す）のデータの移行', () => {
  it('いままでの索引の行を、索引に入れた版の見出しで埋める。見出しのない版の行は空の見出しにする', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0033 = migrationsUpTo(33);
    try {
      await migrate(db, { migrationsFolder: upTo0033.folder });
      const [user] = await sql<{ id: string }[]>`
        insert into users (id, email, handle, display_name)
        values (gen_random_uuid(), 'a@example.com', 'a', 'a') returning id`;
      /** 版を並べたノートを作り、索引には indexed 番の版を入れる。版ごとの見出しは headings（null は見出しを書いていない版） */
      const indexed = async (headings: (object[] | null)[], indexed: number) => {
        const [n] = await sql<{ id: string }[]>`
          insert into notes (id, owner_id, created_by_type, last_edited_by_type, visibility)
          values (gen_random_uuid(), ${user?.id ?? ''}, 'human', 'human', 'public') returning id`;
        for (const [i, h] of headings.entries()) {
          await sql`
            insert into note_revisions (id, note_id, number, title, body, headings, author_id, author_type,
              started_at, ended_at, chars_added, chars_removed, trigger)
            values (gen_random_uuid(), ${n?.id ?? ''}, ${i + 1}, '題', '本文', ${h === null ? null : JSON.stringify(h)}::jsonb,
              ${user?.id ?? ''}, 'human', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0, 0, 'publish')`;
        }
        await sql`
          insert into search_documents (note_id, owner_id, visibility, title, body, tags, revision, updated_at)
          values (${n?.id ?? ''}, ${user?.id ?? ''}, 'public', '題', '本文', '{}', ${indexed}, '2026-01-01T00:00:00Z')`;
        return n?.id ?? '';
      };
      const first = [{ depth: 2, text: '古い節', anchor: '古い節', offset: 0 }];
      const second = [{ depth: 2, text: '新しい節', anchor: '新しい節', offset: 0 }];
      // 索引が前の版のままのノートは、その版の見出しを写す（索引の本文と見出しの版をそろえる）
      const stale = await indexed([first, second], 1);
      const current = await indexed([first, second], 2);
      const withoutHeadings = await indexed([null], 1);

      await migrateToLatest(db);

      const rows = await sql<{ note_id: string; headings: unknown }[]>`
        select note_id, headings from search_documents`;
      const of = (id: string) => rows.find((r) => r.note_id === id)?.headings;
      expect(of(stale)).toEqual(first);
      expect(of(current)).toEqual(second);
      expect(of(withoutHeadings)).toEqual([]);
    } finally {
      upTo0033.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0036（フィードに届いた順の番号）のデータの移行', () => {
  it('いままでの項目に、いままでの並び（公開した時刻、同じなら版の ID）の順で番号を振り、次に足す項目はその後ろの番号にする', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0035 = migrationsUpTo(35);
    try {
      await migrate(db, { migrationsFolder: upTo0035.folder });
      const revision = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
      // 足した順と、いままでの並びの順を変えておく。3 と 5 は同じ時刻
      for (const [n, at] of [
        [3, '2026-12-01T10:00:00+09:00'],
        [1, '2026-12-01T09:00:00+09:00'],
        [5, '2026-12-01T10:00:00+09:00'],
        [2, '2026-12-02T08:00:00+09:00'],
      ] as const) {
        await sql`
          insert into feed_items (revision_id, note_id, kind, author_type, at)
          values (${revision(n)}, gen_random_uuid(), 'new', 'human', ${at})`;
      }

      await migrateToLatest(db);

      const rows = await sql<{ revision_id: string; seq: number }[]>`
        select revision_id, seq::int as seq from feed_items order by seq`;
      expect(rows).toEqual([
        { revision_id: revision(1), seq: 1 },
        { revision_id: revision(3), seq: 2 },
        { revision_id: revision(5), seq: 3 },
        { revision_id: revision(2), seq: 4 },
      ]);
      const [added] = await sql<{ seq: number }[]>`
        insert into feed_items (revision_id, note_id, kind, author_type, at)
        values (${revision(9)}, gen_random_uuid(), 'new', 'human', '2026-11-01T00:00:00Z')
        returning seq::int as seq`;
      expect(added?.seq).toBe(5);
    } finally {
      upTo0035.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0038（添付 PDF の文字の索引）のデータの移行', () => {
  it('読み終えて文字のある PDF の文字を写し、いままでの索引の行に、本文に出てくる順の持ち主の PDF の ID を入れる', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0037 = migrationsUpTo(37);
    try {
      await migrate(db, { migrationsFolder: upTo0037.folder });
      const user = async (handle: string) => {
        const [row] = await sql<{ id: string }[]>`
          insert into users (id, email, handle, display_name)
          values (gen_random_uuid(), ${`${handle}@example.com`}, ${handle}, ${handle}) returning id`;
        return row?.id ?? '';
      };
      const owner = await user('owner');
      const other = await user('other');
      /** ファイルを足す。text は読んだ文字で、undefined はまだ読んでいない、null は読めなかった */
      const file = async (
        uploader: string,
        name: string,
        text: string | null | undefined,
        contentType = 'application/pdf',
      ) => {
        const [row] = await sql<{ id: string }[]>`
          insert into attachments (id, uploader_id, storage_key, filename, content_type, size, sha256,
            pdf_read_at, page_count, extracted_text)
          values (gen_random_uuid(), ${uploader}, 'attachments/x', ${name}, ${contentType}, 1, ${'0'.repeat(64)},
            ${text === undefined ? null : '2026-01-01T00:00:00Z'}, ${typeof text === 'string' ? 1 : null},
            ${text ?? null})
          returning id`;
        return row?.id ?? '';
      };
      const table = await file(owner, '測定表.pdf', 'E-1234 温度が上限を超えた');
      const appendix = await file(owner, '付録.pdf', '校正の手順');
      const imageOnly = await file(owner, 'スキャン.pdf', '\n\n \n\n');
      const pending = await file(owner, '読み取り中.pdf', undefined);
      const unreadable = await file(owner, '壊れた.pdf', null);
      const reused = await file(other, '借りた表.pdf', '借りた表の文字');
      const image = await file(owner, '写真.png', undefined, 'image/png');
      const indexed = async (body: string) => {
        const [row] = await sql<{ note_id: string }[]>`
          insert into search_documents (note_id, owner_id, visibility, title, body, headings, tags, revision, updated_at)
          values (gen_random_uuid(), ${owner}, 'public', '題', ${body}, '[]'::jsonb, '{}', 1, '2026-01-01T00:00:00Z')
          returning note_id`;
        return row?.note_id ?? '';
      };
      const linked = await indexed(
        [
          `[付録](/files/${appendix}/付録.pdf)`,
          `[借りた表](/files/${reused}/借りた表.pdf)`,
          `![写真](/files/${image}/写真.png)`,
          `[測定表](/files/${table.toUpperCase()}/測定表.pdf)`,
          `[読み取り中](/files/${pending}/読み取り中.pdf)`,
          `[付録をもう一度](/files/${appendix}/付録.pdf)`,
        ].join('\n'),
      );
      const plain = await indexed('添付のない本文');

      await migrateToLatest(db);

      const pdfs = await sql<{ attachment_id: string; filename: string; text: string }[]>`
        select attachment_id, filename, text from search_attachments order by filename`;
      expect(pdfs).toEqual(
        [
          { attachment_id: appendix, filename: '付録.pdf', text: '校正の手順' },
          { attachment_id: reused, filename: '借りた表.pdf', text: '借りた表の文字' },
          { attachment_id: table, filename: '測定表.pdf', text: 'E-1234 温度が上限を超えた' },
        ].toSorted((a, b) => (a.filename < b.filename ? -1 : 1)),
      );
      expect([imageOnly, unreadable].some((id) => pdfs.some((p) => p.attachment_id === id))).toBe(
        false,
      );
      const rows = await sql<{ note_id: string; attachment_ids: string[] }[]>`
        select note_id, attachment_ids from search_documents`;
      const of = (id: string) => rows.find((r) => r.note_id === id)?.attachment_ids;
      expect(of(linked)).toEqual([appendix, table, pending]);
      expect(of(plain)).toEqual([]);
    } finally {
      upTo0037.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0042（ノートの通し番号）のデータの移行', () => {
  it('いままでのノートに作った順（作った時刻、同じなら ID）で番号を振り、次に作るノートはその後ろの番号にする', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0041 = migrationsUpTo(41);
    try {
      await migrate(db, { migrationsFolder: upTo0041.folder });
      const [owner] = await sql<{ id: string }[]>`
        insert into users (id, email, handle, display_name)
        values (gen_random_uuid(), 'owner@example.com', 'owner', 'owner') returning id`;
      const note = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
      const insert = (n: number, at: string) => sql`
        insert into notes (id, owner_id, created_by_type, last_edited_by_type, created_at)
        values (${note(n)}, ${owner?.id ?? ''}, 'human', 'human', ${at})`;
      // 足した順（表の並び）と、作った順を変えておく。3 と 5 は同じ時刻
      for (const [n, at] of [
        [3, '2026-12-01T10:00:00+09:00'],
        [1, '2026-12-01T09:00:00+09:00'],
        [5, '2026-12-01T10:00:00+09:00'],
        [2, '2026-12-02T08:00:00+09:00'],
      ] as const) {
        await insert(n, at);
      }

      await migrateToLatest(db);

      const rows = await sql<{ id: string; number: number }[]>`
        select id, number::int as number from notes order by number`;
      expect(rows).toEqual([
        { id: note(1), number: 1 },
        { id: note(3), number: 2 },
        { id: note(5), number: 3 },
        { id: note(2), number: 4 },
      ]);
      await insert(9, '2026-11-01T00:00:00Z');
      const [added] = await sql<{ number: number }[]>`
        select number::int as number from notes where id = ${note(9)}`;
      expect(added?.number).toBe(5);
    } finally {
      upTo0041.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0044（配信の再試行と隔離）のデータの移行', () => {
  it('いままでのイベントに、中核の orderKeyOf と同じ順序の鍵を入れ、まだ試していないものにする', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0043 = migrationsUpTo(43);
    try {
      await migrate(db, { migrationsFolder: upTo0043.folder });
      const insert = (type: string, payload: Record<string, string>) => sql`
        insert into outbox_events (id, type, payload)
        values (gen_random_uuid(), ${type}, ${JSON.stringify(payload)}::text::jsonb)`;
      await insert('note.published', { noteId: 'n-1', revisionId: 'r-1' });
      await insert('note.trashed', { noteId: 'n-1' });
      await insert('comment.posted', { noteId: 'n-1', commentId: 'c-1' });
      await insert('note.liked', { noteId: 'n-1', userId: 'u-1' });
      await insert('attachment.pdf_read', { attachmentId: 'a-1' });

      await migrateToLatest(db);

      const rows = await sql`
        select type, order_key, attempts, next_attempt_at, last_error, quarantined_at
        from outbox_events order by created_at`;
      const untried = {
        attempts: 0,
        next_attempt_at: null,
        last_error: null,
        quarantined_at: null,
      };
      expect(rows.map((row) => ({ ...row }))).toEqual([
        { type: 'note.published', order_key: 'note:n-1', ...untried },
        { type: 'note.trashed', order_key: 'note:n-1', ...untried },
        { type: 'comment.posted', order_key: 'comment:c-1', ...untried },
        { type: 'note.liked', order_key: 'like:n-1:u-1', ...untried },
        { type: 'attachment.content_read', order_key: 'attachment:a-1', ...untried },
      ]);
    } finally {
      upTo0043.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0045（埋め込みの再試行と隔離）のデータの移行', () => {
  /** 0044 までの DB に予約を 1 つと、作り終えた日時が builtAt の世代を入れてから、最新にした予約の行 */
  const migrated = async (builtAt: string | null) => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0044 = migrationsUpTo(44);
    try {
      await migrate(db, { migrationsFolder: upTo0044.folder });
      await sql`
        insert into search_embedding_generations
          (generation, model, model_revision, dimensions, input_format, chunking, built_at)
        values ('g-1', 'model', 'r-1', 512, 1, 1, ${builtAt})`;
      await sql`insert into search_embedding_pending (note_id) values (gen_random_uuid())`;
      await migrateToLatest(db);
      return await sql<Record<string, unknown>[]>`
        select initial, attempts, next_attempt_at, last_error, quarantined_at
        from search_embedding_pending`;
    } finally {
      upTo0044.remove();
      await drop();
    }
  };
  const untried = { attempts: 0, next_attempt_at: null, last_error: null, quarantined_at: null };

  it('作っている途中の世代があれば、いままでの予約を初期構築の対象にする（作り終える前に使い始めない）', async () => {
    expect([...(await migrated(null))]).toEqual([{ initial: true, ...untried }]);
  });

  it('作り終えた世代だけなら、いままでの予約は初期構築の対象にしない', async () => {
    expect([...(await migrated('2026-12-01T10:00:00+09:00'))]).toEqual([
      { initial: false, ...untried },
    ]);
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0052（AI 生成の印）のデータの移行', () => {
  it('AI が作ったノートの下書きとすべての版に印を付け、人が作ったノートには AI が書いた版があっても付けない', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0051 = migrationsUpTo(51);
    try {
      await migrate(db, { migrationsFolder: upTo0051.folder });
      const [user] = await sql<{ id: string }[]>`
        insert into users (id, email, handle, display_name)
        values (gen_random_uuid(), 'a@example.com', 'a', 'a') returning id`;
      const note = async (title: string, createdBy: 'human' | 'agent') => {
        const [n] = await sql<{ id: string }[]>`
          insert into notes (id, owner_id, title, created_by_type, last_edited_by_type)
          values (gen_random_uuid(), ${user?.id ?? ''}, ${title}, ${createdBy}, 'agent') returning id`;
        for (const [i, author] of (['human', 'agent'] as const).entries()) {
          await sql`
            insert into note_revisions (id, note_id, number, title, body, author_id, author_type,
              started_at, ended_at, chars_added, chars_removed, trigger)
            values (gen_random_uuid(), ${n?.id ?? ''}, ${i + 1}, ${title}, '本文', ${user?.id ?? ''}, ${author},
              '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0, 0, 'idle')`;
        }
      };
      await note('AI が作った', 'agent');
      await note('人が作った', 'human');

      await migrateToLatest(db);

      const rows = await sql`
        select n.title, n.ai_generated as draft, array_agg(r.ai_generated order by r.number) as revisions
        from notes n join note_revisions r on r.note_id = n.id group by n.id order by n.title`;
      expect(rows.map((row) => ({ ...row }))).toEqual([
        { title: 'AI が作った', draft: true, revisions: [true, true] },
        { title: '人が作った', draft: false, revisions: [false, false] },
      ]);
    } finally {
      upTo0051.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0057（通知を見た・読んだ日時）のデータの移行', () => {
  it('前からある通知は、メールを送ったかによらず、見て読んだことにする（ベルに過去の分の数を出さない）', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0056 = migrationsUpTo(56);
    try {
      await migrate(db, { migrationsFolder: upTo0056.folder });
      for (const outcome of ['sent', null]) {
        await sql`
          insert into notifications (id, key, recipient_id, kind, note_id, actor_id, outcome, finished_at)
          values (gen_random_uuid(), ${`like:${outcome}`}, gen_random_uuid(), 'like', gen_random_uuid(),
            gen_random_uuid(), ${outcome}, ${outcome === null ? null : '2026-01-01T00:00:00Z'})`;
      }

      await migrateToLatest(db);

      const rows = await sql`
        select seen_at is not null as seen, read_at is not null as read from notifications`;
      expect(rows.map((row) => ({ ...row }))).toEqual([
        { seen: true, read: true },
        { seen: true, read: true },
      ]);
    } finally {
      upTo0056.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0066（HTML の中の画面の文言）のデータの移行', () => {
  it('公開した版とコメントの HTML から変換が足した文言を外し、書いた文章は変えない', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0065 = migrationsUpTo(65);
    const before =
      '<h2 id="a">概要<a href="#a" class="heading-anchor" aria-label="「概要」へのリンク"><svg></svg></a></h2>' +
      '<button type="button" class="code-copy">コピー</button>' +
      '<button type="button" class="diagram-copy" data-copy="image">画像をコピー</button>' +
      '<button type="button" class="diagram-copy" data-copy="source">ソースをコピー</button>' +
      '<p class="mermaid-error" role="note">図を表示できませんでした（2 行目）</p>' +
      '<p class="mermaid-error" role="note">図を表示できませんでした</p>' +
      '<span class="katex-error" title="マクロを定義する命令（\\def・\\newcommand など）は使えません" style="x">' +
      '<details><summary>詳細</summary><div class="details-content"></div></details><summary>詳細な手順</summary>' +
      '<a title="<summary>詳細</summary><img src=x>">x</a><p>「コピー」へのリンク &#x3C;summary>詳細</p>';
    const after =
      '<h2 id="a">概要<a href="#a" class="heading-anchor" aria-label="概要"><svg></svg></a></h2>' +
      '<button type="button" class="code-copy"></button>' +
      '<button type="button" class="diagram-copy" data-copy="image"></button>' +
      '<button type="button" class="diagram-copy" data-copy="source"></button>' +
      '<p class="mermaid-error" role="note" data-line="2"></p>' +
      '<p class="mermaid-error" role="note"></p>' +
      '<span class="katex-error math-macro" style="x">' +
      '<details><summary class="details-untitled"></summary><div class="details-content"></div></details><summary>詳細な手順</summary>' +
      '<a title="<summary>詳細</summary><img src=x>">x</a><p>「コピー」へのリンク &#x3C;summary>詳細</p>';
    try {
      await migrate(db, { migrationsFolder: upTo0065.folder });
      const [user] = await sql<{ id: string }[]>`
        insert into users (id, email, handle, display_name)
        values (gen_random_uuid(), 'a@example.com', 'a', 'a') returning id`;
      const [note] = await sql<{ id: string }[]>`
        insert into notes (id, owner_id, title, created_by_type, last_edited_by_type)
        values (gen_random_uuid(), ${user?.id ?? ''}, '', 'human', 'human') returning id`;
      for (const [number, html] of [before, null].entries()) {
        await sql`
          insert into note_revisions (id, note_id, number, title, body, rendered_html, author_id,
            author_type, started_at, ended_at, chars_added, chars_removed, trigger)
          values (gen_random_uuid(), ${note?.id ?? ''}, ${number + 1}, '', '', ${html}, ${user?.id ?? ''},
            'human', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0, 0, 'idle')`;
      }
      await sql`
        insert into comments (id, note_id, author_id, author_type, body, html)
        values (gen_random_uuid(), ${note?.id ?? ''}, ${user?.id ?? ''}, 'human', '', ${before})`;

      await migrateToLatest(db);

      const revisions = await sql`select rendered_html from note_revisions order by number`;
      expect(revisions.map((row) => row.rendered_html)).toEqual([after, null]);
      expect((await sql`select html from comments`).map((row) => row.html)).toEqual([after]);
    } finally {
      upTo0065.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0072（使われない添付の削除）のデータの移行', () => {
  it('いままでの版の本文が使うファイルを、中核の attachmentIdsIn と同じ取り出し方で版ごとに写す', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0071 = migrationsUpTo(71);
    const [a, b] = ['0190a000-0000-7000-8000-00000000000a', '0190a000-0000-7000-8000-00000000000b'];
    try {
      await migrate(db, { migrationsFolder: upTo0071.folder });
      const [user] = await sql<{ id: string }[]>`
        insert into users (id, email, handle, display_name)
        values (gen_random_uuid(), 'a@example.com', 'a', 'A') returning id`;
      const [note] = await sql<{ id: string }[]>`
        insert into notes (id, owner_id, title, body, created_by_type, last_edited_by_type)
        values (gen_random_uuid(), ${user?.id ?? ''}, '題', '', 'human', 'human') returning id`;
      const bodies = [
        `![図](/files/${a}/a.png) ![図](/files/${a}/a.png)\n[資料](/files/${b.toUpperCase()}/b.pdf)`,
        `/files/${a} だけで、URL の形でない`,
        `[資料](/files/${b}/b.pdf)`,
      ];
      for (const [i, body] of bodies.entries()) {
        await sql`
          insert into note_revisions (id, note_id, number, title, body, author_id, author_type,
            started_at, ended_at, chars_added, chars_removed, trigger)
          values (gen_random_uuid(), ${note?.id ?? ''}, ${i + 1}, '題', ${body}, ${user?.id ?? ''}, 'human',
            '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0, 0, 'idle')`;
      }

      await migrateToLatest(db);

      const rows = await sql`
        select r.number, x.attachment_id from revision_attachments x
        join note_revisions r on r.id = x.revision_id order by 1, 2`;
      expect(rows.map((row) => ({ ...row }))).toEqual([
        { number: 1, attachment_id: a },
        { number: 1, attachment_id: b },
        { number: 3, attachment_id: b },
      ]);
    } finally {
      upTo0071.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0074（添付ファイルの中身）のデータの移行', () => {
  it('いままでの索引の行に、中身を読む種類すべての、持ち主の添付ファイルの ID を、本文に出てくる順に入れ直す', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0073 = migrationsUpTo(73);
    try {
      await migrate(db, { migrationsFolder: upTo0073.folder });
      const user = async (handle: string) => {
        const [row] = await sql<{ id: string }[]>`
          insert into users (id, email, handle, display_name)
          values (gen_random_uuid(), ${`${handle}@example.com`}, ${handle}, ${handle}) returning id`;
        return row?.id ?? '';
      };
      const [owner, other] = [await user('owner'), await user('other')];
      const file = async (contentType: string, uploader = owner) => {
        const [row] = await sql<{ id: string }[]>`
          insert into attachments (id, uploader_id, storage_key, filename, content_type, size, sha256)
          values (gen_random_uuid(), ${uploader}, 'attachments/x', 'x', ${contentType}, 1, ${'0'.repeat(64)})
          returning id`;
        return row?.id ?? '';
      };
      const office = 'application/vnd.openxmlformats-officedocument';
      const readable = [
        await file(`${office}.wordprocessingml.document`),
        await file('text/plain'),
        await file('application/pdf'),
        await file('text/html'),
        await file(`${office}.presentationml.presentation`),
      ];
      const others = [
        await file('image/png'),
        await file('application/msword'),
        await file(`${office}.spreadsheetml.sheet`),
        await file('text/plain', other),
      ];
      const body = [...others, ...readable, ...readable.slice(0, 1)]
        .map((id) => `[資料](/files/${id.toUpperCase()}/x)`)
        .join('\n');
      await sql`
        insert into search_documents (note_id, owner_id, visibility, title, body, headings, tags, revision,
          updated_at, pdf_ids)
        values (gen_random_uuid(), ${owner}, 'public', '題', ${body}, '[]'::jsonb, '{}', 1,
            '2026-01-01T00:00:00Z', ${[readable[2] ?? '']}),
          (gen_random_uuid(), ${owner}, 'public', '題', '添付のない本文', '[]'::jsonb, '{}', 2,
            '2026-01-01T00:00:00Z', '{}')`;

      await migrateToLatest(db);

      const rows = await sql`select attachment_ids from search_documents order by revision`;
      expect(rows.map((row) => row.attachment_ids)).toEqual([readable, []]);
    } finally {
      upTo0073.remove();
      await drop();
    }
  });

  it('文字のない PDF（ページの区切りの改行だけを持つ）の文字を空にし、文字のある PDF は変えない', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0073 = migrationsUpTo(73);
    try {
      await migrate(db, { migrationsFolder: upTo0073.folder });
      const [owner] = await sql<{ id: string }[]>`
        insert into users (id, email, handle, display_name)
        values (gen_random_uuid(), 'a@example.com', 'a', 'A') returning id`;
      for (const [pages, text] of [
        [1, ''],
        [3, '\n\n\n\n'],
        [4, '\n\n本文\n\n\n\n'],
      ] as const) {
        await sql`
          insert into attachments (id, uploader_id, storage_key, filename, content_type, size, sha256,
            pdf_read_at, page_count, extracted_text)
          values (gen_random_uuid(), ${owner?.id ?? ''}, 'attachments/x', 'x.pdf', 'application/pdf', 1,
            ${'0'.repeat(64)}, '2026-01-01T00:00:00Z', ${pages}, ${text})`;
      }

      await migrateToLatest(db);

      const rows = await sql`select extracted_text from attachments order by page_count`;
      expect(rows.map((row) => row.extracted_text)).toEqual(['', '', '\n\n本文\n\n\n\n']);
    } finally {
      upTo0073.remove();
      await drop();
    }
  });

  it('PDF を読んだ結果と索引の ID を残し、イベントを新しい名前にし、古い名前の定期実行だけを消す', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0073 = migrationsUpTo(73);
    try {
      await migrate(db, { migrationsFolder: upTo0073.folder });
      const [owner] = await sql<{ id: string }[]>`
        insert into users (id, email, handle, display_name)
        values (gen_random_uuid(), 'a@example.com', 'a', 'A') returning id`;
      const [doc] = await sql<{ id: string }[]>`
        insert into attachments (id, uploader_id, storage_key, filename, content_type, size, sha256,
          pdf_read_at, page_count, extracted_text)
        values (gen_random_uuid(), ${owner?.id ?? ''}, 'attachments/x', '測定表.pdf', 'application/pdf', 1,
          ${'0'.repeat(64)}, '2026-01-01T00:00:00Z', 2, 'E-1234') returning id`;
      await sql`
        insert into search_documents (note_id, owner_id, visibility, title, body, headings, tags, revision,
          updated_at, pdf_ids)
        values (gen_random_uuid(), ${owner?.id ?? ''}, 'public', '題',
          ${`[測定表](/files/${doc?.id}/x.pdf)`}, '[]'::jsonb, '{}', 1, '2026-01-01T00:00:00Z', ${[doc?.id ?? '']})`;
      await sql`
        insert into outbox_events (id, type, payload, order_key)
        values (gen_random_uuid(), 'attachment.pdf_read', '{"attachmentId":"a-1"}'::jsonb, 'attachment:a-1')`;
      // ジョブ処理が作る表の、ここで使う列だけ
      await sql`create schema pgboss`;
      await sql`create table pgboss.schedule (name text primary key)`;
      await sql`insert into pgboss.schedule values ('attachments.read-pdfs'), ('storage.cleanup')`;

      await migrateToLatest(db);

      const read = await sql`
        select content_read_at::text, page_count, extracted_text from attachments`;
      expect(read.map((row) => ({ ...row }))).toEqual([
        {
          content_read_at: expect.stringContaining('2026-01-01'),
          page_count: 2,
          extracted_text: 'E-1234',
        },
      ]);
      expect((await sql`select attachment_ids from search_documents`)[0]?.attachment_ids).toEqual([
        doc?.id,
      ]);
      expect((await sql`select type from outbox_events`)[0]?.type).toBe('attachment.content_read');
      expect((await sql`select name from pgboss.schedule`).map((row) => row.name)).toEqual([
        'storage.cleanup',
      ]);
    } finally {
      upTo0073.remove();
      await drop();
    }
  });
});

/** 番号 last まで当てた DB で before を実行し、残りを当てたあとに after を実行する */
async function acrossMigration(
  last: number,
  before: (sql: TestDatabase['sql'], userId: string) => Promise<void>,
  after: (sql: TestDatabase['sql']) => Promise<void>,
) {
  const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
  const upToLast = migrationsUpTo(last);
  try {
    await migrate(db, { migrationsFolder: upToLast.folder });
    const [user] = await sql<{ id: string }[]>`
      insert into users (id, email, handle, display_name)
      values (gen_random_uuid(), 'a@example.com', 'a', 'A') returning id`;
    await before(sql, user?.id ?? '');
    await migrateToLatest(db);
    await after(sql);
  } finally {
    upToLast.remove();
    await drop();
  }
}

/** ノートを 1 件入れて、ID を返す */
async function insertNote(
  sql: TestDatabase['sql'],
  userId: string,
  { title = '題', body = '', visibility = 'public' } = {},
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into notes (id, owner_id, title, body, visibility, created_by_type, last_edited_by_type)
    values (gen_random_uuid(), ${userId}, ${title}, ${body}, ${visibility}, 'human', 'human') returning id`;
  return row?.id ?? '';
}

/** 版を 1 つ入れて、ID を返す。shared ならほかの人に見せた版にする */
async function insertRevision(
  sql: TestDatabase['sql'],
  userId: string,
  noteId: string,
  {
    number = 1,
    body = '',
    html = null as string | null,
    headings = null as { text: string; offset: number }[] | null,
    shared = false,
  } = {},
): Promise<string> {
  const chars = shared ? 0 : null;
  const [row] = await sql<{ id: string }[]>`
    insert into note_revisions (id, note_id, number, title, body, rendered_html, headings, author_id, author_type,
      started_at, ended_at, chars_added, chars_removed, trigger, shared_chars_added, shared_chars_removed)
    values (gen_random_uuid(), ${noteId}, ${number}, '題', ${body}, ${html},
      ${headings === null ? null : JSON.stringify(headings)}::text::jsonb, ${userId}, 'human',
      '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0, 0, 'publish', ${chars}, ${chars}) returning id`;
  return row?.id ?? '';
}

describe.skipIf(!baseUrl)('マイグレーション 0080 のデータの移行', () => {
  /** 見出しの位置から後ろの本文。位置が合っていれば見出しの行から始まる */
  const sectionsOf = (row: { body: string; headings: { offset: number }[] } | undefined) =>
    row?.headings.map(({ offset }) => row.body.slice(offset, offset + 6));

  it('前にほかの人に見せたノートに初めて見せた日時を、公開したノートに初めて公開した日時を入れる。どちらもないノートには入れない', async () => {
    const at = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
    await acrossMigration(
      79,
      async (sql, userId) => {
        const note = async (
          title: string,
          {
            visibility = 'public',
            shared = false,
            published = true,
            changes = [] as [kind: string, at: string][],
          },
        ) => {
          const id = await insertNote(sql, userId, { title, visibility });
          const revisionId = await insertRevision(sql, userId, id, { shared });
          await sql`
            update notes set published_at = ${at(20)}, published_revision_id = ${published ? revisionId : null}
            where id = ${id}`;
          for (const [kind, changedAt] of changes) {
            await sql`insert into note_changes (note_id, kind, at) values (${id}, ${kind}, ${changedAt})`;
          }
        };
        const republished: [string, string][] = [
          ['status', at(1)],
          ['publish', at(3)],
          ['publish', at(2)],
          ['publish', at(20)],
        ];
        await note('1 公開し直した公開ノート', { shared: true, changes: republished });
        await note('2 見せてから非公開にした', {
          visibility: 'private',
          shared: true,
          changes: republished,
        });
        await note('3 非公開のまま公開した', { visibility: 'private', changes: republished });
        await note('4 公開の記録がない公開ノート', { shared: true });
        await note('5 公開していない', { published: false });
      },
      async (sql) => {
        const rows =
          await sql`select title, first_shared_at, first_published_at from notes order by title`;
        expect(
          rows.map((row) => [
            row.title,
            row.first_shared_at && new Date(row.first_shared_at).toISOString(),
            row.first_published_at && new Date(row.first_published_at).toISOString(),
          ]),
        ).toEqual([
          ['1 公開し直した公開ノート', at(2), at(2)],
          ['2 見せてから非公開にした', at(2), at(2)],
          ['3 非公開のまま公開した', null, at(2)],
          ['4 公開の記録がない公開ノート', at(20), at(20)],
          ['5 公開していない', null, null],
        ]);
      },
    );
  });

  it('保存済みの本文の改行を LF にそろえ、見出しの位置を合わせる。HTML とコメントの引用は変えない', async () => {
    const crlf = '😀 書き出し\r\n\r\n# 一つ目\r\n本文\r# 二つ目\r\n\r\n終わり';
    const lf = '😀 書き出し\n\n# 一つ目\n本文\n# 二つ目\n\n終わり';
    const headings = [
      { text: '一つ目', offset: crlf.indexOf('# 一') },
      { text: '二つ目', offset: crlf.indexOf('# 二') },
    ];
    await acrossMigration(
      79,
      async (sql, userId) => {
        const noteId = await insertNote(sql, userId, { body: crlf });
        await insertRevision(sql, userId, noteId, {
          body: crlf,
          html: '<p>行\r\n行</p>',
          headings,
        });
        await insertRevision(sql, userId, noteId, { number: 2, body: 'まだ\r\n公開していない' });
        await insertRevision(sql, userId, noteId, { number: 3, body: lf, headings: [] });
        await sql`
          insert into comments (id, note_id, author_id, author_type, body, html,
            quote_exact, quote_prefix, quote_suffix, quote_revision)
          values (gen_random_uuid(), ${noteId}, ${userId}, 'human', ${'一行目\r\n二行目'}, '<p>一行目</p>',
            '本文', '一つ目', '二つ目', 1)`;
        await sql`
          insert into search_documents (note_id, owner_id, visibility, title, body, headings, tags, revision,
            updated_at, attachment_ids)
          values (${noteId}, ${userId}, 'public', '題', ${crlf}, ${JSON.stringify(headings)}::text::jsonb, '{}', 1,
            '2026-01-01T00:00:00Z', '{}')`;
      },
      async (sql) => {
        const [note] = await sql`select body from notes`;
        expect(note?.body).toBe(lf);
        const revisions = await sql<
          {
            body: string;
            rendered_html: string | null;
            headings: { text: string; offset: number }[];
          }[]
        >`select body, rendered_html, headings from note_revisions order by number`;
        expect(revisions.map((row) => row.body)).toEqual([lf, 'まだ\n公開していない', lf]);
        expect(sectionsOf(revisions[0])).toEqual(['# 一つ目\n', '# 二つ目\n']);
        expect(revisions[0]?.headings.map((heading) => heading.text)).toEqual(['一つ目', '二つ目']);
        expect(revisions.map((row) => row.headings).slice(1)).toEqual([null, []]);
        expect(revisions[0]?.rendered_html).toBe('<p>行\r\n行</p>');
        const [comment] =
          await sql`select body, html, quote_exact, quote_prefix, quote_suffix from comments`;
        expect({ ...comment }).toEqual({
          body: '一行目\n二行目',
          html: '<p>一行目</p>',
          quote_exact: '本文',
          quote_prefix: '一つ目',
          quote_suffix: '二つ目',
        });
        const [indexed] = await sql<
          { body: string; headings: { text: string; offset: number }[] }[]
        >`select body, headings from search_documents`;
        expect(indexed?.body).toBe(lf);
        expect(sectionsOf(indexed)).toEqual(['# 一つ目\n', '# 二つ目\n']);
      },
    );
  });

  it('索引の題・本文・添付ファイルの文字を NFC にそろえ、見出しの位置を合わせ、変わったものだけ埋め込みを作り直させる', async () => {
    // 2 つ目の見出しの前に、分けて書いた濁点と、そろえると UTF-16 の長さが変わる文字（U+2F81A）と、変わらない絵文字を置く
    const nfd = `${'ガイド'.normalize('NFD')}😀\u{2f81a}\n# 一つ目\n${'パズル'.normalize('NFD')}\n# 二つ目\n`;
    const nfc = nfd.normalize('NFC');
    const headings = ['# 一', '# 二'].map((mark) => ({ text: mark, offset: nfd.indexOf(mark) }));
    const vector = `[${[1, ...Array(511).fill(0)].join(',')}]`;
    const [splitId, composedId] = [
      '0190a000-0000-7000-8000-00000000000a',
      '0190a000-0000-7000-8000-00000000000b',
    ];
    await acrossMigration(
      79,
      async (sql, userId) => {
        await sql`
          insert into search_embedding_generations (generation, model, model_revision, dimensions, input_format, chunking)
          values ('g', 'm', '1', 512, 1, 1)`;
        for (const [id, title, body, marks] of [
          [splitId, 'ガイド'.normalize('NFD'), nfd, headings],
          [composedId, 'ガイド', 'そろった本文', []],
        ] as const) {
          await sql`
            insert into search_documents (note_id, owner_id, visibility, title, body, headings, tags, revision,
              updated_at, attachment_ids)
            values (${id}, ${userId}, 'public', ${title}, ${body}, ${JSON.stringify(marks)}::text::jsonb, '{}', 1,
              '2026-01-01T00:00:00Z', '{}')`;
          await sql`
            insert into search_embedding_chunks (note_id, generation, idx, revision, start, "end", embedding)
            values (${id}, 'g', 0, 1, 0, 3, ${vector}::vector), (${id}, 'g', 1, 1, 3, 6, ${vector}::vector)`;
          await sql`
            insert into search_attachments (attachment_id, filename, text) values (${id}, 'x.pdf', ${title})`;
          await sql`
            insert into search_attachment_embeddings (attachment_id, generation, embedded_at)
            values (${id}, 'g', '2026-01-01T00:00:00Z')`;
          await sql`
            insert into search_attachment_chunks (attachment_id, generation, idx, text, embedding)
            values (${id}, 'g', 0, ${title}, ${vector}::vector)`;
        }
        // 続けて失敗して隔離した予約。文字が変わるので、初めから試し直す
        await sql`
          insert into search_embedding_pending (note_id, attempts, last_error, quarantined_at)
          values (${splitId}, 10, 'Error', '2026-01-01T00:00:00Z')`;
      },
      async (sql) => {
        const documents = await sql<
          { title: string; body: string; headings: { text: string; offset: number }[] }[]
        >`select title, body, headings from search_documents order by note_id`;
        expect(documents.map(({ title, body }) => ({ title, body }))).toEqual([
          { title: 'ガイド', body: nfc },
          { title: 'ガイド', body: 'そろった本文' },
        ]);
        expect(sectionsOf(documents[0])).toEqual(['# 一つ目\n', '# 二つ目\n']);
        const files = await sql`select text from search_attachments order by attachment_id`;
        expect(files.map((row) => row.text)).toEqual(['ガイド', 'ガイド']);
        expect(
          (await sql`select distinct note_id from search_embedding_chunks`).map((r) => r.note_id),
        ).toEqual([composedId]);
        expect(
          (await sql`select attachment_id from search_attachment_embeddings`).map(
            (r) => r.attachment_id,
          ),
        ).toEqual([composedId]);
        const pending = await sql`
          select note_id, attempts, last_error, quarantined_at from search_embedding_pending`;
        expect(pending.map((row) => ({ ...row }))).toEqual([
          { note_id: splitId, attempts: 0, last_error: null, quarantined_at: null },
        ]);
      },
    );
  });

  it('言い換えの辞書と、利用の記録の探した言葉を、いまの API が受け取る形（NFC）にそろえる', async () => {
    const nfd = 'データベース'.normalize('NFD');
    await acrossMigration(
      79,
      async (sql) => {
        await sql`
          insert into site_settings (default_editor_mode, search_paraphrases, updated_at)
          values ('source', ${JSON.stringify([
            [nfd, 'DB'],
            ['"稟議"', '決裁'],
          ])}::text::jsonb, '2026-01-01T00:00:00Z')`;
        for (const [day, kind, detail] of [
          ['2026-01-01', 'search', { q: nfd, place: 'page', results: 0 }],
          ['2026-01-02', 'search', { q: 'そろった言葉', place: 'page', results: 3 }],
          ['2026-01-03', 'note_open', { from: 'home' }],
        ] as const) {
          await sql`
            insert into usage_events (id, channel, kind, day, detail)
            values (gen_random_uuid(), 'web', ${kind}, ${day}, ${JSON.stringify(detail)}::text::jsonb)`;
        }
      },
      async (sql) => {
        const [settings] = await sql`
          select default_editor_mode, search_paraphrases from site_settings`;
        expect({ ...settings }).toEqual({
          default_editor_mode: 'source',
          search_paraphrases: [
            ['データベース', 'DB'],
            ['"稟議"', '決裁'],
          ],
        });
        const events = await sql`select detail from usage_events order by day`;
        expect(events.map((row) => row.detail)).toEqual([
          { q: 'データベース', place: 'page', results: 0 },
          { q: 'そろった言葉', place: 'page', results: 3 },
          { from: 'home' },
        ]);
      },
    );
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0084（タグの表記）のデータの移行', () => {
  it('前から付いているタグとフォローは、そろえてあった小文字の表記のまま残り、鍵でも引ける', async () => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const upTo0083 = migrationsUpTo(83);
    try {
      await migrate(db, { migrationsFolder: upTo0083.folder });
      const [user] = await sql<{ id: string }[]>`
        insert into users (id, email, handle, display_name)
        values (gen_random_uuid(), 'a@example.com', 'a', 'A') returning id`;
      const insertNote = async (title: string, tags: string[]) => {
        const [note] = await sql<{ id: string }[]>`
          insert into notes (id, owner_id, title, tags, created_by_type, last_edited_by_type)
          values (gen_random_uuid(), ${user?.id ?? ''}, ${title}, ${tags}, 'human', 'human') returning id`;
        return note?.id ?? '';
      };
      const published = await insertNote('公開済み', ['llm', '設計']);
      await insertNote('タグのない下書き', []);
      for (const name of ['llm', '設計']) {
        await sql`
          with tag as (insert into tags (id, name) values (gen_random_uuid(), ${name}) returning id)
          insert into note_tags (note_id, tag_id) select ${published}, id from tag`;
      }
      await sql`
        insert into search_documents (note_id, owner_id, visibility, title, body, headings, tags, revision,
          updated_at, attachment_ids)
        values (${published}, ${user?.id ?? ''}, 'public', '公開済み', '', '[]'::jsonb, ${['llm', '設計']}, 1,
          '2026-01-01T00:00:00Z', '{}')`;
      await sql`
        insert into tag_follows (user_id, tag, muted)
        values (${user?.id ?? ''}, 'llm', false), (${user?.id ?? ''}, '日報', true)`;

      await migrateToLatest(db);

      const rowsOf = async (rows: Promise<Iterable<object>>) =>
        [...(await rows)].map((row) => ({ ...row }));
      expect(await rowsOf(sql`select title, tags, tag_keys from notes order by title`)).toEqual([
        { title: 'タグのない下書き', tags: [], tag_keys: [] },
        { title: '公開済み', tags: ['llm', '設計'], tag_keys: ['llm', '設計'] },
      ]);
      expect(
        await rowsOf(
          sql`select t.key, nt.name from note_tags nt join tags t on t.id = nt.tag_id order by t.key collate "C"`,
        ),
      ).toEqual([
        { key: 'llm', name: 'llm' },
        { key: '設計', name: '設計' },
      ]);
      expect(await rowsOf(sql`select tag_keys from search_documents`)).toEqual([
        { tag_keys: ['llm', '設計'] },
      ]);
      expect(
        await rowsOf(sql`select tag, name, muted from tag_follows order by tag collate "C"`),
      ).toEqual([
        { tag: 'llm', name: 'llm', muted: false },
        { tag: '日報', name: '日報', muted: true },
      ]);
    } finally {
      upTo0083.remove();
      await drop();
    }
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0085（画面で読んだノート）のデータの移行', () => {
  it('画面で読んだ記録のあるノートを、人とノートごとに 1 つの既読にする。トークンでの取得だけのノートは未読のまま', async () => {
    const [bob, carol, owner] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const [read, byToken] = [crypto.randomUUID(), crypto.randomUUID()];
    await acrossMigration(
      84,
      async (sql) => {
        for (const [noteId, viewerId, day, channel] of [
          [read, bob, '2026-01-03', 'web'],
          [read, bob, '2026-01-02', 'web'],
          [read, bob, '2026-01-01', 'api'],
          [read, carol, '2026-01-04', 'web'],
          [byToken, bob, '2026-01-01', 'mcp'],
        ] as const) {
          await sql`
            insert into note_views (note_id, owner_id, viewer_id, day, channel, token_id, created_at)
            values (${noteId}, ${owner}, ${viewerId}, ${day}, ${channel},
              ${channel === 'web' ? null : crypto.randomUUID()}, ${`${day}T00:00:00Z`})`;
        }
      },
      async (sql) => {
        const rows = await sql<{ user_id: string; note_id: string }[]>`
          select user_id, note_id from note_reads`;
        const pairs = rows.map((row) => [row.user_id, row.note_id].join());
        expect(pairs.toSorted()).toEqual([`${bob},${read}`, `${carol},${read}`].toSorted());
      },
    );
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0089（添付を書き入れた人）のデータの移行', () => {
  it('下書き・公開中の版・過去の版が使うファイルを、どれもノートの持ち主が書き入れたものにし、同じファイルは 1 つにまとめる', async () => {
    const [noteId, revisionId] = [crypto.randomUUID(), crypto.randomUUID()];
    const [everywhere, onlyDraft, onlyPast] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];
    let ownerId = '';
    await acrossMigration(
      88,
      async (sql, userId) => {
        ownerId = userId;
        await sql`
          insert into notes (id, owner_id, title, created_by_type, last_edited_by_type)
          values (${noteId}, ${userId}, '題', 'human', 'human')`;
        await sql`
          insert into note_revisions (id, note_id, number, title, body, author_id, author_type,
            started_at, ended_at, chars_added, chars_removed, trigger)
          values (${revisionId}, ${noteId}, 1, '題', '', ${userId}, 'human',
            '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0, 0, 'interrupted')`;
        await sql`
          insert into note_attachments (note_id, attachment_id, used_in)
          values (${noteId}, ${everywhere}, 'draft'), (${noteId}, ${everywhere}, 'published'),
            (${noteId}, ${onlyDraft}, 'draft')`;
        await sql`
          insert into revision_attachments (revision_id, attachment_id)
          values (${revisionId}, ${everywhere}), (${revisionId}, ${onlyPast})`;
      },
      async (sql) => {
        const rows = await sql<{ note_id: string; attachment_id: string; writer_id: string }[]>`
          select note_id, attachment_id, writer_id from note_attachment_writers`;
        const written = rows.map((row) => [row.note_id, row.attachment_id, row.writer_id].join());
        expect(written.toSorted()).toEqual(
          [everywhere, onlyDraft, onlyPast].map((id) => [noteId, id, ownerId].join()).toSorted(),
        );
      },
    );
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0109（公開ノートとして流したか）のデータの移行', () => {
  it('ほかの人に見せた版の、項目とまだ配っていない公開のイベントだけを、公開ノートのものとする', async () => {
    let expected: [string, boolean][] = [];
    await acrossMigration(
      108,
      async (sql, userId) => {
        const noteId = await insertNote(sql, userId);
        const shown = await insertRevision(sql, userId, noteId, { shared: true });
        const hidden = await insertRevision(sql, userId, noteId, { number: 2 });
        for (const id of [shown, hidden]) {
          await sql`
            insert into feed_items (revision_id, note_id, kind, author_type, at)
            values (${id}, ${noteId}, 'new', 'human', '2026-01-01T00:00:00Z')`;
          await sql`
            insert into outbox_events (id, type, payload, order_key)
            values (${id}, 'note.published', ${JSON.stringify({ noteId, revisionId: id })}::text::jsonb, ${noteId})`;
        }
        expected = [
          [shown, true],
          [hidden, false],
        ];
      },
      async (sql) => {
        const rows = await sql<{ revision_id: string; shared: boolean }[]>`
          select revision_id, shared from feed_items order by seq`;
        expect(rows.map((row) => [row.revision_id, row.shared])).toEqual(expected);
        const events = await sql<{ id: string; shared: boolean }[]>`
          select id, (payload->>'shared')::boolean as shared from outbox_events`;
        expect(new Map(events.map((row) => [row.id, row.shared]))).toEqual(new Map(expected));
      },
    );
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0125（索引に AI 生成の印を写す）のデータの移行', () => {
  it('索引に入れた版の印を写し、まだ公開していない下書きの印は写さない', async () => {
    await acrossMigration(
      124,
      async (sql, owner) => {
        for (const [title, published, draft] of [
          ['AI が書いた', true, true],
          ['下書きだけ AI', false, true],
          ['人が書いた', false, false],
        ] as const) {
          const id = crypto.randomUUID();
          await sql`
            insert into notes (id, owner_id, title, ai_generated, created_by_type, last_edited_by_type)
            values (${id}, ${owner}, ${title}, ${draft}, 'human', 'human')`;
          await sql`
            insert into note_revisions (id, note_id, number, title, body, ai_generated, author_id, author_type, trigger,
              chars_added, chars_removed, started_at, ended_at)
            values (${crypto.randomUUID()}, ${id}, 1, ${title}, '', ${published}, ${owner}, 'human', 'publish',
              0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`;
          await sql`
            insert into search_documents (note_id, owner_id, visibility, title, body, headings, tag_keys, revision,
              updated_at, attachment_ids)
            values (${id}, ${owner}, 'public', ${title}, '', '[]'::jsonb, '{}', 1, '2026-01-01T00:00:00Z', '{}')`;
        }
      },
      async (sql) => {
        const rows = await sql`select title, ai_generated from search_documents`;
        expect(new Map(rows.map((row) => [row.title, row.ai_generated]))).toEqual(
          new Map([
            ['AI が書いた', true],
            ['下書きだけ AI', false],
            ['人が書いた', false],
          ]),
        );
      },
    );
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0112（索引に古いかを写す）のデータの移行', () => {
  it('前から「この情報は古い」としてあるノートの索引の行だけに、印を付ける', async () => {
    await acrossMigration(
      111,
      async (sql, owner) => {
        for (const [title, status] of [
          ['旧手順', 'outdated'],
          ['現行の手順', 'normal'],
        ] as const) {
          const id = crypto.randomUUID();
          await sql`
            insert into notes (id, owner_id, title, status, created_by_type, last_edited_by_type)
            values (${id}, ${owner}, ${title}, ${status}, 'human', 'human')`;
          await sql`
            insert into search_documents (note_id, owner_id, visibility, title, body, headings, tag_keys, revision,
              updated_at, attachment_ids)
            values (${id}, ${owner}, 'public', ${title}, '', '[]'::jsonb, '{}', 1, '2026-01-01T00:00:00Z', '{}')`;
        }
      },
      async (sql) => {
        const rows = await sql`select title, outdated from search_documents order by title`;
        expect(new Map(rows.map((row) => [row.title, row.outdated]))).toEqual(
          new Map([
            ['旧手順', true],
            ['現行の手順', false],
          ]),
        );
      },
    );
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0134（索引にエラーコードを写す）のデータの移行', () => {
  it('いままでの索引の行に、題と本文のエラーコードを、大文字で重ねずに入れる。識別子の途中には見つけない。記号の間にあるものも落とさない', async () => {
    const long = '9'.repeat(64);
    await acrossMigration(
      133,
      async (sql, owner) => {
        for (const [title, body] of [
          [
            'Err_42 の対処',
            `err_42 と ERR_43。\nERR_42A XERR_44 a.ERR_45 ERR_46.1 ERR_${long} ERR_${long}9`,
          ],
          [
            '記号の間',
            '`<!--` で始める。ERR_1 が出たら `-->` で閉じる。条件[1](ERR_2 が出たとき)\n<!-- ERR_3 -->',
          ],
          ['コードなし', '本文'],
        ] as const) {
          await sql`
            insert into search_documents (note_id, owner_id, visibility, title, body, headings, tag_keys, revision,
              updated_at, attachment_ids)
            values (${crypto.randomUUID()}, ${owner}, 'public', ${title}, ${body}, '[]'::jsonb, '{}', 1,
              '2026-01-01T00:00:00Z', '{}')`;
        }
      },
      async (sql) => {
        const rows = await sql<
          { title: string; error_codes: string[] }[]
        >`select title, error_codes from search_documents`;
        expect(new Map(rows.map((row) => [row.title, row.error_codes.toSorted()]))).toEqual(
          new Map([
            ['Err_42 の対処', ['ERR_42', 'ERR_43', `ERR_${long}`]],
            ['記号の間', ['ERR_1', 'ERR_2', 'ERR_3']],
            ['コードなし', []],
          ]),
        );
      },
    );
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0126（メールアドレスの公開範囲）', () => {
  it.each([true, false])('既存環境では公開を維持する。設定の保存済み = %s', async (saved) => {
    const { db, sql, drop } = await createEmptyTestDatabase(baseUrl ?? '');
    const before = migrationsUpTo(125);
    try {
      await migrate(db, { migrationsFolder: before.folder });
      if (saved)
        await sql`insert into site_settings (default_editor_mode, updated_at) values ('source', now())`;
      await migrateToLatest(db);
      expect([
        ...(await sql`select default_editor_mode, show_profile_email from site_settings`),
      ]).toEqual([{ default_editor_mode: saved ? 'source' : 'live', show_profile_email: true }]);
    } finally {
      before.remove();
      await drop();
    }
  });
});

it.skipIf(!baseUrl)('0130 より前のブックマークは日時を保ち、保存した版を推定しない', async () => {
  await acrossMigration(
    129,
    async (sql, owner) => {
      const id = await insertNote(sql, owner);
      await sql`insert into bookmarks(user_id,note_id,created_at) values (${owner},${id},'2026-12-01T00:00:00Z')`;
    },
    async (sql) => {
      const rows =
        await sql`select saved_revision,reviewed_revision,created_at = '2026-12-01T00:00:00Z' as preserved from bookmarks`;
      expect([...rows]).toEqual([
        { saved_revision: null, reviewed_revision: null, preserved: true },
      ]);
    },
  );
});

it.skipIf(!baseUrl)(
  '本を記録する前のブックマークは保存版と確認版を保ち、本を推定しない',
  async () => {
    await acrossMigration(
      131,
      async (sql, owner) => {
        const id = await insertNote(sql, owner);
        await sql`insert into bookmarks(user_id,note_id,saved_revision,reviewed_revision) values (${owner},${id},2,4)`;
      },
      async (sql) => {
        const rows = await sql`select saved_revision,reviewed_revision,book_id from bookmarks`;
        expect([...rows]).toEqual([{ saved_revision: 2, reviewed_revision: 4, book_id: null }]);
      },
    );
  },
);

it.skipIf(!baseUrl)(
  '0133 より前の閲覧は、何度読んだか分からないので 1 人が 1 日に 1 回読んだものとして数える',
  async () => {
    const [note, owner] = [crypto.randomUUID(), crypto.randomUUID()];
    await acrossMigration(
      132,
      async (sql) => {
        await sql`insert into note_views (note_id, owner_id, viewer_id, day, channel)
          values (${note}, ${owner}, ${crypto.randomUUID()}, '2026-12-02', 'web')`;
        await sql`insert into note_daily_stats (note_id, day, readers, ai_references, first_readers)
          values (${note}, '2026-12-01', 3, 5, 2), (${note}, '2026-12-02', 0, 1, 0)`;
      },
      async (sql) => {
        expect([...(await sql`select times from note_views`)]).toEqual([{ times: 1 }]);
        expect([...(await sql`select views from note_daily_stats order by day`)]).toEqual([
          { views: 3 },
          { views: 0 },
        ]);
      },
    );
  },
);

it.skipIf(!baseUrl)(
  '0144 より前の版は、それまでのいちばん新しい AI の版を引き継いでいるとする',
  async () => {
    await acrossMigration(
      143,
      async (sql, owner) => {
        const id = await insertNote(sql, owner);
        for (const [i, type] of ['human', 'agent', 'human', 'agent'].entries())
          await sql`insert into note_revisions
            (id, note_id, number, title, body, author_id, author_type, started_at, ended_at, chars_added, chars_removed, trigger)
            values (gen_random_uuid(), ${id}, ${i + 1}, '', '', ${owner}, ${type}::author_type, now(), now(), 0, 0, 'idle')`;
      },
      async (sql) => {
        const rows = await sql`select agent_revision from note_revisions order by number`;
        expect(rows.map((r) => r.agent_revision)).toEqual([null, 2, 2, 4]);
      },
    );
  },
);

describe.skipIf(!baseUrl)('マイグレーション 0146（読める人が増えた日時）のデータの移行', () => {
  it('公開範囲を変えたことのあるノートに、最後に変えた日時を入れる。公開や改訂だけのノートには入れない', async () => {
    await acrossMigration(
      145,
      async (sql, owner) => {
        for (const [title, changes] of [
          ['あとから見せた', ['publish 1', 'visibility 3', 'visibility 6', 'publish 7']],
          ['公開しただけ', ['publish 1', 'publish 8']],
          ['下書き', []],
        ] as const) {
          const id = crypto.randomUUID();
          await sql`
            insert into notes (id, owner_id, title, created_by_type, last_edited_by_type)
            values (${id}, ${owner}, ${title}, 'human', 'human')`;
          for (const change of changes) {
            const [kind, month] = change.split(' ');
            await sql`
              insert into note_changes (note_id, kind, at)
              values (${id}, ${kind ?? ''}, ${`2026-0${month}-01T00:00:00Z`})`;
          }
        }
      },
      async (sql) => {
        const rows = await sql`select title, audience_widened_at as at from notes`;
        expect(
          new Map(rows.map(({ title, at }) => [title, at && new Date(at).toISOString()])),
        ).toEqual(
          new Map([
            ['あとから見せた', '2026-06-01T00:00:00.000Z'],
            ['公開しただけ', null],
            ['下書き', null],
          ]),
        );
      },
    );
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0153（カードを使い始めた日時）のデータの移行', () => {
  it('前から使っているカードは、読んだ日時から使っていたことにして見せ続ける。まだ読めていなければ、いまから使い始めたことにする', async () => {
    await acrossMigration(
      152,
      async (sql) => {
        await sql`
          insert into link_cards (url, title, read_at)
          values ('https://read.example.com/', '題', '2026-12-01T00:00:00Z'), ('https://new.example.com/', null, null)`;
        await sql`insert into note_link_cards (note_id, url) select gen_random_uuid(), url from link_cards`;
      },
      async (sql) => {
        const rows = await sql`
          select url, added_at = read_at as shown, added_at <= now() as added
          from note_link_cards join link_cards using (url) order by url`;
        expect(rows.map((row) => ({ ...row }))).toEqual([
          { url: 'https://new.example.com/', shown: null, added: true },
          { url: 'https://read.example.com/', shown: true, added: true },
        ]);
      },
    );
  });
});

describe.skipIf(!baseUrl)('マイグレーション 0162（タイムゾーンの設定）のデータの移行', () => {
  it.each([
    ['9999-12-31T14:59:00.000Z', '9999-12-31T09:59:00.000Z'],
    ['9999-12-31T10:00:00.000Z', '9999-12-31T09:59:00.000Z'],
    ['9999-12-31T09:59:00.000Z', '9999-12-31T09:59:00.000Z'],
    ['2027-03-31T14:59:00.000Z', '2027-03-31T14:59:00.000Z'],
    [undefined, undefined],
  ])('前の上限で保存したお知らせの終了日時は、いまの上限に収める（%s）', async (from, to) => {
    await acrossMigration(
      161,
      async (sql) => {
        const value = { id: 'a', message: '点検', expiresAt: from };
        await sql`insert into setting_groups (name, value, updated_at) values ('announcement', ${JSON.stringify(value)}::text::jsonb, now())`;
      },
      async (sql) => {
        const [row] = await sql`select value from setting_groups`;
        expect(row?.value).toEqual({ id: 'a', message: '点検', expiresAt: to });
      },
    );
  });
});
