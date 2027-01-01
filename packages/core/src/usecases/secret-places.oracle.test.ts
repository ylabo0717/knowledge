import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft, Viewer } from '../domain/note.js';
import type { NoteRelation } from '../domain/relation.js';
import type { NoteForUpdate, NoteRepository } from '../ports/index.js';
import type { ContentScan } from './content-secrets.js';
import {
  changeVisibility,
  type NoteDeps,
  publishNote,
  secretsToPublish,
  secretsToWiden,
} from './notes.js';

const at = new Date('2026-01-01T00:00:00Z');
const viewers = {
  人: { kind: 'session', role: 'member', userId: 'u-owner' },
  AI: { kind: 'token', userId: 'u-owner', tokenId: 't-1', scopes: ['notes:write'] } as Viewer,
} satisfies Record<string, Viewer>;

/** 題・タグ・関係の条件・本文のどこに秘密情報があるか。長いは、本文を調べきれない */
const contents = {
  なし: { title: '題', tags: ['手順', '共有'], body: '本文' },
  題: { title: '秘密', tags: ['手順', '共有'], body: '本文' },
  // 題は、API からは改行を入れて送れる
  改行のある題: { title: '題\n秘密', tags: ['手順', '秘密'], body: '本文' },
  タグ: { title: '題', tags: ['手順', '秘密'], body: '本文' },
  本文: { title: '題', tags: [], body: '本文\n秘密' },
  関係の条件: {
    title: '題\n二行目',
    tags: ['手順'],
    body: '本文',
    conditions: ['共有のとき', '秘密'],
  },
  全部: {
    title: '秘密',
    tags: ['秘密', '秘密'],
    body: '秘密\n秘密',
    conditions: ['秘密'],
  },
  長い: { title: '題', tags: [], body: '長い' },
  題と長い本文: { title: '秘密', tags: [], body: '長い' },
  // 調べると、以前の版にかけてよい時間（5 秒）をちょうど使い切る
  遅い: { title: '題', tags: [], body: '遅い' },
} satisfies Record<string, { title: string; tags: string[]; body: string; conditions?: string[] }>;
type Content = keyof typeof contents;

const place = { heading: null, evidence: '根拠' };
const relation: NoteRelation = {
  id: 'rel-1',
  kind: 'exception_to',
  condition: null,
  source: place,
  target: { ...place, noteId: 'n-2', revision: 1 },
};
/** その内容の下書きか版。条件のない関係は、調べるものがない */
const written = (content: Content) => {
  const { conditions = [], ...rest }: (typeof contents)[Content] & { conditions?: string[] } =
    contents[content];
  return {
    ...rest,
    relations: [null, ...conditions].map((condition) => ({ ...relation, condition })),
  };
};

/** その内容で見つかるはずの場所。どの版かと、本文なら何行目かを添える */
const places: Record<Content, string[]> = {
  なし: [],
  題: ['title'],
  改行のある題: ['title', 'tags'],
  タグ: ['tags'],
  本文: ['body:2'],
  関係の条件: ['relations'],
  全部: ['title', 'tags', 'tags', 'relations', 'body:1', 'body:2'],
  長い: [],
  題と長い本文: ['title'],
  遅い: [],
};
const incomplete = (content: Content) => content === '長い' || content === '題と長い本文';

/** 公開中の版（番号 9）より前の版。shared は、ほかの人に見せたことがあるか */
interface Past {
  number: number;
  shared: boolean;
  content: Content;
  /** 調べる間に消えた */
  gone?: true;
}
const pasts: Record<string, Past[]> = {
  ない: [],
  見せた版にない: [{ number: 2, shared: true, content: 'なし' }],
  見せた版の題: [{ number: 2, shared: true, content: '題' }],
  見せた版のタグ: [{ number: 2, shared: true, content: 'タグ' }],
  見せた版の本文: [{ number: 2, shared: true, content: '本文' }],
  見せていない版の本文: [{ number: 2, shared: false, content: '本文' }],
  // 伏せた抜粋が同じでも別の秘密情報かもしれないので、どちらの版も挙げる
  続けて同じ本文: [
    { number: 3, shared: true, content: '本文' },
    { number: 2, shared: true, content: '本文' },
  ],
  見せた版の全部: [{ number: 2, shared: true, content: '全部' }],
  別の場所: [
    { number: 3, shared: true, content: '題' },
    { number: 2, shared: true, content: '本文' },
  ],
  // 調べきれない版で止めるので、その前の版は挙げない
  調べきれない版: [
    { number: 4, shared: true, content: '題' },
    { number: 3, shared: true, content: '長い' },
    { number: 2, shared: true, content: '本文' },
  ],
  時間を使い切る版: [
    { number: 3, shared: true, content: '遅い' },
    { number: 2, shared: true, content: '本文' },
  ],
  // 公開中の版を全員に見せたことがあれば、一覧にも並ぶ
  公開中の版も見せた版: [
    { number: 9, shared: true, content: 'なし' },
    { number: 2, shared: true, content: '本文' },
  ],
  最後に時間を使い切る版: [{ number: 2, shared: true, content: '遅い' }],
  消えた版: [
    { number: 3, shared: true, content: '題' },
    { number: 2, shared: true, content: '本文', gone: true },
  ],
};

const operations = [
  '公開範囲だけを公開にする',
  '公開と一緒に公開にする',
  '公開範囲を変えずに公開する',
];
type Operation = (typeof operations)[number];

interface Scene {
  operation: Operation;
  before: 'private' | 'restricted' | 'public';
  content: Content;
  past: string;
  who: keyof typeof viewers;
  confirmed: boolean;
  mark?: {
    clear: boolean;
    current: string | null | undefined;
    previous: string | null | undefined;
  };
}

const marks: Scene[] = [];
for (const clear of [true, false]) {
  for (const previous of [undefined, null, 'b', 'c']) {
    for (const current of [undefined, null, 'b', 'c']) {
      marks.push({
        operation: '公開範囲を変えずに公開する',
        before: 'public',
        who: '人',
        content: 'なし',
        past: 'ない',
        confirmed: false,
        mark: { clear, previous, current },
      });
    }
  }
}

/** 全員に見える内容が、いまの内容（revision なし）と、これまで全員に見せた版になるか */
const opens = ({ operation, before }: Scene) =>
  before !== 'public' && operation !== '公開範囲を変えずに公開する';

function expected(scene: Scene) {
  if (scene.mark) {
    const { clear, previous, current } = scene.mark;
    const accepted =
      current === undefined || !clear || (previous ? previous === current : current === null);
    return {
      kind: accepted ? 'published' : 'successor_replaced',
      wrote: accepted,
      cleared: accepted && clear,
    };
  }
  const { operation, before, content, past, who, confirmed } = scene;
  // 公開ノートの公開範囲を公開にしても、何も変わらない
  if (operation === '公開範囲だけを公開にする' && before === 'public') return { kind: 'updated' };
  const done = operation === '公開範囲だけを公開にする' ? 'updated' : 'published';
  if (who === '人' && confirmed) return { kind: done };
  const found = [...places[content]];
  let complete = !incomplete(content);
  if (opens(scene)) {
    let spent = false;
    for (const { number, shared, content: old, gone } of pasts[past] ?? []) {
      // 公開中の版は、公開範囲だけを変えるなら先に調べてある（2 度調べて時間を使わない）
      if (!shared || (number === 9 && operation === '公開範囲だけを公開にする')) continue;
      if (spent) complete = false;
      if (spent || gone) break;
      spent = old === '遅い';
      // 公開中の版は、本文だけがいまの内容と違う（下の publishedRevision）
      const inOld =
        number === 9 ? places[content].filter((at) => !at.startsWith('body')) : places[old];
      found.push(...inOld.map((place) => `${number}/${place}`));
      if (incomplete(old)) {
        complete = false;
        break;
      }
    }
  }
  if (found.length === 0 && complete) return { kind: done };
  return { kind: who === 'AI' ? 'secrets_refused' : 'secrets_found', found, complete };
}

/** 検査の結果を、places と同じ書き方にする */
const placesOf = ({ findings, complete }: ContentScan) => ({
  found: findings.map(
    ({ revision, place, line }) =>
      `${revision === null ? '' : `${revision}/`}${place}${place === 'body' || line !== 1 ? `:${line}` : ''}`,
  ),
  complete,
});

oracleProperty({
  id: 'secret-places',
  owns: [
    'src/usecases/notes.ts#publishNote',
    'src/usecases/notes.ts#secretsToPublish',
    'src/usecases/notes.ts#opensByPublish',
    'src/usecases/notes.ts#changeCheckingSecrets',
    'src/usecases/content-secrets.ts#scanContent',
    'src/usecases/content-secrets.ts#scanSharedRevisions',
  ],
  law: {
    statement:
      '新しく見える題・タグ・関係の条件・本文と、公開に変えると読めるようになる以前の版のどこかに秘密情報があるか、調べきれなければ、人が確かめるまで見せず、AI には見せさせない。見つけた場所はすべて伝える。もう見せている版と、見せない版は調べない。操作する前に人に見せる結果は、操作を止めるときの結果と同じ。印を外して公開するときは、確認した案内先が変わっていれば公開も解除もしない。',
    authority:
      '監査のあとの依頼（題・タグと以前の版も確かめる）と、POST /notes/{id}/publish の説明',
    limits: '調べる間に公開範囲が変わる場合は notes.test.ts で確かめる。',
  },
  histories: operations
    .flatMap((operation) =>
      (['private', 'restricted', 'public'] as const).flatMap((before) =>
        (Object.keys(contents) as Content[]).flatMap((content) =>
          Object.keys(pasts).flatMap((past) =>
            (['人', 'AI'] as const).flatMap((who) =>
              [false, true].map(
                (confirmed): Scene => ({
                  operation,
                  before,
                  content,
                  past,
                  who,
                  confirmed,
                }),
              ),
            ),
          ),
        ),
      ),
    )
    .concat(marks),
  label: ({ operation, before, content, past, who, confirmed, mark }) =>
    mark
      ? `${mark.clear ? '解除' : '維持'}/${String(mark.previous)}/${String(mark.current)}`
      : `${before} ${operation} いま:${content} 前:${past} ${who}${confirmed ? ' 確かめた' : ''}`,
  model: expected,
  driver: async ({ operation, before, content, past, who, confirmed, mark }, observe) => {
    const history = pasts[past] ?? [];
    const current = { ...written(content), emoji: null, aiGenerated: false };
    const publishing = operation !== '公開範囲だけを公開にする';
    const publishedRevision = {
      ...(publishing ? { ...current, body: '前の公開' } : current),
      id: 'r-9',
      number: 9,
      authorType: 'human',
    };
    const lastShared = history.find(({ shared }) => shared);
    const locked = {
      ...current,
      version: 5,
      ownerId: 'u-owner',
      visibility: before,
      readers: [],
      coEditors: [],
      deletedAt: null,
      session: null,
      latestRevision: { ...current, id: 'r-10', number: 10, authorType: 'human' },
      publishedRevision,
      sharedRevision:
        before === 'public'
          ? publishedRevision
          : lastShared
            ? { number: lastShared.number, body: contents[lastShared.content].body }
            : null,
      lastFeedAt: null,
    } as unknown as NoteForUpdate;
    const draft = {
      ...current,
      id: 'n-1',
      version: 5,
      ownerId: 'u-owner',
      visibility: before,
      readers: [],
      coEditors: [],
      deletedAt: null,
      publishedRevision: 9,
    } as unknown as NoteDraft;
    let wrote = false;
    let cleared = false;
    let now = at.getTime();
    const deps = {
      ids: { newId: () => 'id' },
      clock: { now: () => new Date(now) },
      users: { findActiveByHandles: async () => [] },
      attachments: { findUploaded: async () => [] },
      markdown: {
        render: async () => ({
          html: '',
          links: [],
          headings: [],
          excerpt: '',
          linkContexts: new Map(),
          mentions: [],
        }),
      },
      secrets: {
        scan: async (text: string) => {
          if (text === '遅い') now += 5000;
          const findings = text
            .split('\n')
            .map((line, i) => ({ ruleId: 'x', description: '', line: i + 1, excerpt: line }))
            .filter(({ excerpt }) => excerpt === '秘密');
          return { findings, complete: text !== '長い' };
        },
      },
      notes: {
        findDraft: async () => draft,
        hasSharedNotes: async () => true,
        listAttachmentWriters: async () => [],
        listRevisions: async (_: string, scope: string) =>
          history.filter(({ shared }) => scope === 'all' || shared),
        findRevision: async (_: string, number: number, scope: string) => {
          if (number === 9) return publishedRevision;
          const found = history.find((r) => r.number === number && (scope === 'all' || r.shared));
          return found && !found.gone ? { ...written(found.content), number } : null;
        },
        changeAccess: async (_: string, decide: Parameters<NoteRepository['changeAccess']>[1]) => {
          const decision = decide(locked);
          wrote = decision.kind === 'write';
          return { decision, draft };
        },
        publish: async (_: string, decide: Parameters<NoteRepository['publish']>[1]) => {
          const decision = decide(
            locked,
            mark?.current === undefined ? null : { successorId: mark.current },
          );
          cleared = decision.kind === 'publish' && decision.publication.clearOutdated;
          wrote = decision.kind === 'publish';
          return { decision, draft };
        },
      },
    } as unknown as NoteDeps;
    try {
      const viewer = viewers[who];
      const target = { publishedRevision: 9, confirmSecrets: confirmed };
      const audience = { visibility: 'public' as const };
      const result = publishing
        ? await publishNote(deps, viewer, 'n-1', 5, {
            ...target,
            ...(mark && { clearOutdated: mark.clear, expectedSuccessorId: mark.previous }),
            visibility: before,
            readers: [],
            ...(operation === '公開と一緒に公開にする' && { audience }),
          })
        : await changeVisibility(deps, viewer, 'n-1', audience, target);
      // 人が確かめる前に見せるもの。見せる相手が増えない変更では null
      now = at.getTime();
      const preview = publishing
        ? await secretsToPublish(
            deps,
            viewer,
            draft,
            operation === '公開と一緒に公開にする' ? audience : undefined,
          )
        : await secretsToWiden(deps, viewer, draft, audience);
      const stopped =
        'secrets' in result ? placesOf(result.secrets) : { found: [], complete: true };
      const shown = preview === null ? { found: [], complete: true } : placesOf(preview);
      if (!confirmed && JSON.stringify(shown) !== JSON.stringify(stopped)) {
        observe('結果', { kind: '先に見せる結果と違う', shown, stopped });
      } else if (result.kind === 'secrets_found' || result.kind === 'secrets_refused') {
        observe('結果', {
          kind: wrote ? '止めたのに書いた' : result.kind,
          ...placesOf(result.secrets),
        });
      } else observe('結果', { kind: result.kind, ...(mark && { wrote, cleared }) });
    } catch (error) {
      observe('結果', { kind: String(error) });
    }
  },
  check: (_, trace, model) => differs('結果', '見せる前に止める', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '差し替え後に公開して案内も消す',
      history: { enumerated: '解除/b/c' },
      law: '見せる前に止める',
      corrupt: () => [
        { checkpoint: '結果', value: { kind: 'published', wrote: true, cleared: true } },
      ],
    },
    {
      name: '題を調べない',
      history: { enumerated: 'private 公開範囲を変えずに公開する いま:題 前:ない 人' },
      law: '見せる前に止める',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { kind: 'published' } })),
    },
  ],
});
