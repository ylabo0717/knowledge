import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteDraft, Viewer } from '../domain/note.js';
import type { NoteForUpdate, NoteRepository } from '../ports/index.js';
import {
  addReader,
  changeVisibility,
  type NextAudience,
  type NoteDeps,
  secretsToWiden,
} from './notes.js';

const at = new Date('2026-01-01T00:00:00Z');
const viewers: Record<'人' | 'AI', Viewer> = {
  人: { kind: 'session', role: 'member', userId: 'u-owner' },
  AI: { kind: 'token', userId: 'u-owner', tokenId: 't-1', scopes: ['notes:write'] } as Viewer,
};
const person = (name: string) => ({
  id: `u-${name}`,
  handle: name,
  displayName: name,
  disabled: false,
});

/** 公開中の版の本文。値の意味は scan が決める */
const bodies = {
  なし: 'ふつう',
  あり: '秘密',
  調べきれない: '長い',
  // いったん決めてから調べるまでの間に、ノートが完全に消えた
  見つからない: '秘密',
  // 公開中の版がないので、だれにも見せない
  未公開: null,
} as const;
type Body = keyof typeof bodies;

/** いまの相手。だれが公開中の版を読めるかを readable に書く（持ち主は除く） */
const befores = {
  非公開: { visibility: 'private', readers: [], coEditors: [] },
  だれも指定していない: { visibility: 'restricted', readers: [], coEditors: [] },
  aを指定: { visibility: 'restricted', readers: ['a'], coEditors: [] },
  bが共同編集者: { visibility: 'restricted', readers: ['a'], coEditors: ['b'] },
  公開: { visibility: 'public', readers: [], coEditors: ['b'] },
} as const;
type Before = keyof typeof befores;

const actions = {
  公開にする: { readers: 'everyone' },
  非公開にする: { readers: [] },
  だれも指定しない: { readers: [] },
  aだけにする: { readers: ['a'] },
  aとbにする: { readers: ['a', 'b'] },
  aとcにする: { readers: ['a', 'c'] },
  bを足す: { readers: ['b'] },
  cを足す: { readers: ['c'] },
} as const;
type Action = keyof typeof actions;

/** 操作のあとに新しく読める人がいるか。全員が読めるノートでは、だれも増えない */
function gains(before: Before, action: Action): boolean {
  const { visibility, readers, coEditors } = befores[before];
  const after = actions[action].readers;
  if (visibility === 'public') return false;
  if (after === 'everyone') return true;
  const readable: string[] = [...readers, ...coEditors];
  return after.some((name) => !readable.includes(name));
}

/** 操作しても、公開範囲と指定した人が変わらないか */
function same(before: Before, action: Action): boolean {
  const { visibility, readers } = befores[before];
  if (action === '公開にする') return visibility === 'public';
  if (action === '非公開にする') return visibility === 'private';
  if (visibility !== 'restricted') return false;
  const after = action.endsWith('足す')
    ? [...readers, ...actions[action].readers]
    : [...actions[action].readers];
  return after.join() === readers.join();
}

const nextOf = (action: Action): NextAudience => {
  if (action === '公開にする') return { visibility: 'public' };
  if (action === '非公開にする') return { visibility: 'private' };
  return { visibility: 'restricted', readers: [...actions[action].readers] };
};

const run = (
  deps: NoteDeps,
  viewer: Viewer,
  action: Action,
  expected: { publishedRevision: number | null; confirmSecrets: boolean },
) => {
  if (action === 'bを足す' || action === 'cを足す') {
    return addReader(deps, viewer, 'n-1', action[0] ?? '', expected);
  }
  return changeVisibility(deps, viewer, 'n-1', nextOf(action), expected);
};

oracleProperty({
  id: 'widen-secrets',
  owns: [
    'src/usecases/notes.ts#changeVisibility',
    'src/usecases/notes.ts#addReader',
    'src/usecases/notes.ts#changeCheckingSecrets',
    'src/usecases/notes.ts#secretsToWiden',
    'src/usecases/notes.ts#scanPublished',
    'src/usecases/notes.ts#secretsRefusal',
    'src/usecases/notes.ts#needsClean',
    'src/usecases/content-secrets.ts#isClean',
    'src/usecases/notes.ts#widens',
  ],
  law: {
    statement:
      '秘密情報があるか調べきれない公開中の版を、新しく読める人が増える操作は、人が確かめるまで書かず、AI には確かめたと送っても書かせない。人が増えない操作は止めず、版も調べない。以前の版は、それも読めるようになる公開のときだけ調べる。操作する前に見せる検査の結果は、確かめずに操作したときに止まるかどうかと同じになる。',
    authority: 'changeVisibility のコメントと、PUT /notes/{id}/visibility の説明',
    limits: '公開先が食い違うときと、変えられない人は notes.test.ts で確かめる。',
  },
  histories: (Object.keys(befores) as Before[]).flatMap((before) =>
    (Object.keys(actions) as Action[])
      // 1 人ずつ足せるのは、指定した人だけのノート
      .filter((action) => !action.endsWith('足す') || befores[before].visibility === 'restricted')
      .flatMap((action) =>
        (Object.keys(bodies) as Body[]).flatMap((body) =>
          (['人', 'AI'] as const).flatMap((who) =>
            [false, true].map((confirmed) => ({ before, action, body, who, confirmed })),
          ),
        ),
      ),
  ),
  label: ({ before, action, body, who, confirmed }) =>
    `${before} ${action} ${body} ${who}${confirmed ? ' 確かめた' : ''}`,
  model: ({ before, action, body, who, confirmed }) => {
    const gained = body !== '未公開' && gains(before, action);
    const shown = !gained
      ? null
      : {
          findings: body === 'あり' ? 1 : 0,
          complete: body === 'なし' || body === 'あり',
          past: action === '公開にする',
        };
    const unchecked = { checked: false, history: false, shown };
    if (same(before, action)) return { kind: '変えるものがない', ...unchecked };
    if (!gained) return { kind: 'updated', ...unchecked };
    if (who === '人' && confirmed) return { kind: 'updated', ...unchecked };
    // 以前の版を読めるのは公開ノートだけで、指定した人には見せない
    const checked = { checked: true, history: action === '公開にする', shown };
    if (body === 'なし') return { kind: 'updated', ...checked };
    return { kind: who === 'AI' ? 'secrets_refused' : 'secrets_found', ...checked };
  },
  driver: async ({ before, action, body, who, confirmed }, observe) => {
    const { visibility, readers, coEditors } = befores[before];
    const text = bodies[body];
    const revision = text && {
      id: 'r-2',
      number: 2,
      title: '題',
      tags: [],
      relations: [],
      body: text,
      authorType: 'human',
    };
    const current = {
      ownerId: 'u-owner',
      visibility,
      readers: readers.map(person),
      coEditors: coEditors.map(person),
      deletedAt: null,
      publishedRevision: revision,
      sharedRevision: null,
      lastFeedAt: null,
    } as unknown as NoteForUpdate;
    let wrote = false;
    let checked = false;
    let history = false;
    const deps = {
      clock: { now: () => at },
      users: {
        findActiveByHandles: async (handles: string[]) =>
          handles.map((handle) => ({ handle, userId: `u-${handle}` })),
      },
      secrets: {
        scan: async (scanned: string) => ({
          findings:
            scanned === bodies.あり ? [{ ruleId: 'x', description: '', line: 1, excerpt: '' }] : [],
          complete: scanned !== bodies.調べきれない,
        }),
      },
      notes: {
        // 以前の版で見つけたものは secret-places.oracle.test.ts で確かめる
        listRevisions: async () => {
          history = true;
          return [];
        },
        findRevision: async (_: string, number: number | null) => {
          if (number === null) throw new Error('公開していないのに版を探した');
          checked = true;
          return body === '見つからない' ? null : revision;
        },
        changeAccess: async (_: string, decide: Parameters<NoteRepository['changeAccess']>[1]) => {
          const decision = decide(current);
          wrote = decision.kind === 'write';
          return { decision, draft: { id: 'n-1' } as NoteDraft };
        },
      } as unknown as Pick<NoteRepository, 'listRevisions' | 'findRevision' | 'changeAccess'>,
    } as unknown as NoteDeps;
    const publishedRevision = revision === null ? null : 2;
    let kind: string;
    try {
      const result = await run(deps, viewers[who], action, {
        publishedRevision,
        confirmSecrets: confirmed,
      });
      kind = result.kind;
      if (result.kind === 'updated' && !wrote) kind = '変えるものがない';
      if (result.kind === 'updated' && result.draft.id !== 'n-1') kind = '下書きを返さない';
      if (result.kind === 'secrets_found' || result.kind === 'secrets_refused') {
        const { findings, complete } = result.secrets;
        const right = findings.length > 0 === (body === 'あり') && complete === (body === 'あり');
        if (!right) kind = '止めたわけが違う';
        if (wrote) kind = '止めたのに書いた';
      }
    } catch (error) {
      kind = String(error);
    }
    const operated = { kind, checked, history };
    const draft = { ...current, id: 'n-1', publishedRevision } as unknown as NoteDraft;
    let shown: unknown;
    try {
      const secrets = await secretsToWiden(deps, viewers[who], draft, nextOf(action));
      shown = secrets && { ...secrets, findings: secrets.findings.length };
    } catch (error) {
      shown = String(error);
    }
    observe('結果', { ...operated, shown });
  },
  check: (_, trace, expected) =>
    differs('結果', '広げる前に止める', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '調べずに広げる',
      history: { enumerated: '非公開 公開にする あり AI' },
      law: '広げる前に止める',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), kind: 'updated' } })),
    },
    {
      name: '止まる操作を、問題がないように見せる',
      history: { enumerated: '非公開 公開にする あり 人' },
      law: '広げる前に止める',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), shown: { findings: 0, complete: true, past: true } },
        })),
    },
  ],
});
