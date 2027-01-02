// @vitest-environment jsdom
import { NOTE_TAGS_MAX } from '@knowledge/contract';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { TagInput } from './tag-input';

const counts = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({
  browserApi: { tags: { list: async () => ({ tags: [] }) }, me: { notes: { counts } } },
}));

/** 付けた数の多い順。並べる数（8）より 2 つ多く、大文字と小文字だけが違う表記を混ぜる */
const OWN = ['API', '議事録', 'C#', '週報', '運用', '設計', '手順', '障害', '人事', '総務'];
const SHOWN = 8;
const filler = (count: number) => Array.from({ length: count }, (_, i) => `付けた${i}`);

const starts = [
  { name: '付けていない', tags: [] as string[], own: OWN },
  { name: '表記の違うタグを付けた', tags: ['api', '週報'], own: OWN },
  { name: 'あと 1 つで上限', tags: filler(NOTE_TAGS_MAX - 1), own: OWN },
  { name: 'タグを使ったことがない', tags: [] as string[], own: [] as string[] },
  { name: '自分のタグをすべて付けた', tags: ['議事録'], own: ['議事録'] },
  { name: '取れない', tags: [] as string[], own: null },
];
/** 続けて確定する 2 つ。あと 1 つで上限なら、2 つ目は案内と一緒に欄に残る */
const PAIR = ['まとめて1', 'まとめて2'];
const moves = ['選ぶ', '打つ', '2 つ確定する', '消す', '候補へ移る', '外へ移る'] as const;
type Move = (typeof moves)[number];
const sequences: Move[][] = [
  [],
  ...moves.map((a) => [a]),
  ...moves.flatMap((a) => moves.map((b) => [a, b])),
  ...moves.flatMap((a) => moves.flatMap((b) => moves.map((c) => [a, b, c]))),
];

function Tags({ start }: { start: string[] }) {
  const [tags, setTags] = useState(start);
  return <TagInput tags={tags} onChange={setTags} />;
}

/** 画面に見えるもの。付けたタグ・欄の文字（畳んでいれば null）・候補・打つ欄にフォーカスがあるか */
type Seen = [tags: string[], text: string | null, suggestions: string[], typing: boolean];

oracleProperty({
  id: 'tag-suggestions',
  owns: ['lib/tag-input.ts#tagSuggestions', 'app/notes/tag-input.tsx#TagInput'],
  law: {
    statement:
      '何も打たずに開いた欄には、自分が付けてきたタグのうち付けていないものだけが多い順に並び、選べば 1 つだけ付く。上限まで付いていれば並ばない。候補がなければ欄を出さず、候補へ移っただけでは畳まない。',
    authority: '#552',
    limits: '開いたあとの操作を 3 つまで。打つ文字は 2 種類で、変換中と貼り付けは扱わない。',
  },
  histories: starts.flatMap((start) =>
    // 候補が 1 つもないか 1 つだけなら、3 つ目の操作で変わるものがない
    sequences
      .filter((steps) => steps.length < 3 || start.own === OWN)
      .map((steps) => ({ start, steps })),
  ),
  label: ({ start, steps }) => `${start.name}: ${steps.join('→') || '開くだけ'}`,
  model: ({ start, steps }) => {
    const tags = [...start.tags];
    let text: string | null = '';
    let typing = true;
    // 付けられなかった語を、案内と一緒に欄に残しているか
    let kept = false;
    const list = () =>
      text === '' && start.own !== null && tags.length < NOTE_TAGS_MAX
        ? start.own
            .filter((tag) => !tags.some((t) => t.toLowerCase() === tag.toLowerCase()))
            .slice(0, SHOWN)
        : [];
    const commit = (names: string[], leaving: boolean) => {
      const fresh = names.filter((name) => !tags.includes(name));
      const rest = fresh.splice(NOTE_TAGS_MAX - tags.length);
      tags.push(...fresh);
      kept = rest.length > 0;
      const closes = !kept && (leaving || tags.length === NOTE_TAGS_MAX);
      text = closes ? null : rest.join(', ');
      typing = !closes && !leaving;
    };
    const seen: Seen[] = [[[...tags], text, list(), typing]];
    for (const step of steps) {
      const first = list()[0];
      if (step === '選ぶ' && first !== undefined) commit([first], false);
      if ((step === '打つ' || step === '消す') && text !== null) {
        text = step === '打つ' ? '新しい' : '';
        typing = true;
        kept = false;
      }
      if (step === '2 つ確定する' && text !== null) commit(PAIR, false);
      if (step === '候補へ移る' && first !== undefined) typing = false;
      if (step === '外へ移る' && text !== null) {
        if (!kept) commit(text === '' ? [] : [text], true);
        typing = false;
      }
      seen.push([[...tags], text, list(), typing]);
    }
    return seen;
  },
  driver: async ({ start, steps }, observe) => {
    counts.mockImplementation(async () => {
      if (start.own === null) throw new Error('取れない');
      return { tags: start.own.map((name) => ({ name })) };
    });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    const outside = document.body.appendChild(document.createElement('button'));
    const input = () => document.querySelector('input');
    const texts = (list: string) =>
      [...document.querySelectorAll(`ul[aria-label="${list}"] li`)].map((li) => li.textContent);
    const suggestion = () =>
      document.querySelector<HTMLElement>('ul[aria-label="自分がよく付けるタグ"] button');
    const type = (text: string) => {
      const field = input();
      if (!field) return;
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const see = () =>
      observe('見えるもの', [
        texts('付けたタグ'),
        input()?.value ?? null,
        // 候補がなければ、空の並びも出さない
        document.querySelector('ul[aria-label="自分がよく付けるタグ"]:empty')
          ? ['空の欄']
          : texts('自分がよく付けるタグ'),
        document.activeElement === input(),
      ]);
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <Tags start={start.tags} />
          </WithMessages>,
        ),
      );
      await act(async () =>
        document.querySelector<HTMLElement>('[aria-label="タグを追加"]')?.click(),
      );
      see();
      for (const step of steps) {
        await act(async () => {
          if (step === '選ぶ') suggestion()?.click();
          if (step === '打つ') type('新しい');
          if (step === '2 つ確定する') type(`${PAIR.join('、')}、`);
          if (step === '消す') type('');
          if (step === '候補へ移る') suggestion()?.focus();
          if (step === '外へ移る') outside.focus();
        });
        see();
      }
    } catch (error) {
      observe('見えるもの', String(error));
    } finally {
      await act(async () => root.unmount());
      document.body.replaceChildren();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    differs(
      '見えるもの',
      '候補の並びと付いたタグ',
      trace.map((entry) => entry.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '付けたタグも候補に出す',
      history: { enumerated: '表記の違うタグを付けた: 開くだけ' },
      law: '候補の並びと付いたタグ',
      corrupt: (trace) =>
        trace.map((entry) => ({
          ...entry,
          value: [['api', '週報'], '', OWN.slice(0, SHOWN), true],
        })),
    },
  ],
});
