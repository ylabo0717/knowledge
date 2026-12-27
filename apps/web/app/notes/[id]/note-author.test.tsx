import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { UserProfile } from '../../../lib/api';
import { NoteAuthor, NoteByline } from './note-author';

const nothingWritten = { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null };

const user = (introduction: UserProfile['introduction']): UserProfile => ({
  id: '0199c0de-0000-7000-8000-000000000001',
  handle: 'sato',
  displayName: '佐藤 美紀',
  disabled: introduction === null,
  email: null,
  introduction,
  pickedNotes: [],
});

describe('記事の終わりの「書いた人」', () => {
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

  it('何も書いていない人と、無効になった人には出さない', () => {
    expect(
      renderToStaticMarkup(
        <WithMessages>
          <NoteAuthor user={user(nothingWritten)} />
        </WithMessages>,
      ),
    ).toBe('');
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
