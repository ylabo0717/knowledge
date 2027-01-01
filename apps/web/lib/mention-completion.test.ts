// @vitest-environment jsdom

import { insertCompletionText, pickedCompletion } from '@codemirror/autocomplete';
import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import { type MentionApi, mentionCompletionSource, singleMentionSpace } from './mention-completion';
import { complete, typeInto } from './testing/complete';
import { show } from './testing/marked-state';

type Person = Awaited<ReturnType<MentionApi['users']['list']>>['users'][number];

const person = (handle: string, displayName: string): Person => ({
  id: `u-${handle}`,
  handle,
  displayName,
  disabled: false,
  affiliation: '',
});
const yamada = person('yamada', '山田 太郎');

/** 候補の人をいつも同じだけ返す、偽の API */
function fakeApi(users: Person[] = [yamada]) {
  return { users: { list: vi.fn<MentionApi['users']['list']>(async () => ({ users })) } };
}

describe('@ で呼ぶ人を補完する', () => {
  it('@ だけなら全員から、表示名に @ユーザー名 を添えて出す。選ぶと @ユーザー名 と空白を入れる', async () => {
    const api = fakeApi([yamada, person('suzuki_1', '鈴木 ボブ')]);
    const completed = await complete([mentionCompletionSource(api)], '確認: @«»');
    expect(api.users.list).toHaveBeenCalledWith({ limit: 20 });
    expect(completed?.options).toEqual([
      ['山田 太郎', '@yamada'],
      ['鈴木 ボブ', '@suzuki_1'],
    ]);
    expect(completed?.pick('鈴木 ボブ')).toBe('確認: @suzuki_1 «»');
  });

  it('@ のあとに打った文字で探し、@ から打った文字までを置き換える。日本語のすぐあとでも、全角の ＠ でも出す', async () => {
    const api = fakeApi();
    const sources = [mentionCompletionSource(api)];
    const completed = await complete(sources, '詳しくは@やま«»さんへ');
    expect(api.users.list).toHaveBeenLastCalledWith({ q: 'やま', limit: 20 });
    expect(completed?.pick('山田 太郎')).toBe('詳しくは@yamada «»さんへ');

    const fullWidth = await complete(sources, '詳しくは＠ya«»');
    expect(api.users.list).toHaveBeenLastCalledWith({ q: 'ya', limit: 20 });
    expect(fullWidth?.pick('山田 太郎')).toBe('詳しくは@yamada «»');
  });

  it('すぐあとが空白なら、空白を足さない。行の終わりなら足す', async () => {
    const sources = [mentionCompletionSource(fakeApi())];
    expect((await complete(sources, '@ya«» と話す'))?.pick('山田 太郎')).toBe('@yamada«» と話す');
    expect((await complete(sources, '@ya«»　と話す'))?.pick('山田 太郎')).toBe('@yamada«»　と話す');
    expect((await complete(sources, '@ya«»\n次の行'))?.pick('山田 太郎')).toBe(
      '@yamada «»\n次の行',
    );
  });

  it('候補を選んだ直後に空白を打っても、空白は 1 つのまま', async () => {
    const completed = await complete([mentionCompletionSource(fakeApi())], '@ya«»');
    const option = completed?.result.options[0];
    if (typeof option?.apply !== 'string') throw new Error('候補が出ない');
    const view = new EditorView({
      doc: '@ya',
      selection: { anchor: 3 },
      extensions: singleMentionSpace,
    });
    view.dispatch({
      ...insertCompletionText(view.state, option.apply, 0, 3),
      annotations: pickedCompletion.of(option),
    });
    typeInto(view, ' ');
    expect(show(view.state)).toBe('@yamada «»');
    typeInto(view, 'さん');
    expect(show(view.state)).toBe('@yamada さん«»');
    view.destroy();
  });

  it('コメントでは、ノートを読めない人に印を付ける。選べば、ほかの人と同じに入る', async () => {
    const api = fakeApi([
      { ...yamada, canRead: true },
      { ...person('suzuki_1', '鈴木 ボブ'), canRead: false },
    ]);
    const source = mentionCompletionSource(api, {
      noteId: 'n-1',
      unreadable: 'ノートを読めません',
    });
    const completed = await complete([source], '@«»');
    expect(api.users.list).toHaveBeenCalledWith({ noteId: 'n-1', limit: 20 });
    expect(completed?.options).toEqual([
      ['山田 太郎', '@yamada'],
      ['鈴木 ボブ', '@suzuki_1 · ノートを読めません'],
    ]);
    expect(completed?.pick('鈴木 ボブ')).toBe('@suzuki_1 «»');
  });

  it('@ で呼べない形のユーザー名の人は出さない', async () => {
    const api = fakeApi([person("o'brien", 'オブライエン'), person('yama.', '終わりが点'), yamada]);
    expect((await complete([mentionCompletionSource(api)], '@«»'))?.options).toEqual([
      ['山田 太郎', '@yamada'],
    ]);
  });

  it('メンションの始まりにならない @、空白のあと、コードの中、[[ の中では出さない', async () => {
    const api = fakeApi();
    const sources = [mentionCompletionSource(api)];
    for (const input of [
      'a@«»',
      'a＠«»',
      'user@exam«»',
      'https://example.com/@ya«»',
      '@@«»',
      '@yamada さん«»',
      '@yamada#12«»',
      '`@ya«»`',
      '```\n@ya«»\n```',
      '    @ya«»',
      '[[@ya«»',
      '[[会議 @ya«»',
    ]) {
      expect(await complete(sources, input), input).toBeNull();
    }
    expect(api.users.list).not.toHaveBeenCalled();
    // 閉じたリンクのあとでは出す
    expect(await complete(sources, '[[会議]] @ya«»')).not.toBeNull();
  });

  it('人を取れなければ補完を出さない', async () => {
    const api = fakeApi();
    api.users.list.mockRejectedValue(new Error('通信できない'));
    expect(await complete([mentionCompletionSource(api)], '@ya«»')).toBeNull();
  });
});
