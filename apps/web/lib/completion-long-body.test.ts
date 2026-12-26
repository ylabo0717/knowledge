import type { CompletionSource } from '@codemirror/autocomplete';
import { expect, it, vi } from 'vitest';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import { emojiCompletionSource } from './emoji-completion';
import { insertCompletionSource } from './markdown-commands';
import { mentionCompletionSource } from './mention-completion';
import { type CompletionApi, noteCompletionSources } from './note-completion';
import { ownTemplateSource, type TemplateApi } from './own-templates';
import { complete } from './testing/complete';

const long = '段落の文。\n\n'.repeat(50_000);
const insert = insertCompletionSource(
  { attach: () => {}, diagram: () => {} },
  wordsIn('BodyEditor'),
);
const mention = mentionCompletionSource({ users: { list: vi.fn(async () => ({ users: [] })) } });
// 候補が 0 件でも、2 つとも null ではなく補完を返す（[[ と # は空の一覧、ひな形は作り方への入口）
const notes = noteCompletionSources(
  {
    search: vi.fn(async () => ({ results: [] })),
    notes: { list: vi.fn(async () => ({ notes: [] })) },
  } as unknown as CompletionApi,
  null,
  jaNoteWords,
);
const ownTemplate = ownTemplateSource(
  { me: { notes: { list: vi.fn(async () => ({ notes: [] })) } } } as unknown as TemplateApi,
  { editingId: () => null, report: () => {}, words: jaNoteWords, t: wordsIn('BodyEditor') },
);

it.each<[string, CompletionSource[], string]>([
  ['メンション', [mention], '@ya«»'],
  ['絵文字', [emojiCompletionSource('ja')], ':tada«»'],
  ['挿入', [insert], '/«»'],
  ['ノートの題', notes, '[[設計«»'],
  ['ノートの番号', notes, '見て #設計«»'],
  ['自分のひな形', [ownTemplate], '/«»'],
])(
  '構文をまだ読んでいない長い本文でも、終わりのコードの中では%sの候補を出さない',
  async (_, sources, input) => {
    expect(await complete(sources, `${long}\`\`\`\n${input}\n\`\`\``, (state) => state)).toBeNull();
  },
);
