import type { SessionViewer } from '../domain/note.js';
import type {
  ApiTokenRepository,
  Clock,
  IdGenerator,
  NoteForUpdate,
  NoteRepository,
  TokenWrittenNote,
} from '../ports/index.js';
import {
  EMPTY_CONTENT,
  moveToTrash,
  type NoteDeps,
  overwriteDraft,
  withRecoveryPreviews,
} from './notes.js';

/*
 * トークンの書き込みをまとめて戻す。
 * 漏れたトークンで自分の書き込みを消せないよう、トークンの管理と同じく画面のログインのセッションからだけ受け付ける
 */

/**
 * ノートをどうするか。restore は、トークンが最後に続けて書いた分の前の版に下書きを戻す。trash は、トークンの側が作ったノートで前の版が
 * ないので、ゴミ箱に移す。republish は、下書きがもう戻す先と同じだが、トークンが書いた内容が公開中なので、本人が公開し直す（何も変えない）。keep は、トークンのあとに本人かほかのトークンが書いたので変えない
 */
export type TokenWriteAction = 'restore' | 'trash' | 'republish' | 'keep';

export interface TokenWrite {
  id: string;
  /** ノートの通し番号 */
  number: number;
  title: string;
  action: TokenWriteAction;
  /** 公開中の版が戻す分に入っていて、戻す先と内容が違うか。戻しても公開中の版は変わらないので、公開し直すまで読む人に見え続ける */
  published: boolean;
}

type TokenWriteDeps = {
  tokens: Pick<ApiTokenRepository, 'findName'>;
  notes: NoteRepository;
};

function actionFor(note: TokenWrittenNote): TokenWriteAction {
  if (note.editing || note.beforeMoved || note.revisionBefore === note.latestRevision)
    return 'keep';
  if (note.revisionBefore === null && note.createdByType === 'agent') return 'trash';
  return note.draftAsBefore ? 'republish' : 'restore';
}

function planned(note: TokenWrittenNote): TokenWrite {
  const { id, number, title, publishedRevision, publishedAsBefore, revisionBefore } = note;
  return {
    id,
    number,
    title,
    action: actionFor(note),
    published:
      publishedRevision !== null && publishedRevision > (revisionBefore ?? 0) && !publishedAsBefore,
  };
}

/**
 * 対象のノートと、どうするか。共同編集者として書けるノートも含む。もう書けないノートは、戻す権限もないので除く。片付いているノート（トークンが書いたあとに版を戻したものと、下書きも公開中の内容も戻す先と違わないもの）は除く
 */
const targets = async (
  deps: TokenWriteDeps,
  viewer: SessionViewer,
  tokenId: string,
  since: Date | null,
): Promise<{ note: TokenWrittenNote; plan: TokenWrite }[]> =>
  (await deps.notes.listTokenWrites(viewer.userId, tokenId, since))
    .filter((note) => !note.restoredSince)
    .map((note) => ({ note, plan: planned(note) }))
    .filter(({ plan }) => plan.action !== 'republish' || plan.published);

/**
 * revertTokenWrites が何をするかを、何も書かずに返す（GET /me/tokens/{tokenId}/writes）。since が null ならすべての書き込みが対象。
 * 失効したトークンでも読める。ないか、ほかの人のトークンなら null
 */
export async function listTokenWrites(
  deps: TokenWriteDeps & Pick<NoteDeps, 'secrets' | 'clock'>,
  viewer: SessionViewer,
  tokenId: string,
  since: Date | null,
): Promise<{
  tokenName: string;
  notes: (TokenWrite & {
    provisionalTitle: string | null;
    opening: string | null;
    revision: number;
    updatedAt: Date;
  })[];
} | null> {
  const tokenName = await deps.tokens.findName(viewer.userId, tokenId);
  if (tokenName === null) return null;
  const found = (await targets(deps, viewer, tokenId, since)).map(({ note, plan }) => ({
    ...plan,
    revision: note.latestRevision,
    updatedAt: note.updatedAt,
  }));
  return {
    tokenName,
    notes: (await withRecoveryPreviews(deps, viewer, found)).map(({ note, ...preview }) => ({
      ...note,
      ...preview,
    })),
  };
}

/**
 * トークンが since 以降に書いた分を、ノートごとに戻し、したことを返す（POST /me/tokens/{tokenId}/revert）。
 * ノートごとに別のトランザクションで行い、選んだあとにほかの書き込みがあれば、そのノートは変えずに keep とする。
 * 途中で止まっても、戻したノートは次の対象から外れるので、もう一度呼べば残りを戻せる。ないか、ほかの人のトークンなら null
 */
export async function revertTokenWrites(
  deps: TokenWriteDeps & { ids: IdGenerator; clock: Clock },
  viewer: SessionViewer,
  tokenId: string,
  since: Date | null,
  selected?: readonly { id: string; revision: number }[],
): Promise<TokenWrite[] | null> {
  if ((await deps.tokens.findName(viewer.userId, tokenId)) === null) return null;
  const revisions = selected && new Map(selected.map(({ id, revision }) => [id, revision]));
  const done: TokenWrite[] = [];
  for (const { note, plan } of await targets(deps, viewer, tokenId, since)) {
    if (revisions && !revisions.has(note.id)) continue;
    done.push(
      revisions && revisions.get(note.id) !== note.latestRevision
        ? { ...plan, action: 'keep' }
        : await revertNote(deps, viewer, note, plan),
    );
  }
  return done;
}

async function revertNote(
  deps: { notes: NoteRepository; ids: IdGenerator; clock: Clock },
  viewer: SessionViewer,
  note: TokenWrittenNote,
  plan: TokenWrite,
): Promise<TokenWrite> {
  const kept: TokenWrite = { ...plan, action: 'keep' };
  const untouched = (current: NoteForUpdate) =>
    current.session === null && current.latestRevision?.number === note.latestRevision;

  switch (plan.action) {
    case 'keep':
    case 'republish':
      return plan;
    case 'trash': {
      const { kind } = await moveToTrash(deps, viewer, note.id, untouched);
      return kind === 'trashed' ? plan : kept;
    }
    case 'restore': {
      const target =
        note.revisionBefore === null
          ? { ...EMPTY_CONTENT, agentRevision: null }
          : await deps.notes.findRevision(note.id, note.revisionBefore, 'all');
      const result = await overwriteDraft(deps, viewer, note.id, target, untouched);
      return result.kind === 'restored' ? { ...plan, title: result.draft.title } : kept;
    }
  }
}
