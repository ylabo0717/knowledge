// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { CopyBookPosition, NoteLinks } from './note-links';
import { CurrentNoteNotice } from './revisions/current-note-notice';

const next = { id: 'next', title: '後継資料', status: 'normal' } as const;
const statuses = [
  { name: '未公開', status: null, successor: null, warning: false, link: false },
  { name: '通常', status: 'normal', successor: null, warning: false, link: false },
  { name: '古い', status: 'outdated', successor: null, warning: true, link: false },
  { name: '後継を読める', status: 'outdated', successor: next, warning: true, link: true },
  {
    name: '現行候補',
    status: 'outdated',
    successor: { ...next, status: 'outdated', current: { id: 'end', title: '新年度' } },
    warning: true,
    link: true,
  },
  {
    name: '循環',
    status: 'outdated',
    successor: { ...next, status: 'outdated', stop: 'cycle' },
    warning: true,
    link: false,
  },
  {
    name: '探索上限',
    status: 'outdated',
    successor: { ...next, status: 'outdated', stop: 'limit' },
    warning: true,
    link: false,
  },
] as const;
oracleProperty({
  id: 'note-links',
  owns: [
    'app/notes/[id]/note-links.tsx#NoteLinks',
    'app/notes/[id]/note-links.tsx#CopyBookPosition',
    'app/notes/[id]/outdated-message.tsx#OutdatedMessage',
    'app/notes/[id]/revisions/current-note-notice.tsx#CurrentNoteNotice',
  ],
  law: {
    statement:
      '本の位置、最新のバージョン、表示中の版の全文を選んで共有できる。古い資料の後継は読める場合だけ示し、循環や探索上限なら理由を示して止め、現在のノートへ戻れる。',
    authority: 'GitHub #348 O12、#358 R12・R13、#353 Q07・Q09、#357 R08 と版の全文の URL',
    limits:
      '表示版1・7、コピー成功と失敗。閲覧者ごとにAPIが絞った後継を使う。実際の権限変更はブラウザーで確かめる。',
  },
  histories: statuses.flatMap((status) =>
    [1, 7].flatMap((revision) => [false, true].map((blocked) => ({ status, revision, blocked }))),
  ),
  label: ({ status, revision, blocked }) =>
    [status.name, revision, blocked ? '拒否' : '成功'].join('・'),
  model: ({ status, revision, blocked }) => {
    const current = `${location.origin}/notes/n`;
    const full = `${current}/revisions/${revision}?view=full`;
    return {
      コピー: [full, current, `${current}?book=textbook`],
      処理中: ['true', 'true', 'true'],
      結果: [full, current, `${current}?book=textbook`].map((url) =>
        blocked ? `コピーできませんでした ${url}` : 'リンクをコピーしました',
      ),
      現在: '/notes/n',
      警告: status.warning,
      循環: status.name === '循環',
      上限: status.name === '探索上限',
      題: Boolean(status.successor),
      案内: status.link,
      候補: status.name === '現行候補',
      近道: status.name === '現行候補' ? '/notes/end' : null,
      後継: status.link ? '/notes/next' : null,
    };
  },
  driver: async ({ status, revision, blocked }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const sent: string[] = [];
    let release = () => {};
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async (url: string) => {
          sent.push(url);
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          if (blocked) throw new Error('拒否');
        },
      },
    });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    let value: unknown;
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <div>
              <NoteLinks id="n" revision={revision} />
            </div>
            <CopyBookPosition bookId="textbook" id="n" />
            <CurrentNoteNotice id="n" current={status.status === null ? null : status} />
          </WithMessages>,
        ),
      );
      const pending = [];
      const feedback = [];
      for (const name of [
        `バージョン ${revision} の全文へのリンクをコピー`,
        '最新のバージョンへのリンクをコピー',
        'この本の位置をコピー',
      ]) {
        const button = [...host.querySelectorAll('button')].find(
          (button) => button.textContent === name,
        );
        await act(async () => button?.click());
        pending.push(button?.getAttribute('aria-busy'));
        await act(async () => release());
        feedback.push(
          button?.parentElement?.querySelector('[role="alert"]')?.textContent ||
            button?.parentElement?.querySelector('span[role="status"]')?.textContent,
        );
      }
      const link = (name: string) =>
        [...host.querySelectorAll('a')].find((a) => a.textContent === name)?.getAttribute('href') ??
        null;
      value = {
        コピー: sent,
        処理中: pending,
        結果: feedback,
        現在: link('現在のノートを開く'),
        警告: host.textContent.includes('情報は古い'),
        循環: host.textContent.includes('すでに通ったノートに戻ります'),
        上限: host.textContent.includes('案内が長く続くため'),
        題: host.textContent.includes('後継資料'),
        案内: host.textContent.includes('代わりに次のノート'),
        候補: host.textContent.includes('現行候補'),
        近道: link('新年度'),
        後継: host.querySelector('[role="note"] a')?.getAttribute('href') ?? null,
      };
    } catch (error) {
      value = { 例外: String(error) };
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
    observe('共有', value);
  },
  check: (_, trace, expected) =>
    differs('共有', '共有先と現在の案内', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '表示版の代わりに最新のバージョンを共有',
      history: { enumerated: '古い・1・成功' },
      law: '共有先と現在の案内',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: {
            ...(o.value as object),
            コピー: [`${location.origin}/notes/n`, `${location.origin}/notes/n`],
          },
        })),
    },
  ],
});
