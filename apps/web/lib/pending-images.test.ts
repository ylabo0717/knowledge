import { history, redo, undo } from '@codemirror/commands';
import {
  Compartment,
  EditorSelection,
  EditorState,
  StateEffect,
  Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import {
  cancelImageUpload,
  failImageUpload,
  finishImageUpload,
  pendingImagePositions,
  pendingImages,
  pendingUploads,
  readOnlyGuard,
  replacementLost,
  replacing,
  retryImageUpload,
  startImageReplacement,
  startImageUploads,
} from './pending-images';

/** エディターと同じく取り消しの履歴を持つ状態。「«」「»」は選択（同じ所ならカーソル） */
function create(input: string): EditorState {
  const from = input.indexOf('«');
  const to = input.indexOf('»') - 1;
  const doc = input.replace('«', '').replace('»', '');
  return EditorState.create({
    doc,
    selection: EditorSelection.single(from, to),
    extensions: [history(), pendingImages(() => '', wordsIn('BodyEditor'))],
  });
}

const apply = (state: EditorState, spec: TransactionSpec | null) => {
  if (spec === null) throw new Error('変更がない');
  return state.update(spec).state;
};

/** 送り終えた。text は、本文に入れる Markdown でも、替える URL でもある */
const finished = (state: EditorState, key: string, text: string) =>
  finishImageUpload(state, key, { markdown: text, url: text });

const paste = (state: EditorState, keys: string[]) => {
  const { from, to } = state.selection.main;
  return apply(state, startImageUploads(keys, from, to, 'input.paste'));
};

const undone = (state: EditorState) => {
  let next = state;
  undo({ state, dispatch: (tr) => (next = tr.state) });
  return next;
};

describe('画像のアップロードを待つ場所', () => {
  it('送っている間は本文を変えず、送り終えたらその場所に画像を入れる', () => {
    let s = paste(create('前«»後'), ['k1']);
    expect(s.doc.toString()).toBe('前後');
    expect(pendingImagePositions(s)).toEqual([1]);
    s = apply(s, finished(s, 'k1', '![図](/files/i/x)'));
    expect(s.doc.toString()).toBe('前![図](/files/i/x)後');
    expect(pendingImagePositions(s)).toEqual([]);
  });

  it('入るまでカーソルを動かしていなければ、カーソルは入った画像の後ろに移り、続けて貼ると後ろに並ぶ', () => {
    let s = paste(create('前«»後'), ['k1']);
    s = apply(s, finished(s, 'k1', '![1](u)'));
    expect(s.selection.main.head).toBe(8);
    s = paste(s, ['k2']);
    s = apply(s, finished(s, 'k2', '![2](u)'));
    expect(s.doc.toString()).toBe('前![1](u)![2](u)後');
  });

  it('入るまでにカーソルをほかへ動かしていれば、カーソルはそのまま', () => {
    let s = paste(create('前«»後'), ['k1']);
    s = apply(s, { selection: { anchor: 2 } });
    s = apply(s, finished(s, 'k1', '![1](u)'));
    expect(s.selection.main.head).toBe(9);
    expect(s.doc.toString()).toBe('前![1](u)後');
  });

  it('最初に届いた添付だけが改行を足して選択を替え、残りも貼った順に並ぶ', () => {
    let s = create('前«本文»後');
    s = apply(s, startImageUploads(['a', 'b', 'c'], 1, 3, 'input', '\n'));
    expect(s.doc.toString()).toBe('前本文後');
    s = apply(s, finished(s, 'b', 'B'));
    expect(s.doc.toString()).toBe('前\nB後');
    s = apply(s, finished(s, 'c', 'C'));
    s = apply(s, finished(s, 'a', 'A'));
    expect(s.doc.toString()).toBe('前\nABC後');
  });

  it.each(['前«本文»後', '«本文»'])(
    '%s を選んで添付し、送れなくても取り消しても前後の追記ごと残す',
    (input) => {
      const before = create(input);
      const text = before.doc.toString();
      let s = paste(before, ['k1']);
      expect(s.doc.toString()).toBe(text);
      s = apply(s, {
        changes: [
          { from: 0, insert: '甲' },
          { from: s.doc.length, insert: '乙' },
        ],
      });
      s = apply(s, failImageUpload(s, 'k1', '通信エラー'));
      expect(s.doc.toString()).toBe(`甲${text}乙`);
      s = apply(s, cancelImageUpload(s, 'k1'));
      expect(s.doc.toString()).toBe(`甲${text}乙`);
    },
  );

  it('再試行で届いたら、選択の両端に追記した文字を残して選択だけを替える', () => {
    let s = paste(create('前«本文»後'), ['k1']);
    s = apply(s, failImageUpload(s, 'k1', '通信エラー'));
    s = apply(s, {
      changes: [
        { from: 1, insert: '甲' },
        { from: 3, insert: '乙' },
      ],
    });
    s = apply(s, retryImageUpload(s, 'k1'));
    s = apply(s, finished(s, 'k1', '図'));
    expect(s.doc.toString()).toBe('前甲図乙後');
  });

  it('送る間に選択の中を書き換えたら、その文を消さずに添付を入れる', () => {
    let s = paste(create('前«本文»後'), ['k1']);
    s = apply(s, { changes: { from: 2, to: 3, insert: '日' } });
    s = apply(s, finished(s, 'k1', '図'));
    expect(s.doc.toString()).toBe('前図本日後');
  });

  it('送っている間に前を書き換えても、続けて書いても、画像は貼った場所に入る', () => {
    let s = paste(create('前«»後'), ['k1']);
    s = apply(s, { changes: { from: 0, insert: 'さらに' } });
    s = apply(s, { changes: { from: 4, insert: '続き' }, selection: { anchor: 6 } });
    s = apply(s, finished(s, 'k1', '![図](u)'));
    expect(s.doc.toString()).toBe('さらに前![図](u)続き後');
  });

  it.each([
    ['後ろから', ['k3', 'k2', 'k1']],
    ['前から', ['k1', 'k2', 'k3']],
    ['ばらばらに', ['k2', 'k1', 'k3']],
  ])('同時に貼った画像は、送り終えた順（%s）によらず貼った順に並ぶ', (_, order) => {
    let s = paste(create('前«»後'), ['k1', 'k2', 'k3']);
    for (const key of order) s = apply(s, finished(s, key, `![${key}](u)\n`));
    expect(s.doc.toString()).toBe('前![k1](u)\n![k2](u)\n![k3](u)\n後');
  });

  it('送れなければ、本文には何も入れず、場所とわけを残して再試行か取り消しを待つ', () => {
    let s = paste(create('前«»後'), ['k1', 'k2']);
    expect(pendingUploads(s)).toEqual([
      { key: 'k1', failure: null, percent: null },
      { key: 'k2', failure: null, percent: null },
    ]);
    s = apply(s, failImageUpload(s, 'k2', '受け付けない種類のファイルです'));
    expect(s.doc.toString()).toBe('前後');
    expect(pendingImagePositions(s)).toEqual([1, 1]);
    expect(pendingUploads(s)).toEqual([
      { key: 'k1', failure: null, percent: null },
      { key: 'k2', failure: '受け付けない種類のファイルです', percent: null },
    ]);
  });

  it('再試行すると送っている最中に戻り、送り終えたら貼った場所に入る（待つ間に前を書き換えても）', () => {
    let s = paste(create('前«»後'), ['k1']);
    s = apply(s, failImageUpload(s, 'k1', '通信状況を確認してください'));
    s = apply(s, { changes: { from: 0, insert: 'さらに' } });
    s = apply(s, retryImageUpload(s, 'k1'));
    expect(pendingUploads(s)).toEqual([{ key: 'k1', failure: null, percent: null }]);
    s = apply(s, finished(s, 'k1', '![図](u)'));
    expect(s.doc.toString()).toBe('さらに前![図](u)後');
    expect(pendingUploads(s)).toEqual([]);
  });

  it.each<[string, (s: EditorState) => EditorState]>([
    ['送っている最中', (s) => s],
    ['送れなかったあと', (s) => apply(s, failImageUpload(s, 'k1', '通信を確かめてください'))],
    [
      '再試行の最中',
      (s) => {
        const failed = apply(s, failImageUpload(s, 'k1', '通信を確かめてください'));
        return apply(failed, retryImageUpload(failed, 'k1'));
      },
    ],
  ])('%sに取り消すと待つのをやめ、遅れて応答が届いても本文に入れない', (_, before) => {
    let s = before(paste(create('前«»後'), ['k1']));
    s = apply(s, cancelImageUpload(s, 'k1'));
    expect(pendingUploads(s)).toEqual([]);
    expect(s.doc.toString()).toBe('前後');
    expect(finished(s, 'k1', '![図](u)')).toBeNull();
    expect(failImageUpload(s, 'k1', '通信状況を確認してください')).toBeNull();
    expect(retryImageUpload(s, 'k1')).toBeNull();
  });

  it('知らない画像（もう済んだものなど）は null', () => {
    expect(finished(create('«»'), 'k1', '![図](u)')).toBeNull();
  });

  it('1 回の取り消しで、画像を入れる前の文字に戻る', () => {
    let s = paste(create('hello «sel»'), ['k1']);
    s = apply(s, finished(s, 'k1', '![図](u)'));
    expect(s.doc.toString()).toBe('hello ![図](u)');
    s = undone(s);
    expect(s.doc.toString()).toBe('hello sel');
  });

  it('送っている間に貼り付けを取り消すと、選んでいた文字を残し、画像は入れない', () => {
    let s = paste(create('hello «sel»'), ['k1']);
    s = undone(s);
    expect(s.doc.toString()).toBe('hello sel');
    expect(pendingImagePositions(s)).toEqual([]);
    expect(finished(s, 'k1', '![図](u)')).toBeNull();
  });
});

describe('やり直し', () => {
  const redone = (state: EditorState) => {
    let next = state;
    redo({ state, dispatch: (tr) => (next = tr.state) });
    return next;
  };

  it.each(['a', 'b'])('先に届いた %s を取り消しても次の添付の前に空行を入れる', (first) => {
    let s = apply(create('一«»'), startImageUploads(['a', 'b'], 1, 1, 'input', '\n\n'));
    s = undone(apply(s, finished(s, first, '先')));
    expect(s.doc.toString()).toBe('一');
    s = apply(s, finished(s, first === 'a' ? 'b' : 'a', '次'));
    expect(s.doc.toString()).toBe('一\n\n次');
  });

  it.each(['a', 'b'])(
    '選択を置き換えた %s を取り消してやり直しても、空行は一度だけ入る',
    (first) => {
      let s = apply(create('前«本文»後'), startImageUploads(['a', 'b'], 1, 3, 'input', '\n\n'));
      s = redone(undone(apply(s, finished(s, first, first))));
      const second = first === 'a' ? 'b' : 'a';
      s = apply(s, finished(s, second, second));
      expect(s.doc.toString()).toBe('前\n\nab後');
    },
  );

  it('続けて届いた画像も 1 枚ずつ取り消せ、やり直しても残りは貼った順に並ぶ', () => {
    let s = paste(create('前«»後'), ['k1', 'k2', 'k3']);
    // 100ms しか間を置かずに届いても、履歴の 1 手にまとめない
    const at = (spec: TransactionSpec | null, time: number) => {
      if (spec === null) throw new Error('変更がない');
      return s.update(spec, { annotations: Transaction.time.of(time) }).state;
    };
    s = at(finished(s, 'k1', '![k1](u)\n'), 1000);
    s = at(finished(s, 'k3', '![k3](u)\n'), 1100);
    s = undone(s);
    expect(s.doc.toString()).toBe('前![k1](u)\n後');
    s = redone(s);
    s = at(finished(s, 'k2', '![k2](u)\n'), 1200);
    expect(s.doc.toString()).toBe('前![k1](u)\n![k2](u)\n![k3](u)\n後');
  });

  it('同時に貼った画像の 1 枚を取り消してやり直しても、残りは貼った順に後ろへ並ぶ', () => {
    let s = paste(create('前«»後'), ['k1', 'k2', 'k3']);
    s = apply(s, finished(s, 'k1', '![k1](u)\n'));
    s = redone(undone(s));
    expect(s.doc.toString()).toBe('前![k1](u)\n後');
    for (const key of ['k2', 'k3']) s = apply(s, finished(s, key, `![${key}](u)\n`));
    expect(s.doc.toString()).toBe('前![k1](u)\n![k2](u)\n![k3](u)\n後');
  });

  it('画像を取り消したあとにやり直すと、画像が戻る', () => {
    let s = paste(create('前«»'), ['k1']);
    s = apply(s, finished(s, 'k1', '![図](u)'));
    s = undone(s);
    let next = s;
    redo({ state: s, dispatch: (tr) => (next = tr.state) });
    expect(next.doc.toString()).toBe('前![図](u)');
  });
});

describe('編集した画像のアップロードを待つ間', () => {
  const old = '/files/01/a.png';
  const edited = '/files/02/a.png';
  /** 本文の n 番目（0 から）のもとの画像の場所 */
  const image = (state: EditorState, n = 0) => {
    let from = -1;
    for (let i = 0; i <= n; i++) from = state.doc.toString().indexOf(old, from + 1);
    return { from, to: from + old.length, url: old };
  };
  const start = (state: EditorState, n = 0) =>
    apply(state, startImageReplacement('k1', image(state, n)));
  const finish = (state: EditorState) => apply(state, finished(state, 'k1', edited)).doc.toString();
  const edit = (state: EditorState, from: number, to: number, insert: string) =>
    state.update({ changes: { from, to, insert }, userEvent: 'input' }).state;

  it('待つ間は元の画像のまま、届くと説明を残して URL だけを替え、1 回の取り消しで元の画像に戻る', () => {
    const before = create(`前«»\n![設定の画面](${old} "題")\n後`);
    let s = start(before);
    expect(s.doc.toString()).toBe(before.doc.toString());
    expect(pendingUploads(s)).toEqual([{ key: 'k1', failure: null, percent: null }]);
    s = apply(s, finished(s, 'k1', edited));
    expect(s.doc.toString()).toBe(`前\n![設定の画面](${edited} "題")\n後`);
    expect(pendingUploads(s)).toEqual([]);
    expect(undone(s).doc.toString()).toBe(before.doc.toString());
  });

  it('同じ画像を 2 か所で使っていれば、編集したほうだけを替える', () => {
    const s = start(create(`«»![甲](${old}) ![乙](${old})`), 1);
    expect(finish(s)).toBe(`![甲](${old}) ![乙](${edited})`);
  });

  it('前に文字や同じ画像を書き足されても、編集した画像を替える', () => {
    const s = edit(start(create(`«»![甲](${old})`)), 0, 0, `書き足し ![乙](${old}) `);
    expect(finish(s)).toBe(`書き足し ![乙](${old}) ![甲](${edited})`);
  });

  it('まわりごと書き換えられても、中にある画像を替える', () => {
    const s = start(create(`«»前 ![甲](${old}) 後`));
    const next = edit(s, 0, s.doc.length, `別の文 ![甲の説明](${old})`);
    expect(finish(next)).toBe(`別の文 ![甲の説明](${edited})`);
  });

  it('消してから元に戻した画像も替える', () => {
    const s = start(create(`«»前 ![甲](${old}) 後`));
    expect(finish(undone(edit(s, 1, s.doc.length - 1, '')))).toBe(`前 ![甲](${edited}) 後`);
  });

  it('待つ間に取り消しをすると、前の入力が戻り、画像は待ち続ける', () => {
    const s = undone(start(edit(create(`«»![甲](${old})`), 0, 0, '入力')));
    expect(finish(s)).toBe(`![甲](${edited})`);
  });

  it('画像が本文から消えていれば見失ったと知らせ、残ったほかの同じ画像は替えない', () => {
    const s = start(create(`«»![甲](${old}) ![乙](${old})`));
    expect(replacementLost(s, 'k1')).toBe(false);
    const next = edit(s, 0, s.doc.toString().indexOf(' ![乙]'), '');
    expect(replacementLost(next, 'k1')).toBe(true);
    expect(finish(next)).toBe(` ![乙](${old})`);
  });

  it('待っている画像だけを、送れなかったわけと一緒に見分けられる', () => {
    let s = start(create(`«»![甲](${old}) ![乙](${old})`), 1);
    expect(replacing(s, image(s, 0))).toBeUndefined();
    expect(replacing(s, image(s, 1))).toMatchObject({ failure: null });
    s = apply(s, failImageUpload(s, 'k1', '通信状況を確認してください'));
    expect(replacing(s, image(s, 1))).toMatchObject({ failure: '通信状況を確認してください' });
  });

  it('取り消すと元の画像を残し、あとから届いても替えない', () => {
    let s = start(create(`«»![甲](${old})`));
    s = apply(s, cancelImageUpload(s, 'k1'));
    expect(finished(s, 'k1', edited)).toBeNull();
  });
});

describe('読み取り専用のあいだ（ゴミ箱へ移しているあいだ）', () => {
  const readOnly = new Compartment();
  /** create と同じ状態に、読み取り専用の切り替えと見張りを足す */
  function editable(input: string): EditorState {
    return create(input).update({
      effects: StateEffect.appendConfig.of([
        readOnly.of(EditorState.readOnly.of(false)),
        readOnlyGuard,
      ]),
    }).state;
  }
  const lock = (state: EditorState, on = true) =>
    state.update({ effects: readOnly.reconfigure(EditorState.readOnly.of(on)) }).state;

  it('エージェントなどのコードからの書き換えも断る', () => {
    const s = lock(editable('前«»後'));
    expect(s.update({ changes: { from: 0, to: 1, insert: '別' } }).state.doc.toString()).toBe(
      '前後',
    );
  });

  it('新しい添付は待ち始めない', () => {
    const s = paste(lock(editable('前«»後')), ['k1']);
    expect(pendingUploads(s)).toEqual([]);
  });

  it('送れなかった添付は再試行させず、そのあと応答が届いても入れない', () => {
    let s = paste(editable('前«»後'), ['k1']);
    s = apply(s, failImageUpload(s, 'k1', '通信状況を確認してください'));
    s = lock(s);
    s = apply(s, retryImageUpload(s, 'k1'));
    expect(pendingUploads(s)).toEqual([
      { key: 'k1', failure: '通信状況を確認してください', percent: null },
    ]);
    s = apply(s, finished(s, 'k1', '![図](u)'));
    expect(s.doc.toString()).toBe('前後');
  });

  it('読み取り専用になる前から送っている添付は、届けば入る（保存を待つ処理がこれを待つ）', () => {
    let s = lock(paste(editable('前«»後'), ['k1']));
    s = apply(s, finished(s, 'k1', '![図](u)'));
    expect(s.doc.toString()).toBe('前![図](u)後');
    expect(pendingUploads(s)).toEqual([]);
  });

  it('読み取り専用が解けたら、また変えられる', () => {
    const s = lock(lock(editable('前«»後')), false);
    expect(s.update({ changes: { from: 0, to: 1, insert: '別' } }).state.doc.toString()).toBe(
      '別後',
    );
  });
});
