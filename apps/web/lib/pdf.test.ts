import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { until } from './testing/until';

/** ブラウザーのスレッドの偽物。知らせとエラーは、テストが送る */
class FakeWorker extends EventTarget {
  static made: FakeWorker[] = [];
  constructor() {
    super();
    FakeWorker.made.push(this);
  }
}

/** PDF.js の偽物。開く返事は、テストが返すまで来ない（スレッドのプログラムを読み込めないときの PDF.js と同じ） */
const answers: ((document: string) => void)[] = [];
vi.mock('pdfjs-dist', () => ({
  PDFWorker: { create: ({ port }: { port: FakeWorker }) => ({ port }) },
  getDocument: () => ({
    promise: new Promise((resolve) => answers.push(resolve)),
    destroy: async () => {},
  }),
}));

let openPdf: typeof import('./pdf').openPdf;
beforeEach(async () => {
  FakeWorker.made = [];
  answers.length = 0;
  vi.stubGlobal('Worker', FakeWorker);
  // 使い回すスレッドはモジュールが持つので、テストごとに読み直す
  vi.resetModules();
  ({ openPdf } = await import('./pdf'));
});
afterEach(() => vi.unstubAllGlobals());

/** PDF を開き始め、開くのを頼み終えるまで待つ */
async function opening(url: string) {
  const asked = answers.length;
  const opened = openPdf(url, new AbortController().signal);
  // 確かめる前に失敗しても、受け取り手のない失敗として扱わせない
  opened.catch(() => {});
  await until(() => expect(answers.length).toBe(asked + 1));
  return { opened, answer: answers[asked] };
}

it('いくつ開いても、1 つのスレッドを使い回す', async () => {
  const a = await opening('/files/a/a.pdf');
  const b = await opening('/files/b/b.pdf');
  a.answer?.('A');
  b.answer?.('B');
  expect(await Promise.all([a.opened, b.opened])).toEqual(['A', 'B']);
  expect(FakeWorker.made).toHaveLength(1);
});

it('スレッドのプログラムを読み込めなければ失敗にし、次に開くときにスレッドを作り直す', async () => {
  const first = await opening('/files/a/a.pdf');
  FakeWorker.made[0]?.dispatchEvent(new Event('error'));
  await expect(first.opened).rejects.toMatchObject({ type: 'error' });

  const again = await opening('/files/a/a.pdf');
  expect(FakeWorker.made).toHaveLength(2);
  again.answer?.('A');
  expect(await again.opened).toBe('A');
});

it('動き出したあとのエラーでは、スレッドを作り直さない', async () => {
  const first = await opening('/files/a/a.pdf');
  FakeWorker.made[0]?.dispatchEvent(new Event('message'));
  first.answer?.('A');
  await first.opened;
  FakeWorker.made[0]?.dispatchEvent(new Event('error'));

  await opening('/files/b/b.pdf');
  expect(FakeWorker.made).toHaveLength(1);
});
