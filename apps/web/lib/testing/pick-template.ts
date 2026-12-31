import { CompletionContext } from '@codemirror/autocomplete';
import type { TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { vi } from 'vitest';
import { jaNoteWords, wordsIn } from '../../i18n/testing';
import { ownTemplateSource, type TemplateApi } from '../own-templates';
import { stateOf } from './marked-state';

/** 自分のノートのうち、タグ「ひな形」の付いたものとして templates を返す API */
export function apiWith(
  templates: {
    id: string;
    title: string;
    visibility?: 'public' | 'private' | 'restricted';
    version?: number;
    tags?: string[];
    provisionalTitle?: string | null;
    updatedAt?: string;
    opening?: string | null;
    publishedRevision?: number | null;
    hasUnpublishedChanges?: boolean;
  }[],
) {
  const list = vi.fn(async () => ({
    notes: templates.map((t) => ({
      updatedAt: '2026-12-01T00:00:00Z',
      visibility: 'public',
      opening: null,
      publishedRevision: null,
      hasUnpublishedChanges: true,
      provisionalTitle: null,
      version: 0,
      tags: ['ひな形'],
      ...t,
    })),
    nextCursor: null as string | null,
  }));
  return { list, api: { me: { notes: { list } }, notes: {} } as unknown as TemplateApi };
}

/** 候補を出した本文 input で指定した位置の候補を選ぶ。ひな形の本文は draft が届いたら入る */
export async function pick(
  input: string,
  templates: Parameters<typeof apiWith>[0],
  draft?: unknown,
  index = 0,
) {
  const { api } = apiWith(templates);
  const getDraft = vi.fn((_input: { id: string }) => draft);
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
  async function choose(position: number) {
    const { head } = editor.state.selection.main;
    const result = await source(new CompletionContext(editor.state, head, false));
    const option = result?.options[position];
    if (!result || typeof option?.apply !== 'function') throw new Error('選べる候補がない');
    option.apply(editor as unknown as EditorView, option, result.from, head);
    return option;
  }
  const option = await choose(index);
  return { editor, getDraft, report, option, choose };
}

/** 通信の結果を指定した順に届け、本文と案内が更新されてから返す */
export function delayedDraft() {
  let answer: (value: unknown) => void;
  const promise = new Promise((resolve) => {
    answer = resolve;
  });
  return {
    promise,
    async send(draft: object | null) {
      answer(draft ?? Promise.reject(new Error('通信失敗')));
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}
