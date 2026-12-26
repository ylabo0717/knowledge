// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { renameHere, startMove } from './pending-move';

beforeEach(() => window.history.replaceState(null, '', '/notes/new'));

describe('待ってから移る操作（startMove）', () => {
  it('押したときの画面にいれば、移ってよい。同じ画面の節に移っただけなら変わらない', () => {
    const move = startMove();
    expect(move.stands()).toBe(true);
    window.history.pushState(null, '', '/notes/new#preview');
    expect(move.stands()).toBe(true);
  });

  it('待つ間にほかのページか、同じページのほかの絞り込みへ移っていたら、移らない', () => {
    const move = startMove();
    window.history.pushState(null, '', '/');
    expect(move.stands()).toBe(false);

    const filtered = startMove();
    window.history.pushState(null, '', '/?tag=a');
    expect(filtered.stands()).toBe(false);
  });

  it('待つ間にほかの所へ移る操作をしたら、あとの操作だけが移る', () => {
    const first = startMove();
    const second = startMove();
    expect(first.stands()).toBe(false);
    expect(second.stands()).toBe(true);
  });

  it('待つ間に、作ったノートの URL に置き換わっただけなら（renameHere）、移ってよい', () => {
    const move = startMove();
    renameHere('/notes/n-1/edit');
    expect(window.location.pathname).toBe('/notes/n-1/edit');
    expect(move.stands()).toBe(true);
    window.history.pushState(null, '', '/');
    renameHere('/?tag=a');
    expect(move.stands()).toBe(false);
  });

  describe('待つ間に押したリンク', () => {
    const click = (attributes: Record<string, string>, init: MouseEventInit = {}) => {
      const link = Object.assign(document.createElement('a'), attributes);
      // jsdom は移れないので、Next.js のリンクと同じくブラウザーの移動を止める
      link.addEventListener('click', (event) => event.preventDefault());
      document.body.append(link);
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
      link.remove();
    };

    it('ほかのページへのリンクを押していたら、移り先を読み込んでいて URL がまだ変わっていなくても、移らない', () => {
      const move = startMove();
      click({ href: '/tags' });
      expect(move.stands()).toBe(false);
    });

    it.each([
      ['同じ画面の節へのリンク', { href: '/notes/new#preview' }, {}],
      ['新しいタブで開いたリンク', { href: '/tags' }, { ctrlKey: true }],
      ['新しいタブで開くリンク', { href: '/tags', target: '_blank' }, {}],
    ])('%sなら、この画面を離れないので、移ってよい', (_, attributes, init) => {
      const move = startMove();
      click(attributes, init);
      expect(move.stands()).toBe(true);
    });

    it('押したリンクそのものが始めた操作は、取りやめない', () => {
      startMove();
      let move: ReturnType<typeof startMove> | undefined;
      const begin = () => {
        move = startMove();
      };
      document.addEventListener('click', begin);
      click({ href: '/tags' });
      document.removeEventListener('click', begin);
      expect(move?.stands()).toBe(true);
    });
  });
});
