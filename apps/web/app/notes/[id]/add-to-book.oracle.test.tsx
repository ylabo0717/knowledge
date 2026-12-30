// @vitest-environment jsdom

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { AddToBook } from './add-to-book';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }));
const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), update: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { books: api } }));

const monday = '月曜の部';
const tuesday = '火曜の部';

oracleProperty({
  id: 'same-title-books',
  owns: ['app/notes/[id]/add-to-book.tsx#MyBookList', 'app/notes/[id]/add-to-book.tsx#BookChoice'],
  law: {
    statement:
      '同じ題と絵文字の本を、操作名と行の情報で見分けられる。選んだ本だけを変更し、表示する件数は読めるノートに限る。',
    authority: 'GitHub #346 O04・O05',
    limits:
      '3冊のうち同じ題の2冊を別のページに置く。空白の数・濁点の表し方、紹介文の有無と重なり、並び順、末尾の見出し、追加と除外を組み合わせる。',
  },
  histories: ['曜日', '同文', '空', '長文', '空白', '濁点'].flatMap((detail) =>
    [false, true].flatMap((reverse) =>
      [false, true].flatMap((heading) =>
        [false, true].map((remove) => ({ detail, reverse, heading, remove })),
      ),
    ),
  ),
  label: ({ detail, reverse, heading, remove }) =>
    [
      detail,
      reverse ? '逆' : '順',
      heading ? '見出し' : '区切りなし',
      remove ? '外す' : '入れる',
    ].join('・'),
  model: ({ heading, remove }) => ({
    区別: true,
    確定前: heading && !remove ? 0 : null,
    送信先: ['月'],
    件数: remove ? '1 件のノート' : '2 件のノート',
    選択: !remove,
  }),
  driver: async ({ detail, reverse, heading, remove }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const mon = {
      id: '月',
      title: detail === '空白' ? '春 講義' : detail === '濁点' ? 'ゼミ' : '講義',
      emoji: '📘',
      description: detail === '空' ? '' : detail === '長文' ? '📘'.repeat(41) : monday,
      visibility: 'public',
      version: 1,
      noteCount: remove ? 2 : 1,
    };
    const tue = {
      ...mon,
      id: '火',
      title: detail === '空白' ? '春   講義' : detail === '濁点' ? 'セ\u3099ミ' : mon.title,
      description: detail === '曜日' ? tuesday : mon.description,
      noteCount: detail === '曜日' ? 0 : mon.noteCount,
    };
    const other = { ...mon, id: '別', title: '自習' };
    const order = reverse ? [tue, mon] : [mon, tue];
    api.list.mockImplementation(async ({ note, cursor }) =>
      note
        ? { books: remove ? [mon] : [], nextCursor: null }
        : { books: cursor ? [order[1], other] : [order[0]], nextCursor: cursor ? null : 'next' },
    );
    api.get.mockResolvedValue({
      ...mon,
      noteIds: remove ? ['a', 'b', 'hidden'] : ['b', 'hidden'],
      outline: [
        ...(heading ? [{ kind: 'heading', title: '2週目' }] : []),
        ...['b', 'hidden', ...(remove ? ['a'] : [])].map((id) => ({ kind: 'note', id })),
      ],
    });
    const sent: string[] = [];
    api.update.mockImplementation(async ({ params }) => {
      sent.push(params.id);
      return {
        ...mon,
        version: 2,
        noteIds: remove ? ['b', 'hidden'] : ['b', 'hidden', 'a'],
        noteCount: remove ? 1 : 2,
      };
    });
    let actual: unknown;
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <AddToBook reader={{ id: 'u', handle: 'writer' }} revision={1} noteId="a" />
          </WithMessages>,
        ),
      );
      await act(async () => host.querySelector('button')?.click());
      const rows = [...document.querySelectorAll('[role=dialog] li')];
      const buttons = rows.map((row) => row.querySelector('button'));
      const labels = buttons.map((b) => b?.getAttribute('aria-label'));
      const confirmations = buttons.map((b) => b?.getAttribute('data-agent-confirm'));
      const distinct =
        rows.length === 3 &&
        labels[2] === '「自習」に入れる' &&
        !rows[2]?.querySelector('a') &&
        new Set(labels).size === 3 &&
        new Set(confirmations).size === 3 &&
        order.every((book, i) => {
          const row = rows[i];
          const link = row?.querySelector('a');
          const description = detail === '長文' ? `${'📘'.repeat(40)}…` : book.description;
          const attributes = [
            row?.textContent,
            labels[i],
            confirmations[i],
            link?.getAttribute('aria-label'),
          ];
          const expected = [
            book.title,
            `${i + 1} 冊目`,
            description,
            `${book.noteCount} 件のノート`,
          ];
          return (
            attributes.every((text) => expected.every((part) => text?.includes(part))) &&
            link?.getAttribute('href') === `/books/${encodeURIComponent(book.id)}` &&
            link.target === '_blank' &&
            link.rel.includes('noopener')
          );
        });
      const index = reverse ? 1 : 0;
      const press = () => act(async () => buttons[index]?.click());
      await press();
      let before = null;
      if (heading && !remove) {
        before = sent.length;
        if (
          !['aria-label', 'data-agent-confirm'].every((attribute) => {
            const label = buttons[index]?.getAttribute(attribute);
            return label?.includes('2週目') && label.includes(`${index + 1} 冊目`);
          })
        )
          throw new Error('見出しなし');
        await press();
      }
      actual = {
        区別: distinct,
        確定前: before,
        送信先: sent,
        件数: rows[index]?.textContent.match(/\d+ 件のノート/)?.[0],
        選択: buttons[index]?.getAttribute('aria-pressed') === 'true',
      };
    } catch (error) {
      actual = { 例外: String(error) };
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
    observe('本', actual);
  },
  check: (_, trace, expected) => differs('本', '区別と送信先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '同じ題の別の本を更新',
      history: { enumerated: '曜日・順・区切りなし・入れる' },
      law: '区別と送信先',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 送信先: ['火'] } })),
    },
  ],
});
