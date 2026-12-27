import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { NoteSummary } from '../../lib/api';
import { OwnNoteTitle } from './own-note-title';

const linkText = (status: NoteSummary['status']) => {
  const note = {
    id: 'n-1',
    number: 42,
    title: '復旧手順',
    status,
    visibility: 'private',
  } as NoteSummary;
  const html = renderToStaticMarkup(
    <WithMessages>
      <OwnNoteTitle note={note} />
    </WithMessages>,
  );
  return /<a [^>]*>(.*?)<\/a>/
    .exec(html)?.[1]
    ?.replace(/<[^>]*>/g, '')
    .trim();
};

it('「古い情報」の印は題のリンクの名前に入り、印のないノートには入らない', () => {
  expect(linkText('outdated')).toBe('#42 復旧手順 古い情報');
  expect(linkText('normal')).toBe('#42 復旧手順');
});
