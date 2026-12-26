import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import type { TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import { insertTemplateSpec, ownTemplateSource, type TemplateApi } from './own-templates';
import { show, stateOf } from './testing/marked-state';
import { until } from './testing/until';

/** 自分のノートのうち、タグ「ひな形」の付いたものとして templates を返す API */
function apiWith(templates: { id: string; title: string; provisionalTitle?: string | null }[]) {
  const list = vi.fn(async () => ({
    notes: templates.map((t) => ({ provisionalTitle: null, ...t })),
    nextCursor: null,
  }));
  return { list, api: { me: { notes: { list } }, notes: {} } as unknown as TemplateApi };
}

async function complete(api: TemplateApi, input: string, explicit = false) {
  const state = stateOf(input);
  const source = ownTemplateSource(api, {
    editingId: () => 'n-editing',
    report: () => {},
    words: jaNoteWords,
    t: wordsIn('BodyEditor'),
  });
  return (await source(
    new CompletionContext(state, state.selection.main.head, explicit),
  )) as CompletionResult | null;
}
const labels = (result: CompletionResult | null) => result?.options.map((o) => o.label) ?? null;

describe('自分のひな形の候補（ownTemplateSource）', () => {
  const minutes = { id: 't-1', title: '議事録' };
  const daily = { id: 't-2', title: '', provisionalTitle: '日報' };

  it('行頭の / で、タグ「ひな形」を付けた自分のノートを題で並べる。書いているノート自身は除く', async () => {
    const { api, list } = apiWith([minutes, daily, { id: 'n-editing', title: '直しているひな形' }]);
    const result = await complete(api, '段落\n/«»');
    expect(result).toMatchObject({ from: 3, to: 4, filter: false });
    expect(labels(result)).toEqual(['ひな形：議事録', 'ひな形：日報']);
    expect(list).toHaveBeenCalledWith({ tag: 'ひな形', limit: 100 });
  });

  it('打った文字を題か「ひな形」の読み・英語に含むものに絞る', async () => {
    const { api } = apiWith([minutes, daily]);
    expect(labels(await complete(api, '/議事«»'))).toEqual(['ひな形：議事録']);
    expect(labels(await complete(api, '/ひながた«»'))).toEqual(['ひな形：議事録', 'ひな形：日報']);
    expect(labels(await complete(api, '日報«»', true))).toEqual(['ひな形：日報']);
    expect(await complete(api, '/表«»')).toBeNull();
  });

  it('1 つも登録していなければ、作り方への入口を出す', async () => {
    const { api } = apiWith([]);
    expect(labels(await complete(api, '/«»'))).toEqual(['自分のひな形を作成']);
    expect(labels(await complete(api, '/ひな形«»'))).toEqual(['自分のひな形を作成']);
    expect(await complete(api, '/表«»')).toBeNull();
  });

  it('挿入の候補を開かない所では読まない。読めなければ候補を出さない', async () => {
    const { api, list } = apiWith([minutes]);
    expect(await complete(api, 'https://example.com/«»')).toBeNull();
    expect(list).not.toHaveBeenCalled();
    list.mockRejectedValueOnce(new Error('届かない'));
    expect(await complete(api, '/«»')).toBeNull();
  });
});

describe('候補を選んだとき', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** 候補を出した本文 input で最初の候補を選ぶ。ひな形の本文は draft が届いたら入る */
  async function pick(input: string, templates: { id: string; title: string }[], draft?: unknown) {
    const { api } = apiWith(templates);
    const getDraft = vi.fn(() => draft);
    Object.assign(api.notes, { getDraft });
    const report = vi.fn();
    const editor = {
      state: stateOf(input),
      dom: { isConnected: true },
      dispatch(spec: TransactionSpec) {
        editor.state = editor.state.update(spec).state;
      },
    };
    const source = ownTemplateSource(api, {
      editingId: () => null,
      report,
      words: jaNoteWords,
      t: wordsIn('BodyEditor'),
    });
    const { head } = editor.state.selection.main;
    const result = await source(new CompletionContext(editor.state, head, false));
    const option = result?.options[0];
    if (!result || typeof option?.apply !== 'function') throw new Error('選べる候補がない');
    option.apply(editor as unknown as EditorView, option, result.from, head);
    return { editor, getDraft, report };
  }
  const minutes = [{ id: 't-1', title: '議事録' }];

  it('選んだひな形の下書きを読んで入れ、前に出したわけを消す', async () => {
    const { editor, getDraft, report } = await pick(
      '前\n\n/議事«»',
      minutes,
      Promise.resolve({ markdown: '## 日時\n\n## 場所' }),
    );
    await until(() => expect(report).toHaveBeenCalled());
    expect(getDraft).toHaveBeenCalledWith({ id: 't-1' });
    expect(show(editor.state)).toBe('前\n\n## 日時\n«»\n## 場所');
    expect(report.mock.calls).toEqual([[null]]);
  });

  it('読んでいる間に、選んだ行か行の始まりが変わっていれば、入れずにわけを出す', async () => {
    for (const [changes, after] of [
      [{ from: 5, insert: 'x' }, '前\n\n/議x事«»'],
      [{ from: 0, to: 1 }, '\n\n/議事«»'],
    ] as const) {
      let arrive = (_: { markdown: string }) => {};
      const draft = new Promise((resolve) => {
        arrive = resolve;
      });
      const { editor, report } = await pick('前\n\n/議事«»', minutes, draft);
      editor.dispatch({ changes });
      arrive({ markdown: '## 日時' });
      await until(() => expect(report).toHaveBeenCalled());
      expect(show(editor.state)).toBe(after);
      expect(report.mock.calls).toEqual([[expect.stringContaining('本文が変わった')]]);
    }
  });

  it('ひな形を読めなければ、本文を変えずにわけを出す', async () => {
    const { editor, report } = await pick(
      '/議事«»',
      minutes,
      Promise.reject(new Error('届かない')),
    );
    await until(() => expect(report).toHaveBeenCalled());
    expect(show(editor.state)).toBe('/議事«»');
    expect(report.mock.calls).toEqual([[expect.stringContaining('読み込めませんでした')]]);
  });

  it('「自分のひな形を作る」は、打った / を消し、タグ「ひな形」の付いた新しいノートを別のタブで開く', async () => {
    const open = vi.fn();
    vi.stubGlobal('window', { open });
    const { editor } = await pick('前\n/«»', []);
    expect(show(editor.state)).toBe('前\n«»');
    const [path, target] = open.mock.calls[0] ?? [];
    const url = new URL(path, 'http://localhost');
    expect([url.pathname, url.searchParams.get('tag'), target]).toEqual([
      '/notes/new',
      'ひな形',
      '_blank',
    ]);
  });
});

describe('ひな形の本文を入れる（insertTemplateSpec）', () => {
  /** «» の行の / からカーソルまでを、本文 body に置き換えたあとの文書とカーソル */
  const inserted = (input: string, body: string) => {
    const state = stateOf(input);
    const { head } = state.selection.main;
    return show(
      state.update(insertTemplateSpec(state, body, state.doc.lineAt(head).from, head)).state,
    );
  };

  it('最初の空行にカーソルを置く。空行がなければ終わりに置く', () => {
    expect(inserted('/«»', '## 日時\n\n## 決めたこと\n')).toBe('## 日時\n«»\n## 決めたこと');
    expect(inserted('/«»', '- 日時：\n- 場所：')).toBe('- 日時：\n- 場所：«»');
  });

  it('表で終わり、空行がなければ、続けて打った文が表の行にならないよう、空行を挟んだ行にカーソルを置く', () => {
    const table = '| 項目 | 値 |\n| --- | --- |\n| a | b |';
    expect(inserted('/«»', table)).toBe(`${table}\n\n«»`);
    expect(inserted('/«»\n後', table)).toBe(`${table}\n\n«»\n後`);
    for (const other of ['a | b\n--- | ---\n1 | 2', '> | a |\n> | --- |\n> | 1 |']) {
      expect(inserted('/«»', other)).toBe(`${other}\n\n«»`);
    }
    const code = `~~~\n${table}\n~~~`;
    expect(inserted('/«»', code)).toBe(`${code}«»`);
  });

  it('前後の行に文字があれば空行を挟み、改行の書き方の違いで位置がずれない', () => {
    expect(inserted('前\n/«»\n後', '## 日時\r\n\r\n## 場所')).toBe(
      '前\n\n## 日時\n«»\n## 場所\n\n後',
    );
  });
});
