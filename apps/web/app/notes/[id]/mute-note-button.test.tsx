// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const api = vi.hoisted(() => ({
  sent: [] as string[],
  hold: false,
  release: () => {},
  error: null as Error | null,
  refreshed: 0,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => api.refreshed++ }) }));
vi.mock('../../../lib/api', () => {
  const write =
    (name: string, muted: boolean) =>
    async ({ id }: { id: string }) => {
      api.sent.push(`${name} ${id}`);
      if (api.hold)
        await new Promise<void>((resolve) => {
          api.release = resolve;
        });
      if (api.error) throw api.error;
      return { muted };
    };
  return {
    browserApi: {
      notes: { mute: write('mute', true), unmute: write('unmute', false) },
      notifications: { count: async () => ({ unseen: 0, followed: false }) },
    },
  };
});

import { sendNoteMute } from '../../../lib/note-mutes';
import { MuteNoteButton } from './mute-note-button';

/** ミュートの状態は画面（タブ）に 1 つなので、テストごとに別のノートにする */
let serial = 0;
let id: string;
let root: Root;
const show = (initial: boolean) =>
  act(async () =>
    root.render(
      <WithMessages>
        <MuteNoteButton id={id} initial={initial} />
      </WithMessages>,
    ),
  );
const button = () => document.querySelector('button');
const press = () =>
  act(async () => {
    button()?.focus();
    button()?.click();
  });
/** ボタンの名前、押した状態、下の知らせ */
const shown = () => [
  button()?.textContent,
  button()?.getAttribute('aria-pressed'),
  document.querySelector('[role=status]')?.textContent,
];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  id = `reading-${++serial}`;
  Object.assign(api, { sent: [], hold: false, release: () => {}, error: null, refreshed: 0 });
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('読む画面のミュートのボタン', () => {
  it('押すとミュートして、どこに出なくなりどこに残るかを知らせ、もう一度押すと解除する。フォーカスは残す', async () => {
    await show(false);
    expect(shown()).toEqual(['ミュート', 'false', '']);
    await press();
    expect(shown()).toEqual([
      'ミュート中',
      'true',
      'ミュートしました。このノートはトップに表示されず、コメントなどの通知も届きません。検索には表示されます。',
    ]);
    expect(document.activeElement).toBe(button());
    await press();
    expect(shown()).toEqual(['ミュート', 'false', 'ミュートを解除しました']);
    expect(api.sent).toEqual([`mute ${id}`, `unmute ${id}`]);
    // 戻ったトップや設定の一覧にも、変えたミュートを出す
    expect(api.refreshed).toBe(2);
  });

  it('前からミュートしているノートは、開いたときから「ミュート中」。知らせは出さない', async () => {
    await show(true);
    expect(shown()).toEqual(['ミュート中', 'true', '']);
  });

  it('描いたときの値が古くても、この画面（タブ）で変えたミュートにそろう', async () => {
    await sendNoteMute(id, true);
    await show(false);
    expect(shown()).toEqual(['ミュート中', 'true', '']);
  });

  it('続けて押しても 1 回だけ送る', async () => {
    api.hold = true;
    await show(false);
    await press();
    await press();
    await act(async () => api.release());
    expect(api.sent).toEqual([`mute ${id}`]);
    expect(shown().slice(0, 2)).toEqual(['ミュート中', 'true']);
  });

  it('送れなければ、状態を変えずにわけを出し、画面は読み直さない', async () => {
    api.error = new TypeError('Failed to fetch');
    await show(false);
    await press();
    expect(shown()).toEqual(['ミュート', 'false', '']);
    expect(document.querySelector('[role=alert]')?.textContent).toBe(
      'ミュートできませんでした。通信状況を確認して、もう一度押してください。',
    );
    expect(api.refreshed).toBe(0);
  });

  it('ノートが読めなくなっていたら（非公開・ゴミ箱）、そのわけを出す', async () => {
    api.error = new ORPCError('NOT_FOUND', { defined: true, status: 404, message: 'x' });
    await show(false);
    await press();
    expect(document.querySelector('[role=alert]')?.textContent).toBe(
      'ノートが見つからないか、閲覧する権限がありません',
    );
  });
});
