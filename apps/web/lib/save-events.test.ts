import { ORPCError, safe } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import { jaErrorText, wordsIn } from '../i18n/testing';
import type { NoteDraft } from './api';
import type { RelationChange } from './autosave';
import { createdEvent, refusedEvent, relationsChangedEvent, updatedEvent } from './save-events';

const draft: NoteDraft = {
  trashScope: 'a'.repeat(64),
  createdByType: 'human',
  id: 'n1',
  title: '題',
  tags: [],
  emoji: null,
  aiGenerated: false,
  markdown: '本文',
  visibility: 'public',
  version: 1,
  publishedRevision: null,
  readers: [],
  coEditors: [],
  editing: null,
  hasUnpublishedChanges: true,
  hasUnpublishedAgentEdits: false,
  relationIds: [],
  relationsChanged: false,
  lastEditedByType: 'agent',
  acceptsComments: true,
  secrets: { findings: [], complete: true },
  updatedAt: '2026-12-21T10:00:00+09:00',
};
/** 呼び出しの結果を、画面と同じく safe で包む（型は呼び出し先のものに合わせない） */
const settled = async (promise: Promise<unknown>) => (await safe(promise)) as never;
const ok = await settled(Promise.resolve(draft));
/** API が定義したエラー。409 CONFLICT ならいまの下書きを添える */
const defined = (code: string, status: number, data?: unknown) =>
  settled(Promise.reject(new ORPCError(code, { defined: true, status, message: 'x', data })));
const conflict = await defined('CONFLICT', 409, { current: draft });
const lost = await settled(Promise.reject(new TypeError('fetch failed')));

describe('作成の結果（createdEvent）', () => {
  it('新しいノートの作成は、成功ならその下書きを、409 ならいまの下書きを食い違いとして渡す', () => {
    expect(createdEvent('create', ok, wordsIn('Editor'), jaErrorText)).toEqual({
      type: 'created',
      current: draft,
    });
    expect(createdEvent('create', conflict, wordsIn('Editor'), jaErrorText)).toEqual({
      type: 'conflicted',
      current: draft,
    });
  });

  it('別の下書きへの退避は、成功でも 409 でも返った下書きを渡し、送った原稿と比べさせる', () => {
    expect(createdEvent('fork', ok, wordsIn('Editor'), jaErrorText)).toEqual({
      type: 'forked',
      current: draft,
    });
    expect(createdEvent('fork', conflict, wordsIn('Editor'), jaErrorText)).toEqual({
      type: 'forked',
      current: draft,
    });
  });

  it('届いたか分からなければ、作成は保存の失敗に、退避は退避の失敗にする', () => {
    expect(createdEvent('create', lost, wordsIn('Editor'), jaErrorText)).toMatchObject({
      type: 'failed',
      unknown: true,
    });
    expect(createdEvent('fork', lost, wordsIn('Editor'), jaErrorText)).toMatchObject({
      type: 'forkFailed',
      unknown: true,
    });
  });

  it('同じ鍵で違う内容（422）は、断られた失敗にする', async () => {
    const reused = await defined('IDEMPOTENCY_KEY_REUSED', 422);
    expect(createdEvent('create', reused, wordsIn('Editor'), jaErrorText)).toMatchObject({
      type: 'failed',
      unknown: false,
    });
  });
});

describe('自動保存の結果（updatedEvent）', () => {
  it('成功なら返った下書きを渡し（送った内容と比べるのは状態遷移）、409 ならいまの下書きを食い違いとして渡す', () => {
    expect(updatedEvent(ok, wordsIn('Editor'), jaErrorText)).toEqual({
      type: 'saved',
      current: draft,
    });
    expect(updatedEvent(conflict, wordsIn('Editor'), jaErrorText)).toEqual({
      type: 'conflicted',
      current: draft,
    });
    expect(updatedEvent(lost, wordsIn('Editor'), jaErrorText)).toMatchObject({
      type: 'failed',
      unknown: true,
    });
  });

  it('ほかの人が編集していて断られたら（409 NOTE_BEING_EDITED）、いまの下書きを渡す', async () => {
    const refused = await defined('NOTE_BEING_EDITED', 409, { current: draft });
    expect(updatedEvent(refused, wordsIn('Editor'), jaErrorText)).toEqual({
      type: 'beingEdited',
      since: null,
      current: draft,
    });
  });
});

describe('付いている関係の変更の結果（relationsChangedEvent）', () => {
  const place = { evidence: '文' };
  const add: RelationChange = {
    add: [{ kind: 'supplements', source: place, target: { ...place, noteId: 'n2', revision: 1 } }],
  };
  const changed = (result: never, change: RelationChange = { remove: ['r1'] }) =>
    relationsChangedEvent(
      result,
      { change, draft: { markdown: '保存してある本文' } },
      wordsIn('Editor'),
      jaErrorText,
    );
  it('成功なら、応答にない本文を、送ったときに保存してあったものにして渡す', async () => {
    const { markdown: _, ...answer } = { ...draft, version: 2, relationIds: ['r2'] };
    expect(changed(await settled(Promise.resolve(answer)))).toEqual({
      type: 'saved',
      current: { ...answer, markdown: '保存してある本文' },
    });
  });

  it('ほかで書かれていれば返ったいまの下書きを渡し、届いたか分からなければ失敗にする', () => {
    expect(changed(conflict)).toEqual({ type: 'conflicted', current: draft });
    expect(changed(lost)).toMatchObject({ type: 'failed', unknown: true });
    expect(changed(conflict, add)).toEqual({ type: 'conflicted', current: draft });
    expect(changed(lost, add)).toMatchObject({ type: 'failed', unknown: true });
  });

  it('付ける関係を断られたら、直せるようにわけを渡す。外す操作を断られたら、保存の失敗にする', async () => {
    const refused = (code: string, status: number, data?: unknown, isDefined = true) =>
      settled(Promise.reject(new ORPCError(code, { defined: isDefined, status, data })));
    const noEvidence = { problems: [{ index: 0, reason: 'source_evidence_not_found' }] };
    expect(changed(await refused('RELATIONS_REFUSED', 422, noEvidence), add)).toEqual({
      type: 'relationRefused',
      message: 'このノートに、根拠の文が見つかりませんでした。本文からそのまま写してください。',
    });
    expect(changed(await refused('BAD_REQUEST', 400, undefined, false), add)).toEqual({
      type: 'relationRefused',
      message: '条件か根拠の文を読み取れませんでした。書き直してください。',
    });
    expect(changed(await refused('UNAUTHORIZED', 401), add)).toMatchObject({ type: 'failed' });
    expect(changed(await refused('HEADINGS_UNAVAILABLE', 422))).toMatchObject({ type: 'failed' });
  });
});

it('認証を失ったら原稿の退避と、再ログインできないときの相談先を案内する', async () => {
  const denied = await defined('UNAUTHORIZED', 401);
  for (const event of [
    updatedEvent(denied, wordsIn('Editor'), jaErrorText),
    createdEvent('create', denied, wordsIn('Editor'), jaErrorText),
  ]) {
    expect(event).toMatchObject({
      type: 'failed',
      unknown: false,
      loginRequired: true,
      message: expect.stringMatching(/原稿をコピー.*別のタブ.*ログイン.*管理者/),
    });
  }
  expect(createdEvent('fork', denied, wordsIn('Editor'), jaErrorText)).toMatchObject({
    type: 'forkFailed',
    loginRequired: true,
  });
});

it('公開だけ断られた場合は保存停止や原稿のコピーを案内しない', () => {
  const denied = new ORPCError('UNAUTHORIZED', { defined: true, status: 401 });
  expect(refusedEvent(denied, wordsIn('Editor'), jaErrorText)).toMatchObject({
    type: 'failed',
    message: expect.stringContaining('別のタブ'),
  });
  expect(refusedEvent(denied, wordsIn('Editor'), jaErrorText)).toMatchObject({
    message: expect.not.stringMatching(/保存が止ま|原稿をコピー/),
  });
});
