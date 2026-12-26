import { expect, it } from 'vitest';
import { commentLinkPath, parseCommentLink } from './comment-link';

it('ノートの読む画面に、コメントの ID だけを付ける', () => {
  expect(commentLinkPath('n-1', 'c-1')).toBe('/notes/n-1?comment=c-1');
});

it('リンクが指すコメントを読む。ないか、空か空白だけか、いくつもあれば読まない', () => {
  expect(parseCommentLink({ comment: 'c-1' })).toBe('c-1');
  expect(parseCommentLink({})).toBeNull();
  expect(parseCommentLink({ comment: '' })).toBeNull();
  expect(parseCommentLink({ comment: ' ' })).toBeNull();
  expect(parseCommentLink({ comment: ['c-1', 'c-2'] })).toBeNull();
});
