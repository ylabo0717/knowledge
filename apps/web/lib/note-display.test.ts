import { describe, expect, it } from 'vitest';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import {
  commentAiLabel,
  commentHint,
  feedKindLabel,
  feedRevisionLabel,
  isNewNotePath,
  likeHint,
  newNotePath,
  newSearchPath,
  noteCardPath,
  noteWords,
  searchPageStart,
  searchPath,
  searchQueryOf,
  tagOfParam,
  tagParam,
  tagPath,
  userPath,
} from './note-display';

const { aiLabel, authorName, displayTitle, formatDateTime } = jaNoteWords;
const english = noteWords(wordsIn('NoteWords', 'en'), 'en', 'Asia/Tokyo');

describe('ノートの表示', () => {
  it('題が空なら「無題」', () => {
    expect(displayTitle('')).toBe('無題');
    expect(displayTitle('  ')).toBe('無題');
    expect(displayTitle('設計メモ')).toBe('設計メモ');
  });

  it('無効になったアカウントの人は「利用を終了したユーザー」', () => {
    expect(authorName({ displayName: '佐藤 アリス', disabled: false })).toBe('佐藤 アリス');
    expect(authorName({ displayName: '佐藤 アリス', disabled: true })).toBe(
      '利用を終了したユーザー',
    );
  });

  it('日時は日本時間で出す', () => {
    expect(formatDateTime('2026-11-27T01:05:00Z')).toBe('2026/11/27 10:05 JST');
  });

  it('英語では英語の言葉と日時の書き方にする', () => {
    expect(english.displayTitle('')).toBe('Untitled');
    expect(english.authorName({ displayName: '佐藤 アリス', disabled: true })).toBe('Former user');
    expect(english.formatDateTime('2026-11-27T01:05:00Z')).toBe('Nov 27, 2026, 10:05 AM JST');
  });

  it('AI 生成の印を付けたノートにだけ、印の説明を付ける', () => {
    expect(aiLabel({ aiGenerated: true })).toBe('AI が半分以上を書いたノート');
    expect(aiLabel({ aiGenerated: false })).toBeNull();
  });

  it('タグのノートの一覧のパスは、タグをエンコードして /tags/ に続ける', () => {
    expect(tagPath('設計')).toBe('/tags/%E8%A8%AD%E8%A8%88');
    expect(tagPath('c++')).toBe('/tags/c%2B%2B');
    expect(tagPath('a/b')).toBe('/tags/a%2Fb');
  });

  it('カードの行き先は、公開したことのあるノートなら読む画面、まだ公開していないノートなら書く画面', () => {
    // まだ公開していないノートが並ぶのは持ち主の一覧だけなので、押した人はそのまま書き続けられる
    expect(noteCardPath({ id: 'n1', published: true })).toBe('/notes/n1');
    expect(noteCardPath({ id: 'n1', published: false })).toBe('/notes/n1/edit');
    expect(noteCardPath({ id: 'a/b', published: false })).toBe('/notes/a%2Fb/edit');
  });

  it('人のページのパスは、ユーザー名をエンコードして /users/ に続ける', () => {
    expect(userPath('alice')).toBe('/users/alice');
    expect(userPath('a.b+c')).toBe('/users/a.b%2Bc');
    expect(userPath('a/b')).toBe('/users/a%2Fb');
  });

  it('検索の結果のパスは、空でない条件だけを q・match・author・tag・cursor の順に付ける。match は既定（literal）なら付けない', () => {
    expect(searchPath({ q: '設計', match: 'literal', sort: 'relevance', target: 'any' })).toBe(
      '/search?q=%E8%A8%AD%E8%A8%88',
    );
    expect(
      searchPath({
        q: 'a b',
        match: 'all',
        sort: 'relevance',
        target: 'any',
        author: 'alice',
        tag: 'c++',
        cursor: 'x',
      }),
    ).toBe('/search?q=a+b&match=all&author=alice&tag=c%2B%2B&cursor=x');
    expect(
      searchPath({
        q: 'a',
        match: 'literal',
        sort: 'relevance',
        target: 'any',
        author: '',
        tag: undefined,
      }),
    ).toBe('/search?q=a');
  });

  it('並び順・探すところ・期間は、既定（一致順・すべて・絞らない）と違うときだけ、tag の後ろ・cursor の前に付ける', () => {
    expect(
      searchPath({
        q: 'a',
        match: 'all',
        tag: 'db',
        sort: 'updated',
        target: 'title',
        period: '7d',
        cursor: 'x',
      }),
    ).toBe('/search?q=a&match=all&tag=db&sort=updated&target=title&period=7d&cursor=x');
    expect(
      searchPath({ q: 'a', match: 'literal', sort: 'relevance', target: 'any', period: undefined }),
    ).toBe('/search?q=a');
  });

  it('探す範囲は、ブックマーク内（bookmarks）のときだけ期間の後ろ・cursor の前に付け、URL から読み直しても同じ範囲になる', () => {
    const query = {
      q: '障害',
      match: 'all',
      sort: 'updated',
      target: 'title',
      period: '30d',
      scope: 'bookmarks',
      cursor: 'x',
    } as const;
    const path = searchPath(query);
    expect(path).toBe(
      '/search?q=%E9%9A%9C%E5%AE%B3&match=all&sort=updated&target=title&period=30d&scope=bookmarks&cursor=x',
    );
    expect(searchQueryOf(Object.fromEntries(new URL(path, 'http://x').searchParams))).toEqual({
      ...query,
      author: '',
      tag: '',
      related: '',
    });
    expect(searchPath({ ...query, scope: 'all', cursor: undefined })).toBe(
      '/search?q=%E9%9A%9C%E5%AE%B3&match=all&sort=updated&target=title&period=30d',
    );
    // ないか知らない値なら、すべてのノートで探す
    expect(searchQueryOf({ q: 'a' }).scope).toBeUndefined();
    expect(searchQueryOf({ q: 'a', scope: 'mine' }).scope).toBeUndefined();
    // 前の版のリンクに残る、いまはない探すところも、既定の探すところにする
    expect(searchQueryOf({ q: 'a', target: 'withPdf' }).target).toBe('any');
    expect(searchQueryOf({ q: 'a', scope: [' bookmarks ', 'all'] }).scope).toBe('bookmarks');
  });

  it('AI 生成を除く条件（aiGenerated）は、言葉でも絞り込みでも URL に残り、知らない値では除かない。それだけでは絞り込みとみなさない', () => {
    const query = { q: 'a', match: 'all', sort: 'relevance', target: 'any' } as const;
    const path = searchPath({ ...query, aiGenerated: 'hide' });
    expect(path).toBe('/search?q=a&match=all&aiGenerated=hide');
    expect(searchQueryOf(Object.fromEntries(new URL(path, 'http://x').searchParams))).toMatchObject(
      { ...query, aiGenerated: 'hide' },
    );
    expect(searchQueryOf({ q: 'a', aiGenerated: 'only' }).aiGenerated).toBeUndefined();
    const none = { ...query, q: '', aiGenerated: 'hide' } as const;
    expect(searchPageStart(none)).toEqual({ kind: 'noQuery' });
    expect(searchPageStart({ ...none, author: 'alice' })).toMatchObject({
      kind: 'filtered',
      query: { author: 'alice', aiGenerated: 'hide' },
    });
  });

  it('言い換えの関連候補の言葉（related）は、期間の後ろ・cursor の前に付け、前後の空白を除いて読む', () => {
    expect(
      searchPath({
        q: 'a',
        match: 'literal',
        sort: 'relevance',
        target: 'any',
        period: '7d',
        related: 'b c',
        cursor: 'x',
      }),
    ).toBe('/search?q=a&period=7d&related=b+c&cursor=x');
    expect(searchQueryOf({ q: 'a', related: ' b c ' }).related).toBe('b c');
    expect(searchQueryOf({ q: 'a' }).related).toBe('');
  });

  it('URL の並び順・探すところ・期間は、ないか知らない値なら、一致順・すべて・期間で絞らないとして読む', () => {
    expect(
      searchQueryOf({ q: 'a', sort: 'updated', target: 'title', period: '30d' }),
    ).toMatchObject({ sort: 'updated', target: 'title', period: '30d' });
    expect(searchQueryOf({ q: 'a', sort: 'popular', target: 'body', period: '1d' })).toEqual({
      q: 'a',
      match: 'literal',
      sort: 'relevance',
      target: 'any',
      period: undefined,
      author: '',
      tag: '',
      related: '',
      cursor: '',
    });
    expect(searchQueryOf({ q: 'a', sort: [' updated ', 'relevance'] }).sort).toBe('updated');
  });

  it('URL の検索の条件は前後の空白を除き、画面が見せる形の先頭の @・#（全角も）も除いて読む', () => {
    expect(
      searchQueryOf({ q: ' 設計 ', match: 'all', author: '@alice', tag: '#設計', cursor: 'x' }),
    ).toEqual({
      q: '設計',
      match: 'all',
      sort: 'relevance',
      target: 'any',
      author: 'alice',
      tag: '設計',
      related: '',
      cursor: 'x',
    });
    expect(searchQueryOf({ q: ['a', 'b'], author: ' bob ', tag: 'c#' })).toEqual({
      q: 'a',
      match: 'literal',
      sort: 'relevance',
      target: 'any',
      author: 'bob',
      tag: 'c#',
      related: '',
      cursor: '',
    });
    expect(searchQueryOf({ q: 'a', author: '＠alice', tag: '＃設計' })).toEqual({
      q: 'a',
      match: 'literal',
      sort: 'relevance',
      target: 'any',
      author: 'alice',
      tag: '設計',
      related: '',
      cursor: '',
    });
    expect(searchQueryOf({})).toEqual({
      q: '',
      match: 'literal',
      sort: 'relevance',
      target: 'any',
      author: '',
      tag: '',
      related: '',
      cursor: '',
    });
  });

  it('# で始まるタグ（API で付けられる）は、URL に載せて読み直しても同じタグを指す', () => {
    // 読むときに除く先頭の印を 1 つ重ねて載せる
    expect(tagParam('#x')).toBe('##x');
    expect(tagParam('csv')).toBe('csv');
    expect(tagParam('c#')).toBe('c#');
    for (const tag of ['#x', '##x', 'csv', 'C#', 'C++', 'GitHub Copilot', '100%/?&=', '設計']) {
      const path = searchPath({ q: '', match: 'all', sort: 'relevance', target: 'any', tag });
      const params = Object.fromEntries(new URL(path, 'http://x').searchParams);
      expect(searchQueryOf(params).tag).toBe(tag);
      expect(tagOfParam(tagParam(tag))).toBe(tag);
    }
  });

  it('URL のタグは、保存するときと同じくそろえて（全角と半角、続いた空白）読む。大文字と小文字は書かれたまま残す', () => {
    expect(searchQueryOf({ tag: 'ＣＳＶ' }).tag).toBe('CSV');
    expect(searchQueryOf({ tag: '＃ＣＳＶ' }).tag).toBe('CSV');
    expect(searchQueryOf({ tag: ' # GitHub　 Copilot ' }).tag).toBe('GitHub Copilot');
  });

  it('新しいノートの書く画面のパスは、題があれば title に、タグがあれば tag に入れる', () => {
    expect(newNotePath()).toBe('/notes/new');
    expect(newNotePath({ title: '' })).toBe('/notes/new');
    expect(newNotePath({ title: 'A & B?' })).toBe('/notes/new?title=A+%26+B%3F');
    expect(newNotePath({ tag: 'a&b' })).toBe('/notes/new?tag=a%26b');
  });

  it('新しいノートの書く画面のパスかを、題の有無によらず見分ける', () => {
    expect(isNewNotePath(newNotePath())).toBe(true);
    expect(isNewNotePath(newNotePath({ title: '2026-12-22' }))).toBe(true);
    expect(isNewNotePath('/me/notes/n1')).toBe(false);
    expect(isNewNotePath('/notes/n1/edit')).toBe(false);
  });

  it('新しく探す検索（ヘッダーの「すべての記事から検索」・言葉を入れる前の検索のページ）は、おすすめで探す検索の結果のページ', () => {
    expect(newSearchPath('CSV 匿名化')).toBe(
      '/search?q=CSV+%E5%8C%BF%E5%90%8D%E5%8C%96&match=hybrid&target=withAttachments',
    );
    expect(newSearchPath()).toBe('/search?q=&match=hybrid&target=withAttachments');
    expect(searchQueryOf({ q: '', match: 'hybrid' }).match).toBe('hybrid');
  });

  it('URL の一致のしかた（match）は、ないか知らない値なら前からの一致（連続一致）として読む', () => {
    expect(searchQueryOf({ q: 'a', match: 'literal' }).match).toBe('literal');
    expect(searchQueryOf({ q: 'a', match: [' all ', 'literal'] }).match).toBe('all');
    expect(searchQueryOf({ q: 'a', match: 'hybrid' }).match).toBe('hybrid');
    expect(searchQueryOf({ q: 'a', match: 'any' }).match).toBe('literal');
    expect(searchQueryOf({ q: 'a', match: '' }).match).toBe('literal');
    // おすすめは既定ではないので URL に付け、読み直してもおすすめ
    const path = searchPath({ q: 'a', match: 'hybrid', sort: 'relevance', target: 'any' });
    expect(path).toBe('/search?q=a&match=hybrid');
    expect(searchQueryOf(Object.fromEntries(new URL(path, 'http://x').searchParams)).match).toBe(
      'hybrid',
    );
  });

  it('API を呼ぶ前に、言葉も絞り込みもなければ案内だけにし、すべての語で語が多すぎれば（API が断る）連続一致で探すパスを出す', () => {
    expect(searchPageStart({ q: '', match: 'all', sort: 'relevance', target: 'any' })).toEqual({
      kind: 'noQuery',
    });
    expect(
      searchPageStart({
        q: '',
        match: 'all',
        sort: 'relevance',
        target: 'any',
        author: '',
        tag: '',
      }),
    ).toEqual({ kind: 'noQuery' });
    expect(
      searchPageStart({ q: 'a b c d e f g h', match: 'all', sort: 'relevance', target: 'any' }),
    ).toEqual({ kind: 'search' });
    expect(
      searchPageStart({
        q: 'a b c d e f g が か\u3099',
        match: 'all',
        sort: 'relevance',
        target: 'title',
      }),
    ).toEqual({ kind: 'search' });
    // 英字の大文字と小文字だけが違う語は 1 語と数える（API と同じ数え方）
    expect(
      searchPageStart({ q: 'a b c d e f g h H', match: 'all', sort: 'relevance', target: 'any' }),
    ).toEqual({ kind: 'search' });
    // 全角の空白でも区切る。連続一致で探すパスは絞り込みを残し、ほかの一致のしかたの続きの位置は捨てる
    expect(
      searchPageStart({
        q: 'a b c d e f g h　i',
        match: 'all',
        sort: 'relevance',
        target: 'any',
        author: 'alice',
        tag: 'db',
        cursor: 'c',
      }),
    ).toEqual({
      kind: 'tooManyTerms',
      literalPath: `/search?${new URLSearchParams({ q: 'a b c d e f g h　i', author: 'alice', tag: 'db' })}`,
    });
    // 言葉が契約の長さの上限より長ければ、一致のしかたを変えても探せない。長さは API と同じく、濁点を 1 文字にまとめて数える
    for (const match of ['hybrid', 'all', 'literal'] as const) {
      const long = { q: 'が'.repeat(201), match, sort: 'relevance', target: 'any' } as const;
      expect(searchPageStart(long)).toEqual({ kind: 'tooLong' });
      expect(searchPageStart({ ...long, q: 'が'.repeat(200).normalize('NFD') })).toEqual({
        kind: 'search',
      });
    }
    expect(
      searchPageStart({
        q: 'long '.repeat(41),
        match: 'all',
        sort: 'relevance',
        target: 'any',
      }),
    ).toEqual({ kind: 'tooLong' });
    // 連続一致は q 全体を 1 語にするので、語の数を問わない
    expect(
      searchPageStart({
        q: 'a b c d e f g h i',
        match: 'literal',
        sort: 'relevance',
        target: 'any',
      }),
    ).toEqual({
      kind: 'search',
    });
  });

  it('言葉がなく、書いた人かタグで絞っていれば、ノートの一覧（GET /notes）で探し、言葉で探すときだけの条件は外す', () => {
    const base = { q: '', sort: 'relevance', target: 'any' } as const;
    // 一致のしかたも言葉で探すときだけの条件なので持ち回らず、検索欄は新しく探すときの既定（おすすめ、添付ファイルも含む）にする
    expect(searchPageStart({ ...base, match: 'all', author: 'sato-m' })).toEqual({
      kind: 'filtered',
      query: {
        ...base,
        target: 'withAttachments',
        match: 'hybrid',
        author: 'sato-m',
        tag: undefined,
      },
    });
    expect(searchPageStart({ ...base, match: 'literal', tag: 'csv' })).toEqual({
      kind: 'filtered',
      query: { ...base, target: 'withAttachments', match: 'hybrid', author: undefined, tag: 'csv' },
    });
    // 並び順・タイトルのみ・期間は一覧では使わないので、欄・条件の表示・続きのリンクに持ち回らない
    const start = searchPageStart({
      q: '',
      match: 'all',
      author: 'sato-m',
      tag: 'csv',
      sort: 'updated',
      target: 'title',
      period: '7d',
      scope: 'bookmarks',
    });
    expect(start).toEqual({
      kind: 'filtered',
      query: {
        ...base,
        target: 'withAttachments',
        match: 'hybrid',
        author: 'sato-m',
        tag: 'csv',
        scope: 'bookmarks',
      },
    });
    expect(start.kind === 'filtered' && searchPath(start.query)).toBe(
      '/search?q=&match=hybrid&author=sato-m&tag=csv&target=withAttachments&scope=bookmarks',
    );
  });

  it('おすすめで、おすすめの使えない探すところ（タイトルのみ）か並び順（更新順）なら、API を呼ばずに、どちらを変えて探すかのパスを出す', () => {
    const query = {
      q: 'CSV 先頭ゼロ',
      match: 'hybrid',
      sort: 'updated',
      target: 'title',
      period: '7d',
      tag: 'db',
      cursor: 'c',
    } as const;
    // 選んだ探すところと並び順は黙って変えない。すべての語の全文検索で探すか、おすすめで使える条件に戻すかを選ばせる。続きの位置は捨てる
    expect(searchPageStart(query)).toEqual({
      kind: 'hybridUnsupported',
      fullTextPath: `/search?${new URLSearchParams({ q: 'CSV 先頭ゼロ', match: 'all', tag: 'db', sort: 'updated', target: 'title', period: '7d' })}`,
      hybridPath: `/search?${new URLSearchParams({ q: 'CSV 先頭ゼロ', match: 'hybrid', tag: 'db', target: 'withAttachments', period: '7d' })}`,
    });
    for (const target of ['any', 'withAttachments'] as const) {
      expect(searchPageStart({ ...query, sort: 'relevance', target })).toEqual({ kind: 'search' });
      // 並び順だけが使えないなら、使える探すところは変えない
      expect(searchPageStart({ ...query, target })).toMatchObject({
        hybridPath: searchPath({ ...query, target, sort: 'relevance', cursor: undefined }),
      });
    }
    // すべての語と連続一致は、どの探すところと並び順でも探す
    expect(searchPageStart({ ...query, match: 'all' })).toEqual({ kind: 'search' });
    expect(searchPageStart({ ...query, match: 'literal' })).toEqual({ kind: 'search' });
  });

  it('フィードの項目には、種類の印（新規 / 更新）を付ける。その人のはじめての投稿なら、新規の代わりにそう書く', () => {
    expect(feedKindLabel({ kind: 'new', firstPost: false }, wordsIn('NoteItem'))).toBe('新規');
    expect(feedKindLabel({ kind: 'update', firstPost: false }, wordsIn('NoteItem'))).toBe('更新');
    expect(feedKindLabel({ kind: 'new', firstPost: true }, wordsIn('NoteItem'))).toBe(
      'はじめての投稿',
    );
  });

  it('フィードの項目の版は、公開した版の番号。そのあと公開し直していれば、開くといまの版を読むことを添える', () => {
    expect(feedRevisionLabel({ revision: 3, publishedRevision: 3 }, wordsIn('NoteItem'))).toBe(
      'バージョン 3',
    );
    expect(feedRevisionLabel({ revision: 1, publishedRevision: 4 }, wordsIn('NoteItem'))).toBe(
      'バージョン 1（開くと最新のバージョン 4）',
    );
  });

  it('コメントの AI の印は、トークンで書いた（authorType が agent の）コメントにだけ付ける', () => {
    expect(commentAiLabel({ authorType: 'agent' }, wordsIn('Comments'))).toBe(
      'AI が書いたコメント',
    );
    expect(commentAiLabel({ authorType: 'human' }, wordsIn('Comments'))).toBeNull();
  });

  it('いいねとコメントの案内は、書いた人が無効なら知らせるとは書かない（無効な人には通知しない）', () => {
    expect(likeHint({ disabled: false }, false, wordsIn('ReachHints'))).toEqual({
      short: '書いた人に通知されます',
      full: '参考になったら押してください。書いた人に通知され、数は全員に見えます（押した人の名前は表示されません）。',
    });
    expect(likeHint({ disabled: true }, false, wordsIn('ReachHints'))).toEqual({
      short: '数は全員に見えます',
      full: '参考になったら押してください。数は全員に見えます（押した人の名前は表示されません）。',
    });
    expect(commentHint({ disabled: false }, wordsIn('ReachHints'))).toBe(
      '質問や感想を書いてください。コメントは書いた人に通知され、このノートを読む人にも見えます。',
    );
    expect(commentHint({ disabled: true }, wordsIn('ReachHints'))).toBe(
      '質問や感想を書いてください。コメントは、このノートを読む人に見えます。',
    );
  });

  it('自分のノートのいいねには案内を書かない（自分には知らせず、読む人向けの案内なので）', () => {
    expect(likeHint({ disabled: false }, true, wordsIn('ReachHints'))).toBeNull();
  });
});
