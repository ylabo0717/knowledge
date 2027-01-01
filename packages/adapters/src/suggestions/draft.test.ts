import {
  applySuggestion,
  createNote,
  createReaderSuggestion,
  createSuggestion,
  listSuggestions,
  type NewSuggestionInput,
  publishNote,
  type SessionViewer,
  type TokenViewer,
  updateNote,
} from '@knowledge/core';
import { afterAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { WorkerMarkdownRenderer } from '../markdown/worker.js';
import { MemoryNoteRepository } from '../notes/memory.js';
import { ManualTimers } from '../testing/manual-timers.js';
import { MemoryApiTokenRepository } from '../tokens/memory.js';
import { MemoryUserRepository } from '../users/memory.js';
import { MemorySuggestionRepository } from './memory.js';

/**
 * 本物の Markdown の読み取りで、修正提案を預かり、下書きが変わってから入れる。
 * 順番と権限は core の suggestions.oracle.test.ts、段落の見分け方は packages/markdown の text-blocks で確かめる
 */
const markdown = new WorkerMarkdownRenderer({ threads: 1, timers: new ManualTimers() });
afterAll(() => markdown.close());

const clock = { now: () => new Date('2026-12-31T10:00:00+09:00') };

async function setup(body: string) {
  const users = new MemoryUserRepository();
  const notes = new MemoryNoteRepository(users);
  const suggestions = new MemorySuggestionRepository(users, notes);
  const deps = { notes, suggestions, markdown, ids: uuidV7Ids, clock };
  const userId = users.insert({ handle: 'alice' });
  const secret = 'secret';
  const saved = { userId, secret, scopes: [], expiresAt: null, revokedAt: null, name: 'レビュー' };
  const tokenId = new MemoryApiTokenRepository(users).insert(saved);
  const writer: SessionViewer = { kind: 'session', userId, role: 'member' };
  const ai: TokenViewer = { kind: 'token', userId, tokenId, scopes: ['notes:suggest'] };
  const created = await createNote(
    deps,
    writer,
    { title: '題', tags: [], emoji: null, body, visibility: 'public' },
    null,
  );
  if (created.kind !== 'created') throw new Error('ノートを作れない');
  const { id } = created.draft;
  const current = async () => {
    const draft = await notes.findDraft(id);
    if (draft === null) throw new Error('下書きがない');
    return draft;
  };
  /** 公開して、ほかの人が読んで選んだ文を送る */
  const read = async ([prefix, exact, suffix]: [string, string, string], replacement: string) => {
    const published = await publishNote(
      {
        ...{ ...deps, users: { findActiveByHandles: async () => [] } },
        attachments: { findUploaded: async () => [] },
        secrets: { scan: async () => ({ findings: [], complete: true }) },
      },
      writer,
      id,
      0,
      { visibility: 'public', publishedRevision: null, readers: [] },
    );
    expect(published.kind).toBe('published');
    const reader: SessionViewer = {
      ...{ kind: 'session', role: 'member' },
      userId: users.insert({ handle: 'bob' }),
    };
    const input = { exact, prefix, suffix, revision: 1, replacement, reason: null };
    return createReaderSuggestion(deps, reader, id, input);
  };
  return {
    read,
    body: async () => (await current()).body,
    suggest: async (original: string, replacement: string, heading?: string) => {
      const input: NewSuggestionInput = {
        original,
        replacement,
        heading,
        reason: '読みにくい',
        category: null,
        priority: null,
        evidence: null,
      };
      return createSuggestion(deps, ai, id, (await current()).version, input);
    },
    write: async (next: string) => {
      const written = await updateNote(deps, writer, id, (await current()).version, { body: next });
      expect(written.kind).toBe('updated');
    },
    /** 一覧が添えた位置から読める、改行をそろえた下書きの文 */
    placed: async () => {
      const body = (await current()).body.replaceAll('\r\n', '\n');
      const list = await listSuggestions(deps, writer, id, { withClosed: false });
      return list?.suggestions.map(({ at }) => (at === null ? null : body.slice(at, at + 8)));
    },
    states: async () =>
      (await listSuggestions(deps, writer, id, { withClosed: false }))?.suggestions.map(
        ({ state }) => state,
      ),
    apply: async (suggestionId: string) =>
      (await applySuggestion(deps, writer, id, suggestionId, (await current()).version)).kind,
  };
}
type Created = Awaited<
  ReturnType<typeof createSuggestion> | ReturnType<typeof createReaderSuggestion>
>;
const idOf = (result: Created) => {
  if (result.kind !== 'saved') throw new Error(`預かれない: ${result.kind}`);
  return result.suggestion.id;
};

const BODY = '# 準備\n\n鍵をを用意する。\n\n# 手順\n\n鍵を回す。もう一度回す。\n';

describe('下書きへの修正提案と、本物の Markdown', () => {
  it.each<[string, string, [string, string, string?], string]>([
    ['段落の中の文', BODY, ['をを', 'を'], BODY.replace('をを', 'を')],
    ['絵文字と、2 つ分の字のあと', '🍣と𠮷野家へ行く🍣', ['へ', 'に'], '🍣と𠮷野家に行く🍣'],
    ['絵文字そのもの', '寿司🍣を🍺と', ['🍣', '🍤'], '寿司🍤を🍺と'],
    [
      '同じ文が 2 つの節にあるとき、選んだ節のほう',
      '# 前\n\n同じ文です。\n\n# 後\n\n同じ文です。\n',
      ['同じ文です', '違う文です', '後'],
      '# 前\n\n同じ文です。\n\n# 後\n\n違う文です。\n',
    ],
    [
      '引用とリストの中',
      '> 引用のの文\n\n- 項目のの文',
      ['項目のの', '項目の'],
      '> 引用のの文\n\n- 項目の文',
    ],
    ['強調の隣', 'とても**大事**なな話', ['なな', 'な'], 'とても**大事**な話'],
  ])('%s だけを替える', async (_, body, [original, replacement, heading], expected) => {
    const note = await setup(body);
    expect(await note.apply(idOf(await note.suggest(original, replacement, heading)))).toBe(
      'applied',
    );
    expect(await note.body()).toBe(expected);
  });

  it.each([
    ['見出し', '# 誤字の題\n\n本文'],
    ['表', '| 列 |\n| --- |\n| 誤字の題 |'],
    ['コード', '`誤字の題`'],
    ['コードの囲み', '```\n誤字の題\n```'],
    ['リンクの文字', '[誤字の題](https://example.com/)'],
    ['リンクの題', '[リンク](https://example.com/ "誤字の題")'],
    ['内部リンク', '[[誤字の題]]'],
    ['強調', '**誤字の題**'],
    ['強調をまたぐ所', '誤字**の**題'],
    ['HTML コメント', '本文\n\n<!-- 誤字の題 -->'],
    ['脚注の説明', '本文[^1]\n\n[^1]: 誤字の題'],
  ])('%s の中の文は、別の code で断る', async (_, body) => {
    const note = await setup(body);
    const original = body.includes('誤字**') ? '誤字**の**題' : '誤字の題';
    expect(await note.suggest(original, '正しい題')).toEqual({ kind: 'original_not_plain' });
  });

  it.each([
    ['番号', '#12'],
    ['内部リンク', '[[題]]'],
    ['リンク', '[題](https://example.com/)'],
    ['メンション', ' @bob '],
    ['URL', 'https://example.com/'],
    ['強調', '**強く**'],
    ['コード', '`x`'],
    ['HTML', '<b>'],
    ['逃がし', '\\*'],
    ['文字参照', '&amp;'],
  ])('入れると %s になる文は断る', async (_, replacement) => {
    const note = await setup('ここ を 直す');
    expect(await note.suggest('を', replacement)).toEqual({ kind: 'replacement_not_plain' });
  });

  it('段落の先頭に入れると、見出しやリストになる文は断る', async () => {
    const note = await setup('最初の文');
    for (const replacement of ['# 最初', '- 最初', '> 最初', '1. 最初', '    最初']) {
      expect(await note.suggest('最初', replacement)).toEqual({ kind: 'replacement_not_plain' });
    }
  });

  it.each<[string, 'applied' | 'changed' | 'ambiguous', (body: string) => string]>([
    ['別の段落だけが変わった', 'applied', (b) => b.replace('もう一度', 'さらに')],
    ['上に節が増えて、位置がずれた', 'applied', (b) => `# はじめに\n\n前書き🍣\n\n${b}`],
    ['段落の別の所が変わった', 'changed', (b) => b.replace('用意する', '用意します')],
    ['直す文がもう直っている', 'changed', (b) => b.replace('をを', 'を')],
    ['上の見出しが変わった', 'changed', (b) => b.replace('# 準備', '# 支度')],
    ['段落が消えた', 'changed', () => '# 手順\n'],
    ['段落がコードの囲みに入った', 'changed', (b) => b.replace('# 準備\n', '# 準備\n\n```\n')],
    [
      '段落が HTML コメントに入った',
      'changed',
      (b) => b.replace('鍵をを用意する。', '<!--\n鍵をを用意する。\n-->'),
    ],
    ['同じ見出しと段落が増えた', 'ambiguous', (b) => `${b}\n# 準備\n\n鍵をを用意する。\n`],
  ])('%s あとは、%s', async (_, expected, edit) => {
    const note = await setup(BODY);
    const id = idOf(await note.suggest('をを', 'を'));
    const changed = edit(BODY);
    await note.write(changed);
    expect(await note.states()).toEqual([expected === 'applied' ? 'ready' : 'needs_review']);
    expect(await note.apply(id)).toBe(expected);
    expect(await note.body()).toBe(
      expected === 'applied' ? changed.replace('をを', 'を') : changed,
    );
  });

  it.each([
    ['LF', BODY],
    ['CRLF', BODY.replaceAll('\n', '\r\n')],
  ])('改行が %s の下書きで、直す文の位置を、改行を LF にそろえた本文で返す', async (_, body) => {
    const note = await setup(body);
    await note.suggest('もう一度', 'さらに');
    await note.write(`# 前書き\r\n\r\n🍣\n\n${body}`);
    expect(await note.placed()).toEqual(['もう一度回す。\n']);
  });

  it('同じ見出しと段落が 2 つあるうちは預からず、片方が消えても残ったほうを書き換えない', async () => {
    const twice = '# 準備\n\n鍵をを用意する。\n\n# 準備\n\n鍵をを用意する。\n';
    const note = await setup(twice);
    expect(await note.suggest('をを', 'を')).toEqual({ kind: 'text_not_unique' });
    // 節を選んでも、あとで見分けられない
    expect(await note.suggest('をを', 'を', '準備')).toEqual({ kind: 'text_not_unique' });
    await note.write('# 準備\n\n鍵をを用意する。\n');
    expect(await note.states()).toEqual([]);
  });

  it('同じ見出しが 2 つあっても、段落が違えば見分け、直す段落の節が消えたら別の節を書き換えない', async () => {
    const note = await setup('# 準備\n\n鍵をを用意する。\n\n# 準備\n\n箱をを用意する。\n');
    const id = idOf(await note.suggest('鍵をを', '鍵を'));
    await note.write('# 準備\n\n箱をを用意する。\n');
    expect(await note.apply(id)).toBe('changed');
    expect(await note.body()).toBe('# 準備\n\n箱をを用意する。\n');
  });

  it('2 件のうち 1 件を入れたあと、別の段落の案はそのまま入り、同じ段落の案は見直しになる', async () => {
    const note = await setup(BODY);
    const first = idOf(await note.suggest('をを', 'を'));
    const samePlace = idOf(await note.suggest('用意', '準備'));
    const elsewhere = idOf(await note.suggest('もう一度', 'さらに'));
    expect(await note.apply(first)).toBe('applied');
    expect(await note.states()).toEqual(['needs_review', 'ready']);
    expect(await note.apply(samePlace)).toBe('changed');
    expect(await note.apply(elsewhere)).toBe('applied');
    expect(await note.body()).toBe(BODY.replace('をを', 'を').replace('もう一度', 'さらに'));
  });
});

describe('公開中の版を読んだ人が選んだ文と、本物の Markdown', () => {
  it.each<[string, string, [string, string, string], string]>([
    [
      '同じ文のある 2 つの段落の、後ろのほう',
      '鍵を回す。\n\n鍵を抜く。',
      ['鍵を回す。\n', '鍵', 'を抜く。'],
      '鍵を回す。\n\n★を抜く。',
    ],
    [
      '同じ文がリンクにもある所',
      '[鍵](https://example.com/)と鍵の話',
      ['鍵と', '鍵', 'の話'],
      '[鍵](https://example.com/)と★の話',
    ],
    [
      '同じ文の一部がコードにもある所',
      '`foo_bar` と foobar と 2 * 3',
      ['foo_bar と ', 'foobar', ' と 2 * 3'],
      '`foo_bar` と ★ と 2 * 3',
    ],
    [
      '同じ文が見出しにもある所',
      '## 鍵\n\n箱の鍵の話',
      ['箱の', '鍵', 'の話'],
      '## 鍵\n\n箱の★の話',
    ],
    [
      '同じ文が表とリストと引用にもある所',
      '| 列 |\n| --- |\n| 鍵 |\n\n- 鍵\n\n> 鍵\n> の中\n\n箱の鍵の話',
      ['箱の', '鍵', 'の話'],
      '| 列 |\n| --- |\n| 鍵 |\n\n- 鍵\n\n> 鍵\n> の中\n\n箱の★の話',
    ],
    ['強調の隣', 'とても**大事**な鍵', ['大事な', '鍵', ''], 'とても**大事**な★'],
    ['リストの項目', '- 箱\n- 鍵🍣', ['箱\n', '鍵', '🍣'], '- 箱\n- ★🍣'],
  ])('%s だけを替える', async (_, body, selected, expected) => {
    const note = await setup(body);
    expect(await note.apply(idOf(await note.read(selected, '★')))).toBe('applied');
    expect(await note.body()).toBe(expected);
  });

  it.each<[string, string, [string, string, string], string]>([
    [
      '文字参照で書いた同じ文の所',
      '手順\n\n手&#38918;\n\n終',
      ['手順\n', '手順', '\n終'],
      'original_not_plain',
    ],
    [
      '同じ文が前にある、装飾をまたぐ文',
      '手順\n\n[x](手順a)\n\n手**順**\n\n終',
      ['手順\nx\n', '手順', '\n終'],
      'original_not_plain',
    ],
    ['記法の記号だけ', '*あ* と 2 * 3', ['あ と 2 ', '*', ' 4'], 'original_not_plain'],
    ['見えない文字だけ', 'あ\n\nい', ['あ', '\n', 'い'], 'original_not_plain'],
    [
      'リンクだけにある文',
      '[鍵](https://example.com/)の話',
      ['', '鍵', 'の話'],
      'original_not_plain',
    ],
    ['表のセル', '| 列 |\n| --- |\n| 鍵 |', ['列\n', '鍵', ''], 'original_not_plain'],
    ['HTML の中', '<details><summary>鍵</summary></details>', ['', '鍵', ''], 'original_not_plain'],
    ['装飾をまたぐ文', 'とても**大事**な鍵', ['とて', 'も大事', 'な'], 'original_not_plain'],
    ['見分けられない 2 か所', '鍵の話\n\n鍵の話', ['', '鍵の話', '\n鍵の話'], 'text_not_unique'],
  ])('%s は、推測せずに断る', async (_, body, selected, kind) => {
    const note = await setup(body);
    expect(await note.read(selected, '★')).toEqual({ kind });
  });
});
