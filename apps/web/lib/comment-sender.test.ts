import { contract } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import { jaErrorText, wordsIn } from '../i18n/testing';
import type { NoteComment } from './api';
import { apiErrorText } from './api-error-message';
import {
  type CommentCreate,
  type CommentUpdate,
  commentErrorText,
  commentSaver,
  commentSender,
} from './comment-sender';

type Request = Parameters<CommentCreate>[0];

/** 送った内容のとおりに書いたコメント */
const written = ({ body }: Request, over: Partial<NoteComment> = {}): NoteComment => ({
  id: 'c1',
  deleted: false,
  parentId: body.parentId ?? null,
  author: { id: 'u1', handle: 'bob', displayName: 'ボブ', disabled: false },
  authorType: 'human',
  body: body.body,
  html: `<p>${body.body}</p>`,
  quote: body.quote ?? null,
  createdAt: '2026-12-21T10:00:00+09:00',
  editedAt: null,
  version: 0,
  likes: { count: 0, liked: false },
  permissions: { edit: true },
  ...over,
});

const problem = (code: string, status: number, data?: unknown) =>
  new ORPCError(code, { defined: true, status, message: `${status} のわけ`, data });

/** 送るたびに replies の先頭から順に答える API と、送った要求の列。鍵は k1、k2…の順に発行する */
function setup(...replies: ((request: Request) => NoteComment)[]) {
  const requests: Request[] = [];
  const create = (async (request: Request) => {
    requests.push(request);
    const reply = replies[requests.length - 1];
    if (reply === undefined) throw new Error('答えが足りない');
    return reply(request);
  }) as CommentCreate;
  let issued = 0;
  const send = commentSender(create, () => `k${++issued}`, wordsIn('Comments'), jaErrorText);
  return { send, keys: () => requests.map((r) => r.headers?.['idempotency-key']), requests };
}

const fail = (error: unknown) => () => {
  throw error;
};
const lost = fail(new TypeError('Failed to fetch'));

const content = { noteId: 'n1', parentId: null, body: 'よかったです', quote: null };
const quote = { exact: '金曜に出す', prefix: '次は', suffix: '。', revision: 3 };

describe('コメントの投稿（commentSender）', () => {
  it('ノート・返信先・前後の空白を除いた本文を、鍵を付けて送り、書いたコメントが返れば投稿できたとする', async () => {
    const { send, requests } = setup(written);
    expect(await send({ ...content, parentId: 'c0', body: ' 同じく\n' })).toEqual({
      kind: 'posted',
    });
    expect(requests).toEqual([
      {
        params: { id: 'n1' },
        headers: { 'idempotency-key': 'k1' },
        body: { body: '同じく', parentId: 'c0', quote: null },
      },
    ]);
  });

  it.each([
    ['応答がない', new TypeError('Failed to fetch')],
    ['500', problem('INTERNAL_SERVER_ERROR', 500)],
    ['502', problem('BAD_GATEWAY', 502)],
  ])(
    '結果が分からない失敗（%s）では、届いたかもしれないと知らせ、同じ内容は同じ鍵で送り直す',
    async (_, error) => {
      const { send, keys } = setup(fail(error), written);
      const failed = await send(content);
      expect(failed).toMatchObject({ kind: 'failed' });
      expect(failed).toHaveProperty(
        'message',
        'コメントを送信できたかどうかを確認できませんでした（通信が切れたか、サーバーで問題が発生しました）。同じ内容で送り直しても、二重には投稿されません。',
      );
      expect(await send(content)).toEqual({ kind: 'posted' });
      expect(keys()).toEqual(['k1', 'k1']);
    },
  );

  it('送り直しが断られても（ログインが切れたなど）、先の投稿が届いたかは分からないので、同じ内容は同じ鍵のまま送る', async () => {
    const { send, keys } = setup(lost, fail(problem('UNAUTHORIZED', 401)), written);
    await send(content);
    expect(await send(content)).toEqual({
      kind: 'failed',
      message:
        'ログインの有効期限が切れました。別のタブでログインし直してから、もう一度試してください。',
    });
    expect(await send(content)).toEqual({ kind: 'posted' });
    expect(keys()).toEqual(['k1', 'k1', 'k1']);
  });

  it('本文から選んだ文も送り、返ったコメントの選んだ文が違えば、送った内容と違うと知らせる', async () => {
    const { send, requests } = setup(
      written,
      ...[null, { ...quote, exact: '木曜に出す' }, { ...quote, revision: 4 }].map(
        (other) => (request: Request) => written(request, { quote: other }),
      ),
    );
    expect(await send({ ...content, quote })).toEqual({ kind: 'posted' });
    expect(requests[0]?.body).toEqual({ body: 'よかったです', parentId: null, quote });
    for (let i = 0; i < 3; i++) {
      expect(await send({ ...content, quote })).toMatchObject({ kind: 'mismatched' });
    }
  });

  it('同じ引用でも位置と取消線を変えたら、直前の送信と区別する', async () => {
    const { send, keys } = setup(lost, lost, lost);
    await send({ ...content, quote });
    await send({ ...content, quote: { ...quote, start: 0 } });
    await send({ ...content, quote: { ...quote, start: 0, strikes: [[0, 2]] } });
    expect(keys()).toEqual(['k1', 'k2', 'k3']);
  });

  it('本文か返信先かノートか選んだ文を変えて送るときは、新しい鍵を付ける', async () => {
    const { send, keys } = setup(lost, lost, lost, lost, lost, lost);
    await send({ ...content, quote });
    await send({ ...content, quote: { ...quote, suffix: '' } });
    await send(content);
    await send({ ...content, body: '書き直した' });
    await send({ ...content, body: '書き直した', parentId: 'c0' });
    await send({ ...content, body: '書き直した', parentId: 'c0', noteId: 'n2' });
    expect(keys()).toEqual(['k1', 'k2', 'k3', 'k4', 'k5', 'k6']);
  });

  it('結果が分からないまま内容を変えて送っても、元の内容に戻せば元の鍵で送る', async () => {
    const { send, keys } = setup(lost, lost, written);
    await send(content);
    await send({ ...content, body: '書き直した' });
    expect(await send(content)).toEqual({ kind: 'posted' });
    expect(keys()).toEqual(['k1', 'k2', 'k1']);
  });

  it('投稿できたあとは、一覧で書けたものを見て書くので、結果の分からなかった内容にも新しい鍵を付ける', async () => {
    const { send, keys } = setup(lost, written, written);
    await send(content);
    await send({ ...content, body: '書き直した' });
    await send(content);
    expect(keys()).toEqual(['k1', 'k2', 'k3']);
  });

  it('投稿できたあとは、同じ文でも新しい鍵で送る', async () => {
    const { send, keys } = setup(written, written);
    await send(content);
    await send(content);
    expect(keys()).toEqual(['k1', 'k2']);
  });

  it('送り直しに 409（届いたあとに編集・削除されていた）が返れば、投稿できていたとする', async () => {
    const current = { id: 'c1', deleted: true, createdAt: '2026-12-21T10:00:00+09:00' };
    const { send, keys } = setup(lost, fail(problem('CONFLICT', 409, { current })), written);
    await send(content);
    expect(await send(content)).toEqual({ kind: 'posted' });
    await send(content);
    expect(keys()).toEqual(['k1', 'k1', 'k2']);
  });

  it('成功の応答でも、送った本文か返信先と違えば投稿できたとせず、そのことを知らせる', async () => {
    const { send } = setup(
      (r) => written(r, { body: 'ほかの内容' }),
      (r) => written(r, { parentId: 'c9' }),
    );
    for (let i = 0; i < 2; i++) {
      expect(await send(content)).toMatchObject({ kind: 'mismatched' });
    }
  });
});

describe('コメントの書き直し（commentSaver）', () => {
  type Edit = Parameters<CommentUpdate>[0];
  const opened = written(
    { params: { id: 'n1' }, headers: {}, body: { body: 'もと' } },
    { version: 1, editedAt: '2026-12-21T11:00:00.000Z' },
  );
  const edited = (body: string, minute: number): NoteComment => ({
    ...opened,
    body,
    version: minute + 1,
    editedAt: `2026-12-21T12:0${minute}:00.000Z`,
  });
  const conflict = (current: NoteComment) => fail(problem('CONFLICT', 409, { current }));

  /** 送るたびに replies の先頭から順に答える API と、送った要求の列 */
  function saver(...replies: ((request: Edit) => NoteComment)[]) {
    const requests: Edit[] = [];
    const update = (async (request: Edit) => {
      requests.push(request);
      const reply = replies[requests.length - 1];
      if (reply === undefined) throw new Error('答えが足りない');
      return reply(request);
    }) as CommentUpdate;
    return { save: commentSaver(update, opened, () => 'わけ'), requests };
  }

  it('前後の空白を除いた本文を、編集を始めたときの版と一緒に送り、同じ内容が返れば保存できたとする', async () => {
    const { save, requests } = saver(({ body }) => edited(body, 1));
    expect(await save(' 直した\n')).toEqual({ kind: 'saved' });
    expect(requests).toEqual([{ id: 'c1', body: '直した', baseVersion: opened.version }]);
  });

  it('改行をそろえる前に書いたコメント（CRLF）を変えずに保存しても、LF にそろえて返った自分の保存と食い違わない', async () => {
    const stored = { ...opened, body: '甲\r\n乙' };
    const requests: Edit[] = [];
    const update = (async (request: Edit) => {
      requests.push(request);
      return edited('甲\n乙', 1);
    }) as CommentUpdate;
    expect(await commentSaver(update, stored, () => 'わけ')(stored.body)).toEqual({
      kind: 'saved',
    });
    expect(requests.map((r) => r.body)).toEqual(['甲\n乙']);
  });

  it('届いていた前の保存が CRLF のままでも、自分の保存と分かる', async () => {
    const { save } = saver(lost, conflict(edited('甲\r\n乙', 1)));
    await save('甲\n乙');
    expect(await save('甲\n乙')).toEqual({ kind: 'saved' });
  });

  it('ほかの画面が先に書き直していれば、いまのコメントを返して保存しない。もう一度保存すると、それをもとに書き直す', async () => {
    const other = edited('ほかの画面', 1);
    const { save, requests } = saver(conflict(other), ({ body }) => edited(body, 2));
    expect(await save('この画面')).toEqual({ kind: 'conflicted', current: other });
    expect(await save('この画面')).toEqual({ kind: 'saved' });
    expect(requests.map((r) => r.baseVersion)).toEqual([opened.version, other.version]);
  });

  it('知らされたあとにまた書き直されていれば、もう一度知らせる', async () => {
    const others = [edited('1 度目', 1), edited('2 度目', 2)];
    const { save } = saver(...others.map(conflict));
    for (const current of others) {
      expect(await save('この画面')).toEqual({ kind: 'conflicted', current });
    }
  });

  it('応答だけが届かなかった保存を送り直すと、もう同じ内容になっているので、保存できたとする', async () => {
    const { save } = saver(lost, conflict(edited('直した', 1)));
    expect(await save('直した')).toEqual({ kind: 'failed', message: 'わけ' });
    expect(await save('直した')).toEqual({ kind: 'saved' });
  });

  it('応答だけが届かなかったあとに書き足したら、自分の前の保存をほかの画面の編集とは言わず、それをもとに書き直す', async () => {
    const mine = edited('直した', 1);
    const { save, requests } = saver(lost, conflict(mine), ({ body }) => edited(body, 2));
    await save('直した');
    expect(await save('直して書き足した')).toEqual({ kind: 'saved' });
    expect(requests.map((r) => r.baseVersion)).toEqual([
      opened.version,
      opened.version,
      mine.version,
    ]);
  });

  it('応答の届かなかった保存のあとにほかの画面の編集だと知らせたら、あとでほかの画面が同じ内容にしても、自分の保存と取り違えて上書きしない', async () => {
    const others = [edited('ほかの画面', 1), edited('直した', 2)] as const;
    const { save, requests } = saver(lost, conflict(others[0]), conflict(others[1]));
    await save('直した');
    await save('書き足した');
    expect(await save('書き足した')).toEqual({ kind: 'conflicted', current: others[1] });
    expect(requests).toHaveLength(3);
  });

  it('成功の応答でも、送った内容と違えば保存できたとせず、返った内容をいまのコメントとして知らせる', async () => {
    const other = edited('ほかの内容', 1);
    const { save } = saver(() => other);
    expect(await save('この画面')).toEqual({ kind: 'conflicted', current: other });
  });

  it('断られたら、わけを返す', async () => {
    const { save } = saver(fail(problem('COMMENT_NOT_FOUND', 404)));
    expect(await save('直した')).toEqual({ kind: 'failed', message: 'わけ' });
  });
});

describe('コメントを書けなかったわけ（commentErrorText）', () => {
  const tooComplex = problem('BODY_TOO_COMPLEX', 422);

  it('重すぎるときは、ノートの公開ではなくコメント向けの文にする。日本語は API の説明と同じ', () => {
    const shown = commentErrorText(tooComplex, wordsIn('Comments'), jaErrorText);
    const { create, update } = contract.comments;
    expect(shown).toBe(create['~orpc'].errorMap.BODY_TOO_COMPLEX.message);
    expect(shown).toBe(update['~orpc'].errorMap.BODY_TOO_COMPLEX.message);
    expect(
      commentErrorText(
        tooComplex,
        wordsIn('Comments', 'en'),
        apiErrorText(wordsIn('ApiErrors', 'en')),
      ),
    ).toBe(
      "Couldn't send the comment because it's too long or too complex. Split it into several comments.",
    );
  });

  it('投稿の失敗でも、その文を出す', async () => {
    const { send } = setup(fail(tooComplex));
    expect(await send(content)).toEqual({
      kind: 'failed',
      message: 'コメントが長すぎるか複雑すぎるため、送信できませんでした。分けて送信してください。',
    });
  });
});
