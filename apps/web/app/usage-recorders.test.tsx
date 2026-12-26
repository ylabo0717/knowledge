// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoteOpenUsage, PublishCheckUsage } from './usage-recorders';

const sent = vi.hoisted(() => [] as { id: string; [key: string]: unknown }[]);
vi.mock('../lib/api', () => ({
  browserApi: { recordUsage: async (event: { id: string }) => void sent.push(event) },
}));

const NOTE = '019b0000-0000-7000-8000-000000000001';

let root: Root;
const show = (node: ReactNode) => act(async () => root.render(node));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['performance'] });
  sent.length = 0;
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('NoteOpenUsage', () => {
  it('開いたときに 0 秒で送り、離れたときに同じ ID で見ていた秒数を送り直す', async () => {
    await show(<NoteOpenUsage id={NOTE} />);
    expect(sent).toMatchObject([{ kind: 'note_open', noteId: NOTE, seconds: 0 }]);
    vi.advanceTimersByTime(12_000);
    await show(null);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ ...sent[0], seconds: 12 });
  });
});

describe('PublishCheckUsage', () => {
  it('ノートを作り終える前に確認を開いたら、作り終えたときに 1 回送る', async () => {
    await show(<PublishCheckUsage noteId={null} />);
    expect(sent).toEqual([]);
    await show(<PublishCheckUsage noteId={NOTE} />);
    await show(<PublishCheckUsage noteId={NOTE} />);
    expect(sent).toMatchObject([{ kind: 'publish_check', noteId: NOTE }]);
    expect(sent).toHaveLength(1);
  });
});
