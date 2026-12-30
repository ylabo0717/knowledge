// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { renderToStaticMarkup } from 'react-dom/server';
import { WithMessages } from '../../i18n/testing';
import type { Book, NoteSummary } from '../../lib/api';
import { bookRows, openBook } from '../../lib/books';
import { MissingChapters, RemovedChapter } from './book-notices';
import { BookRows } from './book-rows';

const positions = [1, 2, 3, 4];
const noteId = (n: number) => `note-${n}`;
const bookId = 'b-1';
const rows = Array.from({ length: 16 }, (_, mask) =>
  positions.filter((p) => (mask & (2 ** (p - 1))) !== 0),
);
oracleProperty({
  id: 'book-notices',
  owns: [
    'app/books/book-notices.tsx#MissingChapters',
    'app/books/book-notices.tsx#RemovedChapter',
    'app/books/book-rows.tsx#BookRows',
  ],
  law: {
    statement:
      '読める本の目次に入っていない場合にだけ、その本の最新の目次を案内する。読めない章の数と見出しを数えない編集位置は本の持ち主にだけ示す。',
    authority: 'GitHub #348 O13・#347 O15 と GET /books/{id} の noteIds と outline の公開範囲',
    limits:
      '見出しを挟んだ4章で全ての可視性と、同じ旧URLで本の閲覧権限が変わる前後。編集上の移動は画面のテストで確かめる。',
  },
  histories: rows.flatMap((hidden) => [true, false].map((mine) => ({ mine, hidden }))),
  label: (h) => [h.mine ? '持ち主' : '読者', h.hidden.join('') || 'なし'].join('・'),
  model: ({ mine, hidden }) => ({
    旧URL: [
      ['/books/b-1', 'このノートは現在、目次に含まれていません。「春の講義」の最新の目次を開く'],
      [null, ''],
      [null, ''],
    ],
    編集: mine && hidden.length ? '/books/b-1/edit' : null,
    不足:
      mine && hidden.length
        ? `4 件中 ${hidden.length} 件のノートを読めません。編集画面の ${hidden.join('、')} 番目です。編集画面で確認する`
        : '',
    表示位置: mine ? positions.map(String) : [],
    外す: mine
      ? positions.map(
          (p) => `「${hidden.includes(p) ? `読めないノート（${p} 番目）` : '教材'}」を本から外す`,
        )
      : [],
  }),
  driver: ({ mine, hidden }, observe) => {
    const ids = positions.map(noteId);
    const notes = positions
      .filter((p) => !hidden.includes(p))
      .map(
        (p) =>
          ({
            id: noteId(p),
            title: '教材',
            number: p,
            status: 'normal',
            visibility: 'public',
            author: { id: 'author', displayName: '著者' },
          }) as NoteSummary,
      );
    const book: Book = {
      version: 1,
      emoji: null,
      description: '',
      author: { id: 'owner', displayName: '持ち主', handle: 'owner', disabled: false },
      visibility: 'public',
      noteCount: notes.length,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      id: bookId,
      title: '春の講義',
      notes,
      noteIds: mine ? ids : null,
      headings: [],
      outline: mine
        ? ids.flatMap((id, i) => [
            ...(i === 1 || i === 3 ? [{ kind: 'heading' as const, title: '準備' }] : []),
            { kind: 'note' as const, id },
          ])
        : null,
    };
    const target = { ...notes[0], id: 'old' } as NoteSummary;
    const old = { ...book, notes: [target, ...notes] };
    try {
      const html = renderToStaticMarkup(
        <WithMessages>
          {Object.entries({ removed: book, hidden: null, included: old }).map(([name, opened]) => (
            <div key={name} data-old="">
              <RemovedChapter book={opened} current={opened && openBook(opened, 'old')} />
            </div>
          ))}
          <div data-book="">
            <MissingChapters book={book} />
          </div>
          <BookRows
            rows={bookRows(book)}
            titleOf={(row) =>
              row.kind === 'heading' ? row.title : (row.note?.title ?? '読めないノート')
            }
            onChange={() => {}}
            onAddHeading={() => {}}
            headingsFullId={undefined}
          />
        </WithMessages>,
      );
      const doc = new DOMParser().parseFromString(html, 'text/html');
      observe('本', {
        旧URL: [...doc.querySelectorAll('[data-old]')].map((div) => [
          div.querySelector('a')?.getAttribute('href') ?? null,
          div.textContent,
        ]),
        編集: doc.querySelector('[data-book] a')?.getAttribute('href') ?? null,
        不足: doc.querySelector('[data-book]')?.textContent,
        表示位置: [...doc.querySelectorAll('li span.tabular-nums')].map((n) => n.textContent),
        外す: [...doc.querySelectorAll('[data-control="remove"]')]
          .map((b) => b.getAttribute('aria-label'))
          .filter((s) => s?.endsWith('本から外す')),
      });
    } catch (error) {
      observe('本', { 例外: String(error) });
    }
  },
  check: (_, trace, expected) => differs('本', '目次と位置', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読者に不足件数を知らせる',
      history: { enumerated: '読者・24' },
      law: '目次と位置',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 不足: '2件' } })),
    },
  ],
});
