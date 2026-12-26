import type { CompletionSource } from '@codemirror/autocomplete';
import { expect, it, vi } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { emojiCompletionSource } from './emoji-completion';
import { insertCompletionSource } from './markdown-commands';
import { mentionCompletionSource } from './mention-completion';
import { complete } from './testing/complete';

const long = '段落の文。\n\n'.repeat(50_000);
const insert = insertCompletionSource(
  { attach: () => {}, diagram: () => {} },
  wordsIn('BodyEditor'),
);
const mention = mentionCompletionSource({ users: { list: vi.fn(async () => ({ users: [] })) } });

it.each<[string, CompletionSource, string]>([
  ['メンション', mention, '@ya«»'],
  ['絵文字', emojiCompletionSource('ja'), ':tada«»'],
  ['挿入', insert, '/«»'],
])(
  '構文をまだ読んでいない長い本文でも、終わりのコードの中では%sの候補を出さない',
  async (_, source, input) => {
    expect(
      await complete([source], `${long}\`\`\`\n${input}\n\`\`\``, (state) => state),
    ).toBeNull();
  },
);
