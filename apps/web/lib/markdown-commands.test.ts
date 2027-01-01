import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { history, undo } from '@codemirror/commands';
import type { EditorState, StateCommand, TransactionSpec } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import {
  BELOW_TABLE,
  belowTable,
  focusToolbarCommand,
  type InsertItem,
  insertButtonAt,
  insertCompletionSource,
  insertItemSpec,
  insertItems,
  insertLink,
  matchInsertItems,
  shortcutLabel,
  toggleHeading,
  toggleInlineMark,
  toolbarShown,
} from './markdown-commands';
import { finishImageUpload, pendingImages, startImageUploads } from './pending-images';
import { apply, show, stateOf, unreadStateOf } from './testing/marked-state';

const t = wordsIn('BodyEditor');

/** 選択を「«」「»」で書いた文書でコマンドを実行し、結果の文書と選択を同じ書き方で返す */
const run = (command: StateCommand, input: string) => show(apply(command, stateOf(input)));

const bold = toggleInlineMark('bold');
const italic = toggleInlineMark('italic');
const code = toggleInlineMark('code');

describe('toggleInlineMark', () => {
  it('選んだ文字を記号で囲み、元の文字を選んだままにする', () => {
    expect(run(bold, 'a «b» c')).toBe('a **«b»** c');
    expect(run(italic, 'a «b» c')).toBe('a *«b»* c');
    expect(run(bold, '«b»')).toBe('**«b»**');
  });

  it('何も選んでいなければ記号の組を入れ、カーソルをその間に置く', () => {
    expect(run(bold, 'a «»b')).toBe('a **«»**b');
    expect(run(italic, 'a «»b')).toBe('a *«»*b');
  });

  it('記号が選んだ範囲のすぐ外にあれば、記号を外す', () => {
    expect(run(bold, 'a **«b»** c')).toBe('a «b» c');
    expect(run(italic, 'a *«b»* c')).toBe('a «b» c');
  });

  it('記号を両端に含めて選んでいれば、記号を外して中の文字を選ぶ', () => {
    expect(run(bold, 'a «**b**» c')).toBe('a «b» c');
    expect(run(italic, 'a «*b*» c')).toBe('a «b» c');
  });

  it('長い本文で構文をまだ途中までしか読んでいなくても、末尾の記号を外す', () => {
    expect(show(apply(bold, unreadStateOf('«**b**»'))).endsWith('\n\n«b»')).toBe(true);
  });

  it('太字の ** を斜体の記号と読み違えず、斜体で囲む', () => {
    expect(run(italic, '**«b»**')).toBe('***«b»***');
    expect(run(italic, '«**b**»')).toBe('*«**b**»*');
  });

  it('太字と斜体を重ねた *** からは、押した方の記号だけを外す', () => {
    expect(run(italic, '***«b»***')).toBe('**«b»**');
    expect(run(bold, '***«b»***')).toBe('*«b»*');
    expect(run(italic, '«***b***»')).toBe('«**b**»');
    expect(run(bold, 'x «***a***» y')).toBe('x «*a*» y');
    expect(run(bold, '«_**a**_»')).toBe('«_a_»');
    expect(run(italic, '«**_a_**»')).toBe('«**a**»');
  });

  it('太字と斜体を重ねても、もう一度押せば順に関係なく元に戻る', () => {
    const stacked = run(italic, run(bold, 'a «b» c'));
    expect(run(bold, run(italic, stacked))).toBe('a «b» c');
    expect(run(italic, run(bold, stacked))).toBe('a «b» c');
  });

  it('選択が複数あれば、それぞれで囲むか外すかを決める', () => {
    expect(run(bold, '«a» **«b»** «»')).toBe('**«a»** «b» **«»**');
  });

  it('別々の強調をまとめて選んでも、1 つの組と読み違えて記号を外さずに囲む', () => {
    expect(run(bold, '«**a** and **b**»')).toBe('**«**a** and **b**»**');
    expect(run(bold, '**«a** and **b»**')).toBe('****«a** and **b»****');
    expect(run(italic, '«*a* and *b*»')).toBe('*«*a* and *b*»*');
  });

  it('強調の中に区切りにならない記号があっても、強調として外す', () => {
    expect(run(italic, '«*2 * 3*»')).toBe('«2 * 3»');
    expect(run(italic, '*«2 * 3»*')).toBe('«2 * 3»');
    expect(run(italic, '*«a \\* b»*')).toBe('«a \\* b»');
    expect(run(bold, '**«2 ** 3»**')).toBe('«2 ** 3»');
  });

  it('記号が _ でも、強調として外す', () => {
    expect(run(italic, '_«x»_')).toBe('«x»');
    expect(run(bold, '«__y__»')).toBe('«y»');
  });

  it('選択が次の行の頭で終わっていれば、前の行の終わりまでを囲む', () => {
    expect(run(bold, '«foo\n»- item')).toBe('**«foo»**\n- item');
  });
});

describe('toggleInlineMark（行の中のコード）', () => {
  it('選んだ文字を ` で囲み、外す', () => {
    expect(run(code, 'a «b» c')).toBe('a `«b»` c');
    expect(run(code, 'a `«b»` c')).toBe('a «b» c');
    expect(run(code, 'a «`b`» c')).toBe('a «b» c');
    expect(run(code, 'a «»b')).toBe('a `«»`b');
  });

  it('選んだ文字に ` があれば、それより長い ` の並びで囲み、もう一度押すと元に戻る', () => {
    expect(run(code, '«a`b»')).toBe('``«a`b»``');
    expect(run(code, '«a``b»')).toBe('```«a``b»```');
    expect(run(code, '``«a`b»``')).toBe('«a`b»');
  });

  it('選んだ文字が ` で始まるか終わるなら、空白を挟んで囲み、外すときは空白も外す', () => {
    expect(run(code, '«`a»')).toBe('`` «`a» ``');
    expect(run(code, '`` «`a» ``')).toBe('«`a»');
  });

  it('強調の記号はコードの記号と読み違えない', () => {
    expect(run(code, '**«b»**')).toBe('**`«b»`**');
  });
});

describe('insertLink', () => {
  it('選んだ文字をリンクの文字にし、URL を書く () の中にカーソルを置く', () => {
    expect(run(insertLink, 'a «b» c')).toBe('a [b](«») c');
  });

  it('何も選んでいなければ []() を入れ、リンクの文字を書く [] の中にカーソルを置く', () => {
    expect(run(insertLink, 'a «»c')).toBe('a [«»]()c');
  });

  it('選択が複数あれば、それぞれをリンクにする', () => {
    expect(run(insertLink, '«a» «»')).toBe('[a](«») [«»]()');
  });

  it('選択が次の行の頭で終わっていれば、前の行の終わりまでをリンクの文字にする', () => {
    expect(run(insertLink, '«foo\n»- item')).toBe('[foo](«»)\n- item');
  });
});

describe('toggleHeading', () => {
  it('選んだ行（カーソルの行）を ## の見出しにし、選択を文字に保つ', () => {
    expect(run(toggleHeading, 'x\na«b»c\ny')).toBe('x\n## a«b»c\ny');
    expect(run(toggleHeading, '«abc»')).toBe('## «abc»');
    expect(run(toggleHeading, '«»abc')).toBe('## «»abc');
    expect(run(toggleHeading, '«»')).toBe('## «»');
  });

  it('選んだ行がすべて見出しなら、見出しの記号を外す', () => {
    expect(run(toggleHeading, '## «abc»')).toBe('«abc»');
    expect(run(toggleHeading, '### a«»')).toBe('a«»');
    expect(run(toggleHeading, '«## a\n# b»')).toBe('«a\nb»');
    expect(run(toggleHeading, '«»##')).toBe('«»');
  });

  it('複数の行を選べば、空行を除いた行をすべて見出しにする。もう見出しの行は段を変えない', () => {
    expect(run(toggleHeading, '«a\n\nb»')).toBe('## «a\n\n## b»');
    expect(run(toggleHeading, '«### a\nb»')).toBe('«### a\n## b»');
  });

  it('選択が次の行の頭で終わっていれば、その行は見出しにしない', () => {
    expect(run(toggleHeading, '«a\n»b')).toBe('## «a\n»b');
  });

  it('# で始まっていても、見出しでない行（#タグ）は見出しにする', () => {
    expect(run(toggleHeading, '«#tag»')).toBe('## «#tag»');
  });
});

describe('整形は 1 回の取り消しで元に戻る', () => {
  it.each([
    ['太字', bold, 'a «b» c'],
    ['斜体', italic, 'a «b» c'],
    ['コード', code, 'a «b`c» d'],
    ['リンク', insertLink, 'a «b» c'],
    ['見出し', toggleHeading, '«a\nb»'],
  ])('%s', (_, command, input) => {
    const formatted = apply(command, stateOf(input, history()));
    expect(show(formatted)).not.toBe(input);
    expect(show(apply(undo, formatted))).toBe(input);
  });
});

/** 送り終えた図 */
const FIGURE = { markdown: '![図](/files/1/a.png)', url: '/files/1/a.png' };

describe('添付を送っている間に周りを整形しても、添付は同じ文字の間に入る', () => {
  /** «» の場所で添付を待ち、command で整形してから送り終える */
  function uploadAround(input: string, select: [number, number], command: StateCommand): string {
    let state = stateOf(
      input,
      pendingImages(() => '', t),
    );
    const at = state.selection.main.head;
    state = state.update(startImageUploads(['k'], at, at, 'input.paste')).state;
    state = state.update({ selection: { anchor: select[0], head: select[1] } }).state;
    state = apply(command, state);
    const finish = finishImageUpload(state, 'k', FIGURE);
    if (finish === null) throw new Error('添付を待っていない');
    return state.update(finish).state.doc.toString();
  }

  it('添付の前の文字を囲んでも、添付は閉じる記号の後ろに入る', () => {
    expect(uploadAround('abc«»def', [0, 3], bold)).toBe('**abc**![図](/files/1/a.png)def');
    expect(uploadAround('abc«»def', [0, 3], code)).toBe('`abc`![図](/files/1/a.png)def');
    expect(uploadAround('abc«»def', [0, 3], insertLink)).toBe('[abc]()![図](/files/1/a.png)def');
  });

  it('添付の後ろの文字を囲んでも、添付は開く記号の前に入る', () => {
    expect(uploadAround('abc«»def', [3, 6], code)).toBe('abc![図](/files/1/a.png)`def`');
    expect(uploadAround('abc«»def', [3, 6], bold)).toBe('abc![図](/files/1/a.png)**def**');
  });

  it('添付のある行を見出しにしても、同じ文字の間に入る', () => {
    expect(uploadAround('abc«»def', [1, 2], toggleHeading)).toBe('## abc![図](/files/1/a.png)def');
  });
});

/** 候補を求めた結果。カーソルを「«»」で書いた文書で、explicit は「挿入」（Ctrl+Space）で開いたとき */
function complete(input: string, explicit = false): CompletionResult | null {
  const state = stateOf(input);
  const source = insertCompletionSource({ attach: () => {}, diagram: () => {} }, t);
  const result = source(new CompletionContext(state, state.selection.main.head, explicit));
  if (result instanceof Promise) throw new Error('候補はその場で返す');
  return result;
}

const labels = (result: CompletionResult | null) => result?.options.map((o) => o.label) ?? null;
const allLabels = insertItems(t).map((item) => item.label);

describe('挿入の候補を開く場所', () => {
  it('行頭の / で、すべての候補を開く', () => {
    expect(complete('/«»')).toMatchObject({ from: 0, to: 1 });
    expect(labels(complete('/«»'))).toEqual(allLabels);
    expect(complete('段落\n/«»')).toMatchObject({ from: 3, to: 4 });
  });

  it('/ のあとに打った文字で、名前か別名か記法の説明に含む候補に絞る', () => {
    expect(labels(complete('/表«»'))).toEqual(['表']);
    expect(labels(complete('/table«»'))).toEqual(['表']);
    expect(labels(complete('/tab«»'))).toEqual(['表']);
    expect(labels(complete('/TABLE«»'))).toEqual(['表']);
    // 日本語入力のまま打った全角の英字も、半角と同じに読む
    expect(labels(complete('/ｔａｂｌｅ«»'))).toEqual(['表']);
    // 変換する前のかなでも絞る
    expect(labels(complete('/ひょう«»'))).toEqual(['表']);
    expect(labels(complete('/message«»'))).toEqual(['補足']);
    expect(labels(complete('/ひな形«»'))).toEqual([
      'ひな形：やってみた',
      'ひな形：入門・解説',
      'ひな形：作ったもの',
      'ひな形：ハマったこと',
    ]);
    expect(labels(complete('/原因«»'))).toEqual(['ひな形：ハマったこと']);
    expect(labels(complete('/試してみた«»'))).toEqual(['ひな形：やってみた']);
    expect(labels(complete('/はまったこと«»'))).toEqual(['ひな形：ハマったこと']);
  });

  it('当たる候補がなければ開かない（行頭に書いたパス）', () => {
    expect(complete('/usr«»')).toBeNull();
    expect(complete('/etc«»')).toBeNull();
  });

  it('行頭でない /、URL やパスの途中の / では開かない', () => {
    for (const input of [
      'a/«»',
      'a /«»',
      ' /«»',
      'https://example.com/«»',
      'src/«»',
      '/usr/«»',
      '/usr/local«»',
      '//«»',
      '- /«»',
      '> /«»',
    ]) {
      expect(complete(input), input).toBeNull();
    }
  });

  it('/ のあとに空白を打つか、カーソルのあとに文字があれば開かない', () => {
    expect(complete('/表 «»')).toBeNull();
    expect(complete('/«»表')).toBeNull();
  });

  it('日本語入力の全角の ／ や ・ では開かない', () => {
    expect(complete('／«»')).toBeNull();
    expect(complete('・«»')).toBeNull();
  });

  it('コードブロック・行の中のコードの中の / では開かない', () => {
    expect(complete('```\n/«»\n```')).toBeNull();
    expect(complete('```sh\n/表«»')).toBeNull();
    // 長い文書の終わりのコードブロックでも（作った直後の状態は、文書の初めの一部しか構文を読んでいない）
    expect(complete(`${'段落\n\n'.repeat(2000)}\`\`\`\n/«»`)).toBeNull();
  });

  it('[[ の補完の場所では開かない', () => {
    expect(complete('[[«»')).toBeNull();
    expect(complete('[[/«»')).toBeNull();
    expect(complete('[[«»', true)).toBeNull();
  });

  it('「挿入」（explicit）は空の行で / なしに開き、打った文字で絞る', () => {
    expect(complete('段落\n«»', true)).toMatchObject({ from: 3, to: 3 });
    expect(labels(complete('段落\n«»', true))).toEqual(allLabels);
    expect(labels(complete('表«»', true))).toEqual(['表']);
    expect(complete('段落 «»', true)).toBeNull();
    // / を打たずに空の行にいるだけでは開かない
    expect(complete('段落\n«»')).toBeNull();
  });
});

/**
 * «» のカーソルの行で開いた候補から label を選んだあとの状態。explicit は「挿入」（Ctrl+Space）で開いたとき。
 * 書式のツールバーを出すかも持つ
 */
function inserted(input: string, label: string, explicit = false): EditorState {
  const state = stateOf(input, toolbarShown);
  const result = complete(input, explicit);
  const item = insertItems(t).find((i) => i.label === label);
  if (result === null || item === undefined) throw new Error(`候補「${label}」を開けない`);
  return state.update(insertItemSpec(state, item, result.from, result.to ?? result.from)).state;
}

/** 候補 label を、«» のカーソルの行で開いた候補から選んだあとの文書 */
const pick = (input: string, label: string, explicit = false) =>
  show(inserted(input, label, explicit));

describe('候補を選ぶと Markdown を入れる', () => {
  it('見出しは ## を入れ、カーソルをそのあとに置く', () => {
    expect(pick('段落\n/«»', '見出し')).toBe('段落\n## «»');
  });

  it('表は見出しの行と区切りの行と 1 行の表を入れ、最初の見出しの文字を選ぶ', () => {
    expect(pick('/«»', '表')).toBe('| «見出し» | 見出し |\n| --- | --- |\n|  |  |');
  });

  it('コード・補足は囲みを入れ、カーソルを中に置く', () => {
    expect(pick('/«»', 'コード')).toBe('```\n«»\n```');
    expect(pick('/«»', '補足')).toBe(':::message\n«»\n:::');
  });

  it('折りたたみは :::details を入れ、題の文字を選ぶ', () => {
    expect(pick('/«»', '折りたたみ')).toBe(':::details «タイトル»\n\n:::');
  });

  it('ひな形は見出しを並べ、最初の節の中にカーソルを置く', () => {
    expect(pick('/«»', 'ひな形：やってみた')).toBe(
      '## はじめに\n\n«»\n\n## 環境\n\n## 試したこと\n\n## 結果\n\n## まとめ\n\n## 参考',
    );
    expect(pick('/«»', 'ひな形：入門・解説')).toBe(
      '## はじめに\n\n«»\n\n## ○○とは\n\n## 基本の使い方\n\n## 注意点\n\n## まとめ\n\n## 参考',
    );
    expect(pick('/«»', 'ひな形：作ったもの')).toBe(
      '## はじめに\n\n«»\n\n## 作ったもの\n\n## 使った技術\n\n## 工夫したところ\n\n## 今後やりたいこと',
    );
    expect(pick('/«»', 'ひな形：ハマったこと')).toBe(
      '## 起きたこと\n\n«»\n\n## 環境\n\n## 原因\n\n## 解決方法\n\n## 参考',
    );
  });

  it('前後の原稿は保ち、前後の行に文字があれば空行を挟む', () => {
    expect(pick('前\n/«»\n後', 'コード')).toBe('前\n\n```\n«»\n```\n\n後');
    expect(pick('前\n\n/«»\n\n後', 'コード')).toBe('前\n\n```\n«»\n```\n\n後');
    expect(pick('前\n«»', '表', true)).toBe('前\n\n| «見出し» | 見出し |\n| --- | --- |\n|  |  |');
  });

  it('添付は打った / と文字を消すだけで、ファイルは選んだあとに入れる', () => {
    expect(pick('前\n/添«»', '添付')).toBe('前\n«»');
  });

  it('入れたものは 1 回の取り消しで、/ を打った状態に戻る', () => {
    const state = stateOf('前\n/表«»', history());
    const item = insertItems(t).find((i) => i.label === '表') as InsertItem;
    const inserted = state.update(insertItemSpec(state, item, 2, 4)).state;
    expect(show(apply(undo, inserted))).toBe('前\n/表«»');
  });

  it('添付を送っている間に別の行に入れても、添付は同じ文字の間に入る', () => {
    let state = stateOf(
      '/«»\nabcdef',
      pendingImages(() => '', t),
    );
    state = state.update(startImageUploads(['k'], 5, 5, 'input.paste')).state;
    state = state.update({ selection: { anchor: 1 } }).state;
    const item = insertItems(t).find((i) => i.label === 'コード') as InsertItem;
    state = state.update(insertItemSpec(state, item, 0, 1)).state;
    const finish = finishImageUpload(state, 'k', FIGURE) as TransactionSpec;
    expect(state.update(finish).state.doc.toString()).toBe(
      '```\n\n```\n\nabc![図](/files/1/a.png)def',
    );
  });
});

describe('matchInsertItems', () => {
  it('何も打っていなければ、すべての候補を表の順に返す', () => {
    expect(matchInsertItems('', t).map((i) => i.label)).toEqual(allLabels);
  });
});

describe('shortcutLabel', () => {
  it('Mac では記号で、ほかでは Ctrl で書く。読み上げには aria-keyshortcuts の名前を使う', () => {
    expect(shortcutLabel('Mod-b', false)).toEqual({ text: 'Ctrl+B', aria: 'Control+B' });
    expect(shortcutLabel('Mod-b', true)).toEqual({ text: '⌘B', aria: 'Meta+B' });
    expect(shortcutLabel('Mod-Alt-2', false)).toEqual({
      text: 'Ctrl+Alt+2',
      aria: 'Control+Alt+2',
    });
    expect(shortcutLabel('Mod-Alt-2', true)).toEqual({ text: '⌘⌥2', aria: 'Meta+Alt+2' });
  });
});

/** 「挿入」を出す場所。«» のカーソルの文書で、出す位置に「＋」を書いて返す。出さないなら null */
function insertButtonIn(input: string, focused = true): string | null {
  const state = stateOf(input);
  const at = insertButtonAt(state, focused);
  return at === null ? null : `${state.doc.sliceString(0, at)}＋${state.doc.sliceString(at)}`;
}

describe('「挿入」を出す場所', () => {
  it('本文にフォーカスがあり、カーソルが空の行にあるときだけ出す', () => {
    expect(insertButtonIn('«»')).toBe('＋');
    expect(insertButtonIn('段落\n«»\n段落')).toBe('段落\n＋\n段落');
    expect(insertButtonIn('段落\n«»', false)).toBeNull();
  });

  it('文字を選んでいるか、行に文字があれば出さない（行頭の / を打っている間も）', () => {
    expect(insertButtonIn('段落\n«段落»')).toBeNull();
    expect(insertButtonIn('段落«»')).toBeNull();
    expect(insertButtonIn('/«»')).toBeNull();
    expect(insertButtonIn('/表«»')).toBeNull();
  });

  it('コードブロックの中の空の行では出さない', () => {
    expect(insertButtonIn('```\n«»\n```')).toBeNull();
  });
});

describe('書式のツールバーを出す選択', () => {
  it('文字を選んでいれば出し、カーソルだけなら出さない', () => {
    expect(stateOf('a«b»c', toolbarShown).field(toolbarShown)).toBe(true);
    expect(stateOf('a«»bc', toolbarShown).field(toolbarShown)).toBe(false);
    const selected = stateOf('a«»bc', toolbarShown).update({ selection: { anchor: 1, head: 2 } });
    expect(selected.state.field(toolbarShown)).toBe(true);
    expect(selected.state.update({ selection: { anchor: 2 } }).state.field(toolbarShown)).toBe(
      false,
    );
  });

  it('候補を入れたときに選んでおく文字（表の見出し）では出さない', () => {
    const state = inserted('/«»', '表');
    expect(show(state)).toBe('| «見出し» | 見出し |\n| --- | --- |\n|  |  |');
    expect(state.field(toolbarShown)).toBe(false);
  });

  it('候補で選んだ文字を、あとで選び直せば出す', () => {
    const state = inserted('/«»', '表').update({ selection: { anchor: 2, head: 5 } }).state;
    expect(state.field(toolbarShown)).toBe(true);
  });

  it('文書の変更で選択が写っただけなら、出すかどうかを変えない', () => {
    const hidden = inserted('/«»', '表').update({ changes: { from: 0, insert: '段落\n\n' } });
    expect(hidden.state.selection.main.empty).toBe(false);
    expect(hidden.state.field(toolbarShown)).toBe(false);
    const shown = stateOf('a«b»c', toolbarShown).update({ changes: { from: 0, insert: 'x' } });
    expect(shown.state.field(toolbarShown)).toBe(true);
  });
});

describe('Alt+F10 で書式のツールバーに移る', () => {
  /** Alt+F10 を押したとき、キーを受けたか（受けなければほかの処理に渡す）と、ツールバーに移ったか */
  function press(state: EditorState) {
    let moved = false;
    const handled = focusToolbarCommand(() => {
      moved = true;
    })({ state, dispatch: () => {} });
    return { handled, moved };
  }

  it('ツールバーが出ていれば移る', () => {
    expect(press(stateOf('a«b»c', toolbarShown))).toEqual({ handled: true, moved: true });
  });

  it('ツールバーが出ていなければキーを通す（カーソルだけ、候補で入れて選んだ文字）', () => {
    expect(press(stateOf('a«»bc', toolbarShown))).toEqual({ handled: false, moved: false });
    expect(press(inserted('/«»', '表'))).toEqual({ handled: false, moved: false });
  });
});

describe('belowTable', () => {
  // 長さの 2 乗の手間がかかる判定では、ここで止まる
  it('1 行がとても長くても、表で終わるかを正しく返す', () => {
    const long = 1 << 20;
    expect(belowTable(`${' '.repeat(long)}|-x`)).toBe('');
    expect(belowTable(`${'> '.repeat(long / 2)}x`)).toBe('');
    expect(belowTable(`|${'-'.repeat(long)}x`)).toBe('');
    expect(belowTable(`| a |\n${' '.repeat(long)}| - |\n| 1 |`)).toBe(BELOW_TABLE);
  });
});
