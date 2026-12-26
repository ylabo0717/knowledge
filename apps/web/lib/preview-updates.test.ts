import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { type PreviewView, previewFailure, previewUpdates, type Rendered } from './preview-updates';

/** 頼まれた本文を記録し、テストが返すまで返さない変換 */
function manualRender() {
  const sent: string[] = [];
  const waiting: { markdown: string; resolve: (result: Rendered<string>) => void }[] = [];
  const render = (markdown: string) =>
    new Promise<Rendered<string>>((resolve) => {
      sent.push(markdown);
      waiting.push({ markdown, resolve });
    });
  /** いちばん古い変換を返し、続く処理（次の変換を送るなど）が済むまで待つ */
  const answer = async (result: (markdown: string) => Rendered<string>) => {
    const next = waiting.shift();
    next?.resolve(result(next.markdown));
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const ok = (markdown: string): Rendered<string> => ({
    kind: 'shown',
    value: `<p>${markdown}</p>`,
  });
  const fail =
    (tooComplex = false) =>
    (): Rendered<string> => ({ kind: 'failed', message: '変換できませんでした', tooComplex });
  return { sent, render, answer, ok, fail };
}

function setup() {
  const fake = manualRender();
  const views: PreviewView<string>[] = [];
  const updates = previewUpdates(fake.render, (view) => views.push(view));
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return { ...fake, views, updates, last: () => views.at(-1), settle };
}

describe('プレビューを作れなかったことの文（previewFailure）', () => {
  it('重すぎて打ち切られたら、公開の失敗ではなく、プレビューの失敗として書く', () => {
    expect(
      previewFailure(
        '本文が長すぎるか複雑すぎるため、公開できませんでした。ノートを分けてください。',
        true,
        wordsIn('BodyEditor'),
      ),
    ).toEqual({
      kind: 'failed',
      message:
        'プレビューを表示できませんでした。本文が長すぎるか複雑すぎます。内容を分けてください。',
      tooComplex: true,
    });
  });

  it('API が返したわけは、何が失敗したかのあとに文として続ける', () => {
    expect(previewFailure('本文が大きすぎます', false, wordsIn('BodyEditor')).message).toBe(
      'プレビューを表示できませんでした。本文が大きすぎます。',
    );
  });

  it('API に届かなければ、通信状況を確認して試し直すよう促す', () => {
    const t = wordsIn('BodyEditor');
    expect(previewFailure(t('offline'), false, t).message).toBe(
      'プレビューを表示できませんでした。通信状況を確認して、もう一度試してください。',
    );
  });
});

describe('プレビューの更新（previewUpdates）', () => {
  it('開くと変換を頼み、返るまで「更新中」、返ると結果を出す', async () => {
    const t = setup();
    t.updates.edited('a');
    t.updates.open();
    await t.settle();
    expect(t.sent).toEqual(['a']);
    expect(t.last()).toMatchObject({ shown: null, status: 'updating' });
    await t.answer(t.ok);
    expect(t.last()).toMatchObject({ shown: '<p>a</p>', status: 'idle', outdated: false });
  });

  it('同じ原稿を知らせ直しても、作り直さない', async () => {
    const t = setup();
    t.updates.edited('a');
    t.updates.open();
    await t.settle();
    await t.answer(t.ok);
    t.updates.edited('a');
    await t.settle();
    expect(t.sent).toEqual(['a']);
  });

  it('閉じている間は、入力しても変換を頼まない', async () => {
    const t = setup();
    t.updates.edited('a');
    t.updates.edited('ab');
    await t.settle();
    expect(t.sent).toEqual([]);
  });

  it('変換を待つ間の連続入力は、前の変換が返ってから最後の本文だけを送り、古い結果で上書きしない', async () => {
    const t = setup();
    t.updates.edited('a');
    t.updates.open();
    await t.settle();
    t.updates.edited('ab');
    t.updates.edited('abc');
    await t.settle();
    // 同時に送るのは 1 件だけ
    expect(t.sent).toEqual(['a']);
    await t.answer(t.ok);
    expect(t.sent).toEqual(['a', 'abc']);
    await t.answer(t.ok);
    expect(t.last()).toMatchObject({ shown: '<p>abc</p>', status: 'idle', outdated: false });
    // 途中に出した結果も、後から古い本文の結果に戻らない
    const shown = t.views.map((view) => view.shown);
    expect(shown.lastIndexOf('<p>a</p>')).toBeLessThan(shown.indexOf('<p>abc</p>'));
    expect(shown).not.toContain('<p>ab</p>');
  });

  it('変換に失敗しても前の結果を残して「変換失敗」を出し、再試行で作り直せる', async () => {
    const t = setup();
    t.updates.edited('a');
    t.updates.open();
    await t.settle();
    await t.answer(t.ok);
    t.updates.edited('ab');
    await t.settle();
    await t.answer(t.fail());
    expect(t.last()).toMatchObject({
      shown: '<p>a</p>',
      status: 'failed',
      message: '変換できませんでした',
      outdated: true,
    });
    t.updates.refresh();
    await t.settle();
    expect(t.last()).toMatchObject({ shown: '<p>a</p>', status: 'updating' });
    await t.answer(t.ok);
    expect(t.last()).toMatchObject({ shown: '<p>ab</p>', status: 'idle', message: null });
  });

  it('手動の更新にすると、入力しても送らず古いことを出し、「更新」で作り直す', async () => {
    const t = setup();
    t.updates.edited('a');
    t.updates.open();
    await t.settle();
    await t.answer(t.ok);
    t.updates.setAuto(false);
    t.updates.edited('ab');
    await t.settle();
    expect(t.sent).toEqual(['a']);
    expect(t.last()).toMatchObject({ auto: false, outdated: true, status: 'idle' });
    t.updates.refresh();
    await t.settle();
    await t.answer(t.ok);
    expect(t.last()).toMatchObject({ shown: '<p>ab</p>', outdated: false });
  });

  it('自動の更新に戻すと、古ければすぐ作り直す', async () => {
    const t = setup();
    t.updates.edited('a');
    t.updates.open();
    await t.settle();
    await t.answer(t.ok);
    t.updates.setAuto(false);
    t.updates.edited('ab');
    t.updates.setAuto(true);
    await t.settle();
    expect(t.sent).toEqual(['a', 'ab']);
  });

  it('重すぎて変換できなかったら、手動の更新に切り替え、入力のたびに送り直さない', async () => {
    const t = setup();
    t.updates.edited('big');
    t.updates.open();
    await t.settle();
    await t.answer(t.fail(true));
    expect(t.last()).toMatchObject({ auto: false, status: 'failed' });
    t.updates.edited('bigger');
    await t.settle();
    expect(t.sent).toEqual(['big']);
  });

  it('手動の更新でも、まだ何も出していなければ開いたときに 1 回作る', async () => {
    const t = setup();
    t.updates.setAuto(false);
    t.updates.edited('a');
    t.updates.open();
    await t.settle();
    expect(t.sent).toEqual(['a']);
  });

  it('変換を待つ間にタブを往復しても、同じ原稿を送り直さず、先の結果を出す', async () => {
    const t = setup();
    t.updates.edited('a');
    t.updates.open();
    await t.settle();
    t.updates.close();
    t.updates.open();
    await t.settle();
    expect(t.sent).toEqual(['a']);
    await t.answer(t.ok);
    expect(t.sent).toEqual(['a']);
    expect(t.last()).toMatchObject({ shown: '<p>a</p>', status: 'idle', outdated: false });
  });

  it('A→B→A と書き換えたあとで古い変換が返っても、待っている A を送り直さない', async () => {
    const t = setup();
    t.updates.edited('a');
    t.updates.open();
    await t.settle();
    t.updates.edited('b');
    t.updates.edited('a');
    await t.settle();
    // 最初の a が返ると、並んでいた最後の a を送る
    await t.answer(t.ok);
    expect(t.sent).toEqual(['a', 'a']);
    t.updates.close();
    t.updates.open();
    await t.settle();
    await t.answer(t.ok);
    expect(t.sent).toEqual(['a', 'a']);
    expect(t.last()).toMatchObject({ shown: '<p>a</p>', status: 'idle', outdated: false });
  });
});
