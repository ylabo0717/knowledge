// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { type AutosaveState, initialAutosave } from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';
import { PublishControl } from './publish-dialog';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../usage-recorders', () => ({ PublishCheckUsage: () => null }));

const PHOTO = '/files/01a6b7c2-3456-4789-8abc-0123456789ab/IMG_1001.jpg';
const state = initialAutosave(note(1, `![IMG_1001](${PHOTO})`));
const ways = ['キャンセル', '説明を書く'] as const;
const fields = ['なし', 'タイトル'] as const;

/** 公開の確認を開ける画面を host に描き、片づける関数を返す */
async function mount(
  host: HTMLElement,
  state: AutosaveState,
  onDescribe: ComponentProps<typeof PublishControl>['onDescribe'],
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  showPopoversInJsdom();
  Element.prototype.scrollIntoView = () => {};
  const root = createRoot(host.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <PublishControl
          state={state}
          attachments={{ uploading: 0, failed: 0 }}
          onShowFailed={() => {}}
          onDescribe={onDescribe}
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
  return async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  };
}

const buttons = (name: string) =>
  [...document.querySelectorAll('button')].filter((b) => b.textContent === name);
const press = (name: string) => act(async () => buttons(name)[0]?.click());

/** 確認を続けて開き、1 回ごとに違う閉じ方をする */
const histories = fields.flatMap((wrote) =>
  ways.flatMap((first) => ways.map((second) => ({ wrote, closes: [first, second] }))),
);

oracleProperty({
  id: 'describe-image-focus',
  owns: ['app/notes/publish-dialog.tsx#PublishControl'],
  law: {
    statement:
      '公開の確認で説明のない画像を選んだら、閉じたあとのフォーカスは本文に置く。やめて閉じたときは、前に画像を選んでいても、最後に書いていた欄に戻す',
    authority: 'issue #555 の完了条件（V06）',
    limits:
      '書いていた欄がない・タイトルの 2 通りと、続けて 2 回の閉じ方。本文のどこを選ぶかは note-editor.test.tsx で確かめる',
  },
  histories,
  label: ({ wrote, closes }) => `${wrote}・${closes.join('→')}`,
  model: ({ wrote, closes }) =>
    closes.map((way) =>
      way === '説明を書く' ? '本文' : wrote === 'タイトル' ? 'タイトル' : '公開設定へ',
    ),
  driver: async ({ wrote, closes }, observe) => {
    const host = document.body.appendChild(document.createElement('main'));
    const title = host.appendChild(document.createElement('input'));
    title.ariaLabel = 'タイトル';
    const body = host.appendChild(document.createElement('textarea'));
    body.ariaLabel = '本文';
    const unmount = await mount(host, state, () => body);
    try {
      if (wrote === 'タイトル')
        title.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
      for (const way of closes) {
        const opener = host.querySelector<HTMLElement>('button[aria-haspopup=dialog]');
        opener?.focus();
        await press('公開設定へ');
        await press(way);
        const { activeElement: focused } = document;
        observe('フォーカス', focused?.ariaLabel || focused?.textContent);
      }
    } catch (error) {
      observe('フォーカス', String(error));
    } finally {
      await unmount();
    }
  },
  check: (_, trace, expected) =>
    differs(
      'フォーカス',
      '閉じたあとの行き先',
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '画像を選んだことを、次に閉じるときまで覚えている',
      history: { enumerated: 'タイトル・説明を書く→キャンセル' },
      law: '閉じたあとの行き先',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: '本文' })),
    },
  ],
});

/** 画像の説明の書き方。名前はファイル名のまま、空は読み上げない飾り */
const written = { 名前: 'IMG_1001', 文: '圧力計の針が赤い範囲にある', 空: '' } as const;
type Image = keyof typeof written;
const line = (image: Image) => `![${written[image]}](${PHOTO})`;
const upTo = (length: number): Image[][] =>
  length === 0
    ? [[]]
    : [
        [],
        ...upTo(length - 1).flatMap((images) =>
          (Object.keys(written) as Image[]).map((image) => [...images, image]),
        ),
      ];

oracleProperty({
  id: 'describe-offer',
  owns: ['app/notes/publish-dialog.tsx#UndescribedImages'],
  law: {
    statement:
      '説明がファイル名のままの画像があるときだけ、公開の確認の中身の最後に、説明を書けることを 1 つだけ添える。ボタンは最初のその画像の説明へ移る。画像の説明がどうなっていても公開できる',
    authority: 'UndescribedImages の注釈（気軽に公開できることを優先する）',
    limits: '画像は 2 枚まで、説明の書き方は 3 種類。公開範囲は 3 つ。まだ公開していないノート。',
  },
  histories: (['public', 'restricted', 'private'] as const).flatMap((visibility) =>
    upTo(2).map((images) => ({ visibility, images })),
  ),
  label: ({ visibility, images }) => `${visibility}・${images.join('') || '画像なし'}`,
  model: ({ visibility, images }) => {
    const first = visibility === 'private' ? -1 : images.indexOf('名前');
    return { 添える: first < 0 ? 0 : 1, 最後: first >= 0, 公開できる: true, 移る先: first + 1 };
  },
  driver: async ({ visibility, images }, observe) => {
    const host = document.body.appendChild(document.createElement('main'));
    const doc = ['手順', ...images.map(line)].join('\n');
    let went = 0;
    const unmount = await mount(
      host,
      initialAutosave({ ...note(1, doc), visibility }),
      ({ from }) => {
        went = doc.slice(0, from).split('\n').length - 1;
        return null;
      },
    );
    try {
      await act(async () =>
        host.querySelector<HTMLElement>('button[aria-haspopup=dialog]')?.click(),
      );
      const offers = buttons('説明を書く');
      const review = document.querySelector('[role=dialog] section[aria-label]');
      const confirm = document.querySelector<HTMLButtonElement>(
        '[role=dialog] button[data-agent-confirm]',
      );
      const last = review?.lastElementChild?.contains(offers[0] ?? null) ?? false;
      const publishable = confirm?.disabled === false;
      await press('説明を書く');
      observe('確認', {
        添える: offers.length,
        最後: offers.length > 0 && last,
        公開できる: publishable,
        移る先: went,
      });
    } catch (error) {
      observe('確認', String(error));
    } finally {
      await unmount();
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
