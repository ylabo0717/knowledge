// @vitest-environment jsdom
import { history, redo, undo } from '@codemirror/commands';
import { EditorState, type Extension } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import {
  convertTableOffer,
  dismissTableOffer,
  focusTableOfferCommand,
  type PastedText,
  pasteTransactions,
  type ToRichText,
  tableOffer,
} from './paste-commands';
import { apply, show, stateOf, unreadStateOf } from './testing/marked-state';

/** Excel が範囲をコピーしたときに一緒に運ぶ HTML（中身は見ず、表があるかだけを見る） */
const SHEET_HTML = '<html><body><table><tr><td>装置番号</td></tr></table></body></html>';
/** Excel の 3 行 2 列。行の終わりは \r\n で、最後の行のあとにも付く */
const EXCEL: PastedText = {
  text: '装置番号\t処理件数\r\nA-01\t1,200\r\nA-02\t0012\r\n',
  html: SHEET_HTML,
  plain: false,
};
/** Google スプレッドシートの 2 行 2 列。最後の行のあとに改行がない */
const SHEETS: PastedText = { text: 'a\tb\nc\td', html: SHEET_HTML, plain: false };
const URL_TEXT = 'https://intra.example/manual';
const url = (text = URL_TEXT): PastedText => ({ text, html: '', plain: false });

/** 書式つきの文章（見出しと段落）と、文の途中に貼る太字 */
const RICH: PastedText = {
  text: '題\r\n本文\r\n',
  html: '<h2>題</h2><p><b>本文</b></p>',
  plain: false,
};
const BOLD: PastedText = { text: '太字', html: '<b>太字</b>', plain: false };
/** HTML を Markdown にする道具（lib/rich-markdown.ts）の代わり */
const toRich: ToRichText = (html) => {
  if (html === RICH.html)
    return { markdown: '## 題\n\n**本文**', inline: false, endsInMath: false };
  return html === BOLD.html ? { markdown: '**太字**', inline: true, endsInMath: false } : null;
};

/** «» で選択を書いた文書に貼り付けたあとの状態。エディターの既定の貼り付けに任せるなら null */
function pasted(
  input: string,
  clip: PastedText,
  extensions: Extension = [],
  convert: ToRichText = toRich,
): EditorState | null {
  const state = stateOf(input, [tableOffer, extensions]);
  return pasteTransactions(state, clip, convert)?.at(-1)?.state ?? null;
}

function mustPaste(input: string, clip: PastedText, extensions: Extension = []): EditorState {
  const state = pasted(input, clip, extensions);
  if (state === null) throw new Error('既定の貼り付けに任せた');
  return state;
}

/** 出ている案内が表にする文字と、その行と列の数。案内がなければ null */
function offer(state: EditorState) {
  const shown = state.field(tableOffer);
  if (shown?.kind !== 'cells') return null;
  return {
    text: state.sliceDoc(shown.from, shown.to),
    size: `${shown.rows.length}x${shown.rows[0]?.length}`,
  };
}

/** 案内が出ている状態に、文字を from〜to に insert で入れたあとの状態 */
const edit = (state: EditorState, from: number, to: number, insert: string) =>
  state.update({ changes: { from, to, insert }, userEvent: 'input.type' }).state;

describe('表にできる範囲を貼ると、原文のまま入れて表にする案内を出す', () => {
  it('原文（改行は \\n にそろえる）を入れ、末尾の改行を除いた範囲に 3 行 2 列の案内を出す', () => {
    const state = mustPaste('前\n«»', EXCEL);
    expect(show(state)).toBe('前\n装置番号\t処理件数\nA-01\t1,200\nA-02\t0012\n«»');
    expect(offer(state)).toEqual({
      text: '装置番号\t処理件数\nA-01\t1,200\nA-02\t0012',
      size: '3x2',
    });
  });

  it('選んでいた文字は原文で置き換える', () => {
    expect(show(mustPaste('前«消す»後', SHEETS))).toBe('前a\tb\nc\td«»後');
  });

  it('書式なし貼り付け・表の HTML がない・コードの中・選択が複数・表にできない範囲は、既定の貼り付けに任せる', () => {
    expect(pasted('«»', { ...EXCEL, plain: true })).toBeNull();
    expect(pasted('«»', { ...EXCEL, html: '' })).toBeNull();
    expect(pasted('```\n«»\n```', EXCEL)).toBeNull();
    expect(pasted('«»\n«»', EXCEL)).toBeNull();
    expect(pasted('«»', { ...EXCEL, text: 'a\tb\nc\n' })).toBeNull();
    expect(pasted('«»', { ...EXCEL, text: 'A\t"1 行目\n2 行目"\n' })).toBeNull();
  });

  it('前の案内は、新しく貼った範囲の案内に替わる', () => {
    const first = mustPaste('«»', SHEETS);
    const second = pasteTransactions(first, EXCEL, toRich)?.at(-1);
    if (second === undefined) throw new Error('既定の貼り付けに任せた');
    expect(offer(second.state)?.size).toBe('3x2');
  });
});

it('長い本文で構文をまだ途中までしか読んでいなくても、末尾のコードの中には文字のまま貼る', () => {
  const state = unreadStateOf('```\n«»\n```', tableOffer);
  expect(pasteTransactions(state, EXCEL, toRich)).toBeNull();
  expect(pasteTransactions(state, RICH, toRich)).toBeNull();
  const selected = unreadStateOf('```\n«操作手順書»\n```', tableOffer);
  expect(pasteTransactions(selected, url(), toRich)).toBeNull();
});

describe('案内から表にする', () => {
  it('1 行目を見出しにした表に置き換え、前の行との間に空行を挟む。カーソルは表のすぐ次の行ではなく、空行を挟んだ行に置く', () => {
    const state = apply(convertTableOffer('header'), mustPaste('前\n«»', EXCEL));
    expect(show(state)).toBe(
      '前\n\n| 装置番号 | 処理件数 |\n| --- | --- |\n| A-01 | 1,200 |\n| A-02 | 0012 |\n\n«»',
    );
    expect(offer(state)).toBeNull();
  });

  it('カーソルを表より前や、離れた後ろに移していたら、足す空行もカーソルも変えない', () => {
    const at = (anchor: number) =>
      show(
        apply(
          convertTableOffer('header'),
          mustPaste('前\n«»\n\n後', SHEETS).update({ selection: { anchor } }).state,
        ),
      );
    expect(at(0)).toBe('«»前\n\n| a | b |\n| --- | --- |\n| c | d |\n\n後');
    expect(at(12)).toBe('前\n\n| a | b |\n| --- | --- |\n| c | d |\n\n後«»');
  });

  it('範囲の中にカーソルを移していても、表にしたらカーソルは表の後ろの、空行を挟んだ行に置く', () => {
    const state = mustPaste('«»\n後', SHEETS);
    const inside = state.update({ selection: { anchor: 2 } }).state;
    expect(show(apply(convertTableOffer('header'), inside))).toBe(
      '| a | b |\n| --- | --- |\n| c | d |\n\n«»\n後',
    );
  });

  it('見出しにしなければ、見出しの行を空にしてすべての行を本文にする', () => {
    expect(show(apply(convertTableOffer('table'), mustPaste('«»', SHEETS)))).toBe(
      '|  |  |\n| --- | --- |\n| a | b |\n| c | d |\n\n«»',
    );
  });

  it('行の途中に貼った範囲は、前後の文字と行を分けて空行を挟む', () => {
    expect(show(apply(convertTableOffer('header'), mustPaste('値：«»後ろ', SHEETS)))).toBe(
      '値：\n\n| a | b |\n| --- | --- |\n| c | d |\n\n«»後ろ',
    );
  });

  it('1 回の取り消しで元のタブ区切りに戻り、案内がまた出る', () => {
    const before = mustPaste('前\n«»', EXCEL, history());
    const converted = apply(convertTableOffer('header'), before);
    const undone = apply(undo, converted);
    expect(show(undone)).toBe(show(before));
    expect(offer(undone)).toEqual(offer(before));
  });

  it('表にしてすぐ続けて打った文は、表とは別に取り消せる', () => {
    const converted = apply(convertTableOffer('header'), mustPaste('«»', SHEETS, history()));
    const { head } = converted.selection.main;
    const typed = converted.update({
      changes: { from: head, insert: '続き' },
      userEvent: 'input.type',
    }).state;
    expect(show(apply(undo, typed))).toBe(show(converted));
  });

  it('案内が出ていなければ何もしない', () => {
    const state = stateOf('a\tb\nc\td«»', tableOffer);
    expect(convertTableOffer('header')({ state, dispatch: () => {} })).toBe(false);
  });
});

describe('案内のあとで本文を変えたとき', () => {
  it('範囲の文字（セルの値）を変えたら、古い案内を閉じる', () => {
    const state = mustPaste('«»', EXCEL);
    expect(offer(edit(state, 1, 1, 'x'))).toBeNull();
    expect(offer(edit(state, 5, 9, ''))).toBeNull();
    expect(offer(edit(state, 0, state.doc.length, ''))).toBeNull();
  });

  it('範囲の端に足した文字が端のセルに続くとき（改行で区切らないとき）も閉じる', () => {
    expect(offer(edit(mustPaste('«»', SHEETS), 7, 7, 'x'))).toBeNull();
    expect(offer(edit(mustPaste('«»', SHEETS), 0, 0, 'x'))).toBeNull();
    // 最後の行のあとの改行を消すと、次の行が最後のセルに続く
    const excel = mustPaste('«»次', EXCEL);
    const end = excel.doc.toString().indexOf('\n次');
    expect(offer(edit(excel, end, end + 1, ''))).toBeNull();
  });

  it('範囲の外を変えても案内は残り、範囲は同じ文字を指す', () => {
    const state = mustPaste('前\n«»', EXCEL);
    const shown = offer(state);
    expect(offer(edit(state, 0, 1, '前の行'))).toEqual(shown);
    expect(offer(edit(state, state.doc.length, state.doc.length, '続き'))).toEqual(shown);
  });

  it('範囲の端で改行しても（貼ってすぐ Enter）、セルは変わらないので案内は残る', () => {
    const state = mustPaste('«»', SHEETS);
    expect(offer(edit(state, 7, 7, '\n'))).toEqual(offer(state));
    expect(offer(edit(state, 0, 0, '\n'))).toEqual(offer(state));
  });

  it('貼り付けを取り消したら案内を閉じる', () => {
    expect(offer(apply(undo, mustPaste('«»', EXCEL, history())))).toBeNull();
  });
});

describe('案内を閉じる・案内に移る', () => {
  it('閉じると原文はそのままで、案内だけを閉じる。出ていなければキーを通す', () => {
    const state = mustPaste('«»', SHEETS);
    const dismissed = apply(dismissTableOffer, state);
    expect(show(dismissed)).toBe(show(state));
    expect(offer(dismissed)).toBeNull();
    expect(dismissTableOffer({ state: dismissed, dispatch: () => {} })).toBe(false);
  });

  it('Alt+F10 は案内が出ているときだけ案内に移り、出ていなければキーを通す', () => {
    let focused = 0;
    const focus = focusTableOfferCommand(() => focused++);
    const dispatch = () => {};
    expect(focus({ state: mustPaste('«»', SHEETS), dispatch })).toBe(true);
    expect(focus({ state: stateOf('«»', tableOffer), dispatch })).toBe(false);
    expect(focused).toBe(1);
  });
});

describe('文字を選んで URL を貼ると、選んだ文字を表示名にしたリンクにする', () => {
  it('選んだ「操作手順書」をリンクの文字にし、カーソルをリンクの後ろに置く', () => {
    expect(show(mustPaste('«操作手順書»を見る', url()))).toBe(`[操作手順書](${URL_TEXT})«»を見る`);
    expect(show(mustPaste('«操作手順書»', url(`  ${URL_TEXT}\n`)))).toBe(
      `[操作手順書](${URL_TEXT})«»`,
    );
  });

  it('選択が複数あれば、それぞれをリンクにする', () => {
    expect(show(mustPaste('«a» と «b»', url()))).toBe(`[a](${URL_TEXT})«» と [b](${URL_TEXT})«»`);
  });

  it('対になっていない括弧はリンクを閉じないよう逃がす', () => {
    expect(show(mustPaste('«図»', url('https://example.com/a)b')))).toBe(
      '[図](https://example.com/a\\)b)«»',
    );
  });

  it('1 回の取り消しで、選んだ文字に戻る', () => {
    const state = mustPaste('«操作手順書»を見る', url(), history());
    expect(show(apply(undo, state))).toBe('«操作手順書»を見る');
  });

  it('選択なし・空白と改行だけの選択・複数の URL・URL でない文字・書式なし貼り付けは、既定の貼り付けに任せる', () => {
    expect(pasted('«»操作手順書', url())).toBeNull();
    expect(pasted('«a» «»', url())).toBeNull();
    // 空白と改行だけを選んでも、表示名にする文字がない（見えないリンクにしない）
    expect(pasted('段落1«\n»\n段落2', url())).toBeNull();
    expect(pasted('段落1«\n\n»段落2', url())).toBeNull();
    expect(pasted('段落1«\n\n\n»段落2', url())).toBeNull();
    expect(pasted('a«  »b', url())).toBeNull();
    expect(pasted('«操作手順書»', url(`${URL_TEXT} https://b.example`))).toBeNull();
    expect(pasted('«操作手順書»', url('別の文字'))).toBeNull();
    expect(pasted('«操作手順書»', { ...url(), plain: true })).toBeNull();
  });

  it('選んだのが URL・コード・リンクの中なら、リンクにせず置き換える（既定の貼り付け）', () => {
    expect(pasted('«https://old.example»', url())).toBeNull();
    expect(pasted('`«npm test»`', url())).toBeNull();
    expect(pasted('```\n«npm test»\n```', url())).toBeNull();
    expect(pasted('[«操作手順書»](https://old.example)', url())).toBeNull();
    expect(pasted('[操作手順書](«https://old.example»)', url())).toBeNull();
  });

  it('リンクを含む範囲や、強調の途中で始まるか終わる範囲は、記法が崩れるのでリンクにしない', () => {
    expect(pasted('«手順は [こちら](https://old.example) を»', url())).toBeNull();
    expect(pasted('**太«字** と»', url())).toBeNull();
    expect(pasted('«手順 **太»字**', url())).toBeNull();
    expect(pasted('**太«字**»', url())).toBeNull();
    expect(pasted('«**太»字**', url())).toBeNull();
  });

  it('段落をまたぐ範囲や、見出し・リスト・引用・タスク・表の記号を含む範囲は、記法が崩れるのでリンクにしない', () => {
    expect(pasted('«段落1\n\n段落2»', url())).toBeNull();
    expect(pasted('«## 手順»', url())).toBeNull();
    expect(pasted('«## 手順\n»次の段落', url())).toBeNull();
    expect(pasted('##« 手順»', url())).toBeNull();
    expect(pasted('«見出し\n===»', url())).toBeNull();
    expect(pasted('«- a»', url())).toBeNull();
    expect(pasted('«- a\n»- b', url())).toBeNull();
    expect(pasted('«1. a»', url())).toBeNull();
    expect(pasted('«> 引用»', url())).toBeNull();
    expect(pasted('- «[ ] a»', url())).toBeNull();
    expect(pasted('| a | b |\n| --- | --- |\n| «c | d» |', url())).toBeNull();
  });

  it('段落・見出し・リスト・引用・表のセルの中の文字だけを選べば、記号を残してリンクにする', () => {
    expect(show(mustPaste('«段落1»\n\n段落2', url()))).toBe(`[段落1](${URL_TEXT})«»\n\n段落2`);
    expect(show(mustPaste('«設計書\n»\n次の段落', url()))).toBe(
      `[設計書](${URL_TEXT})«»\n\n次の段落`,
    );
    expect(show(mustPaste('## «手順»', url()))).toBe(`## [手順](${URL_TEXT})«»`);
    expect(show(mustPaste('«見出し»\n===', url()))).toBe(`[見出し](${URL_TEXT})«»\n===`);
    expect(show(mustPaste('- «a»\n- b', url()))).toBe(`- [a](${URL_TEXT})«»\n- b`);
    expect(show(mustPaste('- [ ] «a»', url()))).toBe(`- [ ] [a](${URL_TEXT})«»`);
    expect(show(mustPaste('> «引用»', url()))).toBe(`> [引用](${URL_TEXT})«»`);
    expect(show(mustPaste('| a | b |\n| --- | --- |\n| «c» | d |', url()))).toBe(
      `| a | b |\n| --- | --- |\n| [c](${URL_TEXT})«» | d |`,
    );
    // 引用の > と表の | は、すぐ後ろに [ が付いても引用・表のまま
    expect(show(mustPaste('>«引用»', url()))).toBe(`>[引用](${URL_TEXT})«»`);
    expect(show(mustPaste('| a | b |\n| --- | --- |\n|«c»| d |', url()))).toBe(
      `| a | b |\n| --- | --- |\n|[c](${URL_TEXT})«»| d |`,
    );
  });

  it('強調をまるごと選んだ範囲や、強調の中の文字、リンクのすぐ後ろの文字はリンクにする', () => {
    expect(show(mustPaste('«**太字**»', url()))).toBe(`[**太字**](${URL_TEXT})«»`);
    expect(show(mustPaste('**«太字»**', url()))).toBe(`**[太字](${URL_TEXT})«»**`);
    expect(show(mustPaste('[x](https://a.example)«手順»', url()))).toBe(
      `[x](https://a.example)[手順](${URL_TEXT})«»`,
    );
  });
});

describe('書式つきの文章を貼ると、書式を保った Markdown にする', () => {
  it('塊は行を分けて置き、前後の行に文字があれば空行を挟む。カーソルは貼ったものの後ろに置く', () => {
    expect(show(mustPaste('«»', RICH))).toBe('## 題\n\n**本文**«»');
    expect(show(mustPaste('前\n«»\n後', RICH))).toBe('前\n\n## 題\n\n**本文**«»\n\n後');
    expect(show(mustPaste('前«消す»後', RICH))).toBe('前\n\n## 題\n\n**本文**«»\n\n後');
  });

  it('表で終わるなら、続けて打った文が表の行にならないよう、空行を挟んだ行にカーソルを置く', () => {
    const table = '| a |\n| --- |\n| b |';
    const endsInTable: ToRichText = () => ({ markdown: table, inline: false, endsInMath: false });
    const after = (input: string) => {
      const state = pasted(input, RICH, [], endsInTable);
      return state && show(state);
    };
    expect(after('«»')).toBe(`${table}\n\n«»`);
    expect(after('前\n«»\n後')).toBe(`前\n\n${table}\n\n«»\n後`);
  });

  it('段落 1 つに収まる書式は、行の中に入れる', () => {
    expect(show(mustPaste('これは«消す»です', BOLD))).toBe('これは**太字**«»です');
    expect(show(mustPaste('- «»', BOLD))).toBe('- **太字**«»');
  });

  it('数式で終わる文は、数字の直前に貼るときだけ空白を空ける（閉じる $ のすぐ後ろが数字だと、数式と読まれない）', () => {
    const math: ToRichText = () => ({ markdown: '$x^2$', inline: true, endsInMath: true });
    const paste = (input: string, convert: ToRichText) => {
      const state = pasted(input, BOLD, [], convert);
      return state && show(state);
    };
    expect(paste('«»2 個', math)).toBe('$x^2$«» 2 個');
    expect(paste('«»である', math)).toBe('$x^2$«»である');
    expect(paste('«»2 個', toRich)).toBe('**太字**«»2 個');
  });

  it('1 回目の取り消しで書式のない文字に、2 回目で貼る前に戻る。やり直すと逆にたどる', () => {
    const state = mustPaste('前\n«消す»', RICH, history());
    const plain = apply(undo, state);
    expect(show(plain)).toBe('前\n題\n本文\n«»');
    const before = apply(undo, plain);
    expect(show(before)).toBe('前\n«消す»');
    expect(show(apply(redo, apply(redo, before)))).toBe(show(state));
  });

  it('すぐ続けて打っても、打った分・書式・貼り付けの順に戻る', () => {
    const state = mustPaste('«»', BOLD, history());
    const typed = edit(state, state.doc.length, state.doc.length, '続き');
    expect(show(apply(undo, typed))).toBe(show(state));
    expect(show(apply(undo, apply(undo, typed)))).toBe('太字«»');
  });

  it('書式なし貼り付け・コードの中・選択が複数・読み取り専用・道具を読み込む前は、文字のまま（既定の貼り付け）', () => {
    expect(pasted('«»', { ...RICH, plain: true })).toBeNull();
    expect(pasted('```\n«»\n```', RICH)).toBeNull();
    expect(pasted('`a«»b`', BOLD)).toBeNull();
    expect(pasted('«a» «b»', BOLD)).toBeNull();
    expect(pasted('«»', RICH, EditorState.readOnly.of(true))).toBeNull();
    expect(pasted('«»', RICH, [], () => null)).toBeNull();
  });

  it('文字が 1 つの URL なら URL の貼り付け、セルの範囲なら表の案内が先', () => {
    const rich: ToRichText = () => ({ markdown: '**x**', inline: true, endsInMath: false });
    const link = { ...url(), html: `<a href="${URL_TEXT}"><b>${URL_TEXT}</b></a>` };
    expect(pasted('«»', link, [], rich)).toBeNull();
    const cells = pasted('«»', SHEETS, [], rich);
    expect(cells && show(cells)).toBe('a\tb\nc\td«»');
  });
});

it.each(['a\tb\nc\td\ne', 'a\tb\nc\td\ne\nf\tg'])(
  '表の書式を付けて貼ったときは原文に戻せる。次の編集で案内を閉じる（%s）',
  (text) => {
    const state = pasted(
      '前«»後',
      { text, html: '<table></table>', plain: false },
      history(),
      () => ({ markdown: '| a | b |\n| --- | --- |\n| c | d |', inline: false, endsInMath: false }),
    );
    if (!state) throw new Error('貼り付けられない');
    expect(state.field(tableOffer)?.kind).toBe('richConverted');
    expect(apply(undo, state).doc.toString()).toBe(`前${text}後`);
    expect(edit(state, 0, 0, '追記').field(tableOffer)).toBeNull();
  },
);

it('1 列で割り付けた文書は見出しとリンクを残す', () => {
  const state = pasted(
    '«»',
    {
      text: '題\n説明',
      html: '<table><tr><td><h2>題</h2><p><a href="https://a.example/">説明</a></p></td></tr></table>',
      plain: false,
    },
    [],
    () => ({ markdown: '## 題\n\n[説明](https://a.example/)', inline: false, endsInMath: false }),
  );
  expect(state?.doc.toString()).toContain('## 題\n\n[説明](https://a.example/)');
});
