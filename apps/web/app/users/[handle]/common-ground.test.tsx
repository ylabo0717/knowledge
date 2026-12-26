import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { CommonGroundItem } from '../../../lib/api';
import { CommonGround } from './common-ground';

const note = (id: string) => ({ id, title: `題${id}` });
/** 並んだ文から、タグを除いた文字 */
const sentences = (items: CommonGroundItem[]) =>
  [
    ...renderToStaticMarkup(
      <WithMessages>
        <CommonGround name="佐藤 美紀" items={items} />
      </WithMessages>,
    ).matchAll(/<li[^>]*>(.*?)<\/li>/g),
  ].map(([, html]) => html?.replaceAll(/<[^>]+>/g, ''));

it('どちらが何をしたかを、文で並べる', () => {
  expect(
    sentences([
      { kind: 'comment', by: 'them', note: note('1') },
      { kind: 'comment', by: 'me', note: note('2') },
      { kind: 'link', by: 'them', from: note('3'), to: note('4') },
      { kind: 'link', by: 'me', from: note('5'), to: note('6') },
      { kind: 'interests', interests: ['PDF', '菓子'] },
      { kind: 'tag', tag: '性能', mine: note('7'), theirs: note('8') },
    ]),
  ).toEqual([
    '佐藤 美紀 が、あなたの「題1」にコメントしました',
    'あなたが、「題2」にコメントしました',
    '佐藤 美紀 の「題3」から、あなたの「題4」へリンクしています',
    'あなたの「題5」から、佐藤 美紀 の「題6」へリンクしています',
    '2 人とも、最近の興味に「PDF」「菓子」を挙げています',
    '2 人とも、「性能」について書いています：「題7」（あなた）と「題8」',
  ]);
});

it('接点がなければ何も出さない', () => {
  expect(
    renderToStaticMarkup(
      <WithMessages>
        <CommonGround name="佐藤" items={[]} />
      </WithMessages>,
    ),
  ).toBe('');
});
