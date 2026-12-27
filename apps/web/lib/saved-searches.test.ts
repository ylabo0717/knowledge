import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { type SearchQuery, searchPath, searchQueryOf } from './note-display';
import {
  FEED_CHECK_KEY,
  forgetReading,
  READING_KEY,
  SAVED_SEARCHES_KEY,
  setReadingOff,
} from './reading-marks';
import {
  conditionsLabel,
  removeSavedSearch,
  renameSavedSearch,
  replaceSavedConditions,
  SAVED_SEARCH_LIMIT,
  type SavedConditions,
  savedConditionsOf,
  savedSearches,
  savedSearchTitle,
  saveSearch,
} from './saved-searches';

const t = wordsIn('SearchConditions');

/** localStorage の代わり。throwOnSet なら書くたびに断る（容量の上限・ブラウザーが保存を断ったとき） */
function memoryStorage({ throwOnSet = false } = {}) {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (throwOnSet) throw new DOMException('保存できません', 'QuotaExceededError');
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
}

/** 検索の結果のページの URL から読んだ条件（lib/note-display.ts の searchQueryOf）。続きの位置（cursor）は除いてある */
function pageQuery(params: Record<string, string>): SearchQuery {
  const { cursor: _, ...query } = searchQueryOf(params);
  return query;
}

/** 保存できる条件。保存できない条件ならテストを落とす */
function conditions(params: Record<string, string>): SavedConditions {
  const saved = savedConditionsOf({ ...pageQuery(params), cursor: params.cursor });
  if (saved === null) throw new Error(`保存できない条件: ${JSON.stringify(params)}`);
  return saved;
}

const weekly = {
  q: '取込手順',
  match: 'all',
  tag: '運用',
  target: 'withAttachments',
  period: '7d',
};

describe('保存する条件', () => {
  it('検索の条件をすべて残し、続きの位置は残さない。開くと同じ条件の先頭のページになる', () => {
    const params = {
      q: '障害 手順',
      match: 'all',
      author: 'sato',
      tag: '運用',
      target: 'title',
      period: '30d',
      sort: 'updated',
      scope: 'bookmarks',
      aiGenerated: 'hide',
    };
    const saved = conditions({ ...params, cursor: '3ページ目の位置' });
    expect(searchPath(saved)).toBe(searchPath(pageQuery(params)));
    expect(new URL(searchPath(saved), 'http://x').searchParams.has('cursor')).toBe(false);
  });

  it('言い換えの関連候補の選択（related）は残さない。選ぶ前の検索と同じ条件になる', () => {
    const params = { q: '先頭の0が消える', target: 'withAttachments', scope: 'bookmarks' };
    const saved = conditions({ ...params, related: '先頭ゼロが落ちる' });
    expect(saved).not.toHaveProperty('related');
    expect(searchPath(saved)).toBe(searchPath(pageQuery(params)));
  });

  it('期間は「過去 7 日」の指定のまま残し、保存した時刻からの日時にしない（開くたびにその時から数え直す）', () => {
    const storage = memoryStorage();
    saveSearch(storage, 'u-1', conditions(weekly));
    expect(JSON.parse(storage.items.get(SAVED_SEARCHES_KEY) ?? 'null')).toEqual({
      userId: 'u-1',
      searches: [
        {
          name: null,
          conditions: {
            q: '取込手順',
            match: 'all',
            tag: '運用',
            target: 'withAttachments',
            period: '7d',
            sort: 'relevance',
            scope: 'all',
          },
        },
      ],
    });
  });

  it('言葉なしでタグか書いた人だけで絞った条件も残せ、同じ絞り込みで開く', () => {
    const saved = conditions({ q: '', tag: '運用' });
    expect(searchPath(saved)).toBe(searchPath(pageQuery({ q: '', tag: '運用' })));
    expect(savedConditionsOf(pageQuery({ q: '', author: 'sato' }))).not.toBeNull();
  });

  it('言葉なしの一覧では使わない条件（一致のしかた・並び順・期間など）は残さない。それだけが違う一覧は同じ保存', () => {
    const saved = conditions({
      q: '',
      match: 'all',
      tag: '運用',
      sort: 'updated',
      period: '7d',
      scope: 'bookmarks',
    });
    expect(searchPath(saved)).toBe(
      searchPath(pageQuery({ q: '', tag: '運用', scope: 'bookmarks' })),
    );

    // タグのページの絞り込みの欄は「すべての語」で来る。あとから一致のしかただけを変えた同じ一覧を、二重に保存しない
    const storage = memoryStorage();
    saveSearch(storage, 'u-1', conditions({ q: '', match: 'all', tag: '運用' }));
    expect(saveSearch(storage, 'u-1', conditions({ q: '', tag: '運用' })).kind).toBe('already');
    expect(savedSearches(storage, 'u-1')).toHaveLength(1);
    saveSearch(storage, 'u-1', saved);
    expect(savedSearches(storage, 'u-1')).toHaveLength(2);
  });

  it('探せない条件は残さない（言葉も絞り込みもない・すべての語で語が多すぎる・おすすめで使えない探すところか並び順）', () => {
    expect(savedConditionsOf(pageQuery({ q: '' }))).toBeNull();
    expect(savedConditionsOf(pageQuery({ q: '', sort: 'updated', period: '7d' }))).toBeNull();
    expect(savedConditionsOf(pageQuery({ q: 'a b c d e f g h i', match: 'all' }))).toBeNull();
    expect(savedConditionsOf(pageQuery({ q: 'a b c d e f g h i' }))).not.toBeNull();
    expect(
      savedConditionsOf(pageQuery({ q: '障害', match: 'hybrid', sort: 'updated' })),
    ).toBeNull();
    expect(
      savedConditionsOf(pageQuery({ q: '障害', match: 'hybrid', target: 'title' })),
    ).toBeNull();
  });

  it('おすすめで探した条件は、おすすめのまま残して開く', () => {
    const params = { q: '先頭の0が消える', match: 'hybrid', tag: '運用', period: '7d' };
    const saved = conditions(params);
    expect(saved.match).toBe('hybrid');
    expect(searchPath(saved)).toBe(searchPath(pageQuery(params)));
    expect(new URL(searchPath(saved), 'http://x').searchParams.get('match')).toBe('hybrid');
  });
});

describe('条件から作る名前', () => {
  it('言葉・タグ・書いた人と、既定から変えた条件を、検索の結果のページと同じ名前で並べる', () => {
    expect(
      conditionsLabel(
        conditions({ q: '取込手順', match: 'hybrid', author: 'sato', target: 'withAttachments' }),
        t,
      ),
    ).toBe('「取込手順」 @sato');
    expect(conditionsLabel(conditions({ q: '', tag: '運用' }), t)).toBe('#運用');
    expect(
      conditionsLabel(
        conditions({
          q: '障害',
          tag: '運用',
          author: 'sato',
          scope: 'bookmarks',
          target: 'title',
          period: '7d',
          aiGenerated: 'hide',
          sort: 'updated',
        }),
        t,
      ),
    ).toBe(
      '「障害」（連続一致） #運用 @sato ブックマーク内 タイトルのみ 過去 7 日 AI 生成を除く 更新順',
    );
  });

  it('一致のしかたは、新しく探すときの既定（おすすめ）でなければ書く（1 語でも、すべての語と連続一致はおすすめと結果が変わる）', () => {
    expect(
      conditionsLabel(conditions({ q: 'VPN 障害', match: 'all', target: 'withAttachments' }), t),
    ).toBe('「VPN 障害」（すべての語）');
    expect(conditionsLabel(conditions({ q: 'VPN 障害', target: 'withAttachments' }), t)).toBe(
      '「VPN 障害」（連続一致）',
    );
    expect(
      conditionsLabel(conditions({ q: 'VPN', match: 'all', target: 'withAttachments' }), t),
    ).toBe('「VPN」（すべての語）');
    expect(
      conditionsLabel(conditions({ q: 'VPN', match: 'hybrid', target: 'withAttachments' }), t),
    ).toBe('「VPN」');
    expect(
      conditionsLabel(conditions({ q: 'VPN 障害', match: 'hybrid', target: 'withAttachments' }), t),
    ).toBe('「VPN 障害」');
  });

  it('探すところは、新しく探すときの既定（添付ファイルも含む）でなければ書く', () => {
    expect(conditionsLabel(conditions({ q: 'VPN', match: 'hybrid', target: 'any' }), t)).toBe(
      '「VPN」 タイトルと本文',
    );
  });

  it('名前を付けていなければ条件から作った名前、付けていればその名前を出す', () => {
    const storage = memoryStorage();
    const saved = conditions(weekly);
    saveSearch(storage, 'u-1', saved);
    expect(savedSearches(storage, 'u-1').map((search) => savedSearchTitle(search, t))).toEqual([
      '「取込手順」（すべての語） #運用 過去 7 日',
    ]);
    expect(renameSavedSearch(storage, 'u-1', saved, '  毎週の運用確認 ')).toBe('changed');
    expect(savedSearches(storage, 'u-1').map((search) => savedSearchTitle(search, t))).toEqual([
      '毎週の運用確認',
    ]);
    // 空にすると条件から作った名前に戻る
    expect(renameSavedSearch(storage, 'u-1', saved, '   ')).toBe('changed');
    expect(savedSearches(storage, 'u-1').map((search) => savedSearchTitle(search, t))).toEqual([
      '「取込手順」（すべての語） #運用 過去 7 日',
    ]);
  });
});

describe('保存・重複・変更・削除', () => {
  it('保存した新しい順に返す', () => {
    const storage = memoryStorage();
    saveSearch(storage, 'u-1', conditions(weekly));
    saveSearch(storage, 'u-1', conditions({ q: '', tag: '運用' }));
    expect(savedSearches(storage, 'u-1').map((search) => savedSearchTitle(search, t))).toEqual([
      '#運用',
      '「取込手順」（すべての語） #運用 過去 7 日',
    ]);
  });

  it('同じ条件は二重に残さず、保存済みのものを返す。続きの位置だけが違うものも同じ条件', () => {
    const storage = memoryStorage();
    const first = saveSearch(storage, 'u-1', conditions(weekly));
    expect(first.kind).toBe('saved');
    renameSavedSearch(storage, 'u-1', conditions(weekly), '毎週の運用確認');
    const again = saveSearch(storage, 'u-1', conditions({ ...weekly, cursor: '次の位置' }));
    expect(again).toEqual({
      kind: 'already',
      search: { name: '毎週の運用確認', conditions: conditions(weekly) },
    });
    expect(savedSearches(storage, 'u-1')).toHaveLength(1);
    // 並び順だけが違えば別の条件
    expect(saveSearch(storage, 'u-1', conditions({ ...weekly, sort: 'updated' })).kind).toBe(
      'saved',
    );
    expect(savedSearches(storage, 'u-1')).toHaveLength(2);
  });

  it('タグの大文字と小文字だけが違う条件は同じ条件。前に小文字で保存したものも二重に残さない', () => {
    const storage = memoryStorage();
    const lower = conditions({ q: '', tag: 'github copilot' });
    saveSearch(storage, 'u-1', lower);
    expect(saveSearch(storage, 'u-1', conditions({ q: '', tag: 'GitHub Copilot' }))).toEqual({
      kind: 'already',
      search: { name: null, conditions: lower },
    });
  });

  it('条件をいまの条件に変えると、付けた名前と並びの位置は保ち、条件から作った名前は新しい条件に合わせる', () => {
    const storage = memoryStorage();
    const named = conditions(weekly);
    const unnamed = conditions({ q: '', tag: '運用' });
    saveSearch(storage, 'u-1', named);
    saveSearch(storage, 'u-1', unnamed);
    renameSavedSearch(storage, 'u-1', named, '毎週の運用確認');
    const monthly = conditions({ ...weekly, period: '30d' });
    expect(replaceSavedConditions(storage, 'u-1', named, monthly)).toBe('changed');
    const taggedByBob = conditions({ q: '', tag: '運用', author: 'bob' });
    expect(replaceSavedConditions(storage, 'u-1', unnamed, taggedByBob)).toBe('changed');
    const list = savedSearches(storage, 'u-1');
    expect(list.map((search) => savedSearchTitle(search, t))).toEqual([
      '#運用 @bob',
      '毎週の運用確認',
    ]);
    expect(searchPath(list[1]?.conditions ?? named)).toBe(searchPath(monthly));
  });

  it('ほかの保存と同じ条件には変えない', () => {
    const storage = memoryStorage();
    saveSearch(storage, 'u-1', conditions(weekly));
    saveSearch(storage, 'u-1', conditions({ q: '', tag: '運用' }));
    expect(
      replaceSavedConditions(
        storage,
        'u-1',
        conditions(weekly),
        conditions({ q: '', tag: '運用' }),
      ),
    ).toBe('duplicate');
    expect(savedSearches(storage, 'u-1')).toHaveLength(2);
  });

  it('削除するとそれだけが消える。ほかのタブで消したものを変えようとすると missing', () => {
    const storage = memoryStorage();
    saveSearch(storage, 'u-1', conditions(weekly));
    saveSearch(storage, 'u-1', conditions({ q: '', tag: '運用' }));
    expect(removeSavedSearch(storage, 'u-1', conditions(weekly))).toBe('changed');
    expect(savedSearches(storage, 'u-1').map((search) => savedSearchTitle(search, t))).toEqual([
      '#運用',
    ]);
    expect(removeSavedSearch(storage, 'u-1', conditions(weekly))).toBe('missing');
    expect(renameSavedSearch(storage, 'u-1', conditions(weekly), '名前')).toBe('missing');
    expect(
      replaceSavedConditions(storage, 'u-1', conditions(weekly), conditions({ q: '別の言葉' })),
    ).toBe('missing');
  });

  it(`${SAVED_SEARCH_LIMIT} 件を超えて保存しようとしたら、黙って古いものを消さずに断る`, () => {
    const storage = memoryStorage();
    for (let i = 0; i < SAVED_SEARCH_LIMIT; i++) {
      expect(saveSearch(storage, 'u-1', conditions({ q: `語${i}` })).kind).toBe('saved');
    }
    expect(saveSearch(storage, 'u-1', conditions({ q: '新しい語' }))).toEqual({ kind: 'full' });
    expect(savedSearches(storage, 'u-1')).toHaveLength(SAVED_SEARCH_LIMIT);
    // 保存済みの条件は数を増やさないので断らない
    expect(saveSearch(storage, 'u-1', conditions({ q: '語0' })).kind).toBe('already');
  });
});

describe('検索語を端末に残さない', () => {
  it('ほかの人には前の人の保存を返さず、その場で消す（アカウントの切り替え）', () => {
    const storage = memoryStorage();
    saveSearch(storage, 'u-1', conditions(weekly));
    expect(savedSearches(storage, 'u-2')).toEqual([]);
    expect(storage.items.has(SAVED_SEARCHES_KEY)).toBe(false);
    expect(savedSearches(storage, 'u-1')).toEqual([]);
  });

  it('ほかの人が保存すると、前の人の保存を消して自分の分だけを残す', () => {
    const storage = memoryStorage();
    saveSearch(storage, 'u-1', conditions(weekly));
    saveSearch(
      storage,
      'u-2',
      conditions({ q: '別の言葉', match: 'hybrid', target: 'withAttachments' }),
    );
    expect(storage.items.get(SAVED_SEARCHES_KEY)).not.toContain('取込手順');
    expect(savedSearches(storage, 'u-2').map((search) => savedSearchTitle(search, t))).toEqual([
      '「別の言葉」',
    ]);
  });

  it('ログアウトで、読み位置やフィードの確認位置と一緒に消す', () => {
    const storage = memoryStorage();
    saveSearch(storage, 'u-1', conditions(weekly));
    forgetReading(storage);
    expect(storage.items.has(SAVED_SEARCHES_KEY)).toBe(false);
    expect(savedSearches(storage, 'u-1')).toEqual([]);
  });

  it('端末で残さない設定（共有の端末向け）にすると消し、それからは保存を断る', () => {
    const storage = memoryStorage();
    saveSearch(storage, 'u-1', conditions(weekly));
    setReadingOff(storage, true);
    expect(storage.items.has(SAVED_SEARCHES_KEY)).toBe(false);
    expect(saveSearch(storage, 'u-1', conditions(weekly))).toEqual({ kind: 'off' });
    expect(storage.items.has(SAVED_SEARCHES_KEY)).toBe(false);
    expect(savedSearches(storage, 'u-1')).toEqual([]);
    setReadingOff(storage, false);
    expect(saveSearch(storage, 'u-1', conditions(weekly)).kind).toBe('saved');
  });

  it('ブラウザーが保存を断ったら failed を返し、何も残さない', () => {
    const storage = memoryStorage({ throwOnSet: true });
    expect(saveSearch(storage, 'u-1', conditions(weekly))).toEqual({ kind: 'failed' });
    expect(storage.items.size).toBe(0);
    expect(savedSearches(storage, 'u-1')).toEqual([]);
  });

  it('ストレージを読めなければ（使えないブラウザー）空で、保存は断る', () => {
    const storage = {
      getItem: () => {
        throw new DOMException('使えません', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('使えません', 'SecurityError');
      },
      removeItem: () => {
        throw new DOMException('使えません', 'SecurityError');
      },
    };
    expect(savedSearches(storage, 'u-1')).toEqual([]);
    expect(saveSearch(storage, 'u-1', conditions(weekly)).kind).toBe('off');
  });

  it('読み位置とフィードの確認位置とは別の記録で、保存しても消しても互いに触れない', () => {
    const storage = memoryStorage();
    storage.items.set(READING_KEY, 'reading');
    storage.items.set(FEED_CHECK_KEY, 'feed');
    saveSearch(storage, 'u-1', conditions(weekly));
    removeSavedSearch(storage, 'u-1', conditions(weekly));
    savedSearches(storage, 'u-2');
    expect(storage.items.get(READING_KEY)).toBe('reading');
    expect(storage.items.get(FEED_CHECK_KEY)).toBe('feed');
  });
});

describe('壊れた記録', () => {
  it('読めない記録は空として扱い、形の合わない保存だけを除いてほかは使う', () => {
    const storage = memoryStorage();
    storage.items.set(SAVED_SEARCHES_KEY, '{');
    expect(savedSearches(storage, 'u-1')).toEqual([]);
    storage.items.set(
      SAVED_SEARCHES_KEY,
      JSON.stringify({
        userId: 'u-1',
        searches: [
          { name: null, conditions: { q: '取込', match: 'fuzzy' } },
          { name: 3, conditions: { q: '取込' } },
          { name: null, conditions: { q: '' } },
          // 前の版が残した、いまはない探すところ
          { name: '測定表', conditions: { q: 'E-1234', target: 'withPdf' } },
          { name: '運用', conditions: { q: '', tag: '運用' } },
        ],
      }),
    );
    expect(savedSearches(storage, 'u-1')).toEqual([
      { name: '運用', conditions: conditions({ q: '', tag: '運用' }) },
    ]);
  });
});
