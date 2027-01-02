import { describe, expect, it } from 'vitest';
import type {
  Attachment,
  AttachmentContentResult,
  AttachmentWriter,
} from '../domain/attachment.js';
import type { Note, NoteSummary, Viewer } from '../domain/note.js';
import type { SearchAttachment } from '../domain/search.js';
import { tagKey } from '../domain/tag.js';
import type {
  AttachmentRepository,
  BookmarkRepository,
  NoteRepository,
  PublishedBody,
  SearchDocument,
  SearchIndex,
  SearchPage,
  SearchQuery,
} from '../ports/index.js';
import { reindexAttachment, reindexNote, searchNotes } from './search.js';

const at = new Date('2026-11-26T10:00:00+09:00');
const viewer: Viewer = {
  kind: 'token',
  userId: 'u-viewer',
  tokenId: 't-1',
  scopes: ['notes:read'],
};

const summary = (over: Partial<NoteSummary> = {}): NoteSummary => ({
  id: 'n-1',
  owner: { id: 'u-owner', handle: 'owner', displayName: '持ち主', disabled: false },
  published: true,
  title: '検索の設計',
  number: 1,
  tags: ['設計'],
  emoji: null,
  aiGenerated: false,
  revision: 1,
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: at,
  updatedAt: at,
  ...over,
});

const note = (over: Partial<Note> = {}): Note => ({
  readerIds: [],
  coEditorIds: [],
  ...summary(),
  published: true,
  body: '全文検索の本文',
  renderedHtml: '<p>全文検索の本文</p>',
  headings: [],
  revision: 2,
  firstPublishedAt: at,
  deletedAt: null,
  acceptsComments: true,
  successorId: null,
  ...over,
});

const attachment = (over: Partial<Attachment> = {}): Attachment => ({
  id: '0195f4c2-0000-7000-8000-000000000001',
  uploaderId: 'u-owner',
  storageKey: 'attachments/0195f4c2-0000-7000-8000-000000000001',
  filename: '測定表.pdf',
  contentType: 'application/pdf',
  size: 1000,
  sha256: '0'.repeat(64),
  imageSize: null,
  createdAt: at,
  ...over,
});

const readPdf = (text: string): AttachmentContentResult => ({
  status: 'read',
  text,
  pdf: {
    pageCount: 1,
    cover: { storageKey: 'cover', contentType: 'image/webp', width: 480, height: 600 },
  },
});

/**
 * 受け取ったものを覚えておく、テスト用の索引とノートの保存。listed はノートのモジュールがいま読む人に並べるノートの見出し、
 * published はそのうち公開中の版の本文を返すもの。attachmentWriters は、どのノートにも返す、ファイルを書き入れた人。attachments と contents は添付のモジュールが返すファイルの情報と、中身を読んだ結果。
 * failWithAttachments なら、索引は添付ファイルを含めた探し方（target が withAttachments）で失敗する
 */
function setup({
  notes = [] as Note[],
  page = { hits: [], next: null } as SearchPage,
  listed = [] as NoteSummary[],
  published = [] as PublishedBody[],
  attachments = [] as Attachment[],
  attachmentWriters = [] as AttachmentWriter[],
  contents = new Map<string, AttachmentContentResult | { status: 'pending' }>(),
  failWithAttachments = false,
  bookmarked = {} as Record<string, string[]>,
} = {}) {
  const upserted: SearchDocument[] = [];
  const upsertedAttachments: SearchAttachment[] = [];
  const removed: string[] = [];
  const queries: SearchQuery[] = [];
  const summaryRequests: { ids: string[]; readableBy: string }[] = [];
  const bodyRequests: { ids: string[]; readableBy: string }[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('この操作では使わない');
  };
  const noteRepository: NoteRepository = {
    create: unused,
    findById: async (id) => notes.find((n) => n.id === id) ?? null,
    findDraft: unused,
    findDraftHead: unused,
    list: unused,
    findOwnedIds: unused,
    findSummaries: async (ids, readableBy) => {
      summaryRequests.push({ ids, readableBy });
      return listed.filter((s) => ids.includes(s.id));
    },
    findLinkPreviews: unused,
    findRevisionNumbers: unused,
    hasSharedNotes: unused,
    listOwnDraftsAfter: async () => [],
    listPublicAfter: async () => [],
    findPublishedBodies: async (ids, readableBy) => {
      bodyRequests.push({ ids, readableBy });
      return published.filter((b) => ids.includes(b.id));
    },
    countTags: unused,
    latestPublicLink: unused,
    listIds: unused,
    listAuthors: unused,
    resolveLinks: unused,
    listBacklinks: unused,
    listOutgoingLinks: unused,
    listRelations: unused,
    listMentions: unused,
    findPublishedByTitles: unused,
    countBacklinks: unused,
    listPublished: unused,
    countHumanRevisionsByDay: unused,
    listRevisions: unused,
    findRevision: unused,
    sharedPublishedRevisions: unused,
    isPublishedRevision: unused,
    usedAttachmentIds: unused,
    listAttachmentWriters: async () => attachmentWriters,
    listWriters: unused,
    isAttachmentListedFor: unused,
    listTokenWrites: unused,
    update: unused,
    listOpenSessions: unused,
    closeSession: unused,
    publish: unused,
    changeAccess: unused,
    transferPreview: unused,
    transferNotes: unused,
    listTrash: unused,
    draftBodyStarts: unused,
    listDrafts: unused,
    listTaskNotes: unused,
    listOwnRestricted: unused,
    countOwn: unused,
    setPinned: unused,
    setRelationHidden: unused,
    setAcceptsComments: unused,
    findSuccessorStep: unused,
    setStatus: unused,
    purgeTrashed: unused,
    purgeTrashedNote: unused,
    listChanges: unused,
    latestChangeSeq: unused,
    latestChangeSeqs: unused,
  };
  const search: SearchIndex = {
    findByErrorCode: unused,
    upsert: async (d) => {
      upserted.push(d);
    },
    remove: async (id) => {
      removed.push(id);
    },
    removeAttachment: unused,
    upsertAttachment: async (attachment) => {
      upsertedAttachments.push(attachment);
    },
    search: async (q) => {
      queries.push(q);
      if (failWithAttachments && q.target === 'withAttachments')
        throw new Error('添付ファイルの索引を読めない');
      return page;
    },
  };
  const attachmentRepository: Pick<AttachmentRepository, 'findById' | 'findContent' | 'findText'> =
    {
      findById: async (id) => attachments.find((a) => a.id === id) ?? null,
      findContent: async (id) => {
        const result = contents.get(id);
        if (result?.status !== 'read') return result ?? null;
        const { text, ...rest } = result;
        return { ...rest, textLength: text.length };
      },
      findText: async (id) => {
        const result = contents.get(id);
        return result?.status === 'read' ? result.text : null;
      },
    };
  /** 人ごとのブックマークしたノートの ID（bookmarked）だけを答える */
  const bookmarks: Pick<BookmarkRepository, 'noteIdsOf'> = {
    noteIdsOf: async (userId) => bookmarked[userId] ?? [],
  };
  return {
    deps: { notes: noteRepository, search, attachments: attachmentRepository, bookmarks },
    upserted,
    upsertedAttachments,
    removed,
    queries,
    summaryRequests,
    bodyRequests,
  };
}

describe('reindexNote', () => {
  it('ノートの公開中の版の題・本文・見出し・タグと、公開範囲・持ち主・版の番号・公開した日時で、索引を書き換える', async () => {
    const headings = [{ depth: 2, text: '方針', anchor: '方針', offset: 0 }];
    const n = note({
      visibility: 'private',
      tags: ['設計', 'DB'],
      body: '## 方針\n\n全文検索の本文',
      headings,
    });
    const s = setup({ notes: [n] });
    await reindexNote(s.deps, n.id);
    expect(s.upserted).toEqual([
      {
        noteId: n.id,
        ownerId: 'u-owner',
        readerIds: [],
        visibility: 'private',
        title: '検索の設計',
        body: '## 方針\n\n全文検索の本文',
        headings,
        tagKeys: [tagKey('設計'), tagKey('db')],
        revision: 2,
        updatedAt: at,
        outdated: false,
        aiGenerated: false,
        attachmentIds: [],
        errorCodes: [],
      },
    ]);
    expect(s.removed).toEqual([]);
  });

  it('題と、本文の読む画面に出るところのエラーコードを、大文字にそろえて重ねずに索引に入れる', async () => {
    const n = note({
      title: 'Err_1 の対処',
      body: 'ERR_1 と err_2。[手順](https://example.com/ERR_3)',
    });
    const s = setup({ notes: [n] });
    await reindexNote(s.deps, n.id);
    expect(s.upserted).toMatchObject([{ errorCodes: ['ERR_1', 'ERR_2'] }]);
  });

  it('書いた人が古いとしたノートは、その印も索引に入れる', async () => {
    const n = note({ status: 'outdated' });
    const s = setup({ notes: [n] });
    await reindexNote(s.deps, n.id);
    expect(s.upserted).toMatchObject([{ noteId: n.id, outdated: true }]);
  });

  it('AI 生成のノートは、その印も索引に入れる', async () => {
    const n = note({ aiGenerated: true });
    const s = setup({ notes: [n] });
    await reindexNote(s.deps, n.id);
    expect(s.upserted).toMatchObject([{ noteId: n.id, aiGenerated: true }]);
  });

  it('公開中の版の本文が使うファイルのうち、中身を読む種類で、アップロードした人が書き入れたものだけを、本文に出てくる順に attachmentIds に入れる', async () => {
    const id = (n: number) => `0195f4c2-0000-7000-8000-00000000000${n}`;
    const ids = [1, 2, 3, 4, 5].map(id);
    const [later, reused, image, earlier, missing] = ids;
    const byWriter = id(6);
    const n = note({
      body: [
        `[後の表](/files/${later}/b.pdf)`,
        `[借りた表](/files/${reused}/c.pdf)`,
        `![写真](/files/${image}/d.png)`,
        `[先の表](/files/${earlier?.toUpperCase()}/a.pdf)`,
        `[ない](/files/${missing}/e.pdf)`,
        `[後の表をもう一度](/files/${later}/b.pdf)`,
        `[持ち主でない人の表](/files/${byWriter}/f.pdf)`,
      ].join('\n'),
    });
    const s = setup({
      notes: [n],
      attachments: [
        attachment({ id: later }),
        attachment({ id: reused, uploaderId: 'u-other' }),
        attachment({ id: image, contentType: 'image/png' }),
        attachment({ id: earlier, contentType: 'text/html' }),
        attachment({ id: byWriter, uploaderId: 'u-writer' }),
      ],
      // 持ち主がどれも書き入れた。共同編集者のものは、本人が書き入れたものだけを入れる
      attachmentWriters: [
        ...ids.map((attachmentId) => ({ attachmentId, writerId: 'u-owner' })),
        { attachmentId: byWriter, writerId: 'u-writer' },
      ],
    });
    await reindexNote(s.deps, n.id);
    expect(s.upserted.map((d) => d.attachmentIds)).toEqual([[later, earlier, byWriter]]);
  });

  it('ノートがないか、まだ公開していなければ、索引から外す', async () => {
    const s = setup();
    await reindexNote(s.deps, 'n-gone');
    expect(s.removed).toEqual(['n-gone']);
    expect(s.upserted).toEqual([]);
  });

  it('ゴミ箱のノートは、索引から外す', async () => {
    const n = note({ deletedAt: at });
    const s = setup({ notes: [n] });
    await reindexNote(s.deps, n.id);
    expect(s.removed).toEqual([n.id]);
    expect(s.upserted).toEqual([]);
  });
});

describe('reindexAttachment', () => {
  it('読み終えて文字のある PDF を、元のファイル名と取り出した文字で索引に入れる', async () => {
    const pdf = attachment();
    const s = setup({
      attachments: [pdf],
      contents: new Map([[pdf.id, readPdf('E-1234 温度が上限を超えた')]]),
    });
    await reindexAttachment(s.deps, pdf.id);
    expect(s.upsertedAttachments).toEqual([
      { attachmentId: pdf.id, filename: '測定表.pdf', text: 'E-1234 温度が上限を超えた' },
    ]);
  });

  it('まだ読んでいない・読めない・文字のない（画像だけの）PDF と、ないファイルは索引に入れない', async () => {
    const [pending, unreadable, imageOnly] = [1, 2, 3].map((n) =>
      attachment({ id: `0195f4c2-0000-7000-8000-00000000000${n}` }),
    );
    const s = setup({
      attachments: [pending, unreadable, imageOnly].flatMap((a) => (a ? [a] : [])),
      contents: new Map<string, AttachmentContentResult | { status: 'pending' }>([
        [pending?.id ?? '', { status: 'pending' }],
        [unreadable?.id ?? '', { status: 'unreadable' }],
        [imageOnly?.id ?? '', readPdf('')],
      ]),
    });
    for (const a of [pending, unreadable, imageOnly]) await reindexAttachment(s.deps, a?.id ?? '');
    await reindexAttachment(s.deps, '0195f4c2-0000-7000-8000-000000000009');
    expect(s.upsertedAttachments).toEqual([]);
  });
});

describe('searchNotes', () => {
  it('読む人の ID を付けて索引を探し、絞り込みと続きの位置を渡す', async () => {
    const s = setup();
    const after = { titleMatch: true, outdated: false, updatedAt: at, id: 'n-0' };
    await searchNotes(s.deps, viewer, {
      terms: ['検索'],
      ownerHandle: 'owner',
      tag: '設計',
      target: 'title',
      updatedSince: at,
      sort: 'updated',
      after,
      limit: 20,
    });
    expect(s.queries).toEqual([
      {
        terms: ['検索'],
        ownerHandle: 'owner',
        tag: tagKey('設計'),
        target: 'title',
        updatedSince: at,
        sort: 'updated',
        after,
        limit: 20,
        readableBy: 'u-viewer',
      },
    ]);
  });

  it('scope が bookmarks なら、読む人がブックマークしたノートの ID の中に絞って索引を探す。ほかの人のブックマークは使わない', async () => {
    const s = setup({ bookmarked: { 'u-viewer': ['n-1', 'n-3'], 'u-other': ['n-2'] } });
    await searchNotes(s.deps, viewer, {
      terms: ['検索'],
      scope: 'bookmarks',
      sort: 'relevance',
      target: 'any',
      limit: 20,
    });
    await searchNotes(
      s.deps,
      { ...viewer, userId: 'u-none' },
      {
        terms: ['検索'],
        scope: 'bookmarks',
        sort: 'relevance',
        target: 'any',
        limit: 20,
      },
    );
    // scope が all なら ID で絞らない
    await searchNotes(s.deps, viewer, {
      terms: ['検索'],
      scope: 'all',
      sort: 'relevance',
      target: 'any',
      limit: 20,
    });
    expect(s.queries.map((q) => q.noteIds)).toEqual([['n-1', 'n-3'], [], undefined]);
    expect(s.queries.map((q) => q.readableBy)).toEqual(['u-viewer', 'u-none', 'u-viewer']);
  });

  it('ブックマーク内を添付ファイルも含めて探してその探し方が失敗したら、題と本文だけで探し直すときもブックマークの中に絞る', async () => {
    const s = setup({ bookmarked: { 'u-viewer': ['n-1'] }, failWithAttachments: true });
    const found = await searchNotes(s.deps, viewer, {
      terms: ['検索'],
      scope: 'bookmarks',
      sort: 'relevance',
      target: 'withAttachments',
      limit: 20,
    });
    expect(found.attachmentSearch?.status).toBe('failed');
    expect(s.queries.map((q) => [q.target, q.noteIds])).toEqual([
      ['withAttachments', ['n-1']],
      ['any', ['n-1']],
    ]);
  });

  it('タグの絞り込みは、表記の違いを区別しない鍵にして渡す', async () => {
    const s = setup();
    await searchNotes(s.deps, viewer, {
      sort: 'relevance',
      target: 'any',
      terms: ['検索'],
      tag: 'ＡＰＩ',
      limit: 20,
    });
    expect(s.queries).toEqual([
      {
        terms: ['検索'],
        tag: tagKey('api'),
        sort: 'relevance',
        target: 'any',
        limit: 20,
        readableBy: 'u-viewer',
      },
    ]);
  });

  it('索引の版が公開中の版と同じなら、一致した順に、ノートのいまの見出し・索引の本文の抜粋・版の番号を返し、続きの位置を返す。本文は読み直さない', async () => {
    const first = summary({ id: 'n-1', title: '新しい題', revision: 3 });
    const second = summary({ id: 'n-2', revision: 1 });
    const next = { titleMatch: false, outdated: false, updatedAt: at, id: 'n-2' };
    const s = setup({
      page: {
        hits: [
          {
            noteId: 'n-1',
            revision: 3,
            body: '前置き\n\n全文検索の手順',
            headings: [],
            attachments: [],
          },
          { noteId: 'n-2', revision: 1, body: '題だけに一致', headings: [], attachments: [] },
        ],
        next,
      },
      // 見出しはノートのモジュールの返した順ではなく、一致した順に並べる
      listed: [second, first],
    });
    expect(
      await searchNotes(s.deps, viewer, {
        sort: 'relevance',
        target: 'any',
        terms: ['検索'],
        limit: 2,
      }),
    ).toEqual({
      results: [
        {
          note: first,
          excerpt: '前置き 全文検索の手順',
          revision: 3,
          heading: null,
          matchedIn: 'body',
          coverage: 'section',
        },
        {
          note: second,
          excerpt: '題だけに一致',
          revision: 1,
          heading: null,
          matchedIn: 'title',
          coverage: 'title',
        },
      ],
      next,
      attachmentSearch: null,
    });
    expect(s.summaryRequests).toEqual([{ ids: ['n-1', 'n-2'], readableBy: 'u-viewer' }]);
    expect(s.bodyRequests).toEqual([]);
  });

  it('同じ添付ファイルを貼ったノートがいくつあっても、ファイルの文字は 1 度しか探さない', async () => {
    let reads = 0;
    // 索引がノートごとに別のオブジェクトで返しても、ID が同じなら同じファイル
    const file = () => ({
      attachmentId: 'f-1',
      filename: 'E104.txt',
      get text() {
        reads++;
        return '名前にだけ一致する';
      },
    });
    const ids = ['n-1', 'n-2', 'n-3'];
    const s = setup({
      page: {
        hits: ids.map((noteId) => ({
          noteId,
          revision: 1,
          body: '資料',
          headings: [],
          attachments: [file()],
        })),
        next: null,
      },
      listed: ids.map((id) => summary({ id, revision: 1 })),
    });
    const { results } = await searchNotes(s.deps, viewer, {
      sort: 'relevance',
      target: 'withAttachments',
      terms: ['E104'],
      limit: 3,
    });
    expect(results.map((r) => [r.note.id, r.matchedIn])).toEqual(
      ids.map((id) => [id, 'attachment']),
    );
    expect(reads).toBe(1);
  });

  it('一致したところを含む節の見出しを、抜粋と同じ索引の本文と見出しから決めて返す。決まらなければ null', async () => {
    const heading = { depth: 2, text: '装置IDを4桁に戻す', anchor: '装置idを4桁に戻す', offset: 6 };
    const s = setup({
      page: {
        hits: [
          {
            noteId: 'n-1',
            revision: 1,
            body: '前置き\n\n## 装置IDを4桁に戻す\n\nE104 のとき',
            headings: [heading],
            attachments: [],
          },
          { noteId: 'n-2', revision: 1, body: 'E104 の一覧', headings: [], attachments: [] },
        ],
        next: null,
      },
      listed: [summary({ id: 'n-1' }), summary({ id: 'n-2' })],
    });
    const page = await searchNotes(s.deps, viewer, {
      sort: 'relevance',
      target: 'any',
      terms: ['e104'],
      limit: 20,
    });
    expect(page.results.map((r) => [r.note.id, 'heading' in r ? r.heading : undefined])).toEqual([
      ['n-1', heading],
      ['n-2', null],
    ]);
  });

  it('索引の版が古ければ、節の見出しも公開中の版の本文と見出しから決める（索引の古い見出しを返さない）', async () => {
    const old = { depth: 2, text: '30秒待つ', anchor: '30秒待つ', offset: 0 };
    const current = { depth: 2, text: '60秒待つ', anchor: '60秒待つ', offset: 0 };
    const s = setup({
      page: {
        hits: [
          {
            noteId: 'n-1',
            revision: 1,
            body: '## 30秒待つ\n\n待機時間',
            headings: [old],
            attachments: [],
          },
        ],
        next: null,
      },
      listed: [summary({ id: 'n-1', revision: 2 })],
      published: [{ id: 'n-1', revision: 2, body: '## 60秒待つ\n\n待機時間', headings: [current] }],
    });
    const page = await searchNotes(s.deps, viewer, {
      sort: 'relevance',
      target: 'any',
      terms: ['待機時間'],
      limit: 20,
    });
    expect(page.results.map((r) => [r.revision, 'heading' in r ? r.heading : undefined])).toEqual([
      [2, current],
    ]);
  });

  it('索引の版が古ければ、抜粋・節の見出し・一致したところを、公開中の版の本文で一致した同じところから作る', async () => {
    const old = { depth: 2, text: '復旧手順', anchor: '復旧手順', offset: 0 };
    const links = { depth: 2, text: '過去資料', anchor: '過去資料', offset: 0 };
    const s = setup({
      page: {
        hits: [
          {
            noteId: 'n-1',
            revision: 1,
            body: '## 復旧手順\n\nE104 なら元データを見る',
            headings: [old],
            attachments: [],
          },
        ],
        next: null,
      },
      listed: [summary({ id: 'n-1', revision: 2 })],
      // 公開し直した版では手順を取り消し、過去資料のリンクの行き先にだけ E104 が残る
      published: [
        {
          id: 'n-1',
          revision: 2,
          body: '## 過去資料\n\n[リンク](https://example.invalid/docs/E104)',
          headings: [links],
        },
      ],
    });
    const [result] = (
      await searchNotes(s.deps, viewer, {
        sort: 'relevance',
        target: 'any',
        terms: ['E104'],
        limit: 20,
      })
    ).results;
    expect(result).toMatchObject({ revision: 2, heading: null, matchedIn: 'source' });
    expect(result).not.toHaveProperty('excerpt', expect.stringContaining('元データ'));
  });

  it('索引の版が公開中の版より古く、公開中の版が一致しなければ、古い版の抜粋を返さない。0 件になっても続きの位置は返す', async () => {
    const next = { titleMatch: false, outdated: false, updatedAt: at, id: 'n-1' };
    const s = setup({
      page: {
        hits: [
          {
            noteId: 'n-1',
            revision: 4,
            body: '# 手順\n\n待機時間は30秒',
            headings: [],
            attachments: [],
          },
        ],
        next,
      },
      listed: [summary({ id: 'n-1', title: '手順を60秒に改訂', revision: 5 })],
      published: [{ id: 'n-1', revision: 5, body: '# 手順\n\n待機時間は60秒', headings: [] }],
    });
    expect(
      await searchNotes(s.deps, viewer, {
        sort: 'relevance',
        target: 'any',
        terms: ['30秒'],
        limit: 1,
      }),
    ).toEqual({
      results: [],
      next,
      attachmentSearch: null,
    });
  });

  it('索引の版が公開中の版より古くても、公開中の版の題か本文が一致すれば、公開中の版の本文の抜粋と版の番号を返す', async () => {
    const byBody = summary({ id: 'n-1', title: '手順を60秒に改訂', revision: 5 });
    // 題だけに一致する。英字の大文字と小文字は区別しない
    const byTitle = summary({ id: 'n-2', title: '待機時間の FAQ', revision: 2 });
    const s = setup({
      page: {
        hits: [
          { noteId: 'n-1', revision: 4, body: '待機時間は30秒', headings: [], attachments: [] },
          { noteId: 'n-2', revision: 1, body: '待機時間は30秒', headings: [], attachments: [] },
        ],
        next: null,
      },
      listed: [byBody, byTitle],
      published: [
        { id: 'n-1', revision: 5, body: '待機時間は60秒', headings: [] },
        { id: 'n-2', revision: 2, body: '問い合わせの一覧', headings: [] },
      ],
    });
    expect(
      await searchNotes(s.deps, viewer, {
        sort: 'relevance',
        target: 'any',
        terms: ['待機時間'],
        limit: 20,
      }),
    ).toEqual({
      results: [
        {
          note: byBody,
          excerpt: '待機時間は60秒',
          revision: 5,
          heading: null,
          matchedIn: 'body',
          coverage: 'section',
        },
        {
          note: byTitle,
          excerpt: '問い合わせの一覧',
          revision: 2,
          heading: null,
          matchedIn: 'title',
          coverage: 'title',
        },
      ],
      next: null,
      attachmentSearch: null,
    });
    expect(
      (
        await searchNotes(s.deps, viewer, {
          sort: 'relevance',
          target: 'any',
          terms: ['faq'],
          limit: 20,
        })
      ).results,
    ).toEqual([
      {
        note: byTitle,
        excerpt: '問い合わせの一覧',
        revision: 2,
        heading: null,
        matchedIn: 'title',
        coverage: 'title',
      },
    ]);
  });

  it('複数の語で探すと、索引の版が古いノートは、公開中の版の題か本文にどの語もあるものだけを返す。題にある語は本文で探さず、残りの語がそろう節を返す', async () => {
    const body =
      'CSVの取込で止まったときの手順。\n\n## E104 の原因と対処\n\n先頭ゼロが落ちた場合は戻す。';
    const heading = {
      depth: 2,
      text: 'E104 の原因と対処',
      anchor: 'e104-の原因と対処',
      offset: body.indexOf('## E104'),
    };
    const csv = summary({ id: 'n-1', title: '測定CSVの取込エラー', revision: 3 });
    // 「先頭ゼロ」を消して公開し直した
    const removed = summary({ id: 'n-2', title: 'CSVの書き出し', revision: 2 });
    const s = setup({
      page: {
        hits: [
          { noteId: 'n-1', revision: 2, body: '先頭ゼロ', headings: [], attachments: [] },
          { noteId: 'n-2', revision: 1, body: '先頭ゼロが落ちる', headings: [], attachments: [] },
        ],
        next: null,
      },
      listed: [csv, removed],
      published: [
        { id: 'n-1', revision: 3, body, headings: [heading] },
        { id: 'n-2', revision: 2, body: '表計算ソフトで開かない', headings: [] },
      ],
    });
    expect(
      await searchNotes(s.deps, viewer, {
        sort: 'relevance',
        target: 'any',
        terms: ['先頭ゼロ', 'csv'],
        limit: 20,
      }),
    ).toEqual({
      results: [
        {
          note: csv,
          excerpt: expect.stringContaining('先頭ゼロが落ちた場合'),
          revision: 3,
          heading,
          matchedIn: 'body',
          coverage: 'titleAndSection',
        },
      ],
      next: null,
      attachmentSearch: null,
    });
  });

  it('索引の版が公開中の版と同じでも、題にない語が別々の節に散れば、節を決めずに節ごとの抜粋を返す', async () => {
    const body = '## 原因\n\n先頭ゼロが落ちる\n\n## 対処\n\n装置IDを戻す';
    const headings = [
      { depth: 2, text: '原因', anchor: '原因', offset: 0 },
      { depth: 2, text: '対処', anchor: '対処', offset: body.indexOf('## 対処') },
    ];
    const listed = summary({ id: 'n-1', title: '取込エラー', revision: 1 });
    const s = setup({
      page: {
        hits: [{ noteId: 'n-1', revision: 1, body, headings, attachments: [] }],
        next: null,
      },
      listed: [listed],
    });
    expect(
      await searchNotes(s.deps, viewer, {
        sort: 'relevance',
        target: 'any',
        terms: ['装置ID', '先頭ゼロ'],
        limit: 20,
      }),
    ).toEqual({
      results: [
        {
          note: listed,
          excerpts: [expect.stringContaining('先頭ゼロ'), expect.stringContaining('装置ID')],
          revision: 1,
          matchedIn: 'sections',
          coverage: 'sections',
        },
      ],
      next: null,
      attachmentSearch: null,
    });
  });

  it('タグで絞るとき、公開中の版でそのタグを外したノートは、索引が古くても返さない', async () => {
    const s = setup({
      page: {
        hits: [
          { noteId: 'n-1', revision: 1, body: '全文検索の本文', headings: [], attachments: [] },
        ],
        next: null,
      },
      listed: [summary({ id: 'n-1', tags: ['設計'], revision: 2 })],
      published: [{ id: 'n-1', revision: 2, body: '全文検索の本文', headings: [] }],
    });
    const page = await searchNotes(s.deps, viewer, {
      sort: 'relevance',
      target: 'any',
      terms: ['検索'],
      tag: 'ＡＰＩ',
      limit: 20,
    });
    expect(page.results).toEqual([]);
  });

  it('AI 生成を除くとき、索引を絞って探し、公開中の版で AI 生成になったノートは、索引が古くても返さない', async () => {
    const hit = (noteId: string) => ({
      noteId,
      revision: 1,
      body: '全文検索の本文',
      headings: [],
      attachments: [],
    });
    const s = setup({
      page: { hits: [hit('n-1'), hit('n-2')], next: null },
      listed: [
        summary({ id: 'n-1', aiGenerated: true, revision: 2 }),
        summary({ id: 'n-2', revision: 1 }),
      ],
      published: [{ id: 'n-1', revision: 2, body: '全文検索の本文', headings: [] }],
    });
    const search = (excludeAiGenerated: boolean) =>
      searchNotes(s.deps, viewer, {
        sort: 'relevance',
        target: 'any',
        terms: ['検索'],
        excludeAiGenerated,
        limit: 20,
      });
    const page = await search(true);
    expect(s.queries).toMatchObject([{ excludeAiGenerated: true }]);
    expect(page.results.map((r) => r.note.id)).toEqual(['n-2']);
    expect((await search(false)).results).toHaveLength(2);
  });

  it('題だけで探すとき、索引が古いノートは、公開中の版の題にどの語もあるものだけを返す（本文にだけある語では返さない）', async () => {
    const s = setup({
      page: {
        hits: [
          { noteId: 'n-1', revision: 1, body: '本文', headings: [], attachments: [] },
          { noteId: 'n-2', revision: 1, body: '本文', headings: [], attachments: [] },
        ],
        next: null,
      },
      // n-1 は題から「手順」を外して公開し直し、本文に移した
      listed: [
        summary({ id: 'n-1', title: '待機の設定', revision: 2 }),
        summary({ id: 'n-2', title: '待機の手順', revision: 2 }),
      ],
      published: [
        { id: 'n-1', revision: 2, body: '待機の手順は本文に書いた', headings: [] },
        { id: 'n-2', revision: 2, body: '本文', headings: [] },
      ],
    });
    const page = await searchNotes(s.deps, viewer, {
      terms: ['手順'],
      sort: 'relevance',
      target: 'title',
      limit: 20,
    });
    expect(page.results.map((r) => r.note.id)).toEqual(['n-2']);
  });

  it('索引の古い候補がいくつあっても、公開中の版の本文は古い候補の分だけを 1 回でまとめて読む', async () => {
    const s = setup({
      page: {
        hits: ['n-1', 'n-2', 'n-3', 'n-4'].map((noteId) => ({
          noteId,
          revision: 1,
          body: '検索',
          headings: [],
          attachments: [],
        })),
        next: null,
      },
      listed: [
        summary({ id: 'n-1', revision: 2 }),
        summary({ id: 'n-2', revision: 1 }),
        summary({ id: 'n-3', revision: 3 }),
        summary({ id: 'n-4', revision: 2 }),
      ],
      published: [
        { id: 'n-1', revision: 2, body: '検索', headings: [] },
        { id: 'n-3', revision: 3, body: '検索', headings: [] },
        { id: 'n-4', revision: 2, body: '検索', headings: [] },
      ],
    });
    const page = await searchNotes(s.deps, viewer, {
      sort: 'relevance',
      target: 'any',
      terms: ['検索'],
      limit: 20,
    });
    expect(page.results.map((r) => [r.note.id, r.revision])).toEqual([
      ['n-1', 2],
      ['n-2', 1],
      ['n-3', 3],
      ['n-4', 2],
    ]);
    expect(s.summaryRequests).toHaveLength(1);
    expect(s.bodyRequests).toEqual([{ ids: ['n-1', 'n-3', 'n-4'], readableBy: 'u-viewer' }]);
  });

  it('本文を読み直すあいだに読めなくなったノートと、また公開されて見出しと版が食い違ったノートは返さない', async () => {
    const s = setup({
      page: {
        hits: [
          { noteId: 'n-1', revision: 1, body: '検索', headings: [], attachments: [] },
          { noteId: 'n-2', revision: 1, body: '検索', headings: [], attachments: [] },
        ],
        next: null,
      },
      listed: [summary({ id: 'n-1', revision: 2 }), summary({ id: 'n-2', revision: 2 })],
      // n-1 は読めなくなって返らない。n-2 は見出しを読んだあとに版 3 が公開された
      published: [{ id: 'n-2', revision: 3, body: '検索', headings: [] }],
    });
    expect(
      (
        await searchNotes(s.deps, viewer, {
          sort: 'relevance',
          target: 'any',
          terms: ['検索'],
          limit: 20,
        })
      ).results,
    ).toEqual([]);
  });

  it('索引が古く、ノートのいまの状態では読む人に並べないノート（非公開にした、ゴミ箱に移した、消えた）は返さない', async () => {
    const s = setup({
      page: {
        hits: [
          { noteId: 'n-now-private', revision: 1, body: '検索', headings: [], attachments: [] },
          { noteId: 'n-1', revision: 1, body: '検索', headings: [], attachments: [] },
        ],
        next: null,
      },
      // ノートのモジュールは、いま並べるノートの見出しだけを返す
      listed: [summary({ id: 'n-1' })],
    });
    const page = await searchNotes(s.deps, viewer, {
      sort: 'relevance',
      target: 'any',
      terms: ['検索'],
      limit: 20,
    });
    expect(page.results.map((r) => r.note.id)).toEqual(['n-1']);
  });

  describe('添付ファイルの文字（target が withAttachments）', () => {
    const table = '0195f4c2-0000-7000-8000-00000000000a';
    const replacement = '0195f4c2-0000-7000-8000-00000000000b';
    const tableFile: SearchAttachment = {
      attachmentId: table,
      filename: '測定表.pdf',
      text: 'エラー一覧\nE-1234 温度が上限を超えた',
    };
    const linkTo = (id: string, name: string) => `[${name}](/files/${id}/${name})`;
    const query = { sort: 'relevance' as const, terms: ['E-1234'], limit: 20 };

    it('題にも本文にもない語を、索引が添えた PDF の名前と文字の抜粋を根拠にして返し、PDF も探せたことを返す', async () => {
      const listed = summary({ id: 'n-1', title: '測定手順書' });
      const s = setup({
        page: {
          hits: [
            {
              noteId: 'n-1',
              revision: 1,
              body: `手順は ${linkTo(table, '測定表.pdf')} を見る`,
              headings: [],
              attachments: [tableFile],
            },
          ],
          next: null,
        },
        listed: [listed],
      });
      expect(await searchNotes(s.deps, viewer, { ...query, target: 'withAttachments' })).toEqual({
        results: [
          {
            note: listed,
            revision: 1,
            matchedIn: 'attachment',
            coverage: 'attachment',
            attachments: [
              {
                attachmentId: table,
                filename: '測定表.pdf',
                excerpt: 'エラー一覧 E-1234 温度が上限を超えた',
              },
            ],
          },
        ],
        next: null,
        attachmentSearch: { status: 'searched' },
      });
      expect(s.queries.map((q) => q.target)).toEqual(['withAttachments']);
    });

    it('PDF を探さない target では、PDF を探したかを返さない', async () => {
      const s = setup();
      for (const target of ['any', 'title'] as const) {
        expect(
          (await searchNotes(s.deps, viewer, { ...query, target })).attachmentSearch,
        ).toBeNull();
      }
    });

    it('索引の版が古ければ、いまの公開中の版の本文にある PDF だけで一致を確かめ直す（差し替えて外した PDF の文字では返さない）', async () => {
      const hit = (noteId: string) => ({
        noteId,
        revision: 1,
        body: linkTo(table, '測定表.pdf'),
        headings: [],
        attachments: [tableFile],
      });
      const s = setup({
        page: { hits: [hit('n-replaced'), hit('n-kept')], next: null },
        listed: [
          summary({ id: 'n-replaced', revision: 2 }),
          summary({ id: 'n-kept', revision: 2 }),
        ],
        published: [
          {
            id: 'n-replaced',
            revision: 2,
            body: linkTo(replacement, '新しい表.pdf'),
            headings: [],
          },
          {
            id: 'n-kept',
            revision: 2,
            body: `前置き ${linkTo(table, '測定表.pdf')}`,
            headings: [],
          },
        ],
      });
      const page = await searchNotes(s.deps, viewer, { ...query, target: 'withAttachments' });
      expect(page.results.map((r) => [r.note.id, r.revision, r.matchedIn])).toEqual([
        ['n-kept', 2, 'attachment'],
      ]);
    });

    it('添付ファイルを含めた探し方が失敗したら、題と本文だけで探し直して返し、PDF を探せなかったこととそのわけを返す', async () => {
      const s = setup({
        page: {
          hits: [
            { noteId: 'n-1', revision: 1, body: 'E-1234 の対処', headings: [], attachments: [] },
          ],
          next: null,
        },
        listed: [summary({ id: 'n-1' })],
        failWithAttachments: true,
      });
      const page = await searchNotes(s.deps, viewer, { ...query, target: 'withAttachments' });
      expect(s.queries.map((q) => q.target)).toEqual(['withAttachments', 'any']);
      expect(page.results.map((r) => [r.note.id, r.matchedIn])).toEqual([['n-1', 'body']]);
      expect(page.attachmentSearch).toEqual({
        status: 'failed',
        error: new Error('添付ファイルの索引を読めない'),
      });
    });
  });
});
