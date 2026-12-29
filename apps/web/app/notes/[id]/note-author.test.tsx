import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { UserProfile } from '../../../lib/api';
import { NoteAuthor, NoteByline } from './note-author';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

const nothingWritten = { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null };

const user = (introduction: UserProfile['introduction']): UserProfile => ({
  id: '0199c0de-0000-7000-8000-000000000001',
  handle: 'sato',
  displayName: '佐藤 美紀',
  email: null,
  ...(introduction === null
    ? { disabled: true, introduction: null }
    : { disabled: false, introduction }),
  pickedNotes: [],
});

describe('ノートの「書いた人」', () => {
  it('人のページへのリンクと、書いた自己紹介を出す', () => {
    const html = renderToStaticMarkup(
      <WithMessages>
        <NoteAuthor
          user={user({
            affiliation: '開発部',
            bio: 'データベースの面倒を見ています。',
            interests: ['ベクトル検索', '障害訓練'],
            interestsUpdatedAt: '2026-12-01T00:00:00.000Z',
          })}
        />
      </WithMessages>,
    );
    expect(html).toContain('href="/users/sato"');
    for (const text of [
      '佐藤 美紀',
      '開発部',
      'データベースの面倒を見ています。',
      '最近の興味（2026年12月）',
      'ベクトル検索',
      '障害訓練',
    ]) {
      expect(html).toContain(text);
    }
  });

  it.each([
    [false, '書いた人'],
    [true, '引き継ぎ済み・現在の担当'],
  ] as const)('担当交代の有無に合わせて自己紹介の領域名を付ける（%s）', (inherited, label) => {
    const html = renderToStaticMarkup(
      <WithMessages>
        <NoteAuthor
          user={user({ ...nothingWritten, affiliation: '開発部' })}
          inherited={inherited}
        />
      </WithMessages>,
    );
    expect(html).toContain(`<section aria-label="${label}"`);
  });

  it('書いていない項目は、欄ごと出さない', () => {
    const html = renderToStaticMarkup(
      <WithMessages>
        <NoteAuthor user={user({ ...nothingWritten, affiliation: '開発部' })} />
      </WithMessages>,
    );
    expect(html).toContain('開発部');
    expect(html).not.toContain('最近の興味');
  });

  const author = user(nothingWritten);
  const follows = { tags: [], authors: [], mutedTags: [], mutedAuthors: [], mutedNotes: [] };

  it('自己紹介がなくても、アイコン、名前とフォローの状態を出す', () => {
    const html = renderToStaticMarkup(
      <WithMessages>
        <NoteAuthor
          user={author}
          readerId="reader"
          follows={{ ...follows, authors: [{ ...author, followedAt: '2026-12-01T00:00:00.000Z' }] }}
        />
      </WithMessages>,
    );
    expect(html).toContain(`/avatars/${author.id}`);
    expect(html).toContain('佐藤 美紀');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('フォロー');
    expect(html).not.toContain('ミュート');
  });

  it.each([
    [author.id, follows],
    [undefined, follows],
    ['reader', null],
  ] as const)(
    '自分の記事や読む人・状態が不明なときはフォローを出さない（%s）',
    (readerId, state) => {
      const html = renderToStaticMarkup(
        <WithMessages>
          <NoteAuthor user={author} readerId={readerId} follows={state} />
        </WithMessages>,
      );
      expect(html).toContain('佐藤 美紀');
      expect(html).not.toContain('<button');
    },
  );

  it('無効になった人には出さない', () => {
    expect(
      renderToStaticMarkup(
        <WithMessages>
          <NoteAuthor user={user(null)} />
        </WithMessages>,
      ),
    ).toBe('');
  });
});

it('担当が変わったときだけ現在の担当と示す', () => {
  for (const inherited of [false, true]) {
    const html = renderToStaticMarkup(
      <WithMessages>
        <NoteByline user={user(nothingWritten)} inherited={inherited} />
      </WithMessages>,
    );
    expect(html.includes('引き継ぎ済み・現在の担当')).toBe(inherited);
    expect(html).toContain('href="/users/sato"');
  }
});
