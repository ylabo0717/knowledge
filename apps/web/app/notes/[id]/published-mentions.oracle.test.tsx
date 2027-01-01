// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { vi } from 'vitest';
import { showPopoversInJsdom } from '../../../lib/testing/shown-popovers';
import {
  ALL_IN,
  click,
  label,
  mentions,
  mounted,
  named,
  notice,
  noticeOf,
  person,
  reader,
  shown,
} from '../../../lib/testing/unreadable-mentions';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  getDraft: vi.fn(),
  changeVisibility: vi.fn(),
  removeCoEditor: vi.fn(),
  preview: vi.fn(),
  comments: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({
  browserApi: {
    notes: {
      get: api.get,
      getDraft: api.getDraft,
      changeVisibility: api.changeVisibility,
      removeCoEditor: api.removeCoEditor,
    },
    comments: { list: api.comments },
    users: { list: vi.fn() },
    preview: api.preview,
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { VisibilityControl } from './visibility-control';

showPopoversInJsdom();

/** 本文で呼んだ共同編集者。いつも読める */
const editor = person('editor');

/** 公開中の版で呼んだ人を読む要求の成り行き。届かないのは、本文を読むときか、呼んだ人を調べるとき */
const LOADS = ['届く', '本文が届かない', '呼んだ人が届かない'] as const;
const CHECKING = '本文で呼んだ人を確認中…';
/** 呼んだ人を調べるときに送るもの。本文は公開中の版、リンク先の引き継ぎと持ち主はこのノートのもの */
const READ = { markdown: '宿題', sourceId: 'n-1' };
const FAILED = '本文で呼んだ人がこのノートを読めるかを確認できませんでした。';

oracleProperty({
  id: 'visibility-unreadable-mentions',
  owns: [
    'app/notes/[id]/visibility-control.tsx#VisibilityControl',
    'app/notes/[id]/published-mentions.tsx#publishedMentions',
    'app/notes/[id]/published-mentions.tsx#usePublishedMentions',
    'app/notes/[id]/published-mentions.tsx#PublishedMentions',
    'lib/use-check.ts#useCheck',
  ],
  law: {
    statement:
      '公開したあとに読める人を減らすか、「指定した人だけ」に選び直すと、反映する前に、公開中の版の本文で呼んだ人のうち読めなくなる人を挙げる。急いで狭めることもあるので、調べている間も反映は止めない。調べられなければそのことを知らせ、調べ直すか、そのまま反映するかを選ばせる。まだ公開していないノートと、「指定した人だけ」を選んでいないノートでは調べない。',
    authority: 'issue #531 の完了条件 2〜4',
    limits:
      '読める人を 1 人外す操作と、全員に公開か非公開から「指定した人だけ」に選び直す操作。応答の成り行き 3 通りと、調べ直すか・外した人を足し直すかの組み合わせ。30 秒で届かない場合は publish-body-check の検査で確かめる。',
  },
  histories: [
    ...(['restricted', 'public', 'private'] as const).map((visibility) => ({
      visibility,
      published: false,
      load: LOADS[0] as (typeof LOADS)[number],
      restore: false,
      reselect: false,
    })),
    ...(['public', 'private'] as const).map((visibility) => ({
      visibility,
      published: true,
      load: LOADS[0] as (typeof LOADS)[number],
      restore: false,
      reselect: false,
    })),
    ...(['public', 'private'] as const).flatMap((visibility) =>
      [true, false].flatMap((published) =>
        [false, true].map((restore) => ({
          visibility,
          published,
          load: LOADS[0] as (typeof LOADS)[number],
          restore,
          reselect: true,
        })),
      ),
    ),
    ...LOADS.flatMap((load) =>
      [false, true].map((restore) => ({
        visibility: 'restricted' as const,
        published: true,
        load,
        restore,
        reselect: false,
      })),
    ),
  ],
  label: ({ visibility, published, load, restore, reselect }) =>
    `${visibility}${reselect ? 'から選び直す' : ''}・${published ? '公開済み' : '未公開'}・${load}${restore ? '・足し直す' : ''}`,
  model: ({ visibility, published, load, restore, reselect }) => {
    const limited = visibility === 'restricted' || reselect;
    const checks = limited && published;
    // 選び直した直後は、読める人がいない。共同編集者は、非公開のノートにはいない
    const unreadable = !reselect
      ? ['kenta']
      : ['reader', 'kenta', 'yui', ...(visibility === 'private' ? ['editor'] : [])];
    const fails = checks && load !== '届く';
    return {
      調べる間: checks
        ? { 知らせ: true, 反映できる: true }
        : { 知らせ: false, 反映できる: limited },
      失敗の知らせ: fails,
      読んだ本文: !checks
        ? []
        : fails && load === '本文が届かない'
          ? [READ]
          : fails
            ? [READ, READ]
            : [READ],
      読めない人: checks ? unreadable : [],
      足し直したあと: restore
        ? checks
          ? unreadable.filter((handle) => handle !== 'kenta')
          : []
        : null,
      反映した読者: !limited
        ? null
        : reselect
          ? restore && checks
            ? ['kenta']
            : []
          : restore
            ? null
            : ['reader', 'yui'],
    };
  },
  driver: async ({ visibility, published, load, restore, reselect }, observe) => {
    const people = visibility === 'restricted' ? [reader, person('kenta'), person('yui')] : [];
    const initial = {
      visibility,
      readers: people,
      coEditors: visibility === 'private' ? [] : [editor],
    };
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.comments.mockReset().mockResolvedValue({ commentCount: 0, commentVersion: 'empty' });
    api.getDraft.mockReset().mockResolvedValue({ hasUnpublishedChanges: false });
    let reads = 0;
    api.get.mockReset().mockImplementation(async ({ id, format }) => {
      reads++;
      const lost = load === '本文が届かない' && reads === 1;
      await held;
      if (lost) throw new Error('offline');
      return id === 'n-1' && format === 'markdown' ? { markdown: '宿題' } : {};
    });
    api.preview.mockReset().mockResolvedValue({ html: '', mentions: [...mentions, editor] });
    if (load === '呼んだ人が届かない') api.preview.mockRejectedValueOnce(new Error('offline'));
    api.changeVisibility.mockReset().mockImplementation(async (input) => ({
      visibility: input.visibility,
      readers: people.filter(({ handle }) => input.readers.includes(handle)),
      coEditors: [],
    }));
    const applied = () =>
      api.changeVisibility.mock.calls.map(([input]) => input.readers as string[]);
    const text = () => document.body.textContent ?? '';
    const result = await mounted(
      <VisibilityControl
        id="n-1"
        initial={initial}
        publishedRevision={published ? 1 : null}
        onAudienceChange={() => {}}
        onCoEditorsChange={() => {}}
      />,
      async () => {
        await click('公開範囲');
        await click(reselect ? '指定した人だけ' : 'kentaさんを外す');
        const waiting = {
          知らせ: text().includes(CHECKING),
          反映できる: named('変更を反映')?.disabled === false,
        };
        await act(async () => release());
        const failed = text().includes(FAILED);
        if (failed) await click('再読み込み');
        const unreadable = shown();
        let restored: ReturnType<typeof shown> | null = null;
        if (restore) {
          await click(label('kenta'));
          restored = shown();
        }
        await click('変更を反映');
        return {
          調べる間: waiting,
          失敗の知らせ: failed,
          読んだ本文: api.preview.mock.calls.map(([input]) => input),
          読めない人: unreadable,
          足し直したあと: restored,
          反映した読者: applied()[0]?.toSorted() ?? null,
        };
      },
    );
    observe('反映', result);
  },
  check: (_, trace, expected) =>
    differs('反映', '反映する前に読めない人を知らせる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '調べ終えるまで反映を止める',
      history: { enumerated: 'restricted・公開済み・届く' },
      law: '反映する前に読めない人を知らせる',
      corrupt: () => [
        {
          checkpoint: '反映',
          value: {
            調べる間: { 知らせ: true, 反映できる: false },
            失敗の知らせ: false,
            読んだ本文: [READ],
            読めない人: ['kenta'],
            足し直したあと: null,
            反映した読者: ['reader', 'yui'],
          },
        },
      ],
    },
  ],
});

oracleProperty({
  id: 'co-editor-unreadable-mentions',
  owns: [
    'app/notes/[id]/visibility-control.tsx#VisibilityControl',
    'app/notes/[id]/published-mentions.tsx#PublishedMentions',
  ],
  law: {
    statement:
      '共同編集者を外して、公開中の版の本文で呼んだ人が読めなくなったら、共同編集者を選ぶ面で知らせる。この面では足せないので、足せる所を案内する。全員に公開したノートでは何も出さない。',
    authority: 'issue #531 の完了条件 3・4',
    limits: '共同編集者 1 人を外すか、外さないか。読める人は 2 人。',
  },
  histories: (['restricted', 'public'] as const).flatMap((visibility) =>
    [false, true].map((remove) => ({ visibility, remove })),
  ),
  label: ({ visibility, remove }) => `${visibility}・${remove ? '外す' : '外さない'}`,
  model: ({ visibility, remove }) => ({
    知らせ:
      visibility === 'restricted' && remove
        ? noticeOf(['kenta'], { 案内: '読める人に追加するには、「公開範囲」を開いてください。' })
        : null,
    足し終えた知らせ: false,
  }),
  driver: async ({ visibility, remove }, observe) => {
    const readers = visibility === 'restricted' ? [reader, person('yui')] : [];
    api.get.mockReset().mockResolvedValue({ markdown: '宿題' });
    api.preview.mockReset().mockResolvedValue({ html: '', mentions });
    api.removeCoEditor.mockReset().mockResolvedValue({ visibility, readers, coEditors: [] });
    const result = await mounted(
      <VisibilityControl
        id="n-1"
        initial={{ visibility, readers, coEditors: [person('kenta')] }}
        publishedRevision={1}
        onAudienceChange={() => {}}
        onCoEditorsChange={() => {}}
      />,
      async () => {
        await click('共同編集者: 1 人');
        if (remove) await click('kentaさんを外す');
        return {
          知らせ: notice(),
          足し終えた知らせ: document.body.textContent?.includes(ALL_IN) ?? false,
        };
      },
    );
    observe('面', result);
  },
  check: (_, trace, expected) =>
    differs('面', '外して読めなくなった人を知らせる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '共同編集者を外しても、読めなくなることを知らせない',
      history: { enumerated: 'restricted・外す' },
      law: '外して読めなくなった人を知らせる',
      corrupt: () => [{ checkpoint: '面', value: { 知らせ: null, 足し終えた知らせ: false } }],
    },
  ],
});
