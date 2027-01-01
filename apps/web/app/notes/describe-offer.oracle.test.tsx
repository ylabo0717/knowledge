// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { initialAutosave } from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';
import { PublishControl } from './publish-dialog';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../usage-recorders', () => ({ PublishCheckUsage: () => null }));

/** 画像の説明の書き方。名前はファイル名のまま、空は読み上げない飾り */
const written = { 名前: 'IMG_1001', 文: '圧力計の針が赤い範囲にある', 空: '' } as const;
type Image = keyof typeof written;
const kinds = Object.keys(written) as Image[];
const line = (image: Image) =>
  `![${written[image]}](/files/01a6b7c2-3456-4789-8abc-0123456789ab/IMG_1001.jpg)`;

const upTo3 = [[], ...kinds.map((a) => [a])].concat(
  kinds.flatMap((a) => kinds.map((b) => [a, b])),
  kinds.flatMap((a) => kinds.flatMap((b) => kinds.map((c) => [a, b, c]))),
) as Image[][];
const histories = (['public', 'restricted', 'private'] as const).flatMap((visibility) =>
  upTo3.map((images) => ({ visibility, images })),
);

oracleProperty({
  id: 'describe-offer',
  owns: ['app/notes/publish-dialog.tsx#UndescribedImages'],
  law: {
    statement:
      '説明がファイル名のままの画像があるときだけ、公開の確認の中身の最後に、説明を書けることを 1 つだけ添える。ボタンは最初のその画像の説明へ移る。画像の説明がどうなっていても、そのまま公開できる',
    authority: 'UndescribedImages の注釈（気軽に公開できることを優先する）',
    limits: '画像は 3 枚まで、説明の書き方は 3 種類。公開範囲は 3 つ。まだ公開していないノート。',
  },
  histories,
  label: ({ visibility, images }) => `${visibility}・${images.join('') || '画像なし'}`,
  model: ({ visibility, images }) => {
    const first = visibility === 'private' ? -1 : images.indexOf('名前');
    return { 添える: first < 0 ? 0 : 1, 最後: first >= 0, 公開できる: true, 移る先: first + 1 };
  },
  driver: async ({ visibility, images }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    showPopoversInJsdom();
    Element.prototype.scrollIntoView = () => {};
    const host = document.body.appendChild(document.createElement('main'));
    const root = createRoot(host);
    const doc = ['手順', ...images.map(line)].join('\n');
    let went = 0;
    const named = (name: string) =>
      [...document.querySelectorAll('button')].filter((b) => b.textContent === name);
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <PublishControl
              state={initialAutosave({ ...note(1, doc), visibility })}
              attachments={{ uploading: 0, failed: 0 }}
              onShowFailed={() => {}}
              onDescribe={({ from }) => {
                went = doc.slice(0, from).split('\n').length - 1;
                return null;
              }}
              fire={() => {}}
              renderPreview={async () => ({
                kind: 'shown',
                value: { html: '', converted: '', mentions: [] },
              })}
              coEditing={false}
            />
          </WithMessages>,
        ),
      );
      await act(async () =>
        host.querySelector<HTMLElement>('button[aria-haspopup=dialog]')?.click(),
      );
      const offers = named('説明を書く');
      const review = document.querySelector('[role=dialog] section[aria-label]');
      const confirm = document.querySelector<HTMLButtonElement>(
        '[role=dialog] button[data-agent-confirm]',
      );
      const last = review?.lastElementChild?.contains(offers[0] ?? null) ?? false;
      const publishable = confirm?.disabled === false;
      await act(async () => offers[0]?.click());
      observe('確認', {
        添える: offers.length,
        最後: offers.length > 0 && last,
        公開できる: publishable,
        移る先: went,
      });
    } catch (error) {
      observe('確認', String(error));
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) => differs('確認', '説明は任意', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '説明を書くまで公開できない',
      history: { enumerated: 'public・名前' },
      law: '説明は任意',
      corrupt: () => [
        { checkpoint: '確認', value: { 添える: 1, 最後: true, 公開できる: false, 移る先: 1 } },
      ],
    },
  ],
});
