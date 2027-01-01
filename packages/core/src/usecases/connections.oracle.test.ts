import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteSummary, Viewer } from '../domain/note.js';
import type { SearchCursor } from '../ports/index.js';
import { type ConnectionDeps, listConnections } from './connections.js';

/** 索引に並ぶ、起点と同じコードを持つノートの状態 */
const STATES = [
  '候補',
  // 起点と同じタグが付いている（起点にタグがなければ、ほかの候補と同じ）
  '同じタグ',
  // 索引の版が、公開中の版より古い
  '索引が古い',
  // 索引に残っているが、もう一覧に並ばない
  '読めない',
  // 起点から、もうリンクしている
  'リンク済み',
  // 候補を見つけたあとに公開し直された
  '途中で改版',
  // 候補を見つけたあとに読めなくなった
  '途中で消えた',
  // コードが読む画面に出ない（索引を作り直す前のノート）
  '画面に出ない',
] as const;
/** 候補として数えるが、本文を読むと理由を確かめられず、返さないもの */
const UNCONFIRMED: readonly State[] = ['途中で改版', '途中で消えた', '画面に出ない'];
type State = (typeof STATES)[number];

interface Input {
  /** 索引の並びの順 */
  states: State[];
  limit: number;
  /** 起点にタグが付いているか */
  tagged: boolean;
}

const sequences = (length: number): State[][] =>
  length === 0 ? [[]] : sequences(length - 1).flatMap((s) => STATES.map((next) => [...s, next]));
const histories: Input[] = [0, 1, 2, 3].flatMap((length) =>
  sequences(length).flatMap((states) =>
    [1, 2, 3].flatMap((limit) => [false, true].map((tagged) => ({ states, limit, tagged }))),
  ),
);

const viewer: Viewer = {
  kind: 'token',
  userId: 'u-1',
  tokenId: 't-1',
  scopes: ['notes:read'],
};
const at = new Date('2026-12-01T00:00:00Z');
const BODY = 'ERR_1 が出る。';

const summary = (id: string, updatedAt: Date, revision: number, tags: string[]): NoteSummary => ({
  id,
  owner: { id: 'u-1', handle: 'alice', displayName: 'アリス', disabled: false },
  published: true,
  title: id,
  number: 1,
  tags,
  emoji: null,
  aiGenerated: false,
  revision,
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: at,
  updatedAt,
});

function setup({ states, tagged }: Input) {
  const source = summary('起点', at, 1, tagged ? ['運用', 'ImgConv'] : []);
  // 前にあるものほど新しい。起点は索引ではいちばん前にある
  const targets = states.map((state, i) => ({
    state,
    note: summary(
      `相手${i}`,
      new Date(at.getTime() - i * 1000),
      2,
      state === '同じタグ' ? ['imgconv', '画像'] : ['通信'],
    ),
    indexed: state === '索引が古い' ? 1 : 2,
  }));
  const index = [{ note: source, indexed: 1 }, ...targets];
  const listed = [source, ...targets.filter((t) => t.state !== '読めない').map((t) => t.note)];
  let bodiesRead = 0;
  /** 索引に頼んだ件数 */
  const asked = new Set<number>();
  const deps = {
    notes: {
      findById: async () => ({
        ...source,
        body: BODY,
        renderedHtml: '',
        headings: [],
        readerIds: [],
        coEditorIds: [],
        firstPublishedAt: at,
        deletedAt: null,
        acceptsComments: true,
      }),
      listRelations: async () => [],
      listOutgoingLinks: async () =>
        targets
          .filter((t) => t.state === 'リンク済み')
          .map(({ note }) => ({ note, revision: 2, context: null })),
      listBacklinks: async () => [],
      findPublishedByTitles: async () => [],
      findSummaries: async (ids: string[]) => listed.filter(({ id }) => ids.includes(id)),
      findPublishedBodies: async (ids: string[]) => {
        bodiesRead += ids.length;
        return targets
          .filter(({ note, state }) => ids.includes(note.id) && state !== '途中で消えた')
          .map(({ note, state }) => ({
            id: note.id,
            revision: state === '途中で改版' ? 3 : 2,
            body: state === '画面に出ない' ? '<!-- ERR_1 -->' : BODY,
            headings: [],
          }));
      },
    },
    search: {
      findByErrorCode: async (q: { excluding: string[]; after?: SearchCursor; limit: number }) => {
        asked.add(q.limit);
        const from =
          q.after === undefined ? 0 : index.findIndex((e) => e.note.id === q.after?.id) + 1;
        const rest = index.slice(from).filter(({ note }) => !q.excluding.includes(note.id));
        const page = rest.slice(0, q.limit);
        const last = page.at(-1);
        return {
          hits: page.map(({ note, indexed }) => ({ noteId: note.id, revision: indexed })),
          next:
            rest.length > q.limit && last
              ? {
                  titleMatch: false,
                  outdated: false,
                  updatedAt: last.note.updatedAt,
                  id: last.note.id,
                }
              : null,
        };
      },
    },
  };
  return { deps: deps as unknown as ConnectionDeps, bodiesRead: () => bodiesRead, asked };
}

/** 約束から決める答え。リンク済みのノートは関係（relations）として先に数える */
function model({ states, limit, tagged }: Input) {
  const linked = states.filter((s) => s === 'リンク済み').length;
  const candidates = states.flatMap((state, i) =>
    state === '候補' || state === '同じタグ' || UNCONFIRMED.includes(state)
      ? [{ state, id: `相手${i}` }]
      : [],
  );
  const room = Math.max(0, limit - linked);
  const isShared = ({ state }: { state: State }) => tagged && state === '同じタグ';
  const picked = [
    ...candidates.filter(isShared),
    ...candidates.filter((candidate) => !isShared(candidate)),
  ].slice(0, room);
  return {
    suggestions: picked
      .filter(({ state }) => !UNCONFIRMED.includes(state))
      .map((candidate) => ({
        id: candidate.id,
        revision: 2,
        reasons: [{ kind: 'same_identifier', sharedTags: isShared(candidate) ? ['ImgConv'] : [] }],
      })),
    truncated: linked + candidates.length > limit,
    bodiesRead: picked.length,
    // 返せる件数（起点にタグがあれば、並べ直す 20 件）と、残りがあるかを知るための 1 件
    asked: [(tagged && room > 0 ? 20 : room) + 1],
  };
}

oracleProperty({
  id: 'connection-candidates',
  owns: [
    'src/usecases/connections.ts#listConnections',
    'src/usecases/connections.ts#findByCode',
    'src/usecases/connections.ts#withReasons',
    'src/domain/connection.ts#preferSharedTags',
    'src/domain/connection.ts#sharedTagsOf',
  ],
  law: {
    statement:
      '索引に何がどの順に残っていても、同じコードのあるノートは、いま読めて索引の版が公開中の版と同じもので、まだリンクしていないものを起点と共通のタグがあるもの、ないものの順に、それぞれ索引の順に limit 件まで選び、理由を確かめられたものだけを返す。truncated もそのノートだけで数え、本文は選んだ候補の分だけ読む。索引に頼むのは、返せる件数（起点にタグがあれば 20 件）と、残りがあるかを知るための 1 件だけ。',
    authority: 'listConnections・findByCode・withReasons のコメント、connections.test.ts',
    limits:
      'コードは 1 つ、相手は 3 件まで。コードごとの並びのまとめ方は connection.test.ts で、索引の並びは接続口の共通テストで確かめる。',
  },
  histories,
  label: ({ states, limit, tagged }) =>
    `${states.join('・') || '相手なし'}（limit ${limit}、起点のタグ${tagged ? 'あり' : 'なし'}）`,
  model,
  driver: async (input, observe) => {
    const s = setup(input);
    const { limit } = input;
    try {
      const result = await listConnections(s.deps, viewer, { id: '起点', revision: 1, limit });
      observe(
        '結果',
        result.kind === 'found'
          ? {
              suggestions: result.suggestions.map(({ note, revision, reasons }) => ({
                id: note.id,
                revision,
                reasons: reasons.map((reason) => ({
                  kind: reason.kind,
                  ...(reason.kind === 'same_identifier' && { sharedTags: reason.sharedTags }),
                })),
              })),
              truncated: result.truncated,
              bodiesRead: s.bodiesRead(),
              asked: [...s.asked],
            }
          : result,
      );
    } catch (error) {
      observe('結果', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('結果', 'candidates', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'もう読めないノートがあることを truncated に表す',
      history: { enumerated: 0 },
      law: 'candidates',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), truncated: true },
        })),
    },
  ],
});
