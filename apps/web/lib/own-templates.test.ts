import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { renderNote } from '@knowledge/markdown';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import { insertTemplateSpec, ownTemplateSource, type TemplateApi } from './own-templates';
import { show, stateOf } from './testing/marked-state';
import { apiWith, delayedDraft, pick } from './testing/pick-template';
import { until } from './testing/until';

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
    expect(list).toHaveBeenCalledWith(
      { tag: 'ひな形', limit: 100 },
      { signal: expect.any(AbortSignal) },
    );
  });

  it('打った文字を題か「ひな形」の読み・英語に含むものに絞る', async () => {
    const { api } = apiWith([minutes, daily]);
    expect(labels(await complete(api, '/議事«»'))).toEqual(['ひな形：議事録']);
    expect(labels(await complete(api, '/ひながた«»'))).toEqual([
      'ひな形：議事録',
      'ひな形：日報',
      '自分のひな形を作成',
    ]);
    expect(labels(await complete(api, '日報«»', true))).toEqual(['ひな形：日報']);
    expect(await complete(api, '/表«»')).toBeNull();
  });

  it('題が同じでも、下書きを開く前に案件のタグ、更新日時、書き出しで選べる', async () => {
    const { api } = apiWith([
      { ...minutes, tags: ['ひな形', 'A社', '商談'], opening: '見積は50万円' },
      {
        ...minutes,
        id: 't-2',
        tags: ['B社', 'ひな形'],
        opening: '見積は80万円',
        updatedAt: '2026-12-02T00:00:00Z',
      },
    ]);
    const getDraft = vi.fn();
    Object.assign(api.notes, { getDraft });
    const options = (await complete(api, '/議事«»'))?.options;
    expect(options?.map((option) => option.detail)).toEqual([
      '下書きを挿入 · A社、商談 · 2026/12/01 9:00 JST 更新\n見積は50万円',
      '下書きを挿入 · B社 · 2026/12/02 9:00 JST 更新\n見積は80万円',
    ]);
    expect(getDraft).not.toHaveBeenCalled();
  });

  it('書き出しを表示できないときも、未公開の変更が入ることを知らせる', async () => {
    const { api } = apiWith([
      { ...minutes, publishedRevision: 1, hasUnpublishedChanges: true, opening: null },
    ]);
    expect((await complete(api, '/議事«»'))?.options[0]?.detail).toBe(
      '下書きを挿入（未公開の変更あり） · 2026/12/01 9:00 JST 更新',
    );
  });

  it('非公開のひな形を確定してから直すと、確定していない変更があると知らせる', async () => {
    const { api } = apiWith([
      { ...minutes, visibility: 'private', publishedRevision: 1, hasUnpublishedChanges: true },
    ]);
    expect((await complete(api, '/議事«»'))?.options[0]?.detail).toContain(
      '下書きを挿入（確定していない変更あり）',
    );
  });

  it('1 つも登録していなければ、作り方への入口を出す', async () => {
    const { api } = apiWith([]);
    expect(labels(await complete(api, '/«»'))).toEqual(['自分のひな形を作成']);
    expect(labels(await complete(api, '/ひな形«»'))).toEqual(['自分のひな形を作成']);
    expect(await complete(api, '/表«»')).toBeNull();
  });

  it('挿入の候補を開かない所では読まない。読めなければ作成ではなく再試行を出す', async () => {
    const { api, list } = apiWith([minutes]);
    expect(await complete(api, 'https://example.com/«»')).toBeNull();
    expect(list).not.toHaveBeenCalled();
    list.mockRejectedValueOnce(new Error('届かない'));
    expect(labels(await complete(api, '/«»'))).toEqual([
      '自分のひな形を読み込めませんでした。再試行',
    ]);
  });

  it('ひな形107件のうち101件目を題で探す。絞り込む前は最初の100件だけを読む', async () => {
    const { api, list } = apiWith([]);
    const first = await apiWith(
      Array.from({ length: 100 }, (_, i) => ({
        id: String(i),
        title: `見積様式${i}`,
      })),
    ).list();
    const rest = await apiWith(
      Array.from({ length: 7 }, (_, i) => ({
        id: String(100 + i),
        title: i === 0 ? '離島見積' : `見積様式${100 + i}`,
      })),
    ).list();
    const page = { ...first, nextCursor: '次' };
    list.mockResolvedValueOnce(page).mockResolvedValueOnce(page).mockResolvedValueOnce(rest);
    expect(labels(await complete(api, '/«»'))).toHaveLength(100);
    expect(list).toHaveBeenCalledTimes(1);
    expect(labels(await complete(api, '/離島見積«»'))).toEqual(['ひな形：離島見積']);
    expect(list).toHaveBeenCalledTimes(3);
  });
});

describe('候補を選んだとき', () => {
  afterEach(() => vi.unstubAllGlobals());

  const minutes = [{ id: 't-1', title: '議事録' }];

  it('選んだひな形の下書きを読んで入れ、前に出したわけを消す', async () => {
    const { editor, getDraft, report } = await pick(
      '前\n\n/議事«»',
      minutes,
      Promise.resolve({
        ...minutes[0],
        tags: ['ひな形'],
        version: 0,
        markdown: '## 日時\n\n## 場所',
      }),
    );
    await until(() => expect(report).toHaveBeenCalled());
    expect(getDraft).toHaveBeenCalledWith({ id: 't-1' });
    expect(show(editor.state)).toBe('前\n\n## 日時\n«»\n## 場所');
    expect(report.mock.calls).toEqual([[null]]);
  });

  it('候補を表示した後に別件の文に変わり、ひな形から外れたら今の題と書き出しと編集先が分かる', async () => {
    const changed = {
      id: 't-1',
      title: '別件の商談',
      markdown: '別件の本文',
      tags: ['不要'],
      secrets: { complete: true, findings: [] },
      version: 1,
    };
    const { editor, report } = await pick('/議事«»', minutes, Promise.resolve(changed));
    await until(() => expect(report).toHaveBeenCalled());
    expect(show(editor.state)).toBe('/議事«»');
    expect(report).toHaveBeenCalledWith(
      expect.stringMatching(/議事録.*別件の商談.*別件の本文.*「ひな形」.*外れ/),
      't-1',
    );
    const current = { ...changed, tags: ['ひな形'], version: 2 };
    const { editor: retry } = await pick('/別件«»', [current], Promise.resolve(current));
    expect(show(retry.state)).toBe('別件の本文«»');
  });

  it('同じ入力でひな形を選び直すと、先の応答が先着しても後のひな形だけを入れる', async () => {
    const first = delayedDraft();
    const last = delayedDraft();
    const choices = [
      { id: 'a', title: '議事録' },
      { id: 'b', title: '議事録' },
    ];
    const { editor, report, choose, getDraft } = await pick('/議事«»', choices, first.promise);
    editor.dispatch({ changes: { from: 0, to: 3 } });
    editor.dispatch({ changes: { from: 0, insert: '/議事' }, selection: { anchor: 3 } });
    getDraft.mockReturnValueOnce(last.promise);
    await choose(1);
    const common = { title: '議事録', tags: ['ひな形'], version: 0 };
    await first.send({ ...common, id: 'a', markdown: '最初の議事録' });
    expect(show(editor.state)).toBe('/議事«»');
    expect(report).not.toHaveBeenCalled();
    await last.send({ ...common, id: 'b', markdown: '選び直した議事録' });
    expect(show(editor.state)).toBe('選び直した議事録«»');
    expect(report.mock.calls).toEqual([[null]]);
  });

  it('別のエディターでひな形を選んでもこちらには入り、閉じたエディターの失敗は知らせない', async () => {
    const first = delayedDraft();
    const last = delayedDraft();
    const open = await pick('/議事«»', minutes, first.promise);
    const closed = await pick('/議事«»', minutes, last.promise);
    closed.editor.dom.isConnected = false;
    await last.send(null);
    await first.send({ ...minutes[0], tags: ['ひな形'], version: 0, markdown: '本日の議題' });
    expect(show(open.editor.state)).toBe('本日の議題«»');
    expect(closed.report).not.toHaveBeenCalled();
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

  it('公開時にコードの見本をリンクや被リンクの通知先に変えない', async () => {
    const body = '    [[訪問記号]] __init__';
    const publish = (markdown: string) => renderNote(markdown, { resolveTitle: () => 'target' });
    const before = await publish(body);
    const after = await publish(inserted('/«»', body).replace('«»', ''));
    expect(after.html).toBe(before.html);
    expect(after.html).toContain('<code>[[訪問記号]] __init__');
    expect(after.links).toEqual([]);
    expect(after.linkContexts.size).toBe(0);
    expect((await publish('[[訪問記号]]')).linkContexts.has('target')).toBe(true);
  });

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
