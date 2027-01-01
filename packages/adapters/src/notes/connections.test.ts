import {
  changeVisibility,
  createNote,
  listConnections,
  type MarkdownRenderer,
  type NoteLinkRef,
  previewMarkdown,
  publishNote,
  reindexNote,
  trashNote,
  trashScope,
  updateNote,
  type Viewer,
  type Visibility,
} from '@knowledge/core';
import { linkRefsIn, renderNote } from '@knowledge/markdown';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryAttachmentRepository } from '../attachments/memory.js';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { WorkerMarkdownRenderer } from '../markdown/worker.js';
import { MemorySearchIndex } from '../search/memory.js';
import { MemoryUserRepository } from '../users/memory.js';
import { MemoryNoteRepository } from './memory.js';

/**
 * 中核の listConnections を、メモリーのノートと検索の索引、本物の Markdown の変換（見出し・リンクのまわり）で動かす。
 * ノートの文は、検索の評価データ（.claude/skills/verify-knowledge/scripts/semantic/eval-set.json）のもの
 */

/** 連携バッチのエラーコード一覧（評価データの batch-error-list） */
const ERROR_LIST = {
  title: '連携バッチのエラーコード一覧',
  markdown: `連携バッチが返すエラーコードと、最初に見るところ。

## ERR_41

接続先の認証に失敗した。証明書の期限を確かめる。

## ERR_42

同じ要求を二重に送った。詳しくは「ERR_42 二重送信エラーの対処」を読む。

## ERR_43

応答待ちのタイムアウト。再実行の前に相手側で処理済みか確かめ、同じ伝票を二度処理しないように処理済みのものを除く。

## ERR_420

認証トークンの期限切れ。トークンを取り直して再実行する。
`,
};
const DUPLICATE = {
  title: 'ERR_42 二重送信エラーの対処',
  markdown: `受注連携 API が ERR_42 を返したときの手順。ERR_42 は同じ受注を短い間に 2 回送ったことを示す。

## 原因

画面の送信ボタンを続けて押した、または通信の再試行で同じ要求が届いた。
`,
};
const TIMEOUT = {
  title: 'ERR_43 タイムアウト後の再実行で重複を防ぐ手順',
  markdown: '在庫連携バッチが ERR_43（応答待ちのタイムアウト）で止まったときの手順。\n',
};
const TOKEN = {
  title: 'ERR_420 認証トークンの期限切れ',
  markdown:
    '外部の物流サービスの API が ERR_420 を返したら、認証トークンの有効期限（24 時間）が切れている。\n',
};

/** 何かが起きる前に 1 度だけ差し込む処理。つながりを調べている途中の、ほかの人の書き込みを決まった順で起こす */
class InterruptibleNotes extends MemoryNoteRepository {
  beforeLinks: () => Promise<void> = async () => {};
  beforeBodies: () => Promise<void> = async () => {};

  override async listOutgoingLinks(sourceId: string, readableBy: string) {
    await this.beforeLinks();
    return super.listOutgoingLinks(sourceId, readableBy);
  }

  override async findPublishedBodies(ids: string[], readableBy: string) {
    await this.beforeBodies();
    return super.findPublishedBodies(ids, readableBy);
  }
}

function setup(renderer?: Pick<MarkdownRenderer, 'render'>) {
  let minute = 0;
  const clock = { now: () => new Date(Date.UTC(2026, 11, 22, 0, minute)) };
  const users = new MemoryUserRepository();
  const notes = new InterruptibleNotes(users);
  const search = new MemorySearchIndex(users);
  /** 偽なら、リンクの位置を保存する前に公開したノートのように、リンクのまわりを保存しない */
  let savesLinkContexts = true;
  const markdown: Pick<MarkdownRenderer, 'render'> = {
    render: async (body, resolve) => {
      const refs: NoteLinkRef[] = linkRefsIn(body);
      const links = refs.length === 0 ? [] : await resolve.links(refs);
      const targetOf = (matches: (ref: NoteLinkRef) => boolean) =>
        links.find(matches)?.targetId ?? undefined;
      const rendered = await renderNote(body, {
        resolveTitle: (title) => targetOf((ref) => ref.kind === 'title' && ref.title === title),
        resolveNumber: (n) => targetOf((ref) => ref.kind === 'number' && ref.number === n),
      });
      return {
        ...rendered,
        links,
        linkContexts: savesLinkContexts ? rendered.linkContexts : new Map(),
      };
    },
  };
  const deps = {
    notes,
    users,
    search,
    attachments: new MemoryAttachmentRepository(),
    ids: uuidV7Ids,
    clock,
    markdown: renderer ?? markdown,
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  };
  const user = (handle: string, role: 'member' | 'admin' = 'member'): Viewer => ({
    kind: 'session',
    userId: users.insert({ handle, displayName: `${handle} さん`, role }),
    role,
  });

  /** 公開したノートの索引を、ジョブ処理と同じく、いまの状態に合わせる */
  const reindex = (id: string) => reindexNote(deps, id);
  const publish = async (owner: Viewer, id: string) => {
    const draft = await notes.findDraft(id);
    if (draft === null) throw new Error('下書きがない');
    const { version, visibility, publishedRevision, readers } = draft;
    const target = {
      visibility,
      publishedRevision,
      readers: readers.map(({ handle }) => handle),
    };
    const { kind } = await publishNote(deps, owner, id, version, target);
    expect(kind).toBe('published');
  };
  const draft = async (
    owner: Viewer,
    content: { title: string; markdown: string; visibility?: Visibility; tags?: string[] },
  ) => {
    const { title, markdown: body, visibility = 'public', tags = [] } = content;
    const note = { title, tags, emoji: null, aiGenerated: false, body, visibility };
    const created = await createNote(deps, owner, note, null);
    if (created.kind !== 'created') throw new Error(created.kind);
    return created.draft.id;
  };
  /** 1 分ずつ時刻を進めて、ノートを作って公開し、索引に入れる */
  const write = async (owner: Viewer, content: Parameters<typeof draft>[1]) => {
    minute++;
    const id = await draft(owner, content);
    await publish(owner, id);
    await reindex(id);
    return id;
  };
  /** 本文を書き直して公開し直す。索引はまだ古いまま */
  const revise = async (owner: Viewer, id: string, body: string) => {
    minute++;
    const version = (await notes.findDraft(id))?.version ?? 0;
    expect((await updateNote(deps, owner, id, version, { body })).kind).toBe('updated');
    await publish(owner, id);
  };
  const hide = async (owner: Viewer, id: string) => {
    const publishedRevision = (await notes.findDraft(id))?.publishedRevision ?? null;
    await changeVisibility(deps, owner, id, { visibility: 'private' }, { publishedRevision });
  };
  const trash = async (owner: Viewer, id: string) => {
    const seen = await notes.findDraft(id);
    if (!seen) throw new Error('下書きがない');
    return trashNote(deps, owner, id, seen, (scope) => scope === trashScope(seen));
  };

  const connect = (
    viewer: Viewer,
    id: string,
    query: { revision?: number; heading?: string; limit?: number } = {},
  ) => listConnections(deps, viewer, { id, revision: 1, limit: 5, ...query });
  /** 見つかったつながりの、相手の題と、参照の向きと範囲・候補の理由の種類だけ */
  const outline = async (...args: Parameters<typeof connect>) => {
    const result = await connect(...args);
    if (result.kind !== 'found') throw new Error(result.kind);
    return {
      relations: result.relations.map((r) => `${r.direction}/${r.scope} ${r.note.title}`),
      suggestions: result.suggestions.map(
        (s) => `${s.reasons.map((r) => r.kind).join('+')} ${s.note.title}`,
      ),
      truncated: result.truncated,
    };
  };

  return {
    deps,
    publish,
    notes,
    user,
    draft,
    write,
    revise,
    hide,
    trash,
    reindex,
    connect,
    outline,
    withoutLinkContexts: () => {
      savesLinkContexts = false;
    },
  };
}

describe('題で書いたリンクの公開', () => {
  const renderer = new WorkerMarkdownRenderer();
  afterAll(() => renderer.close());
  it.each([{ title: '索引の改題' }, { body: '[[組立 & 検査]] に追記' }])(
    '旧名が再利用されてもプレビューと再公開で参照先と被リンクを保つ %o',
    async (change) => {
      const s = setup(renderer);
      const a = s.user('alice');
      const b = s.user('bob');
      const title = '組立 & 検査';
      const markdown = '[[組立 & 検査]]';
      const target = await s.write(a, { title, markdown: '元の定義' });
      const source = await s.write(b, { title: '索引', markdown });
      await updateNote(s.deps, a, target, 0, { title: '旧定義' });
      await s.publish(a, target);
      const other = await s.write(a, { title, markdown: '物流' });
      await updateNote(s.deps, b, source, 0, change);
      const href = `href="/notes/${target}"`;
      expect(
        await previewMarkdown(s.deps, b, change.body ?? markdown, { sourceId: source }),
      ).toMatchObject({ html: expect.stringContaining(href) });
      await s.publish(b, source);
      expect((await s.notes.findById(source))?.renderedHtml).toContain(href);
      expect(await s.notes.listBacklinks(target, a.userId)).toMatchObject([
        { note: { id: source } },
      ]);
      expect(await s.notes.listBacklinks(other, a.userId)).toEqual([]);
      await s.hide(a, target);
      await s.revise(b, source, `${markdown} を参照`);
      const hidden = (await s.notes.findById(source))?.renderedHtml;
      expect(hidden).toContain('wikilink-unavailable');
      expect(hidden).not.toContain(target);
      expect(hidden).not.toContain(other);
      await s.revise(b, source, `${markdown} を再び参照`);
      expect((await s.notes.findById(source))?.renderedHtml).not.toContain(other);
      expect(await s.notes.listBacklinks(other, a.userId)).toEqual([]);
      await s.revise(b, source, `[選び直し](/notes/${other})`);
      expect(await s.notes.listBacklinks(other, a.userId)).toMatchObject([
        { note: { id: source } },
      ]);
    },
  );
  it('未確定のタイトルで候補が 1 件になれば、次のプレビューと公開でリンクになる', async () => {
    const s = setup(renderer);
    const a = s.user('alice');
    const title = '製造用語';
    const target = await s.write(a, { title, markdown: '成形' });
    const other = await s.write(a, { title, markdown: '研磨' });
    const source = await s.write(a, { title: '索引', markdown: '[[製造用語]]' });
    await s.trash(a, other);
    const body = '[[製造用語]] に追記';
    expect(await previewMarkdown(s.deps, a, body, { sourceId: source })).toMatchObject({
      html: expect.stringContaining(target),
    });
    await s.revise(a, source, body);
    expect(await s.notes.listBacklinks(target, a.userId)).toMatchObject([{ note: { id: source } }]);
  });
  it('同名の候補が複数なら新規作成にも誘導せず、選んだ ID だけにリンクする', async () => {
    const s = setup(renderer);
    const a = s.user('alice');
    const title = '製造用語';
    const one = await s.write(a, { title, markdown: '成形' });
    const two = await s.write(a, { title, markdown: '研磨' });
    const source = await s.write(a, { title: '索引', markdown: '[[製造用語]]' });
    const html = (await s.notes.findById(source))?.renderedHtml;
    expect(html).toContain('wikilink-ambiguous');
    expect(html).not.toContain('/notes/');
    const selected = `[製造用語](/notes/${one})`;
    expect(await previewMarkdown(s.deps, a, selected, { sourceId: source })).toMatchObject({
      html: expect.stringContaining(one),
    });
    await s.revise(a, source, selected);
    expect((await s.notes.findById(source))?.renderedHtml).toContain(one);
    expect(await s.notes.listBacklinks(two, a.userId)).toEqual([]);
  });
});

const NOTHING = { relations: [], suggestions: [], truncated: false };

describe('listConnections の候補', () => {
  it('ERR_42 の節から、題で言及し同じコードもある対処の記事 1 件を、2 つの理由と、起点と相手の版・節・文を付けて返す', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const list = await s.write(alice, ERROR_LIST);
    const duplicate = await s.write(bob, DUPLICATE);
    await s.write(bob, TIMEOUT);
    await s.write(bob, TOKEN);

    const heading = { text: 'ERR_42', anchor: 'err_42' };
    const from = { noteId: list, revision: 1, heading };
    expect(await s.connect(alice, list, { heading: 'err_42' })).toEqual({
      kind: 'found',
      typedRelations: [],
      source: { note: expect.objectContaining({ id: list }), revision: 1, heading },
      relations: [],
      suggestions: [
        {
          note: expect.objectContaining({ id: duplicate, title: DUPLICATE.title }),
          revision: 1,
          sharedTags: [],
          reasons: [
            {
              kind: 'title_mention',
              sameTitle: false,
              evidence: {
                ...from,
                text: '同じ要求を二重に送った。詳しくは「ERR_42 二重送信エラーの対処」を読む。',
              },
            },
            {
              kind: 'same_identifier',
              identifier: 'ERR_42',
              evidence: { ...from, text: 'ERR_42' },
              targetEvidence: {
                noteId: duplicate,
                revision: 1,
                heading: null,
                text: '受注連携 API が ERR_42 を返したときの手順。ERR_42 は同じ受注を短い間に 2 回送ったことを示す。',
              },
            },
          ],
        },
      ],
      truncated: false,
    });
  });

  it('同じコードの記事がいくつもあれば、共通のタグがあるものを先に選ぶ。なくても外さず、コードの途中までの一致は候補にしない', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    const note = (title: string, tags: string[], markdown = 'ERR_43 が出る。') => ({
      title,
      tags,
      markdown,
    });
    const image = await s.write(alice, note('画像変換ツールのエラー', ['画像', 'ImgConv']));
    await s.write(bob, note('縦長の写真を変換できない', ['imgconv'], 'err_43 が出る。'));
    await s.write(bob, note('向きの情報を読めない', ['ImgConv']));
    await s.write(bob, { ...note('自分だけの記録', ['ImgConv']), visibility: 'private' });
    await s.write(bob, note('待ち時間の決め方', ['通信']));
    await s.write(bob, note('覚え書き', []));
    await s.write(bob, note('別の番号', ['ImgConv'], 'ERR_430 が出る。'));
    const reasonsOf = async (query = {}) => {
      const result = await s.connect(alice, image, query);
      if (result.kind !== 'found') throw new Error(result.kind);
      return result.suggestions.map(({ note: { title }, sharedTags }) => [title, ...sharedTags]);
    };
    const all = [
      ['向きの情報を読めない', 'ImgConv'],
      ['縦長の写真を変換できない', 'ImgConv'],
      ['覚え書き'],
      ['待ち時間の決め方'],
    ];
    expect(await reasonsOf()).toEqual(all);
    expect(await reasonsOf({ limit: 1 })).toEqual(all.slice(0, 1));
  });

  it('同じコードの新しい記事が返せる件数より多くても、共通のタグがある古い記事を漏らさない', async () => {
    const s = setup();
    const alice = s.user('alice');
    const write = (title: string, tags: string[]) =>
      s.write(alice, { title, tags, markdown: 'ERR_43 が出る。' });
    const image = await write('画像変換ツールのエラー', ['ImgConv']);
    await write('向きの情報を読めない', ['ImgConv']);
    for (let i = 0; i < 25; i++) await write(`ほかの記事 ${i}`, []);
    const result = await s.connect(alice, image, { limit: 20 });
    if (result.kind !== 'found') throw new Error(result.kind);
    expect(result.suggestions).toHaveLength(20);
    expect(result.suggestions[0]?.note.title).toBe('向きの情報を読めない');
  });

  it('対処の記事がない ERR_41 の節からは何も返さず、ERR_42 と ERR_420 の記事は混ぜない（件数にも数えない）', async () => {
    const s = setup();
    const alice = s.user('alice');
    const list = await s.write(alice, ERROR_LIST);
    for (const content of [DUPLICATE, TIMEOUT, TOKEN]) await s.write(alice, content);

    expect(await s.outline(alice, list, { heading: 'err_41' })).toEqual(NOTHING);
    expect(await s.outline(alice, list, { heading: 'err_42', limit: 1 })).toEqual({
      ...NOTHING,
      suggestions: [`title_mention+same_identifier ${DUPLICATE.title}`],
    });
    expect(await s.outline(alice, list, { heading: 'err_420' })).toEqual({
      ...NOTHING,
      suggestions: [`same_identifier ${TOKEN.title}`],
    });
  });

  it('同じ題のノートがいくつもあれば、読めるものをすべて sameTitle を付けて返す', async () => {
    const s = setup();
    const [alice, bob, carol] = [s.user('alice'), s.user('bob'), s.user('carol')];
    const list = await s.write(alice, { title: '入口', markdown: '「環境構築」を読む。' });
    const mine = await s.write(alice, {
      title: '環境構築',
      markdown: '手順',
      visibility: 'private',
    });
    const others = await s.write(bob, { title: '環境構築', markdown: '手順' });

    const mentionsOf = async (viewer: Viewer) => {
      const result = await s.connect(viewer, list);
      if (result.kind !== 'found') throw new Error(result.kind);
      return result.suggestions.map(({ note, reasons: [reason] }) => [
        note.id,
        reason?.kind === 'title_mention' && reason.sameTitle,
      ]);
    };
    expect(await mentionsOf(alice)).toEqual([
      [others, true],
      [mine, true],
    ]);
    // ほかの人には、alice の非公開ノートがあることも伝えない
    expect(await mentionsOf(carol)).toEqual([[others, false]]);
  });

  it('題への言及、題にあるコード、起点での言及の位置、古いとしていないもの、公開した日時の新しい順に並べる', async () => {
    const s = setup();
    const alice = s.user('alice');
    const source = await s.write(alice, {
      title: '入口',
      markdown: 'ERR_43 か ERR_42 が出たら「出荷の手順」と「ERR_42 の対処」を読む。',
    });
    await s.write(alice, { title: '出荷の手順', markdown: '本文' });
    await s.write(alice, { title: 'ERR_42 の対処', markdown: '本文' });
    await s.write(alice, { title: '題に ERR_42', markdown: '本文' });
    await s.write(alice, { title: '題に ERR_43', markdown: '本文' });
    await s.write(alice, { title: '古い記録', markdown: 'err_43 が出た' });
    await s.write(alice, { title: '新しい記録', markdown: 'ERR_43 と ERR_42 が出た' });
    await s.write(alice, { title: '別の記録', markdown: 'ERR_42 が出た' });
    // いちばん新しいが、書いた人が古いとした
    const old = await s.write(alice, { title: '旧版の記録', markdown: 'ERR_43 が出た' });
    await s.notes.setStatus(old, alice.userId, { status: 'outdated' }, new Date(0));
    await s.reindex(old);

    const suggestions = [
      'title_mention+same_identifier ERR_42 の対処',
      'title_mention 出荷の手順',
      'same_identifier 題に ERR_43',
      'same_identifier 題に ERR_42',
      'same_identifier+same_identifier 新しい記録',
      'same_identifier 古い記録',
      'same_identifier 旧版の記録',
      'same_identifier 別の記録',
    ];
    expect(await s.outline(alice, source, { limit: 20 })).toEqual({ ...NOTHING, suggestions });
    for (const limit of [1, 2, 3, 4, 5, 6, 7]) {
      expect(await s.outline(alice, source, { limit })).toEqual({
        ...NOTHING,
        suggestions: suggestions.slice(0, limit),
        truncated: true,
      });
    }
  });

  it('題で言及したノートの同じコードは、そのコードのあるノートが limit 件より多くても理由に入れる', async () => {
    const s = setup();
    const alice = s.user('alice');
    await s.write(alice, { title: '古い対処', markdown: 'ERR_42 の対処' });
    for (const n of [1, 2, 3, 4]) {
      await s.write(alice, { title: `ERR_42 の記録 ${n}`, markdown: '本文' });
    }
    const source = await s.write(alice, {
      title: '入口',
      markdown: 'ERR_42 が出たら「古い対処」を読む。',
    });

    expect(await s.outline(alice, source, { limit: 1 })).toEqual({
      ...NOTHING,
      suggestions: ['title_mention+same_identifier 古い対処'],
      truncated: true,
    });
  });

  it('コードが画面に出ないところ（リンクの行き先など）にだけあるノートは返さない。題にあれば返し、相手の根拠は null', async () => {
    const s = setup();
    const alice = s.user('alice');
    const source = await s.write(alice, { title: '入口', markdown: 'ERR_42 が出る。' });
    const hidden = '[手順](https://example.com/ERR_42)';
    await s.write(alice, { title: '行き先だけ', markdown: hidden });
    const inTitle = await s.write(alice, { title: 'ERR_42 の題', markdown: hidden });

    expect(await s.connect(alice, source, { limit: 1 })).toMatchObject({
      suggestions: [
        { note: { id: inTitle }, reasons: [{ kind: 'same_identifier', targetEvidence: null }] },
      ],
      truncated: false,
    });
  });

  it('この節からリンクしている相手は候補から除き、起点へリンクしているだけの相手は残す', async () => {
    const s = setup();
    const alice = s.user('alice');
    await s.write(alice, DUPLICATE);
    await s.write(alice, { title: '別の手順', markdown: 'ERR_42 の別の手順' });
    const source = await s.write(alice, {
      title: '入口',
      markdown: `## 前\n\n[[別の手順]]\n\n## 節\n\nERR_42 は [[${DUPLICATE.title}]] を読む。`,
    });
    await s.write(alice, { title: '入口への記録', markdown: 'ERR_42 は [[入口]] を読む。' });

    expect(await s.outline(alice, source, { heading: '節' })).toEqual({
      relations: [`outgoing/section ${DUPLICATE.title}`, 'incoming/note 入口への記録'],
      suggestions: ['same_identifier 入口への記録', 'same_identifier 別の手順'],
      truncated: false,
    });
    expect((await s.outline(alice, source)).suggestions).toEqual(['same_identifier 入口への記録']);
  });

  it('索引に残った、もう読めないノートが検索の前のほうを埋めていても、その後ろの読めるノートまで読み進めて数える', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const source = await s.write(alice, { title: '入口', markdown: 'ERR_42' });
    await s.write(alice, { title: '古い記録', markdown: 'ERR_42 が出た' });
    await s.write(alice, { title: '新しい記録', markdown: 'ERR_42 が出た' });
    for (let i = 0; i < 10; i++) {
      await s.hide(bob, await s.write(bob, { title: `ERR_42 の秘密 ${i}`, markdown: '' }));
    }

    const [newer, older] = ['same_identifier 新しい記録', 'same_identifier 古い記録'];
    expect(await s.outline(alice, source, { limit: 1 })).toEqual({
      ...NOTHING,
      suggestions: [newer],
      truncated: true,
    });
    expect(await s.outline(alice, source, { limit: 2 })).toEqual({
      ...NOTHING,
      suggestions: [newer, older],
    });
  });

  it('一度に調べるコードの上限を超えたら、返すものがなくても truncated を真にする', async () => {
    const s = setup();
    const alice = s.user('alice');
    const codes = Array.from({ length: 21 }, (_, i) => `ERR_${100 + i}`);
    const within = await s.write(alice, { title: '20 個', markdown: codes.slice(1).join(' ') });
    expect(await s.outline(alice, within)).toEqual(NOTHING);
    const over = await s.write(alice, { title: '21 個', markdown: codes.join(' ') });
    await s.trash(alice, within);
    expect(await s.outline(alice, over)).toEqual({ ...NOTHING, truncated: true });
  });
});

describe('listConnections の参照', () => {
  it('節の中のリンクと、起点へのリンクを、リンクを書いた側の版・節・文を付けて返す。ほかの節のリンクは返さない', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const inside = await s.write(bob, { title: '深い見出しの手順', markdown: '本文' });
    await s.write(bob, { title: '前の手順', markdown: '本文' });
    await s.write(bob, { title: '次の手順', markdown: '本文' });
    const source = await s.write(alice, {
      title: '入口',
      markdown:
        '[[前の手順]]\n\n## 節\n\n### 細目\n\n先に [[深い見出しの手順]] を読む。\n\n## 次\n\n[[次の手順]]',
    });
    const incoming = await s.write(bob, {
      title: '起点を使う記事',
      markdown: '## 準備\n\n[[入口]] の準備をする。',
    });
    await s.revise(bob, incoming, '## 準備\n\n[[入口]] の準備を済ませる。');

    expect(await s.connect(alice, source, { heading: '節' })).toMatchObject({
      relations: [
        {
          note: { id: inside },
          revision: 1,
          direction: 'outgoing',
          scope: 'section',
          evidence: {
            noteId: source,
            revision: 1,
            heading: { text: '細目', anchor: '細目' },
            text: '先に 深い見出しの手順 を読む。',
          },
        },
        {
          note: { id: incoming },
          revision: 2,
          direction: 'incoming',
          scope: 'note',
          evidence: {
            noteId: incoming,
            revision: 2,
            heading: { text: '準備', anchor: '準備' },
            text: '入口 の準備を済ませる。',
          },
        },
      ],
      suggestions: [],
      truncated: false,
    });
    expect((await s.outline(alice, source)).relations).toEqual([
      'outgoing/note 次の手順',
      'outgoing/note 前の手順',
      'outgoing/note 深い見出しの手順',
      'incoming/note 起点を使う記事',
    ]);
  });

  it('位置を保存していないリンクは、節を求めても、節を特定できない関係として根拠なしで返し、候補には重ねない', async () => {
    const s = setup();
    const alice = s.user('alice');
    const target = await s.write(alice, { title: '手順', markdown: '本文' });
    s.withoutLinkContexts();
    const source = await s.write(alice, { title: '入口', markdown: '## 節\n\n[[手順]]「手順」' });

    expect(await s.connect(alice, source, { heading: '節' })).toMatchObject({
      relations: [{ note: { id: target }, direction: 'outgoing', scope: 'note', evidence: null }],
      suggestions: [],
    });
  });

  it('求めた範囲から書いたリンク、候補、残りの関係の順に limit 件まで選び、残りがあれば truncated を真にする', async () => {
    const s = setup();
    const alice = s.user('alice');
    await s.write(alice, { title: '手順', markdown: '本文' });
    await s.write(alice, DUPLICATE);
    const source = await s.write(alice, { title: '入口', markdown: '## 節\n\n[[手順]] ERR_42' });
    await s.write(alice, { title: '起点を使う記事', markdown: '[[入口]]' });

    const outgoing = 'outgoing/section 手順';
    const incoming = 'incoming/note 起点を使う記事';
    const suggestions = [`same_identifier ${DUPLICATE.title}`];
    const at = (limit: number) => s.outline(alice, source, { heading: '節', limit });
    expect(await at(1)).toEqual({ relations: [outgoing], suggestions: [], truncated: true });
    expect(await at(2)).toEqual({ relations: [outgoing], suggestions, truncated: true });
    expect(await at(3)).toEqual({ relations: [outgoing, incoming], suggestions, truncated: false });
    // ノート全体でも、このノートへのリンクは候補を押し出さない
    expect(await s.outline(alice, source, { limit: 2 })).toEqual({
      relations: ['outgoing/note 手順'],
      suggestions,
      truncated: true,
    });
  });
});

describe('listConnections の読める範囲と版', () => {
  it('他人の非公開・ゴミ箱・未公開のノート、索引が古いままの非公開にしたノートと、改版でコードが消えたノートは、返さず truncated にも表さない', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const title = '対処';
    const secret = { title, markdown: 'ERR_42 [[入口]]' };
    const linked = await s.write(bob, { title: '消える手順', markdown: '本文' });
    const source = await s.write(alice, {
      title: '入口',
      markdown: 'ERR_42 は「対処」と [[消える手順]] を読む。',
    });
    await s.write(bob, { ...secret, visibility: 'private' });
    await s.draft(bob, secret);
    await s.trash(bob, await s.write(bob, secret));
    await s.hide(bob, await s.write(bob, secret));
    await s.revise(bob, await s.write(bob, { title: '記録', markdown: 'ERR_42' }), 'ERR_420');
    await s.trash(bob, linked);

    expect(await s.outline(alice, source, { limit: 1 })).toEqual(NOTHING);

    // 読めるノートを 1 件足すと、それだけが出る
    await s.write(bob, secret);
    expect(await s.outline(alice, source, { limit: 20 })).toEqual({
      relations: ['incoming/note 対処'],
      suggestions: ['title_mention+same_identifier 対処'],
      truncated: false,
    });
  });

  it('起点を読めなければ not_found。管理者でも他人の非公開ノートからはたどれない', async () => {
    const s = setup();
    const [alice, bob, admin] = [s.user('alice'), s.user('bob'), s.user('admin', 'admin')];
    const hidden = await s.write(alice, { title: '非公開', markdown: '', visibility: 'private' });
    const unpublished = await s.draft(alice, { title: '書きかけ', markdown: '' });
    const trashed = await s.write(alice, { title: 'ゴミ箱', markdown: '' });
    await s.trash(alice, trashed);

    expect((await s.connect(alice, hidden)).kind).toBe('found');
    for (const [viewer, id] of [
      [bob, hidden],
      [admin, hidden],
      [alice, unpublished],
      [alice, trashed],
      [alice, 'not-a-uuid'],
    ] as const) {
      expect(await s.connect(viewer, id)).toEqual({ kind: 'not_found' });
    }
  });

  it('求めた版がいまの公開中の版でなければ、見出しを調べる前に、いまの版の番号を返す。ない見出しは heading_not_found', async () => {
    const s = setup();
    const alice = s.user('alice');
    const source = await s.write(alice, { title: '入口', markdown: '## 前の節' });
    await s.revise(alice, source, '## 新しい節');

    const stale = { revision: 1, heading: '前の節' };
    expect(await s.connect(alice, source, stale)).toEqual({
      kind: 'revision_changed',
      revision: 2,
    });
    expect(await s.connect(alice, source, { ...stale, revision: 2 })).toEqual({
      kind: 'heading_not_found',
    });
  });

  it('調べている途中で起点が公開し直されたら、古い節と新しいリンクを混ぜずに revision_changed を、読めなくなったら not_found を返す', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    await s.write(alice, { title: '手順', markdown: '本文' });
    const source = await s.write(alice, { title: '入口', markdown: '## 節\n\n本文' });

    s.notes.beforeLinks = () => s.revise(alice, source, '## 節\n\n[[手順]]');
    expect(await s.connect(bob, source, { heading: '節' })).toEqual({
      kind: 'revision_changed',
      revision: 2,
    });
    s.notes.beforeLinks = () => s.hide(alice, source);
    expect(await s.connect(bob, source, { revision: 2 })).toEqual({ kind: 'not_found' });
  });

  it('公開し直したあと索引が追いつくまでは、コードが残っていても候補にしない', async () => {
    const s = setup();
    const alice = s.user('alice');
    const source = await s.write(alice, { title: '入口', markdown: 'ERR_42' });
    const target = await s.write(alice, DUPLICATE);
    await s.revise(alice, target, 'ERR_42 の書き直した本文');
    expect(await s.outline(alice, source)).toEqual(NOTHING);
    await s.reindex(target);
    expect((await s.outline(alice, source)).suggestions).toEqual([
      `same_identifier ${DUPLICATE.title}`,
    ]);
  });

  it('調べている途中で相手が公開し直されたら、前の題や版と新しい本文を組み合わせずに除く', async () => {
    const s = setup();
    const alice = s.user('alice');
    const source = await s.write(alice, { title: '入口', markdown: 'ERR_42' });
    const target = await s.write(alice, DUPLICATE);

    s.notes.beforeBodies = () => s.revise(alice, target, 'ERR_42 の書き直した本文');
    expect(await s.outline(alice, source)).toEqual(NOTHING);
    s.notes.beforeBodies = async () => {};
    await s.reindex(target);
    expect(await s.connect(alice, source)).toMatchObject({
      suggestions: [{ revision: 2, reasons: [{ targetEvidence: { revision: 2 } }] }],
    });
  });
});
