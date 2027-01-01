// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { vi } from 'vitest';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';
import {
  ALL_IN,
  CALLED,
  click,
  focused,
  label,
  mentions,
  mounted,
  named,
  notice,
  noticeOf,
  person,
  reader,
  shown,
} from '../../lib/testing/unreadable-mentions';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ browserApi: { notes: { get }, users: { list: vi.fn() } } }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, bfcacheId: 'opened' }),
}));
vi.mock('../usage-recorders', () => ({ PublishCheckUsage: () => null }));

import { initialAutosave } from '../../lib/autosave';
import { PublishControl } from './publish-dialog';

showPopoversInJsdom();

/** 確認の中でする手。追加は、そのとき読めない人のボタンを押す */
type Move = 'kentaを追加' | 'yuiを追加';
const ADDS: Move[][] = [
  [],
  ['kentaを追加'],
  ['yuiを追加'],
  ['kentaを追加', 'yuiを追加'],
  ['yuiを追加', 'kentaを追加'],
];
const handleOf = (move: Move): string => (move === 'kentaを追加' ? 'kenta' : 'yui');
/** 1 手ごとに、画面に出ている人と、フォーカスのある所 */
const afterAdds = (adds: Move[]) =>
  adds.map((_, i) => {
    const added = adds.slice(0, i + 1).map(handleOf);
    const rest = CALLED.filter((handle) => !added.includes(handle));
    return { 読めない人: rest, フォーカス: rest[0] === undefined ? ALL_IN : label(rest[0]) };
  });
const step = async (move: Move) => {
  await click(label(handleOf(move)));
  return { 読めない人: shown(), フォーカス: focused() };
};

oracleProperty({
  id: 'publish-unreadable-mentions',
  owns: [
    'app/notes/publish-dialog.tsx#Confirming',
    'app/notes/unreadable-mentions.tsx#UnreadableMentions',
  ],
  law: {
    statement:
      '公開を確定する前に、本文で呼んだのに読めない人を挙げる。初めての公開でも公開し直すときでも、持ち主はその場で読める人に足せ、足した人だけが公開と一緒に読める人になる。足さずに公開もできる。共同編集者には足すボタンを出さず、公開先も変えない。全員に公開するノートでは何も出さない。選んだあとに公開先がほかの画面で変わったら、確かめ直すまで足せない。足したボタンが消えても、フォーカスは次の人か、足し終えた知らせへ移る。',
    authority: 'issue #531 の完了条件 1〜4',
    limits:
      '読める人 1 人と読めない人 2 人を呼んだノート。初回と再公開、持ち主と共同編集者、限定公開と全員への公開、足す順番 5 通りの組み合わせ。',
  },
  histories: ['初回', '再公開']
    .flatMap((stage) =>
      (['restricted', 'public'] as const).flatMap((visibility) => [
        ...(visibility === 'public' ? [[]] : ADDS).map((adds) => ({
          stage,
          visibility,
          adds,
          writer: '持ち主',
          moved: false,
        })),
        { stage, visibility, adds: [] as Move[], writer: '共同編集者', moved: false },
      ]),
    )
    .concat({
      stage: '再公開',
      visibility: 'restricted',
      adds: ['kentaを追加'],
      writer: '持ち主',
      moved: true,
    }),
  label: ({ stage, visibility, adds, writer, moved }) =>
    `${stage}・${visibility}・${writer}・${adds.join('、')}${moved ? '・公開先が変わる' : ''}`,
  model: ({ stage, visibility, adds, writer, moved }) => {
    const warned = visibility === 'restricted';
    return {
      開いただけでフォーカスを奪う: false,
      はじめ: warned ? CALLED : [],
      足すボタン: warned && writer === '持ち主' ? CALLED.map(label) : [],
      知らせの文: warned
        ? noticeOf(
            CALLED,
            writer === '持ち主'
              ? 'ボタン'
              : { 案内: '読める人を追加できるのは、ノートの持ち主だけです。' },
          )
        : null,
      手: afterAdds(adds),
      増える人の知らせ:
        stage === '再公開' && adds.length > 0
          ? `新しく読めるようになる人: ${adds.length} 人（${adds.map(handleOf).join('、')}）。コメントがあれば、それも見えるようになります。`
          : null,
      次を足せる: moved ? false : null,
      送った公開先: moved
        ? null
        : { visibility, readers: warned ? ['reader', ...adds.map(handleOf)] : [] },
    };
  },
  driver: async ({ stage, visibility, adds, writer, moved }, observe) => {
    const revision = stage === '初回' ? null : 1;
    get.mockReset().mockResolvedValue({
      title: '議事録',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '前の本文',
      visibility,
      revision: 1,
      status: 'normal',
    });
    const sent: { visibility: string; readers: string[] }[] = [];
    const screen = (readers: (typeof reader)[]) => (
      <PublishControl
        state={initialAutosave({
          trashScope: 'a'.repeat(64),
          id: 'n-1',
          createdByType: 'human',
          version: 1,
          visibility,
          publishedRevision: revision,
          readers,
          coEditors: [],
          hasUnpublishedChanges: true,
          relationIds: [],
          relationsChanged: false,
          acceptsComments: true,
          secrets: { findings: [], complete: true },
          updatedAt: '2026-12-23T10:00:00+09:00',
          title: '議事録',
          tags: [],
          emoji: null,
          aiGenerated: false,
          markdown: '宿題',
        })}
        coEditing={writer === '共同編集者'}
        attachments={{ uploading: 0, failed: 0 }}
        renderPreview={async () => ({
          kind: 'shown',
          value: { html: '宿題', converted: '宿題', mentions },
        })}
        fire={(event) => {
          if (event.type !== 'publish') return;
          const { audience } = event.confirmed;
          sent.push({
            visibility: audience.visibility,
            readers: audience.readers.map(({ handle }) => handle),
          });
        }}
      />
    );
    const readers = visibility === 'restricted' ? [reader] : [];
    const result = await mounted(screen(readers), async (show) => {
      await click(revision === null ? '公開設定へ' : '変更を確認');
      const first = {
        開いただけでフォーカスを奪う: CALLED.map(label).includes(focused() ?? ''),
        はじめ: shown(),
        足すボタン: CALLED.concat('reader')
          .map(label)
          .filter((name) => named(name) !== undefined),
        知らせの文: notice(),
      };
      const steps = [];
      for (const move of adds) steps.push(await step(move));
      const gained = [...document.querySelectorAll('[role=dialog] p')]
        .map((p) => p.textContent)
        .find((text) => text?.startsWith('新しく読めるようになる人'));
      let addable: boolean | null = null;
      if (moved) {
        await show(screen([...readers, person('other')]));
        addable = named(label('yui'))?.getAttribute('aria-disabled') !== 'true';
      }
      await click(visibility === 'public' ? '全員に公開' : '指定した人だけに公開');
      return {
        ...first,
        手: steps,
        増える人の知らせ: gained ?? null,
        次を足せる: addable,
        送った公開先: sent[0] ?? null,
      };
    });
    observe('公開', result);
  },
  check: (_, trace, expected) =>
    differs('公開', '読めない人を知らせて選ばせる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読めない人がいても、何も出さずに公開する',
      history: { enumerated: '初回・restricted・持ち主・' },
      law: '読めない人を知らせて選ばせる',
      corrupt: () => [
        {
          checkpoint: '公開',
          value: {
            開いただけでフォーカスを奪う: false,
            はじめ: [],
            足すボタン: [],
            知らせの文: null,
            手: [],
            増える人の知らせ: null,
            次を足せる: null,
            送った公開先: { visibility: 'restricted', readers: ['reader'] },
          },
        },
      ],
    },
  ],
});
