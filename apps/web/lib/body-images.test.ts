// @vitest-environment jsdom
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { expect, it } from 'vitest';
import { photoImages } from './body-images';
import { parsed } from './testing/parsed-state';

it('photoImages は、添付の PNG・JPEG・WebP の画像だけを返す', () => {
  const doc = [
    '![画面](/files/01a/%E7%94%BB%E9%9D%A2.png)',
    '![写真](/files/01b/a.JPG "題") と ![絵](/files/01c/b.webp)',
    '![動く絵](/files/01d/c.gif)',
    '![図](/files/01e/d.drawio.svg)',
    '[画面](/files/01f/e.png)',
    '![外](https://example.com/files/01a/f.png)',
    '`![画面](/files/01a/g.png)`',
  ].join('\n');
  const state = parsed(EditorState.create({ doc, extensions: [markdown()] }));
  expect(photoImages(state, 0, doc.length).map(({ url }) => url)).toEqual([
    '/files/01a/%E7%94%BB%E9%9D%A2.png',
    '/files/01b/a.JPG',
    '/files/01c/b.webp',
  ]);
});
