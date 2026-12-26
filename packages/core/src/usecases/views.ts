import { accessOf, type Note, type SessionViewer, type Viewer } from '../domain/note.js';
import { type ApiEntry, countsAsView, tokyoDay, type ViewChannel } from '../domain/view.js';
import type { Clock, NoteRepository, NoteViewRepository } from '../ports/index.js';
import { getNote } from './notes.js';

/**
 * 閲覧の記録が使う接続口。閲覧は読むたびに起きて書き込みよりずっと多く、更新のイベントの配信を待たせるので、イベントを通さず、
 * 計測のモジュールが要求を受けたときに自分のテーブルへ直接書く。ノートを読めるかは、ノートのモジュールの公開している口で確かめる
 */
export interface ViewDeps {
  views: NoteViewRepository;
  notes: NoteRepository;
  clock: Clock;
}

export type RecordViewResult = { kind: 'ok' } | { kind: 'not_found' };

/** viewer が note を読んだことを channel の経路で記録する。数えない読み方（自分のノート、非公開ノート）なら何もしない */
async function record(
  deps: Pick<ViewDeps, 'views' | 'clock'>,
  viewer: Viewer,
  note: Note,
  channel: ViewChannel,
): Promise<void> {
  if (!countsAsView(accessOf(note), viewer)) return;
  await deps.views.record({
    noteId: note.id,
    ownerId: note.owner.id,
    viewerId: viewer.userId,
    day: tokyoDay(deps.clock.now()),
    ...channel,
  });
}

/**
 * 画面で読んだことを記録し、ほかの人のノートなら本人の既読にする（POST /notes/{id}/views）。画面がノートを数秒表示してから送る。
 * 既読は本人の未読の一覧だけに使うので、閲覧に数えない「指定した人だけ」のノートも残す。
 * 読めないノート（getNote が null）は not_found。読めれば、自分のノートで記録しないときも ok にし、画面に場合分けをさせない
 */
export async function recordView(
  deps: ViewDeps,
  viewer: SessionViewer,
  id: string,
): Promise<RecordViewResult> {
  const note = await getNote(deps, viewer, id);
  if (note === null) return { kind: 'not_found' };
  await Promise.all([
    record(deps, viewer, note, { channel: 'web' }),
    note.owner.id !== viewer.userId && deps.views.markRead(viewer.userId, note.id),
  ]);
  return { kind: 'ok' };
}

/**
 * ノートの取得（GET /notes/{id}、MCP の get_note）を閲覧として記録する。トークンでの取得だけを、入口を経路にして記録する。
 * 画面のログインでの取得は記録しない。画面は表示してから recordView で送るので、取得のたびに数えると二重になる。
 * AI などが取得しただけで本人は読んでいないので、既読にはしない
 */
export async function recordNoteRead(
  deps: Pick<ViewDeps, 'views' | 'clock'>,
  viewer: Viewer,
  note: Note,
  entry: ApiEntry,
): Promise<void> {
  if (viewer.kind !== 'token') return;
  await record(deps, viewer, note, { channel: entry, tokenId: viewer.tokenId });
}
