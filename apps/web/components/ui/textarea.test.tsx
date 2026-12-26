// @vitest-environment jsdom
import { act, useState } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Textarea, TitleInput } from './textarea';

/** 打った文字が画面の状態に届いたかを、欄の外に出す */
function Title({ initial, onChange }: { initial: string; onChange: (title: string) => void }) {
  const [title, setTitle] = useState(initial);
  return (
    <>
      <TitleInput
        value={title}
        onValueChange={(next) => {
          onChange(next);
          setTitle(next);
        }}
        onEnter={() => {}}
      />
      <output>{title}</output>
    </>
  );
}

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const field = () => {
  const found = container.querySelector('textarea');
  if (found === null) throw new Error('欄がない');
  return found;
};
/** サーバーの HTML だけが出ている間に、欄のカーソルの位置へ打つ */
const typeEarly = (text: string, at = field().value.length) => {
  field().focus();
  field().setRangeText(text, at, at, 'end');
};
const show = (page: React.ReactNode) => {
  container.innerHTML = renderToString(page);
};
const start = (page: React.ReactNode) =>
  act(async () => {
    root = hydrateRoot(container, page);
  });

describe('画面が動き出す前に題の欄へ打った文字', () => {
  it('もとの題に足した文字を消さずに、題にする', async () => {
    const changed = vi.fn();
    const page = <Title initial="もとの題" onChange={changed} />;
    show(page);
    typeEarly('に足す');
    await start(page);
    expect(field().value).toBe('もとの題に足す');
    expect(container.querySelector('output')?.textContent).toBe('もとの題に足す');
    expect(changed.mock.calls).toEqual([['もとの題に足す']]);
  });

  it('続けて打てるよう、カーソルを打っていた所に残す', async () => {
    const page = <Title initial="もとの題" onChange={() => {}} />;
    show(page);
    typeEarly('々', 2);
    await start(page);
    expect(field().value).toBe('もと々の題');
    expect(field().selectionStart).toBe(3);
    expect(document.activeElement).toBe(field());
  });

  it('全部消していても、もとの題へ戻さない', async () => {
    const page = <Title initial="もとの題" onChange={() => {}} />;
    show(page);
    field().select();
    field().setRangeText('');
    await start(page);
    expect(container.querySelector('output')?.textContent).toBe('');
    expect(field().value).toBe('');
  });

  it('題がまだないノートでも残す', async () => {
    const page = <Title initial="" onChange={() => {}} />;
    show(page);
    typeEarly('新しい題');
    await start(page);
    expect(container.querySelector('output')?.textContent).toBe('新しい題');
  });

  it('改行を貼り付けていても、空白にして 1 行にする', async () => {
    const page = <Title initial="もとの題" onChange={() => {}} />;
    show(page);
    typeEarly('\n続き');
    await start(page);
    expect(container.querySelector('output')?.textContent).toBe('もとの題 続き');
    expect(field().value).toBe('もとの題 続き');
  });

  it('打っていなければ、題が変わったことにしない', async () => {
    const changed = vi.fn();
    const page = <Title initial="もとの題" onChange={changed} />;
    show(page);
    await start(page);
    expect(changed).not.toHaveBeenCalled();
  });

  it('ブラウザーが前に開いたときの題を欄へ戻さないようにする（打った文字と区別できないため）', () => {
    show(<Title initial="もとの題" onChange={() => {}} />);
    expect(field().getAttribute('autocomplete')).toBe('off');
  });
});

describe('初めから文が入っている複数行の欄', () => {
  it('画面が動き出す前に打った文字を残す', async () => {
    const page = <Textarea aria-label="辞書" defaultValue="有給, 年休" />;
    show(page);
    typeEarly('\n経費, 精算');
    await start(page);
    expect(field().value).toBe('有給, 年休\n経費, 精算');
  });
});
